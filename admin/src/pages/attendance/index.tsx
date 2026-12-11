// admin/src/pages/attendance/index.tsx
import { showResult } from '../../components/ui/ResultDialog'
import { useState, useMemo, useEffect, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Pencil, Trash2, ChevronLeft, ChevronRight, Users, CheckCircle2, AlertTriangle, AlertCircle, XCircle, Clock, MapPin, MapPinOff, Info, X, Wallet, Search, CalendarClock, Table2, LayoutGrid , Map as MapIcon, BarChart2, CalendarDays } from 'lucide-react'
import { useToast } from '../../components/ui/Toast'
import { SkeletonRows } from '../../components/ui/Skeleton'
import InfoTooltip from '../../components/ui/InfoTooltip'
import { useIsMobile } from '../../hooks/useIsMobile'
import { useSwipePage } from '../../hooks/useSwipePage'
import { useActiveOffsite } from '../../hooks/useActiveOffsite'
import { api } from '../../lib/axios'
import { fmtThaiDate } from '../../lib/format'
import AttendanceMap from './AttendanceMap'
import { buildMapData } from './mapData'
import PageLinks from '../../components/ui/PageLinks'
import { OrgFilterBar, EMPTY_ORG_FILTER, buildEmployeeOrgMap, matchesOrgFilter } from '../../components/shared/OrgFilterBar'
import type { OrgFilterValue } from '../../components/shared/OrgFilterBar'

// ─── Types ───────────────────────────────────────────────────────────
interface ApiBranch  { id: string; name: string; lat?: number | string | null; lng?: number | string | null; gps_radius?: number | null }
interface ApiPosition { id: string; department?: { id: string; division?: { group_id?: string | null } | null } | null }
interface ApiShift   {
  id: string; name: string; branch_id: string; start_time: string; end_time: string
  late_threshold_1: string | null; late_threshold_2: string | null; absent_threshold: string | null
  late_fine_1: string | null; late_fine_2: string | null
}

// เช็คอินแล้วแต่ยังไม่มีเวลาออก: "กำลังทำงาน" ถ้ายังไม่ถึงเวลาเลิกงานของกะ / "ลืมเช็คออก" เฉพาะเมื่อเลยเวลาเลิกงานไปแล้วจริงๆ
// (เดิมขึ้น "ลืมเช็คออก" ทันทีที่ไม่มีเวลาออก แม้กะเพิ่งเริ่ม — feedback 2026-10-02) กะข้ามคืน (เลิก <= เริ่ม) เลิกวันถัดไป
// เวลาคำนวณเป็น Asia/Bangkok (UTC+7) เสมอ ไม่พึ่ง timezone ของเครื่องที่เปิดหน้า
function checkoutState(rec: { check_in_at: string | null; check_out_at: string | null; shift?: { start_time: string; end_time: string } | null }, dateStr: string, nowMs: number): 'none' | 'done' | 'working' | 'forgot' {
  if (!rec.check_in_at) return 'none'
  if (rec.check_out_at) return 'done'
  const end = rec.shift?.end_time, start = rec.shift?.start_time
  if (!end || !start) return 'forgot'
  const [y, m, d] = dateStr.split('-').map(Number)
  const [eh, em] = end.split(':').map(Number)
  const [sh, sm] = start.split(':').map(Number)
  const overnight = eh * 60 + em <= sh * 60 + sm
  const endMs = Date.UTC(y, m - 1, d + (overnight ? 1 : 0), eh - 7, em)
  return nowMs < endMs ? 'working' : 'forgot'
}

interface ApiRecord {
  id: string
  employee_id: string
  shift_id: string
  date: string
  check_in_at:    string | null
  check_out_at:   string | null
  check_in_method: 'LIFF' | 'QR' | 'ADMIN' | 'WEB_FALLBACK' | 'SELFIE' | 'OFFSITE' | 'GPS'
  is_late:         boolean
  late_minutes:    number
  is_absent:       boolean
  fine:            string
  carried_fine:    string
  is_outside_area: boolean
  is_outside_shift: boolean
  gps_lat: number | null
  gps_lng: number | null
  note: string | null
  employee: {
    id: string; first_name: string; last_name: string
    nickname: string | null; employee_code: string
    branch: { id: string; name: string }
  }
  shift: ApiShift
}

type DayRuleT = 'WORK' | 'OFF' | 'OFFSITE'
type WQNode = { saturday_rule?: DayRuleT | null; sunday_rule?: DayRuleT | null; off_quota_mode?: 'FIXED' | 'WEEKENDS_IN_MONTH' | null }
interface ApiEmployee {
  id: string; employee_code: string
  first_name: string; last_name: string; nickname: string | null
  branch_id: string; branch: { id: string; name: string; group_id?: string | null } & WQNode & { group?: WQNode | null }
  position_id?: string | null
  department?: string | null
  employee_status_type?: WQNode | null
  position?: (WQNode & { department?: (WQNode & { division?: WQNode | null }) | null }) | null
  default_shift_id?: string | null
  checkin_exempt?: boolean   // ไม่ต้องเช็คอิน (เช่น ผู้บริหาร) — ไม่นับ ยังไม่เช็ค/ขาด
  photo_url?: string | null
  extra_branches?: { branch: { id: string; name: string } }[]
}

// resolve เสาร์/อาทิตย์จาก cascade 6 ชั้น (สถานะพนักงาน→ตำแหน่ง→…→กลุ่ม; default OFF)
function weekendRuleOf(e: ApiEmployee, dow: number): DayRuleT {
  if (dow !== 0 && dow !== 6) return 'WORK'
  const k = dow === 6 ? 'saturday_rule' : 'sunday_rule'
  const chain: (WQNode | null | undefined)[] = [e.employee_status_type, e.position, e.position?.department, e.position?.department?.division, e.branch, e.branch?.group]
  for (const n of chain) { const v = n?.[k]; if (v != null) return v }
  return 'OFF'
}


type Status = 'ON_TIME' | 'LATE_1' | 'LATE_2' | 'PENDING' | 'ABSENT' | 'LEAVE' | 'DAY_OFF' | 'HOLIDAY'

interface Row {
  key: string
  employee: ApiEmployee
  record: ApiRecord | null
  status: Status
  subLabel?: string   // ชื่อประเภทลา / เหตุผลหยุด (แสดงต่อจากสถานะ)
}

// ─── Helpers ─────────────────────────────────────────────────────────
const STATUS_CFG: Record<Status, { label: string; color: string; bg: string }> = {
  ON_TIME: { label: 'มาปกติ',            color: '#16a34a', bg: '#dcfce7' },
  LATE_1:  { label: 'สายระดับ 1',        color: '#d97706', bg: '#fef3c7' },
  LATE_2:  { label: 'สายระดับ 2 / ขาด', color: '#dc2626', bg: '#fee2e2' },
  PENDING: { label: 'ยังไม่เช็ค',       color: '#64748b', bg: '#E6ECF4' },
  ABSENT:  { label: 'ขาดงาน',            color: '#7f1d1d', bg: '#fef2f2' },
  LEAVE:   { label: 'ลา',                color: '#0369a1', bg: '#e0f2fe' },
  DAY_OFF: { label: 'หยุด',              color: '#6d28d9', bg: '#ede9fe' },
  HOLIDAY: { label: 'นักขัตฤกษ์',        color: '#be123c', bg: '#ffe4e6' },
}

// เช็คว่า holiday แถวนี้ apply กับพนักงานคนนี้ไหม (mirror holidayAppliesTo ฝั่ง server)
function holidayApplies(
  h: { target_branches?: string[] | null; target_departments?: string[] | null; employee_includes?: string[] | null; employee_excludes?: string[] | null },
  emp: { id: string; branch_id: string; department?: string | null },
): boolean {
  if ((h.employee_excludes ?? []).includes(emp.id)) return false
  if ((h.employee_includes ?? []).includes(emp.id)) return true
  const branches = h.target_branches ?? []
  const depts    = h.target_departments ?? []
  const branchOk = branches.length === 0 || branches.includes(emp.branch_id)
  const empDept  = (emp.department ?? '').slice(0, 2).trim()
  const deptOk   = depts.length === 0 || depts.some(d => String(d).slice(0, 2).trim() === empDept)
  return branchOk && deptOk
}
const fmtThDate = (d?: string) => d ? new Date(d.slice(0, 10) + 'T00:00:00').toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' }) : '-'
const LEAVE_LABEL_TH: Record<string, string> = {
  SICK: 'ลาป่วย', PERSONAL: 'ลากิจ', VACATION: 'พักร้อน', MATERNITY: 'ลาคลอด', COMPENSATE: 'หยุดชดเชย', OTHER: 'ลา',
}

function pad(n: number) { return String(n).padStart(2, '0') }
function todayStr() {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
function fmtTime(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hour12: false })
}
function timeToStr(iso: string | null): string {
  if (!iso) return ''
  const bkk = new Date(new Date(iso).toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }))
  return `${pad(bkk.getHours())}:${pad(bkk.getMinutes())}`
}

const METHOD_CFG: Record<string, { label: string; color: string; bg: string }> = {
  LIFF:         { label: 'LINE App', color: '#2563eb', bg: '#dbeafe' },
  QR:           { label: 'QR',      color: '#7c3aed', bg: '#ede9fe' },
  ADMIN:        { label: 'Admin',   color: '#0891b2', bg: '#cffafe' },
  WEB_FALLBACK: { label: 'Web',     color: '#64748b', bg: '#E6ECF4' },
  SELFIE:       { label: 'Selfie',  color: '#be185d', bg: '#fce7f3' },
  OFFSITE:      { label: 'Offsite', color: '#b45309', bg: '#fef3c7' },
  GPS:          { label: 'พิกัด',    color: '#047857', bg: '#d1fae5' },
}

// คำอธิบายสีแท็กสถานะ (feedback 2026-10-02 "เพิ่มคำอธิบายแท็กสีของสถานะ") — สี/ป้ายดึงจาก STATUS_CFG/METHOD_CFG
// ตัวเดียวกับที่ใช้ในตารางจริง ไม่ซ้ำสี จึงตรงกันเสมอ
const STATUS_DESC: Record<Status, string> = {
  ON_TIME: 'เช็คอินทันเวลา หรืออยู่ในช่วงผ่อนผันของกะ',
  LATE_1:  'เลยเวลาเริ่มกะถึงเกณฑ์สายระดับ 1 (มีค่าปรับถ้าตั้งไว้ที่กะ)',
  LATE_2:  'เลยเกณฑ์สายระดับ 2 — ค่าปรับสูงขึ้น',
  PENDING: 'ยังไม่เช็คอิน (วันนี้/วันข้างหน้า)',
  ABSENT:  'ไม่มีบันทึกเช็คอินในวันที่ผ่านมา หรือสายเกินเกณฑ์ขาดงาน',
  LEAVE:   'มีใบลาที่อนุมัติแล้ว',
  DAY_OFF: 'วันหยุดประจำสัปดาห์ของพนักงาน',
  HOLIDAY: 'วันหยุดนักขัตฤกษ์/วันหยุดบริษัท',
}
const METHOD_DESC: Record<string, string> = {
  LIFF: 'เช็คอินผ่านแอป LINE', QR: 'สแกน QR ของสาขา', ADMIN: 'แอดมินลงเวลาแทน',
  WEB_FALLBACK: 'เช็คอินผ่านเว็บ (สำรอง)', SELFIE: 'เช็คอินด้วยรูปถ่าย', OFFSITE: 'เช็คอินนอกสถานที่',
}
const TAG_NOTES: { label: string; color: string; bg: string; desc: string }[] = [
  { label: 'กำลังทำงาน',      color: '#059669', bg: '#ecfdf5', desc: 'เช็คอินแล้ว ยังไม่ถึงเวลาเลิกงานของกะ จึงยังไม่ต้องเช็คออก' },
  { label: 'ลืมเช็คออก',      color: '#dc2626', bg: '#fef2f2', desc: 'เลยเวลาเลิกงานของกะแล้ว แต่ยังไม่มีเวลาออก' },
  { label: 'นอกพื้นที่',      color: '#d97706', bg: '#fef3c7', desc: 'เช็คอินอยู่นอกรัศมี GPS ของสาขา' },
  { label: 'นอกเวลากะ',       color: '#7c3aed', bg: '#ede9fe', desc: 'เช็คอินนอกช่วงเวลาปกติของกะที่ระบบจับได้' },
  { label: 'ไม่ตรงกะตัวเอง',  color: '#be185d', bg: '#fce7f3', desc: 'กะที่บันทึกไม่ตรงกับกะประจำของพนักงานคนนั้น' },
  { label: 'ไม่มี GPS',       color: '#64748b', bg: '#E6ECF4', desc: 'ไม่ได้ส่งพิกัดมา ตรวจตำแหน่งจริงไม่ได้' },
  { label: 'นอกสถานที่',      color: '#2563eb', bg: '#dbeafe', desc: 'พนักงานกำลังเช็คอินนอกสถานที่ (ออฟไซต์) อยู่' },
]
function LegendChip({ label, color, bg }: { label: string; color: string; bg: string }) {
  return <span style={{ fontSize: '0.7rem', fontWeight: 600, padding: '2px 9px', borderRadius: 99, background: bg, color, whiteSpace: 'nowrap', flexShrink: 0 }}>{label}</span>
}
function LegendRow({ chip, desc }: { chip: React.ReactNode; desc: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '3px 0' }}>
      <div style={{ width: 112, flexShrink: 0 }}>{chip}</div>
      <span style={{ fontSize: '0.76rem', color: '#475569', lineHeight: 1.45 }}>{desc}</span>
    </div>
  )
}
function ColorLegend() {
  const colTitle: React.CSSProperties = { fontSize: '0.7rem', fontWeight: 800, color: '#64748b', letterSpacing: '0.04em', marginBottom: 6 }
  return (
    <div style={{ marginTop: 12, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: '14px 18px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '14px 28px' }}>
      <div>
        <div style={colTitle}>สถานะการมาทำงาน</div>
        {(Object.keys(STATUS_CFG) as Status[]).map(k => (
          <LegendRow key={k} chip={<LegendChip label={STATUS_CFG[k].label} color={STATUS_CFG[k].color} bg={STATUS_CFG[k].bg} />} desc={STATUS_DESC[k]} />
        ))}
      </div>
      <div>
        <div style={colTitle}>แท็กเตือน / เวลาออก</div>
        {TAG_NOTES.map(t => <LegendRow key={t.label} chip={<LegendChip label={t.label} color={t.color} bg={t.bg} />} desc={t.desc} />)}
      </div>
      <div>
        <div style={colTitle}>วิธีเช็คอิน</div>
        {Object.keys(METHOD_DESC).map(k => (
          <LegendRow key={k} chip={<LegendChip label={METHOD_CFG[k].label} color={METHOD_CFG[k].color} bg={METHOD_CFG[k].bg} />} desc={METHOD_DESC[k]} />
        ))}
        <div style={{ ...colTitle, marginTop: 10 }}>ค่าปรับ</div>
        <LegendRow chip={<span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#dc2626' }}>20 ฿</span>} desc="ตัวเลขสีแดง = ค่าปรับสายของวันนั้น (รวมที่ยกมาจากวันก่อน)" />
      </div>
    </div>
  )
}

// ไม่มี GPS มาให้เช็คเลย (ไม่ใช่แค่ "อยู่นอกพื้นที่" ซึ่งหมายความว่ามี GPS แล้ว
// แค่เกินรัศมี) — เดิมข้อมูลนี้มีอยู่แล้วใน gps_lat/gps_lng ที่เป็น null แต่ไม่มี
// ที่ไหนโชว์ให้เห็นเลย แยกไม่ออกจาก "เช็คแล้วอยู่ในพื้นที่จริง" (feedback
// 2026-09-16 "แบบ B — ข้อมูลมีอยู่แล้ว แค่ยังไม่ได้เอาไปโชว์") — ไม่รวมเคส ADMIN
// ลงมือเองหรือ OFFSITE (คนละ flow ไม่คาดหวัง GPS แบบเดียวกัน)
function isGpsMissing(r: { check_in_at: string | null; gps_lat: number | null; gps_lng: number | null; is_outside_area: boolean; check_in_method: string | null } | null | undefined): boolean {
  if (!r || !r.check_in_at) return false
  if (r.check_in_method === 'ADMIN' || r.check_in_method === 'OFFSITE') return false
  return !r.gps_lat && !r.gps_lng && !r.is_outside_area
}

function toMins(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

// "YYYY-MM-DD" → "DD/MM/YYYY" (ปีคริสต์ศักราช ตรงกับที่ใช้แสดงในโมดัลแก้ไข)
function thDateShort(dateStr: string): string {
  const [y, m, d] = dateStr.split('-')
  return `${d}/${m}/${y}`
}

// ─── Edit modal: สถานะ override (แยกจาก Status ด้านบนที่มี PENDING เพราะตอนแก้ไข
// ต้องมี record อยู่แล้วเสมอ ไม่มีสถานะ "ยังไม่เช็ค") ───────────────────────
type EditStatus = 'ON_TIME' | 'LATE_1' | 'LATE_2' | 'ABSENT'
const EDIT_STATUS_CFG: Record<EditStatus, string> = {
  ON_TIME: 'มาปกติ', LATE_1: 'มาสาย (ระดับ 1)', LATE_2: 'มาสาย (ระดับ 2)', ABSENT: 'ขาดงาน',
}

// mirror ของ computeLateStatus ฝั่ง backend (attendance.service.ts) — ใช้พรีวิว
// สถานะ/ค่าปรับให้เห็นทันทีตอนแก้เวลา/กะในหน้านี้เท่านั้น ไม่ใช่ค่าที่ยึดเป็นจริง
// เสมอไป — ตอนบันทึกจริงถ้า admin ไม่ได้แก้สถานะ/ค่าปรับเองมือ จะไม่ส่งค่านี้ไป
// ปล่อยให้ backend คำนวณอัตโนมัติ (authoritative) แทน กันกรณี edge case ที่ mirror
// นี้ไม่ครบ (เช่น legacy late_threshold แบบเก่าที่ backend ยังรองรับ fallback อยู่)
function previewStatus(shift: ApiShift, checkInHHMM: string): EditStatus {
  if (!checkInHHMM) return 'ON_TIME'
  const ciMins = toMins(checkInHHMM)
  const startMins = toMins(shift.start_time)
  if (ciMins <= startMins) return 'ON_TIME'
  const absentM = shift.absent_threshold  ? toMins(shift.absent_threshold)  : null
  const late2M  = shift.late_threshold_2  ? toMins(shift.late_threshold_2)  : null
  const late1M  = shift.late_threshold_1  ? toMins(shift.late_threshold_1)  : null
  if (absentM != null && ciMins >= absentM) return 'ABSENT'
  if (late2M  != null && ciMins >= late2M)  return 'LATE_2'
  if (late1M  != null && ciMins >= late1M)  return 'LATE_1'
  return 'ON_TIME' // สายแต่ยังไม่ถึงเกณฑ์ไหน (grace period)
}
function previewFine(shift: ApiShift, status: EditStatus): number {
  if (status === 'LATE_1') return shift.late_fine_1 ? Number(shift.late_fine_1) : 0
  if (status === 'LATE_2') return shift.late_fine_2 ? Number(shift.late_fine_2) : 0
  return 0 // ON_TIME/ABSENT ไม่คิดจาก fine field นี้ (ABSENT ใช้ absent_fine ยกไปหักวันถัดไปคนละกลไก)
}

function deriveStatus(record: ApiRecord | null, dateStr: string): Status {
  if (!record) {
    return dateStr < todayStr() ? 'ABSENT' : 'PENDING'
  }
  if (record.is_absent) return 'ABSENT'   // เช็คอินจริง แต่สายเกินเกณฑ์จนนับเป็นขาด (มี check_in_at อยู่ ไม่ใช่ไม่มาเลย)
  if (!record.is_late) return 'ON_TIME'

  // คำนวณระดับสายจาก threshold ของกะ
  if (record.check_in_at) {
    const ci = new Date(record.check_in_at)
    const ciMins = ci.getHours() * 60 + ci.getMinutes()

    // ถ้าเกิน late_threshold_2 → สายระดับ 2
    if (record.shift.late_threshold_2 && ciMins >= toMins(record.shift.late_threshold_2)) {
      return 'LATE_2'
    }
  }
  return 'LATE_1'
}

// ─── Component ───────────────────────────────────────────────────────
const inp: React.CSSProperties = {
  padding: '9px 12px', borderRadius: 8, border: '1px solid #d1d5db',
  fontSize: '0.875rem', boxSizing: 'border-box',
  width: '100%', fontFamily: 'inherit',
}

export default function AttendancePage() {
  const { showToast } = useToast()
  const isMobile = useIsMobile()
  const qc = useQueryClient()
  const swipeHandlers = useSwipePage(
    () => setPage(p => Math.min(totalPages, p + 1)),
    () => setPage(p => Math.max(1, p - 1)),
  )

  // เข้ามาจากลิงก์ "ไม่มีข้อมูล" ในหน้ารายงาน — ?date=YYYY-MM-DD&employee=<id> พาตรงมาวันนั้น
  // + เปิดโมดัลลงบันทึกให้คนนั้นทันที
  const [searchParams, setSearchParams] = useSearchParams()
  const [date, setDate]           = useState(() => searchParams.get('date') || todayStr())
  // ปิดไว้เป็นค่าเริ่มต้นทุกครั้ง (กินพื้นที่จอมาก) — กดปุ่ม "คำอธิบายสี" ค่อยแสดง
  const [legendOpen, setLegendOpen] = useState(false)
  function toggleLegend() { setLegendOpen(o => !o) }
  // ให้ป้าย "กำลังทำงาน" เปลี่ยนเป็น "ลืมเช็คออก" เองเมื่อเลยเวลาเลิกงาน โดยไม่ต้องรีเฟรชหน้า
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNowMs(Date.now()), 60_000); return () => clearInterval(t) }, [])
  const [listView, setListView]   = useState<'card' | 'table' | 'map'>(() => (searchParams.get('view') === 'map' ? 'map' : 'table'))
  const autoOpenedRef = useRef(false)
  const [orgFilter, setOrgFilter] = useState<OrgFilterValue>(EMPTY_ORG_FILTER)
  // สาขายังเป็นตัวขับ query ฝั่ง server เหมือนเดิม (endpoint employees/attendance/shifts
  // รับ branchId param) — กลุ่ม/แผนก/ตำแหน่งกรองฝั่ง client เพิ่มเติมจาก employeeOrgMap
  const branchFilter = orgFilter.branchId
  const [search, setSearch]       = useState('')
  // 'LEAVE_GROUP' = การ์ดสรุป "ลา / หยุด" (รวมลา+หยุด+นักขัตฤกษ์) — ตั้งจากการ์ด ไม่มีใน dropdown
  const [statusFilter, setStatusFilter] = useState<Status | 'LEAVE_GROUP' | ''>('')
  const [page, setPage]           = useState(1)
  const pageSize                  = 7

  // modal state
  const [editTarget, setEditTarget]     = useState<Row | null>(null)
  const [manualTarget, setManualTarget] = useState<ApiEmployee | null>(null)
  const [resetTarget, setResetTarget]   = useState<Row | null>(null)
  const [editForm, setEditForm] = useState({
    branch_id: '', shift_id: '', check_in_at: '', check_out_at: '',
    status: 'ON_TIME' as EditStatus, fine: '0', note: '',
  })
  // สถานะ/ค่าปรับที่ admin แก้เองด้วยมือ (ต่างจาก auto-calc ล่าสุด) — ถ้า true จะส่ง
  // ค่านี้ไป backend เป็น override ตอนบันทึก ถ้า false ปล่อยให้ backend คำนวณเอง
  const [editStatusTouched, setEditStatusTouched] = useState(false)
  const [editFineTouched,   setEditFineTouched]   = useState(false)
  const [manualForm, setManualForm]     = useState({ shift_id: '', check_in_at: '', check_out_at: '', note: '', status: 'ON_TIME' as EditStatus, fine: '0' })
  const [manualStatusTouched, setManualStatusTouched] = useState(false)
  const [manualFineTouched,   setManualFineTouched]   = useState(false)
  const [manualNoteError,     setManualNoteError]     = useState(false)
  const [manualMode, setManualMode] = useState<'work' | 'leave' | 'off'>('work')
  const [manualLeaveType, setManualLeaveType] = useState<'SICK' | 'PERSONAL' | 'VACATION' | 'MATERNITY' | 'COMPENSATE'>('SICK')

  const { data: branches = [] } = useQuery<ApiBranch[]>({
    queryKey: ['admin', 'branches'],
    queryFn: () => api.get('/api/v1/admin/branches').then(r => r.data.data),
  })

  // ทุกกะทุกสาขา (ไม่กรองตาม branchFilter ของหน้า) — ใช้ในโมดัลแก้ไข/ลงเวลา
  // เพื่อให้เลือกสาขา/กะที่ไม่ตรงกับ filter ปัจจุบันของหน้าได้ด้วย
  const { data: allShifts = [] } = useQuery<ApiShift[]>({
    queryKey: ['admin', 'shifts', 'all'],
    queryFn: () => api.get('/api/v1/admin/shifts').then(r => r.data.data),
  })

  // พนักงาน 1 คนอยู่ได้หลายกะ (employee_shifts) — ใช้เช็ค "ไม่ตรงกะตัวเอง": ถ้ากะที่เช็คอินเป็นหนึ่งในกะที่พนักงานสังกัดอยู่ ถือว่าตรงกะ (feedback 2026-10-27: มิลล์เช็คอินกะเช้าที่สังกัดอยู่แต่ถูกเตือน)
  const { data: employeeShiftLinks = [] } = useQuery<{ employee_id: string; shift_id: string }[]>({
    queryKey: ['employee-shifts'],
    queryFn: () => api.get('/api/v1/admin/employee-shifts').then(r => r.data.data),
  })
  const { data: employees = [], isLoading: empLoading } = useQuery<ApiEmployee[]>({
    queryKey: ['admin', 'employees', branchFilter],
    // เฉพาะพนักงานที่ยังใช้งานอยู่ — คนที่ลาออก/เลิกจ้างไปแล้วไม่ต้องขึ้นในหน้านี้
    queryFn: () =>
      api.get('/api/v1/admin/employees', { params: { ...(branchFilter ? { branchId: branchFilter } : {}) } })
         .then(r => r.data.data),
  })
  const { activeOffsiteByEmployee } = useActiveOffsite()

  // เปิดโมดัลลงบันทึกอัตโนมัติให้พนักงานที่ระบุมาใน ?employee= (จากลิงก์หน้ารายงาน)
  useEffect(() => {
    if (autoOpenedRef.current) return
    const empId = searchParams.get('employee')
    if (!empId || employees.length === 0) return
    const emp = employees.find(e => e.id === empId)
    if (!emp) return
    autoOpenedRef.current = true
    openManual(emp)
    const next = new URLSearchParams(searchParams)
    next.delete('employee')
    setSearchParams(next, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employees])

  const { data: records = [], isLoading: recLoading, refetch } = useQuery<ApiRecord[]>({
    queryKey: ['admin', 'attendance', date, branchFilter],
    queryFn: () =>
      api.get('/api/v1/admin/attendance', {
        params: { date, ...(branchFilter ? { branchId: branchFilter } : {}) },
      }).then(r => r.data.data),
  })

  // วันลา + วันหยุดประจำสัปดาห์ (approved) — เอามาโชว์สถานะให้คนที่ไม่มี record
  const { data: leaveReqs = [] } = useQuery<any[]>({
    queryKey: ['admin', 'leave-requests', 'APPROVED', branchFilter],
    queryFn: () => api.get('/api/v1/admin/leave-requests', { params: { status: 'APPROVED', ...(branchFilter ? { branchId: branchFilter } : {}) } }).then(r => r.data.data),
  })
  const { data: weeklyOffs = [] } = useQuery<any[]>({
    queryKey: ['admin', 'weekly-off', 'APPROVED', branchFilter],
    queryFn: () => api.get('/api/v1/admin/weekly-off', { params: { status: 'APPROVED', ...(branchFilter ? { branchId: branchFilter } : {}) } }).then(r => r.data.data),
  })
  const { data: holidaysRaw = [] } = useQuery<any[]>({
    queryKey: ['admin', 'holidays', date.slice(0, 4)],
    queryFn: () => api.get('/api/v1/super-admin/holidays', { params: { year: Number(date.slice(0, 4)) } }).then(r => r.data.data),
  })
  const holidaysToday = useMemo(
    () => holidaysRaw.filter(h => String(h.date).slice(0, 10) === date),
    [holidaysRaw, date],
  )

  const leaveByEmp = useMemo(() => {
    const m = new Map<string, { label: string; off: boolean }>()
    for (const lr of leaveReqs) {
      if (lr.status !== 'APPROVED') continue
      const s = String(lr.start_date).slice(0, 10), e = String(lr.end_date).slice(0, 10)
      if (date < s || date > e) continue
      // reason ขึ้นต้น [หยุด] / [หยุดนักขัตฤกษ์] = จองวันหยุด/ชดเชย ผ่านหน้าจองวันหยุด — โชว์เป็น "หยุด"
      const bracket = String(lr.reason ?? '').match(/^\[(.+?)\]/)?.[1]
      const label = bracket
        ? bracket
        : lr.leave_type === 'OTHER' && lr.custom_type?.name
          ? lr.custom_type.name
          : (LEAVE_LABEL_TH[lr.leave_type] ?? 'ลา')
      m.set(lr.employee_id, { label, off: !!bracket || lr.leave_type === 'COMPENSATE' })
    }
    return m
  }, [leaveReqs, date])

  const weeklyOffEmps = useMemo(() => {
    const s = new Set<string>()
    for (const w of weeklyOffs) {
      if (w.status !== 'APPROVED') continue
      const ws = new Date(String(w.week_start).slice(0, 10) + 'T00:00:00.000Z')
      const target = new Date(ws)
      target.setUTCDate(ws.getUTCDate() + ((w.day_of_week + 6) % 7)) // จันทร์(1)→+0 ... อาทิตย์(0)→+6
      if (target.toISOString().slice(0, 10) === date) s.add(w.employee_id)
    }
    return s
  }, [weeklyOffs, date])

  // พนักงานสถานะ "โควต้า = เสาร์-อาทิตย์ของเดือน" ที่เดือนของวันที่เลือกมีวันหยุดจองอนุมัติแล้ว → เสาร์-อาทิตย์ไม่ใช่วันหยุดอัตโนมัติ (วันหยุดคือเฉพาะวันที่อนุมัติ)
  const poolActiveEmps = useMemo(() => {
    const s = new Set<string>()
    const ym = date.slice(0, 7)
    for (const w of weeklyOffs) {
      if (w.status !== 'APPROVED') continue
      const ws = new Date(String(w.week_start).slice(0, 10) + 'T00:00:00.000Z')
      ws.setUTCDate(ws.getUTCDate() + ((w.day_of_week + 6) % 7))
      if (ws.toISOString().slice(0, 7) === ym) s.add(w.employee_id)
    }
    return s
  }, [weeklyOffs, date])

  const { data: shifts = [] } = useQuery<ApiShift[]>({
    queryKey: ['admin', 'shifts', branchFilter],
    queryFn: () =>
      api.get('/api/v1/admin/shifts', { params: branchFilter ? { branchId: branchFilter } : {} })
         .then(r => r.data.data),
  })
  const { data: positions = [] } = useQuery<ApiPosition[]>({
    queryKey: ['positions'],
    queryFn: () => api.get('/api/v1/admin/positions').then(r => r.data.data),
  })
  const employeeOrgMap = useMemo(() => buildEmployeeOrgMap(employees as any, positions), [employees, positions])

  const loading = empLoading || recLoading

  const editMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: object }) =>
      api.patch(`/api/v1/admin/attendance/${id}`, body).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'attendance'] })
      showToast('success', 'แก้ไขเวลาสำเร็จ')
      setEditTarget(null)
    },
    onError: (err: any) => {
      const code = err.response?.data?.error?.code
      if (code === 'ALREADY_CHECKED_IN') showToast('error', 'พนักงานนี้มีบันทึกในกะที่เลือกของวันนี้อยู่แล้ว')
      else if (code === 'SHIFT_NOT_FOUND') showToast('error', 'ไม่พบกะที่เลือก')
      else showToast('error', 'แก้ไขไม่สำเร็จ')
    },
  })

  const manualMutation = useMutation({
    mutationFn: (body: object) =>
      api.post('/api/v1/admin/attendance', body).then(r => r.data),
    onSuccess: (_d, body: any) => {
      qc.invalidateQueries({ queryKey: ['admin', 'attendance'] })
      showToast('success', `ลงเวลา ${manualTarget?.first_name} สำเร็จ`)
      showResult({ type: 'success', title: 'ลงเวลาให้พนักงานแล้ว',
        details: [
          { label: 'พนักงาน', value: `${manualTarget?.first_name ?? ''} ${manualTarget?.last_name ?? ''}`.trim() },
          { label: 'วันที่', value: fmtThDate(body.date) },
          { label: 'เข้างาน', value: body.check_in_at || '-' },
          ...(body.check_out_at ? [{ label: 'ออกงาน', value: body.check_out_at }] : []),
          ...(body.note ? [{ label: 'หมายเหตุ', value: body.note }] : []),
        ] })
      setManualTarget(null)
    },
    onError: (err: any) => {
      const code = err.response?.data?.error?.code
      if (code === 'ALREADY_CHECKED_IN') showToast('error', 'พนักงานนี้มีบันทึกในกะนี้แล้ว')
      else showToast('error', 'ลงเวลาไม่สำเร็จ')
    },
  })

  const manualLeaveMut = useMutation({
    mutationFn: (body: object) => api.post('/api/v1/admin/leave-requests', body).then(r => r.data),
    onSuccess: (_d, body: any) => {
      qc.invalidateQueries({ queryKey: ['admin', 'attendance'] })
      qc.invalidateQueries({ queryKey: ['admin', 'leave-requests'] })
      showToast('success', `ลงวันลาให้ ${manualTarget?.first_name} แล้ว`)
      showResult({ type: 'success', title: 'ลงวันลาให้พนักงานแล้ว',
        details: [
          { label: 'พนักงาน', value: `${manualTarget?.first_name ?? ''} ${manualTarget?.last_name ?? ''}`.trim() },
          { label: 'ประเภทลา', value: LEAVE_LABEL_TH[body.leave_type] ?? body.leave_type },
          { label: 'วันที่', value: fmtThDate(body.start_date) },
          ...(body.reason ? [{ label: 'เหตุผล', value: body.reason }] : []),
        ] })
      setManualTarget(null)
    },
    onError: (err: any) => {
      const code = err.response?.data?.error?.code
      if (code === 'INSUFFICIENT_BALANCE') showToast('error', 'วันลาคงเหลือไม่พอ')
      else if (code === 'LEAVE_DISABLED') showToast('error', 'สาขา/กลุ่มของพนักงานนี้ปิดสิทธิ์การลา')
      else if (code === 'LEAVE_OVERLAP') showToast('error', 'มีวันลาที่ทับซ้อนกันอยู่แล้ว')
      else showToast('error', 'ลงวันลาไม่สำเร็จ')
    },
  })
  const manualOffMut = useMutation({
    mutationFn: (body: object) => api.post('/api/v1/admin/weekly-off', body).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'attendance'] })
      qc.invalidateQueries({ queryKey: ['admin', 'weekly-off'] })
      showToast('success', `ลงวันหยุดให้ ${manualTarget?.first_name} แล้ว`)
      showResult({ type: 'success', title: 'ลงวันหยุดให้พนักงานแล้ว',
        details: [{ label: 'พนักงาน', value: `${manualTarget?.first_name ?? ''} ${manualTarget?.last_name ?? ''}`.trim() }] })
      setManualTarget(null)
    },
    onError: (err: any) => {
      const code = err.response?.data?.error?.code
      if (code === 'ALREADY_REQUESTED') showToast('error', 'พนักงานนี้มีวันหยุดในสัปดาห์นี้แล้ว')
      else if (code === 'BOOKING_DISABLED') showToast('error', 'สาขา/กลุ่มของพนักงานนี้ปิดสิทธิ์จองวันหยุด')
      else showToast('error', 'ลงวันหยุดไม่สำเร็จ')
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      api.delete(`/api/v1/admin/attendance/${id}`).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'attendance'] })
      showToast('success', `รีเซ็ตเวลา ${resetTarget?.employee.first_name} สำเร็จ`)
      setResetTarget(null)
    },
    onError: () => showToast('error', 'รีเซ็ตไม่สำเร็จ'),
  })

  const saving = editMutation.isPending || manualMutation.isPending || deleteMutation.isPending || manualLeaveMut.isPending || manualOffMut.isPending

  // ชื่อกะ ไว้โชว์ตอนเตือน "ไม่ตรงกะตัวเอง" (เทียบ record.shift_id กับ default_shift_id
  // ของพนักงาน — feedback 2026-10-01: อยากให้แอดมินเห็นด้วยว่าใครเช็คอินข้ามกะตัวเองไป)
  const shiftNameById = useMemo(() => {
    const m: Record<string, string> = {}
    for (const s of allShifts) m[s.id] = s.name
    return m
  }, [allShifts])
  function ownShiftMismatchName(row: Row): string | null {
    const ownId = row.employee.default_shift_id
    if (!row.record || !ownId || ownId === row.record.shift_id) return null
    if (employeeShiftLinks.some(l => l.employee_id === row.employee.id && l.shift_id === row.record!.shift_id)) return null
    return shiftNameById[ownId] ?? null
  }

  // ── Merge employees + records ────────────────────────────────────────
  const rows = useMemo<Row[]>(() => {
    // records keyed by employee_id (one employee may have multiple shifts → multiple records)
    const byEmp: Record<string, ApiRecord[]> = {}
    for (const r of records) {
      if (!byEmp[r.employee_id]) byEmp[r.employee_id] = []
      byEmp[r.employee_id].push(r)
    }

    const result: Row[] = []
    const dow = new Date(date + 'T00:00:00').getDay()

    for (const emp of employees) {
      const empRecords = byEmp[emp.id] ?? []
      if (empRecords.length > 0) {
        // one row per record (multiple shifts possible)
        for (const rec of empRecords) {
          result.push({ key: rec.id, employee: emp, record: rec, status: deriveStatus(rec, date) })
        }
      } else {
        // no record → ลา / หยุดประจำสัปดาห์ / ยังไม่เช็ค / ขาด
        const lv = leaveByEmp.get(emp.id)
        const hol = holidaysToday.find(h => holidayApplies(h, emp))
        if (emp.checkin_exempt && !lv) {
          result.push({ key: `no-${emp.id}`, employee: emp, record: null, status: 'DAY_OFF', subLabel: 'ไม่ต้องเช็คอิน' })
        } else if (lv) {
          result.push({ key: `no-${emp.id}`, employee: emp, record: null, status: lv.off ? 'DAY_OFF' : 'LEAVE', subLabel: lv.label })
        } else if (hol) {
          result.push({ key: `no-${emp.id}`, employee: emp, record: null, status: 'HOLIDAY', subLabel: hol.name })
        } else if (weeklyOffEmps.has(emp.id)) {
          result.push({ key: `no-${emp.id}`, employee: emp, record: null, status: 'DAY_OFF', subLabel: 'หยุดประจำสัปดาห์' })
        } else if (weekendRuleOf(emp, dow) !== 'WORK' && !(emp.employee_status_type?.off_quota_mode === 'WEEKENDS_IN_MONTH' && poolActiveEmps.has(emp.id))) {
          result.push({ key: `no-${emp.id}`, employee: emp, record: null, status: 'DAY_OFF', subLabel: dow === 6 ? 'หยุดเสาร์' : 'หยุดอาทิตย์' })
        } else {
          result.push({ key: `no-${emp.id}`, employee: emp, record: null, status: deriveStatus(null, date) })
        }
      }
    }

    // เรียงตามกลุ่มสถานะ: หยุด/ลา/นักขัตฤกษ์ → เช็คอินแล้ว (ปกติ/สาย/ขาด) → ยังไม่เช็ค — คงลำดับเดิมในกลุ่มเดียวกัน
    const rank = (st: Status) => (st === 'DAY_OFF' || st === 'LEAVE' || st === 'HOLIDAY') ? 0 : st === 'PENDING' ? 2 : 1
    return result.sort((x, y) => rank(x.status) - rank(y.status))
  }, [employees, records, date, leaveByEmp, weeklyOffEmps, poolActiveEmps, holidaysToday])

  const filtered = useMemo(() => rows.filter(r => {
    if (!matchesOrgFilter(employeeOrgMap[r.employee.id], orgFilter)) return false
    if (statusFilter === 'LEAVE_GROUP' ? !(r.status === 'LEAVE' || r.status === 'DAY_OFF' || r.status === 'HOLIDAY') : (statusFilter && r.status !== statusFilter)) return false
    if (!search) return true
    const q = search.toLowerCase()
    const e = r.employee
    return `${e.first_name} ${e.last_name} ${e.nickname ?? ''} ${e.employee_code}`.toLowerCase().includes(q)
  }), [rows, search, orgFilter, statusFilter, employeeOrgMap])

  const totalPages = Math.ceil(filtered.length / pageSize)
  const paginated = useMemo(() => filtered.slice((page - 1) * pageSize, page * pageSize), [filtered, page])

  // ข้อมูลแผนที่ — เฉพาะคนที่เช็คอินแล้ว (ตามตัวกรองที่เลือก): มี GPS จริง → จุดเช็คอิน, แอดมินลงแทน → พิกัดสาขาของกะที่ลงให้
  const { mapPeople, mapBranches } = useMemo(() => {
    const d = buildMapData(filtered.map(row => ({
      key: row.key, name: `${row.employee.first_name} ${row.employee.last_name}`, nickname: row.employee.nickname, code: row.employee.employee_code,
      photoUrl: row.employee.photo_url, employeeBranchName: row.employee.branch?.name,
      statusLabel: STATUS_CFG[row.status].label, color: STATUS_CFG[row.status].color, record: row.record,
    })), branches, fmtTime)
    return { mapPeople: d.people, mapBranches: d.branches }
  }, [filtered, branches])

  useEffect(() => { setPage(1) }, [orgFilter, statusFilter, search, date])

  // ── Summaries ────────────────────────────────────────────────────────
  const summary = useMemo(() => ({
    total:   employees.length,
    onTime:  rows.filter(r => r.status === 'ON_TIME').length,
    late1:   rows.filter(r => r.status === 'LATE_1').length,
    late2:   rows.filter(r => r.status === 'LATE_2').length,
    absent:  rows.filter(r => r.status === 'ABSENT').length,
    pending: rows.filter(r => r.status === 'PENDING').length,
    leave:   rows.filter(r => r.status === 'LEAVE' || r.status === 'DAY_OFF' || r.status === 'HOLIDAY').length,
  }), [rows, employees])

  function openEdit(row: Row) {
    if (!row.record) return
    setEditForm({
      branch_id:    row.record.shift.branch_id,
      shift_id:     row.record.shift_id,
      check_in_at:  timeToStr(row.record.check_in_at),
      check_out_at: timeToStr(row.record.check_out_at),
      status:       (row.status === 'ON_TIME' || row.status === 'LATE_1' || row.status === 'LATE_2' || row.status === 'ABSENT') ? row.status : 'ON_TIME',
      fine:         String(Number(row.record.fine) || 0),
      note:         row.record.note ?? '',
    })
    setEditStatusTouched(false)
    setEditFineTouched(false)
    setEditTarget(row)
  }

  // เปลี่ยนเวลาเข้า/กะ = auto-calculation สถานะ+ค่าปรับใหม่ (พรีวิวฝั่ง browser
  // ตาม previewStatus/previewFine) — reset touched flag เพราะถือว่าเป็นค่า auto
  // ล่าสุดแล้ว ไม่ใช่ที่ admin ตั้งเองอีกต่อไป
  function recalcEditForm(nextShiftId: string, nextCheckIn: string) {
    const shift = allShifts.find(s => s.id === nextShiftId)
    if (!shift || !nextCheckIn) return
    const status = previewStatus(shift, nextCheckIn)
    const fine   = previewFine(shift, status)
    setEditForm(f => ({ ...f, status, fine: String(fine) }))
    setEditStatusTouched(false)
    setEditFineTouched(false)
  }

  function handleEditBranchChange(branchId: string) {
    // เปลี่ยนสาขา = กะเดิมอาจไม่อยู่ในสาขาใหม่แล้ว เลือกกะแรกของสาขานั้นให้อัตโนมัติ
    const shiftsInBranch = allShifts.filter(s => s.branch_id === branchId)
    const nextShiftId = shiftsInBranch.some(s => s.id === editForm.shift_id) ? editForm.shift_id : (shiftsInBranch[0]?.id ?? '')
    setEditForm(f => ({ ...f, branch_id: branchId, shift_id: nextShiftId }))
    recalcEditForm(nextShiftId, editForm.check_in_at)
  }

  function handleEditShiftChange(shiftId: string) {
    setEditForm(f => ({ ...f, shift_id: shiftId }))
    recalcEditForm(shiftId, editForm.check_in_at)
  }

  function handleEditCheckInChange(checkIn: string) {
    setEditForm(f => ({ ...f, check_in_at: checkIn }))
    recalcEditForm(editForm.shift_id, checkIn)
  }

  function handleEdit() {
    if (!editTarget?.record) return
    editMutation.mutate({
      id: editTarget.record.id,
      body: {
        shift_id:     editForm.shift_id !== editTarget.record.shift_id ? editForm.shift_id : undefined,
        check_in_at:  editForm.check_in_at  || undefined,
        check_out_at: editForm.check_out_at || undefined,
        // ส่ง status/fine เป็น override เฉพาะตอนที่ admin แก้เองด้วยมือเท่านั้น —
        // ถ้าไม่แตะเลยปล่อยให้ backend คำนวณอัตโนมัติ (authoritative กว่า preview
        // ฝั่ง browser เพราะรองรับ edge case ครบกว่า)
        status: editStatusTouched ? editForm.status : undefined,
        fine:   editFineTouched   ? Number(editForm.fine) : undefined,
        note: editForm.note || undefined,
      },
    })
  }

  function openManual(emp: ApiEmployee) {
    setManualForm({ shift_id: '', check_in_at: '', check_out_at: '', note: '', status: 'ON_TIME', fine: '0' })
    setManualStatusTouched(false)
    setManualFineTouched(false)
    setManualNoteError(false)
    setManualMode('work')
    setManualLeaveType('SICK')
    setManualTarget(emp)
  }

  // พรีวิวสถานะ/ค่าปรับจาก shift+เวลาเข้า (เหมือน edit modal) — ตราบใดที่แอดมินยังไม่แก้เอง
  function manualRecalc(next: typeof manualForm): typeof manualForm {
    const shift = allShifts.find(s => s.id === next.shift_id)
    if (!shift || !next.check_in_at || manualStatusTouched) return next
    const status = previewStatus(shift, next.check_in_at)
    const fine   = manualFineTouched ? next.fine : String(previewFine(shift, status))
    return { ...next, status, fine }
  }

  function handleManual() {
    if (!manualTarget) return

    // ── ลา ──
    if (manualMode === 'leave') {
      if (!manualForm.note.trim()) { setManualNoteError(true); showToast('error', 'กรุณากรอกหมายเหตุ'); return }
      manualLeaveMut.mutate({
        employee_id: manualTarget.id,
        leave_type: manualLeaveType,
        start_date: date, end_date: date, days: 1, leave_period: 'FULL',
        reason: manualForm.note.trim(),
      })
      return
    }
    // ── หยุด (weekly-off ของวันที่เลือก) ──
    if (manualMode === 'off') {
      const d = new Date(date + 'T00:00:00.000Z')
      const monday = new Date(d)
      monday.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)) // ย้อนไปวันจันทร์
      manualOffMut.mutate({
        employee_id: manualTarget.id,
        week_start: monday.toISOString().slice(0, 10),
        day_of_week: d.getUTCDay(),
      })
      return
    }

    // ── มาทำงาน (ลงเวลาปกติ) ──
    if (!manualForm.shift_id || !manualForm.check_in_at) {
      showToast('error', 'กรุณาเลือกกะและกรอกเวลาเข้างาน')
      return
    }
    if (!manualForm.note.trim()) {
      setManualNoteError(true)
      showToast('error', 'กรุณากรอกหมายเหตุ — แอดมินลงเวลาแทนต้องระบุเหตุผล')
      return
    }
    manualMutation.mutate({
      employee_id:  manualTarget.id,
      shift_id:     manualForm.shift_id,
      date,
      check_in_at:  manualForm.check_in_at,
      check_out_at: manualForm.check_out_at || undefined,
      note:         manualForm.note.trim(),
      status:       manualStatusTouched ? manualForm.status : undefined,
      fine:         manualFineTouched   ? Number(manualForm.fine) : undefined,
    })
  }

  function handleReset() {
    if (!resetTarget?.record) return
    deleteMutation.mutate(resetTarget.record.id)
  }

  // ── Render ───────────────────────────────────────────────────────────
  // กะที่เลือกในโมดัล "ลงเวลาแทนพนักงาน" ต้องกรองตามสาขาของ "พนักงานที่เลือก" เสมอ
  // (ไม่ใช่ branch filter ของหน้า — ไม่งั้นถ้าหน้าเลือก "ทุกสาขา" อยู่ กะจากทุกสาขาจะ
  // ปนกันมาให้เลือกหมด ทั้งที่พนักงานคนนี้ทำงานสาขาเดียว)
  // รวมกะของสาขารอง (extra_branches) ด้วย — พนักงานที่อยู่หลายสาขาต้องเลือกลงกะของสาขารองได้
  // (feedback 2026-10-02) ใช้ allShifts ไม่ใช่ shifts เพราะ shifts ถูกกรองตาม branch filter ของหน้า
  const manualTargetBranches = manualTarget
    ? [{ id: manualTarget.branch_id, name: manualTarget.branch.name }, ...(manualTarget.extra_branches ?? []).map(eb => eb.branch)]
    : []
  const manualTargetShiftGroups = manualTargetBranches
    .map(b => ({ branch: b, shifts: allShifts.filter(s => s.branch_id === b.id) }))
    .filter(g => g.shifts.length > 0)

  return (
    <div>
      {/* KPI bar */}
      <div style={{ marginBottom: 20 }}>
        <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          สถานะวันนี้
          <button type="button" onClick={toggleLegend}
            style={{ marginLeft: 6, display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 10px', borderRadius: 99, border: '1px solid #e2e8f0', background: legendOpen ? '#F4F6F9' : '#fff', color: '#244B83', fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', textTransform: 'none', letterSpacing: 0 }}>
            <Info size={11} /> {legendOpen ? 'ซ่อนคำอธิบายสี' : 'คำอธิบายสี'}
          </button>
          <InfoTooltip title="เช็คอินวันนี้" width={300} content={
            <ul style={{ margin: 0, paddingLeft: 16 }}>
              <li>สรุปสถานะเช็คอินของพนักงานทุกคนในวันที่เลือก กดกรองสถานะ/สาขา/แผนกได้ที่แถบด้านล่าง</li>
              <li><b>นอกเวลากะ</b> = เช็คอินนอกช่วงเวลาปกติของกะที่จับได้ (ไม่ใช่ผิดกะ)</li>
              <li><b>ไม่ตรงกะตัวเอง</b> = กะที่บันทึกไว้ไม่ตรงกับกะประจำของพนักงานคนนั้น</li>
              <li><b>ไม่มี GPS</b> = เช็คอินแล้วแต่ไม่ได้ส่งพิกัดมา ตรวจตำแหน่งจริงไม่ได้</li>
              <li>กดไอคอนดินสอเพื่อแก้ไขเวลา/กะ หรือ "+ ลงบันทึก" สำหรับคนที่ยังไม่เช็คอิน</li>
            </ul>
          } />
          <PageLinks className="no-print" style={{ marginLeft: 'auto' }} links={[
            { to: '/report', label: 'รายงานการเช็คอิน', icon: <BarChart2 size={14} />, permKey: 'report_checkin' },
            { to: '/leave', label: 'การลา และ วันหยุด', icon: <CalendarDays size={14} />, permKey: 'leave', feature: 'leave_management' },
          ]} />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 10 }}>
          {[
            { f: '' as Status | 'LEAVE_GROUP' | '', label: 'ทั้งหมด',    value: summary.total,   icon: <Users size={15}/>,         color: '#6366f1', bg: '#eef2ff',  border: '#c7d2fe' },
            { f: 'ON_TIME' as Status | 'LEAVE_GROUP' | '', label: 'มาปกติ',     value: summary.onTime,  icon: <CheckCircle2 size={15}/>,   color: '#16a34a', bg: '#f0fdf4',  border: '#bbf7d0' },
            { f: 'PENDING' as Status | 'LEAVE_GROUP' | '', label: 'ยังไม่เช็ค', value: summary.pending, icon: <Clock size={15}/>,          color: '#64748b', bg: '#f8fafc',  border: '#e2e8f0' },
            { f: 'LEAVE_GROUP' as Status | 'LEAVE_GROUP' | '', label: 'ลา / หยุด',  value: summary.leave,   icon: <CalendarClock size={15}/>,  color: '#0369a1', bg: '#e0f2fe',  border: '#bae6fd' },
            { f: 'LATE_1' as Status | 'LEAVE_GROUP' | '', label: 'สายระดับ 1', value: summary.late1,   icon: <AlertTriangle size={15}/>,  color: '#d97706', bg: '#fffbeb',  border: '#fde68a' },
            { f: 'LATE_2' as Status | 'LEAVE_GROUP' | '', label: 'สายระดับ 2', value: summary.late2,   icon: <AlertCircle size={15}/>,    color: '#dc2626', bg: '#fef2f2',  border: '#fecaca' },
            { f: 'ABSENT' as Status | 'LEAVE_GROUP' | '', label: 'ขาดงาน',     value: summary.absent,  icon: <XCircle size={15}/>,        color: '#dc2626', bg: '#fef2f2',  border: '#fecaca' },
          ].map(k => (
            <div key={k.label} role="button" tabIndex={0} title={k.f ? `กดเพื่อดูเฉพาะ "${k.label}"` : 'กดเพื่อดูทั้งหมด'}
              onClick={() => setStatusFilter(statusFilter === k.f ? '' : k.f)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStatusFilter(statusFilter === k.f ? '' : k.f) } }}
              style={{ background: k.bg, border: `1.5px solid ${statusFilter === k.f && k.f ? k.color : k.border}`, boxShadow: statusFilter === k.f && k.f ? `0 0 0 3px color-mix(in srgb, ${k.color} 25%, transparent)` : '0 2px 6px rgba(0,0,0,0.05)', borderRadius: 14, padding: '12px 10px', cursor: 'pointer', transition: 'box-shadow .15s, border-color .15s' }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 4 }}>
                <span style={{ width: 24, height: 24, borderRadius: 7, background: `linear-gradient(135deg, color-mix(in srgb, ${k.color} 55%, white), ${k.color})`, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{k.icon}</span>
                <span style={{ fontSize: '1.6rem', fontWeight: 800, color: k.color, lineHeight: 1 }}>{k.value}</span>
              </div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 600 }}>{k.label}</div>
            </div>
          ))}
        </div>
        {legendOpen && <ColorLegend />}
      </div>

      {/* Filters */}
      <div style={{ marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {/* Org filter */}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <OrgFilterBar value={orgFilter} onChange={v => { setOrgFilter(v); setPage(1) }} />
          <select value={statusFilter} onChange={e => setStatusFilter(e.target.value as Status | 'LEAVE_GROUP' | '')}
            style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid #e5e7eb', fontSize: '0.82rem', background: '#fff', cursor: 'pointer', fontFamily: 'inherit' }}>
            <option value="">ทุกสถานะ</option>
            {statusFilter === 'LEAVE_GROUP' && <option value="LEAVE_GROUP">ลา / หยุด (ทั้งหมด)</option>}
            {(Object.keys(STATUS_CFG) as Status[]).map(s => (
              <option key={s} value={s}>{STATUS_CFG[s].label}</option>
            ))}
          </select>
        </div>
        {/* Compact controls */}
        {/* ทุกตัวสูง 40px และจัดชิดบน — คำอธิบายวันที่ไทยใต้ช่องวันที่เป็นแค่บรรทัดเสริม ไม่ทำให้ช่องค้นหา/ปุ่มอื่นเลื่อนลงมากึ่งกลาง */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <input type="date" value={date} onChange={e => setDate(e.target.value)}
              style={{ ...inp, width: 'auto', borderRadius: 10, height: 40, padding: '0 12px' }} />
            <span style={{ fontSize: '0.68rem', color: '#94a3b8', paddingLeft: 2 }}>{fmtThaiDate(date)}</span>
          </div>
          <div style={{ position: 'relative', flex: 1, minWidth: 160 }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8', pointerEvents: 'none' }} />
            <input value={search} onChange={e => setSearch(e.target.value)}
              placeholder="ค้นหาชื่อ / รหัส"
              style={{ ...inp, width: '100%', paddingLeft: 30, borderRadius: 10, boxSizing: 'border-box', height: 40, padding: '0 12px 0 30px' }} />
          </div>
          <button onClick={() => refetch()} style={{ height: 40, padding: '0 14px', borderRadius: 10, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer', fontSize: '0.875rem' }}>↻</button>
          {!isMobile && (
            <div style={{ display: 'flex', alignItems: 'center', height: 40, boxSizing: 'border-box', background: '#f3f4f6', borderRadius: 10, padding: 3, flexShrink: 0 }}>
              {([['card', 'การ์ด', LayoutGrid], ['table', 'ตาราง', Table2], ['map', 'แผนที่', MapIcon]] as const).map(([v, label, Icon]) => (
                <button key={v} onClick={() => setListView(v)}
                  title={label}
                  style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '7px 10px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: '0.78rem', fontWeight: listView === v ? 700 : 500, background: listView === v ? '#fff' : 'transparent', color: listView === v ? '#244B83' : 'var(--text-muted)', boxShadow: listView === v ? '0 1px 3px rgba(0,0,0,.08)' : 'none' }}>
                  <Icon size={13} /> {label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {loading && <div style={{ background: '#fff', borderRadius: 12, border: '1px solid #e5e7eb', overflow: 'hidden' }}><SkeletonRows rows={8} /></div>}

      {/* Table */}
      {!loading && (
        <div style={{ background: '#fff', borderRadius: 16, border: '1px solid #E6ECF4', overflow: 'hidden', boxShadow: '0 2px 12px rgba(0,0,0,0.04)' }}>
          {listView === 'map' && !isMobile ? (
            <AttendanceMap people={mapPeople} branches={mapBranches} />
          ) : (isMobile || listView === 'card') ? (
            <div {...swipeHandlers}>
              {filtered.length === 0 && <p style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>ไม่พบข้อมูล</p>}
              {paginated.map(row => {
                const s = STATUS_CFG[row.status]
                const e = row.employee
                return (
                  <div key={row.key} style={{ padding: '14px 16px', borderBottom: '1px solid #f3f4f6' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>{e.first_name} {e.last_name}
                          {e.nickname && <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginLeft: 4 }}>({e.nickname})</span>}
                        </div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: 2 }}>
                          {e.employee_code} · {e.branch.name}
                          {row.record && ` · ${row.record.shift.name}`}
                        </div>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-end', maxWidth: 160 }}>
                        <span style={{ background: s.bg, color: s.color, borderRadius: 99, padding: '3px 10px', fontSize: '0.72rem', fontWeight: 600, whiteSpace: 'nowrap' }}>{row.status === 'HOLIDAY' ? s.label : (row.subLabel ?? s.label)}</span>
                        {row.status === 'HOLIDAY' && row.subLabel && (
                          <span style={{ fontSize: '0.66rem', color: 'var(--text-muted)', textAlign: 'right', lineHeight: 1.3 }}>{row.subLabel}</span>
                        )}
                        {date === todayStr() && activeOffsiteByEmployee.has(e.id) && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: '#dbeafe', color: '#2563eb', borderRadius: 99, padding: '2px 9px', fontSize: '0.68rem', fontWeight: 600 }}>
                            <MapPin size={9} /> นอกสถานที่
                          </span>
                        )}
                        {row.record && (Number(row.record.fine) + Number(row.record.carried_fine)) > 0 && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '0.68rem', fontWeight: 600, color: '#dc2626' }}><Wallet size={10} /> {Number(row.record.fine) + Number(row.record.carried_fine)} ฿</span>
                        )}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 16, marginTop: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>เข้า: <b style={{ color: '#1e40af' }}>{fmtTime(row.record?.check_in_at ?? null)}</b></span>
                      {(() => {
                        const st = row.record ? checkoutState(row.record, date, nowMs) : 'none'
                        if (st === 'forgot') return <span style={{ fontSize: '0.7rem', fontWeight: 600, padding: '2px 8px', borderRadius: 99, background: '#fef2f2', color: '#dc2626' }}>ลืมเช็คออก</span>
                        if (st === 'working') return <span style={{ fontSize: '0.7rem', fontWeight: 600, padding: '2px 8px', borderRadius: 99, background: '#ecfdf5', color: '#059669' }}>กำลังทำงาน</span>
                        return <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>ออก: <b>{fmtTime(row.record?.check_out_at ?? null) || '—'}</b></span>
                      })()}
                      {row.record?.check_in_method && (() => {
                        const m = METHOD_CFG[row.record.check_in_method] ?? METHOD_CFG.LIFF
                        return <span style={{ fontSize: '0.7rem', fontWeight: 600, padding: '2px 7px', borderRadius: 99, background: m.bg, color: m.color }}>{m.label}</span>
                      })()}
                      {row.record?.is_outside_area && (
                        <span style={{ fontSize: '0.7rem', fontWeight: 600, padding: '2px 7px', borderRadius: 99, background: '#fef3c7', color: '#d97706', display: 'inline-flex', alignItems: 'center', gap: 3 }}><AlertTriangle size={10}/>นอกพื้นที่</span>
                      )}
                      {row.record?.is_outside_shift && (
                        <span style={{ fontSize: '0.7rem', fontWeight: 600, padding: '2px 7px', borderRadius: 99, background: '#ede9fe', color: '#7c3aed', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Clock size={10}/>นอกเวลากะ</span>
                      )}
                      {ownShiftMismatchName(row) && (
                        <span title={`กะของพนักงานคนนี้คือ ${ownShiftMismatchName(row)}`}
                          style={{ fontSize: '0.7rem', fontWeight: 600, padding: '2px 7px', borderRadius: 99, background: '#fce7f3', color: '#be185d', display: 'inline-flex', alignItems: 'center', gap: 3 }}><AlertCircle size={10}/>ไม่ตรงกะตัวเอง</span>
                      )}
                      {isGpsMissing(row.record) && (
                        <span title="ไม่ได้ส่งพิกัดมาตอนเช็คอิน — ตรวจสอบตำแหน่งจริงไม่ได้" style={{ fontSize: '0.7rem', fontWeight: 600, padding: '2px 7px', borderRadius: 99, background: '#E6ECF4', color: '#64748b', display: 'inline-flex', alignItems: 'center', gap: 3 }}><MapPinOff size={10}/>ไม่มี GPS</span>
                      )}
                      {row.record?.gps_lat && row.record?.gps_lng && (
                        <a href={`https://maps.google.com/?q=${row.record.gps_lat},${row.record.gps_lng}`} target="_blank" rel="noreferrer"
                          style={{ fontSize: '0.7rem', fontWeight: 600, padding: '2px 7px', borderRadius: 99, background: '#dcfce7', color: '#15803d', display: 'inline-flex', alignItems: 'center', gap: 3, textDecoration: 'none' }}>
                          <MapPin size={10}/>ดูพิกัด
                        </a>
                      )}
                      <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                        {row.record ? (
                          <>
                            <button onClick={() => openEdit(row)} aria-label={`แก้ไข ${row.employee.first_name} ${row.employee.last_name}`} style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer', fontSize: '0.78rem' }}><Pencil size={13}/></button>
                            <button onClick={() => setResetTarget(row)} aria-label={`รีเซ็ตเวลาของ ${row.employee.first_name} ${row.employee.last_name}`} style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid #fecaca', background: '#fef2f2', color: '#ef4444', cursor: 'pointer', fontSize: '0.78rem' }}><Trash2 size={13}/></button>
                          </>
                        ) : (
                          <button onClick={() => openManual(row.employee)} style={{ padding: '5px 12px', borderRadius: 6, border: '1px solid #244B83', background: '#F4F6F9', color: '#244B83', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 600 }}>+ ลงบันทึก</button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
                <thead>
                  <tr style={{ background: '#F4F6F9' }}>
                    {['รหัส', 'ชื่อ-สกุล', 'สาขา', 'กะ', 'เวลาเข้า', 'เวลาออก', 'วิธี', 'สาย', 'สถานะ', 'จัดการ'].map(h => (
                      <th key={h} style={{ padding: '11px 14px', textAlign: 'left', fontWeight: 600, color: '#131C45', whiteSpace: 'nowrap', fontSize: '0.8rem' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.length === 0 && (
                    <tr><td colSpan={10} style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>ไม่พบข้อมูล</td></tr>
                  )}
                  {paginated.map((row, i) => {
                    const s = STATUS_CFG[row.status]
                    const e = row.employee
                    return (
                      <tr key={row.key} style={{ borderBottom: '1px solid #f3f4f6', background: i % 2 === 0 ? '#fff' : '#fafafa' }}>
                        <td style={{ padding: '11px 14px', fontFamily: 'monospace', fontSize: '0.78rem', color: 'var(--text-muted)' }}>{e.employee_code}</td>
                        <td style={{ padding: '11px 14px' }}>
                          <div style={{ fontWeight: 600 }}>{e.first_name} {e.last_name}</div>
                          {e.nickname && <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{e.nickname}</div>}
                        </td>
                        <td style={{ padding: '11px 14px', color: 'var(--text-muted)', fontSize: '0.82rem' }}>{e.branch.name}</td>
                        <td style={{ padding: '11px 14px' }}>
                          {row.record
                            ? <span style={{ background: '#dbeafe', color: '#1e40af', borderRadius: 6, padding: '2px 8px', fontSize: '0.78rem', fontWeight: 600 }}>{row.record.shift.name}</span>
                            : <span style={{ color: '#d1d5db' }}>—</span>}
                        </td>
                        <td style={{ padding: '11px 14px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            {row.record?.check_in_at
                              ? <span style={{ background: '#dbeafe', color: '#1e40af', borderRadius: 6, padding: '2px 10px', fontWeight: 700, width: 'fit-content' }}>{fmtTime(row.record.check_in_at)}</span>
                              : <span style={{ color: '#d1d5db' }}>—</span>}
                            {row.record?.is_outside_area && (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '0.7rem', fontWeight: 600, padding: '1px 6px', borderRadius: 99, background: '#fef3c7', color: '#d97706', width: 'fit-content' }}><AlertTriangle size={9} /> นอกพื้นที่</span>
                            )}
                            {row.record?.is_outside_shift && (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '0.7rem', fontWeight: 600, padding: '1px 6px', borderRadius: 99, background: '#ede9fe', color: '#7c3aed', width: 'fit-content' }}><Clock size={9} /> นอกเวลากะ</span>
                            )}
                            {ownShiftMismatchName(row) && (
                              <span title={`กะของพนักงานคนนี้คือ ${ownShiftMismatchName(row)}`}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '0.7rem', fontWeight: 600, padding: '1px 6px', borderRadius: 99, background: '#fce7f3', color: '#be185d', width: 'fit-content' }}><AlertCircle size={9} /> ไม่ตรงกะตัวเอง</span>
                            )}
                            {isGpsMissing(row.record) && (
                              <span title="ไม่ได้ส่งพิกัดมาตอนเช็คอิน — ตรวจสอบตำแหน่งจริงไม่ได้" style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '0.7rem', fontWeight: 600, padding: '1px 6px', borderRadius: 99, background: '#E6ECF4', color: '#64748b', width: 'fit-content' }}><MapPinOff size={9} /> ไม่มี GPS</span>
                            )}
                          </div>
                        </td>
                        <td style={{ padding: '11px 14px' }}>
                          {(() => {
                            const st = row.record ? checkoutState(row.record, date, nowMs) : 'none'
                            if (st === 'forgot') return <span style={{ fontSize: '0.72rem', fontWeight: 600, padding: '2px 8px', borderRadius: 99, background: '#fef2f2', color: '#dc2626' }}>ลืมเช็คออก</span>
                            if (st === 'working') return <span title={`ยังไม่ถึงเวลาเลิกงาน (${row.record?.shift?.end_time ?? ''})`} style={{ fontSize: '0.72rem', fontWeight: 600, padding: '2px 8px', borderRadius: 99, background: '#ecfdf5', color: '#059669' }}>กำลังทำงาน</span>
                            return <span style={{ color: '#374151' }}>{fmtTime(row.record?.check_out_at ?? null) || '—'}</span>
                          })()}
                        </td>
                        <td style={{ padding: '11px 14px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                            {row.record?.check_in_method ? (() => {
                              const m = METHOD_CFG[row.record.check_in_method] ?? METHOD_CFG.LIFF
                              return <span style={{ fontSize: '0.72rem', fontWeight: 600, padding: '2px 8px', borderRadius: 99, background: m.bg, color: m.color }}>{m.label}</span>
                            })() : <span style={{ color: '#d1d5db' }}>—</span>}
                            {row.record?.gps_lat && row.record?.gps_lng && (
                              <a href={`https://maps.google.com/?q=${row.record.gps_lat},${row.record.gps_lng}`} target="_blank" rel="noreferrer"
                                style={{ fontSize: '0.7rem', fontWeight: 600, padding: '2px 7px', borderRadius: 99, background: '#dcfce7', color: '#15803d', display: 'inline-flex', alignItems: 'center', gap: 3, textDecoration: 'none' }}>
                                <MapPin size={10}/>ดูพิกัด
                              </a>
                            )}
                          </div>
                        </td>
                        <td style={{ padding: '11px 14px', fontSize: '0.78rem' }}>
                          {row.record?.is_late
                            ? <span style={{ color: '#d97706', fontWeight: 600 }}>{row.record.late_minutes} นาที</span>
                            : <span style={{ color: '#d1d5db' }}>—</span>}
                        </td>
                        <td style={{ padding: '11px 14px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start', maxWidth: 180 }}>
                            <span style={{ background: s.bg, color: s.color, borderRadius: 99, padding: '3px 10px', fontSize: '0.75rem', fontWeight: 600, whiteSpace: 'nowrap' }}>{row.status === 'HOLIDAY' ? s.label : (row.subLabel ?? s.label)}</span>
                            {row.status === 'HOLIDAY' && row.subLabel && (
                              <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', lineHeight: 1.3 }}>{row.subLabel}</span>
                            )}
                            {date === todayStr() && activeOffsiteByEmployee.has(e.id) && (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: '#dbeafe', color: '#2563eb', borderRadius: 99, padding: '2px 9px', fontSize: '0.7rem', fontWeight: 600 }}>
                                <MapPin size={9} /> นอกสถานที่
                              </span>
                            )}
                            {row.record && (Number(row.record.fine) + Number(row.record.carried_fine)) > 0 && (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '0.7rem', fontWeight: 600, color: '#dc2626' }}>
                                <Wallet size={10} /> {Number(row.record.fine) + Number(row.record.carried_fine)} ฿
                                {Number(row.record.carried_fine) > 0 && <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> (รวมยกมา {Number(row.record.carried_fine)})</span>}
                              </span>
                            )}
                          </div>
                        </td>
                        <td style={{ padding: '11px 14px' }}>
                          {row.record ? (
                            <div style={{ display: 'flex', gap: 6 }}>
                              <button onClick={() => openEdit(row)} style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer', fontSize: '0.75rem', color: '#374151', display: 'flex', alignItems: 'center', gap: 4 }}><Pencil size={12}/> แก้ไข</button>
                              <button onClick={() => setResetTarget(row)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #fecaca', background: '#fef2f2', color: '#ef4444', cursor: 'pointer', fontSize: '0.75rem' }} title="รีเซ็ต" aria-label="รีเซ็ตเวลา"><Trash2 size={13}/></button>
                            </div>
                          ) : (
                            <button onClick={() => openManual(row.employee)} style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid #244B83', background: '#F4F6F9', color: '#244B83', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 600, whiteSpace: 'nowrap' }}>+ ลงบันทึก</button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          
          {/* Pagination Controls */}
          {totalPages > 1 && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, padding: '12px 16px', background: '#fff', borderTop: '1px solid #E6ECF4' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                <span style={{ fontSize: '13px', color: 'var(--text-muted)' }}>
                  แสดง {(page - 1) * pageSize + 1} ถึง {Math.min(page * pageSize, filtered.length)} จาก {filtered.length} รายการ
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {isMobile && (
                    <div style={{ display: 'flex', gap: 4 }}>
                      {Array.from({ length: totalPages }, (_, i) => (
                        <div key={i} onClick={() => setPage(i + 1)} style={{ width: page === i + 1 ? 18 : 7, height: 7, borderRadius: 99, cursor: 'pointer', background: page === i + 1 ? '#244B83' : '#e5e7eb', transition: 'all 0.2s' }} />
                      ))}
                    </div>
                  )}
                  <button onClick={() => setPage(p => Math.max(1, p - 1))} aria-label="หน้าก่อนหน้า" disabled={page === 1}
                    style={{ padding: '6px 12px', border: '1px solid #e5e7eb', background: page === 1 ? '#f9fafb' : '#fff', color: page === 1 ? 'var(--text-muted)' : '#374151', borderRadius: 6, cursor: page === 1 ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center' }}>
                    <ChevronLeft size={16} />
                  </button>
                  <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} aria-label="หน้าถัดไป" disabled={page === totalPages}
                    style={{ padding: '6px 12px', border: '1px solid #e5e7eb', background: page === totalPages ? '#f9fafb' : '#fff', color: page === totalPages ? 'var(--text-muted)' : '#374151', borderRadius: 6, cursor: page === totalPages ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center' }}>
                    <ChevronRight size={16} />
                  </button>
                </div>
              </div>
              {isMobile && <span style={{ fontSize: '0.68rem', color: '#d1d5db' }}>← ปัดซ้ายขวาเพื่อเปลี่ยนหน้า →</span>}
            </div>
          )}
        </div>
      )}

      {/* Edit Modal */}
      {editTarget && editTarget.record && (() => {
        const shiftsInBranch = allShifts.filter(s => s.branch_id === editForm.branch_id)
        return (
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center', zIndex: 200 }}
            onClick={() => setEditTarget(null)}>
            <div style={{ background: '#fff', borderRadius: isMobile ? '16px 16px 0 0' : 14, padding: '24px', width: isMobile ? '100%' : 460, maxHeight: '92vh', overflowY: 'auto', boxShadow: '0 20px 50px rgba(0,0,0,0.15)' }}
              onClick={e => e.stopPropagation()}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 18 }}>
                <h3 style={{ margin: 0, fontWeight: 700, fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Pencil size={16} /> แก้ไขข้อมูล: {editTarget.employee.first_name} {editTarget.employee.last_name}
                  <span style={{ fontSize: '0.78rem', fontWeight: 400, color: 'var(--text-muted)' }}>({thDateShort(date)})</span>
                </h3>
                <button onClick={() => setEditTarget(null)} aria-label="ปิด" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', flexShrink: 0 }}><X size={18} /></button>
              </div>

              {/* Auto Calculation info banner */}
              <div style={{ display: 'flex', gap: 10, background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 10, padding: '10px 14px', marginBottom: 18 }}>
                <Info size={16} color="#2563eb" style={{ flexShrink: 0, marginTop: 1 }} />
                <div>
                  <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#1e40af' }}>Auto Calculation</div>
                  <div style={{ fontSize: '0.76rem', color: '#1e40af', marginTop: 2, lineHeight: 1.5 }}>
                    เปลี่ยนเวลาเข้า/กะ/สาขา = คำนวณสถานะใหม่อัตโนมัติ (อิงตามเวลาสาขา) — แก้สถานะ/ค่าปรับเองด้วยมือได้ทีหลังถ้าต้องการ
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'block', marginBottom: 6 }}>กะการทำงาน</label>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {shiftsInBranch.length === 0 && <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>ไม่มีกะในสาขานี้</span>}
                      {shiftsInBranch.map(s => (
                        <button key={s.id} type="button" onClick={() => handleEditShiftChange(s.id)}
                          style={{
                            flex: '1 1 auto', padding: '9px 10px', borderRadius: 8, fontSize: '0.82rem', fontWeight: 600, cursor: 'pointer',
                            border: editForm.shift_id === s.id ? '2px solid #244B83' : '1px solid #e5e7eb',
                            background: editForm.shift_id === s.id ? '#244B83' : '#fff',
                            color: editForm.shift_id === s.id ? '#fff' : '#374151',
                          }}>
                          {s.name}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'block', marginBottom: 6 }}>สาขา</label>
                    <select value={editForm.branch_id} onChange={e => handleEditBranchChange(e.target.value)} style={inp}>
                      {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'block', marginBottom: 4 }}>เวลาเข้างาน</label>
                    <input type="time" value={editForm.check_in_at} onChange={e => handleEditCheckInChange(e.target.value)} style={inp} />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'block', marginBottom: 4 }}>เวลาออกงาน</label>
                    <input type="time" value={editForm.check_out_at} onChange={e => setEditForm(f => ({ ...f, check_out_at: e.target.value }))} style={inp} />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'block', marginBottom: 4 }}><span style={{ color: '#ef4444' }}>*</span> สถานะ</label>
                    <select value={editForm.status} onChange={e => { setEditForm(f => ({ ...f, status: e.target.value as EditStatus })); setEditStatusTouched(true) }} style={inp}>
                      {(Object.keys(EDIT_STATUS_CFG) as EditStatus[]).map(s => <option key={s} value={s}>{EDIT_STATUS_CFG[s]}</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'block', marginBottom: 4 }}>ค่าปรับ (บาท)</label>
                    <div style={{ position: 'relative' }}>
                      <Wallet size={15} color="var(--text-muted)" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }} />
                      <input type="number" min={0} value={editForm.fine}
                        onChange={e => { setEditForm(f => ({ ...f, fine: e.target.value })); setEditFineTouched(true) }}
                        style={{ ...inp, paddingLeft: 32 }} />
                    </div>
                  </div>
                </div>

                <div>
                  <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'block', marginBottom: 4 }}>หมายเหตุ</label>
                  <textarea value={editForm.note} onChange={e => setEditForm(f => ({ ...f, note: e.target.value }))} placeholder="ไม่บังคับ" rows={2}
                    style={{ ...inp, resize: 'vertical', fontFamily: 'inherit' }} />
                </div>
              </div>

              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20 }}>
                <button onClick={() => setEditTarget(null)} style={{ padding: '9px 20px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', cursor: 'pointer' }}>ยกเลิก</button>
                <button onClick={handleEdit} disabled={saving} style={{ padding: '9px 24px', borderRadius: 8, border: 'none', background: '#244B83', color: '#fff', fontWeight: 600, cursor: 'pointer', opacity: saving ? 0.7 : 1, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Pencil size={14} /> {saving ? 'กำลังบันทึก...' : 'บันทึก'}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* Manual Check-in Modal */}
      {manualTarget && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center', zIndex: 200 }}
          onClick={() => setManualTarget(null)}>
          <div style={{ background: '#fff', borderRadius: isMobile ? '16px 16px 0 0' : 16, padding: isMobile ? '18px 14px' : '20px 26px', width: isMobile ? '100%' : 880, maxWidth: '96vw', maxHeight: '92vh', overflowY: 'auto', boxShadow: '0 20px 50px rgba(0,0,0,0.15)', boxSizing: 'border-box' }}
            onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
              <h3 style={{ margin: 0, fontWeight: 800, fontSize: '1.05rem' }}>+ ลงบันทึกแทนพนักงาน</h3>
              <span style={{ fontWeight: 700, fontSize: '0.92rem', color: '#244B83' }}>{manualTarget.first_name} {manualTarget.last_name}</span>
              <span style={{ marginLeft: 'auto', fontSize: '0.78rem', color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>{date}</span>
            </div>

            {/* โหมด: มาทำงาน / ลา / หยุด */}
            <div style={{ display: 'flex', gap: 6, marginBottom: 12, background: '#E6ECF4', padding: 3, borderRadius: 10 }}>
              {([['work', 'มาทำงาน'], ['leave', 'ลา'], ['off', 'หยุด']] as const).map(([m, label]) => (
                <button key={m} onClick={() => { setManualMode(m); setManualNoteError(false) }}
                  style={{ flex: 1, padding: '7px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: '0.82rem', fontWeight: 700, fontFamily: 'inherit',
                    background: manualMode === m ? '#fff' : 'transparent', color: manualMode === m ? '#0f172a' : '#64748b',
                    boxShadow: manualMode === m ? '0 1px 3px rgba(0,0,0,0.1)' : 'none' }}>
                  {label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {manualMode === 'work' && <>
              <div>
                <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'block', marginBottom: 6 }}><span style={{ color: '#ef4444' }}>*</span> กะ</label>
                {manualTargetShiftGroups.length === 0 && (
                  <p style={{ margin: 0, fontSize: '0.82rem', color: '#d97706', background: '#fffbeb', borderRadius: 10, padding: '10px 14px' }}>ยังไม่มีกะที่เปิดใช้งานในสาขาของพนักงานคนนี้</p>
                )}
                <div style={{ border: manualTargetShiftGroups.length > 1 ? '1px solid #eef2f7' : 'none', borderRadius: 10, overflow: 'hidden' }}>
                  {manualTargetShiftGroups.map((g, gi) => (
                    <div key={g.branch.id} style={{ display: 'grid', gridTemplateColumns: isMobile || manualTargetShiftGroups.length === 1 ? '1fr' : '240px 1fr', gap: isMobile ? 6 : 12, alignItems: 'center',
                      padding: manualTargetShiftGroups.length > 1 ? '6px 10px' : 0, borderTop: gi > 0 ? '1px solid #eef2f7' : 'none', background: manualTargetShiftGroups.length > 1 && gi % 2 === 1 ? '#fafbfd' : '#fff' }}>
                      {manualTargetShiftGroups.length > 1 && (
                        <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#334155', lineHeight: 1.3 }}>
                          {g.branch.name}{' '}
                          <span style={{ fontWeight: 600, fontSize: '0.68rem', color: g.branch.id === manualTarget.branch_id ? '#244B83' : '#94a3b8' }}>
                            {g.branch.id === manualTarget.branch_id ? 'สาขาหลัก' : 'สาขารอง'}
                          </span>
                        </div>
                      )}
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {g.shifts.map(sh => {
                          const on = manualForm.shift_id === sh.id
                          return (
                            <button key={sh.id} type="button" onClick={() => setManualForm(f => manualRecalc({ ...f, shift_id: sh.id }))}
                              style={{ display: 'flex', alignItems: 'baseline', gap: 7, padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit',
                                border: `1.5px solid ${on ? '#244B83' : '#e2e8f0'}`, background: on ? '#244B83' : '#fff' }}>
                              <span style={{ fontSize: '0.82rem', fontWeight: 700, color: on ? '#fff' : '#1f2937' }}>{sh.name}</span>
                              <span style={{ fontSize: '0.72rem', color: on ? 'rgba(255,255,255,0.85)' : '#64748b', fontVariantNumeric: 'tabular-nums' }}>{sh.start_time}–{sh.end_time}</span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(4, 1fr)', gap: 12 }}>
                <div>
                  <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'block', marginBottom: 4 }}><span style={{ color: '#ef4444' }}>*</span> เวลาเข้างาน</label>
                  <input type="time" value={manualForm.check_in_at} onChange={e => setManualForm(f => manualRecalc({ ...f, check_in_at: e.target.value }))} style={inp} />
                </div>
                <div>
                  <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'block', marginBottom: 4 }}>เวลาออกงาน</label>
                  <input type="time" value={manualForm.check_out_at} onChange={e => setManualForm(f => ({ ...f, check_out_at: e.target.value }))} style={inp} />
                </div>
                <div>
                  <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'block', marginBottom: 4 }}>สถานะ</label>
                  <select value={manualForm.status}
                    onChange={e => {
                      const status = e.target.value as EditStatus
                      setManualStatusTouched(true)
                      setManualForm(f => {
                        const shift = allShifts.find(s => s.id === f.shift_id)
                        return { ...f, status, fine: manualFineTouched || !shift ? f.fine : String(previewFine(shift, status)) }
                      })
                    }}
                    style={inp}>
                    {(Object.keys(EDIT_STATUS_CFG) as EditStatus[]).map(s => <option key={s} value={s}>{EDIT_STATUS_CFG[s]}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'block', marginBottom: 4 }}>ค่าปรับ (บาท)</label>
                  <div style={{ position: 'relative' }}>
                    <Wallet size={15} color="var(--text-muted)" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }} />
                    <input type="number" min={0} value={manualForm.fine}
                      onChange={e => { setManualForm(f => ({ ...f, fine: e.target.value })); setManualFineTouched(true) }}
                      style={{ ...inp, paddingLeft: 32 }} />
                  </div>
                </div>
              </div>
              {(manualStatusTouched || manualFineTouched) && (
                <p style={{ margin: '-6px 0 0', fontSize: '0.72rem', color: '#d97706' }}>
                  กำหนดสถานะ/ค่าปรับเองด้วยมือ — ระบบจะไม่คำนวณใหม่
                </p>
              )}
              </>}

              {manualMode === 'leave' && (
                <div>
                  <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'block', marginBottom: 6 }}>ประเภทการลา</label>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {([['SICK', 'ลาป่วย'], ['PERSONAL', 'ลากิจ'], ['VACATION', 'พักร้อน'], ['MATERNITY', 'ลาคลอด'], ['COMPENSATE', 'หยุดชดเชย']] as const).map(([t, label]) => (
                      <button key={t} onClick={() => setManualLeaveType(t)}
                        style={{ padding: '6px 12px', borderRadius: 20, border: `1.5px solid ${manualLeaveType === t ? '#0891b2' : '#e5e7eb'}`, background: manualLeaveType === t ? '#e0f2fe' : '#fff', color: manualLeaveType === t ? '#0e7490' : '#64748b', fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
                        {label}
                      </button>
                    ))}
                  </div>
                  <p style={{ margin: '8px 0 0', fontSize: '0.72rem', color: 'var(--text-muted)' }}>ลงให้ 1 วัน ({date}) · อนุมัติทันที · หักโควต้าวันลาของประเภทนั้น</p>
                </div>
              )}

              {manualMode === 'off' && (
                <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', lineHeight: 1.6, background: '#f8fafc', borderRadius: 10, padding: '12px 14px' }}>
                  ลงวันหยุดประจำสัปดาห์ให้ <b>{manualTarget.first_name}</b> ในวันที่ <b>{date}</b> — อนุมัติทันที ไม่หักโควต้าวันลา
                  <br /><span style={{ fontSize: '0.72rem' }}>(ถ้าพนักงานมีวันหยุดในสัปดาห์นี้อยู่แล้ว จะลงซ้ำไม่ได้)</span>
                </p>
              )}

              {manualMode !== 'off' && (
              <div>
                <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'block', marginBottom: 4 }}><span style={{ color: '#ef4444' }}>*</span> หมายเหตุ</label>
                <textarea value={manualForm.note}
                  onChange={e => { setManualForm(f => ({ ...f, note: e.target.value })); if (manualNoteError && e.target.value.trim()) setManualNoteError(false) }}
                  placeholder={manualMode === 'leave' ? 'เหตุผลการลา' : 'เหตุผลที่ลงเวลาแทน เช่น ลืมเช็คอิน / เครื่องสแกนเสีย'} rows={2}
                  style={{ ...inp, resize: 'vertical', fontFamily: 'inherit', borderColor: manualNoteError ? '#ef4444' : undefined }} />
                {manualNoteError && <p style={{ margin: '4px 0 0', fontSize: '0.72rem', color: '#ef4444' }}>ต้องกรอกหมายเหตุก่อนบันทึก</p>}
              </div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 14, paddingTop: 12, borderTop: '1px solid #f1f5f9' }}>
              <button onClick={() => setManualTarget(null)} style={{ padding: '10px 24px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', cursor: 'pointer', fontFamily: 'inherit' }}>ยกเลิก</button>
              <button onClick={handleManual} disabled={saving} style={{ padding: '10px 32px', borderRadius: 8, border: 'none', background: '#244B83', color: '#fff', fontWeight: 700, cursor: 'pointer', opacity: saving ? 0.7 : 1, fontFamily: 'inherit' }}>
                {saving ? 'กำลังบันทึก...' : manualMode === 'leave' ? 'ลงวันลา' : manualMode === 'off' ? 'ลงวันหยุด' : 'ลงเวลา'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset Confirm */}
      {resetTarget && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200 }}
          onClick={() => setResetTarget(null)}>
          <div style={{ background: '#fff', borderRadius: 14, padding: '24px', width: 360, boxShadow: '0 20px 50px rgba(0,0,0,0.15)' }}
            onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12, color: '#ef4444' }}><Trash2 size={32}/></div>
            <h3 style={{ margin: '0 0 8px', fontWeight: 700, textAlign: 'center' }}>รีเซ็ตบันทึกเช็คชื่อ?</h3>
            <p style={{ margin: '0 0 8px', fontSize: '0.85rem', color: 'var(--text-muted)', textAlign: 'center' }}>
              {resetTarget.employee.first_name} {resetTarget.employee.last_name}
            </p>
            <p style={{ margin: '0 0 20px', fontSize: '0.82rem', color: 'var(--text-muted)', textAlign: 'center' }}>
              กะ: {resetTarget.record?.shift.name} · เวลาเข้า: {fmtTime(resetTarget.record?.check_in_at ?? null)}
            </p>
            <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '10px 14px', fontSize: '0.82rem', color: '#dc2626', marginBottom: 20, display: 'flex', alignItems: 'flex-start', gap: 8 }}>
              <AlertTriangle size={14} style={{ marginTop: 1, flexShrink: 0 }}/>บันทึกนี้จะถูกลบออก พนักงานสามารถเช็คอินใหม่ได้อีกครั้ง
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button onClick={() => setResetTarget(null)} style={{ flex: 1, padding: '10px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', cursor: 'pointer', fontSize: '0.875rem' }}>ยกเลิก</button>
              <button onClick={handleReset} disabled={saving}
                style={{ flex: 1, padding: '10px', borderRadius: 8, border: 'none', background: '#ef4444', color: '#fff', fontWeight: 700, cursor: 'pointer', fontSize: '0.875rem', opacity: saving ? 0.7 : 1 }}>
                {saving ? 'กำลังลบ...' : 'รีเซ็ต'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
