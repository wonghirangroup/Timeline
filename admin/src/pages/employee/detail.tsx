// admin/src/pages/employee/detail.tsx
import StatDetailModal, { type StatRow } from '../../components/ui/StatDetailModal'
import { useState, useMemo } from 'react'
import type { ReactNode } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { api as axios } from '../../lib/axios'
import {
  Thermometer, ClipboardList, Sun, RefreshCw, ChevronLeft,
  BarChart2, CalendarDays, Umbrella, Info,
  CheckCircle2, Clock, XCircle, Scale, Folder, Phone,
  Building2, Smartphone, AlertTriangle, Users, Wallet, FileText, Pencil,
} from 'lucide-react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import Pagination from '../../components/ui/Pagination'
import ConfirmDialog from '../../components/ui/ConfirmDialog'
import { useToast } from '../../components/ui/Toast'
import { deptName } from '../../lib/format'
import { probationInfo } from '../../lib/probation'
import { useAuthStore } from '../../stores/authStore'
import HrLifecyclePanel from '../../components/shared/HrLifecyclePanel'
import EmployeeDocsTab from '../hr-documents/EmployeeDocsTab'
import AvatarUpload from '../../components/ui/AvatarUpload'
import MapLink from '../../components/shared/MapLink'
import InfoTooltip from '../../components/ui/InfoTooltip'
import { useIsMobile } from '../../hooks/useIsMobile'
import TabBar from '../../components/ui/TabBar'
import MonthNav from '../../components/ui/MonthNav'

// ── Helpers ───────────────────────────────────────────────────────────────────
const MONTH_TH = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน',
                  'กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม']

function thDate(d: string | null | undefined) {
  if (!d) return '—'
  const s = d.slice(0, 10)
  const [y, m, day] = s.split('-').map(Number)
  return `${day} ${MONTH_TH[m - 1]} ${y + 543}`
}
function yearsFrom(d: string | null | undefined) {
  if (!d) return 0
  return Math.floor((Date.now() - new Date(d).getTime()) / (1000 * 60 * 60 * 24 * 365))
}
function tenureFrom(d: string | null | undefined) {
  if (!d) return '—'
  const start = new Date(d)
  const now   = new Date()
  let years  = now.getFullYear() - start.getFullYear()
  let months = now.getMonth()    - start.getMonth()
  let days   = now.getDate()     - start.getDate()
  if (days < 0)   { months--; days += new Date(now.getFullYear(), now.getMonth(), 0).getDate() }
  if (months < 0) { years--;  months += 12 }
  const parts: string[] = []
  if (years  > 0) parts.push(`${years} ปี`)
  if (months > 0) parts.push(`${months} เดือน`)
  if (days   > 0) parts.push(`${days} วัน`)
  return parts.join(' ') || 'น้อยกว่า 1 วัน'
}
function fmtTime(dt: string | null | undefined) {
  if (!dt) return null
  const d = new Date(dt)
  if (isNaN(d.getTime())) return null
  return d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' })
}
function daysInMonth(y: number, m: number) { return new Date(y, m, 0).getDate() }

// week_start + day_of_week → วันที่จริง (เหมือน resolveDate ใน employee/leave/index.tsx)
function resolveWeeklyOffDate(weekStart: string, dayOfWeek: number): string {
  const d = new Date(weekStart.slice(0, 10) + 'T00:00:00Z')
  if (d.getUTCDay() === dayOfWeek) return weekStart.slice(0, 10)
  const offset = dayOfWeek === 0 ? 6 : dayOfWeek - 1
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}

const LEAVE_TYPE_LABEL: Record<string, string> = {
  SICK: 'ลาป่วย', PERSONAL: 'ลากิจ', VACATION: 'พักร้อน', MATERNITY: 'ลาคลอด', COMPENSATE: 'ชดเชย',
}

// ผูก LeaveRequest (APPROVED) ตัวจริงเข้าเป็น dateKey → label — ไม่ต้องพึ่ง note-text
// เดา (note-text เป็นแค่ fallback ของข้อมูล migrate เก่าจาก Firebase เท่านั้น คำขอลาใหม่
// ที่สร้างผ่านแอปไม่เคยเขียนกลับเข้า AttendanceRecord.note เลย ต้อง cross-reference ตรงๆ)
function buildLeaveByDate(leaveRecords: any[]): Map<string, string> {
  const m = new Map<string, string>()
  for (const l of leaveRecords) {
    if (l.status !== 'APPROVED') continue
    const bracket = String(l.reason ?? '').match(/^\[(.+?)\]/)?.[1]
    const label = bracket ?? LEAVE_TYPE_LABEL[l.leave_type] ?? l.leave_type
    // คิดวันแบบ UTC ล้วน — เดิมสร้างเที่ยงคืนเวลาไทยแล้วแปลง toISOString ทำให้วันลาแสดงก่อนจริง 1 วัน
    const startKey = (l.start_date ?? '').slice(0, 10)
    const endKey   = (l.end_date   ?? '').slice(0, 10)
    const end = new Date(endKey + 'T00:00:00Z')
    for (let d = new Date(startKey + 'T00:00:00Z'); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const key = d.toISOString().slice(0, 10)
      // ข้ามเฉพาะเสาร์-อาทิตย์ที่คั่นกลางใบลาหลายวัน (เช่น ลาศุกร์-จันทร์) ใบลาที่เริ่ม/จบ/ลงวันเสาร์อาทิตย์เองต้องแสดง (เกณฑ์เดียวกับหน้ารายงาน)
      const weekend = d.getUTCDay() === 0 || d.getUTCDay() === 6
      if (weekend && key !== startKey && key !== endKey) continue
      m.set(key, label)
    }
  }
  return m
}

function buildDayoffDates(dayoffRecords: any[]): Set<string> {
  const s = new Set<string>()
  for (const w of dayoffRecords) {
    if (w.status !== 'APPROVED') continue
    s.add(resolveWeeklyOffDate(w.week_start, w.day_of_week))
  }
  return s
}

// mirror holidayAppliesTo ฝั่ง server (holiday.service.ts)
function holidayApplies(h: any, emp: { id?: string; branch_id?: string; department?: string | null } | null): boolean {
  if (!emp) return true
  if ((h.employee_excludes ?? []).includes(emp.id)) return false
  if ((h.employee_includes ?? []).includes(emp.id)) return true
  const branches = h.target_branches ?? []
  const depts    = h.target_departments ?? []
  const branchOk = branches.length === 0 || branches.includes(emp.branch_id)
  const empDept  = (emp.department ?? '').slice(0, 2).trim()
  const deptOk   = depts.length === 0 || depts.some((d: string) => String(d).slice(0, 2).trim() === empDept)
  return branchOk && deptOk
}
function buildHolidayByDate(holidayRecords: any[], emp: { id?: string; branch_id?: string; department?: string | null } | null): Map<string, string> {
  const m = new Map<string, string>()
  for (const h of holidayRecords) {
    if (!holidayApplies(h, emp)) continue
    const k = String(h.date ?? '').slice(0, 10)
    if (k) m.set(k, h.name)
  }
  return m
}

function buildOffsiteDates(offsiteRecords: any[]): Set<string> {
  const s = new Set<string>()
  for (const o of offsiteRecords) {
    const k = (o.check_in_at ?? '').slice(0, 10)
    if (k) s.add(k)
  }
  return s
}

// ประเภทเดิมที่ migrate มาจาก Firebase เขียนเป็น plain text ไว้ใน note โดยตรง (ไม่มี
// LeaveRequest/WeeklyOffRequest จริงผูกอยู่เลย) — ใช้เป็น fallback ชั้นสุดท้ายเท่านั้น
const NOTE_STATUS_FALLBACK: [string, { label: string; color: string; bg: string }][] = [
  ['วันหยุด', { label: 'วันหยุด', color: '#0891b2', bg: '#e0f2fe' }],
  ['พักร้อน', { label: 'พักร้อน', color: '#ca8a04', bg: '#fef9c3' }],
  ['ลากิจ',   { label: 'ลากิจ',   color: '#0891b2', bg: '#e0f2fe' }],
  ['ขาดงาน', { label: 'ขาดงาน', color: '#dc2626', bg: '#fee2e2' }],
]

const todayLocalStr = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// สถานะของ 1 วัน — คิดตามลำดับ: ขาดจริง (is_absent) > เช็คอินจริง (สาย/ปกติ) >
// ลา/วันหยุดจริง (จาก LeaveRequest/WeeklyOffRequest ที่ APPROVED) > นอกสถานที่ (มี
// OffsiteCheckin วันนั้นแต่ไม่มีเช็คอินสาขา) > note-text เก่าจาก Firebase (fallback) >
// เสาร์-อาทิตย์ > (วันธรรมดาที่ผ่านมาแล้ว ไม่มีอะไรเลย) ขาดงาน > ไม่มีข้อมูล
// resolve นโยบายจาก cascade 6 ชั้น (สถานะพนักงาน/บุคคล → ตำแหน่ง → แผนก → ฝ่าย → สาขา → กลุ่ม)
function orgChain(emp: any) {
  return [emp?.position, emp?.position?.department, emp?.position?.department?.division, emp?.branch, emp?.branch?.group]
}
function weekendRuleOf(emp: any, dow: number): 'WORK' | 'OFF' | 'OFFSITE' {
  if (dow !== 0 && dow !== 6) return 'WORK'
  const k = dow === 6 ? 'saturday_rule' : 'sunday_rule'
  for (const n of [emp?.employee_status_type, ...orgChain(emp)]) { const v = n?.[k]; if (v != null) return v }
  return 'OFF'
}
// เสาร์/อาทิตย์ที่ไม่ใช่วันหยุดอัตโนมัติ: สถานะ "โควต้า = เสาร์-อาทิตย์ของเดือน" ที่เดือนนั้นมีวันหยุดจองอนุมัติแล้ว (วันหยุดคือเฉพาะวันที่อนุมัติ)
function weekendRuleFor(emp: any, dow: number, dateStr: string, dayoffDates: Set<string>): 'WORK' | 'OFF' | 'OFFSITE' {
  const r = weekendRuleOf(emp, dow)
  if (r === 'WORK' || emp?.employee_status_type?.off_quota_mode !== 'WEEKENDS_IN_MONTH') return r
  const ym = dateStr.slice(0, 7)
  for (const d of dayoffDates) if (d.startsWith(ym)) return 'WORK'
  return r
}
function resolveEmpPolicy(emp: any) {
  const flag = (key: 'booking' | 'leave') => {
    const ov = key === 'booking' ? emp?.booking_enabled_override : emp?.leave_enabled_override
    if (ov != null) return ov
    const f = key === 'booking' ? 'booking_enabled' : 'leave_enabled'
    for (const n of orgChain(emp)) { const v = n?.[f]; if (v != null) return v }
    return true
  }
  const quota = () => {
    for (const v of [emp?.employee_status_type?.monthly_off_quota, ...orgChain(emp).map((n: any) => n?.booking_quota)]) if (v != null) return v
    return 5
  }
  return {
    booking: flag('booking'), leave: flag('leave'),
    sat: weekendRuleOf(emp, 6), sun: weekendRuleOf(emp, 0), quota: quota(),
  }
}

function resolveDayStatus(params: {
  recs?: any[]; dow: number; leaveLabel?: string; holidayName?: string; isDayOff?: boolean; isOffsite?: boolean; isPast?: boolean; weekendRule?: 'WORK' | 'OFF' | 'OFFSITE'
}): { label: string; color: string; bg: string } {
  const r = params.recs?.[0]
  const note = r?.note ?? ''
  const isAbsent = !!r?.is_absent
  const hasRealCheckin = !!params.recs?.some(x => x.check_in_at)

  if (isAbsent) return { label: 'ขาด', color: '#dc2626', bg: '#fee2e2' }
  if (hasRealCheckin) {
    const isLate2 = note.includes('ระดับ 2')
    const isLate1 = r?.is_late && !isLate2
    if (isLate2) return { label: 'สาย ระดับ 2', color: '#131C45', bg: '#fde8d8' }
    if (isLate1) return { label: 'สาย ระดับ 1', color: '#d97706', bg: '#fef3c7' }
    return { label: 'มาปกติ', color: '#059669', bg: '#dcfce7' }
  }
  if (params.leaveLabel) return { label: params.leaveLabel, color: '#0891b2', bg: '#e0f2fe' }
  if (params.holidayName) return { label: params.holidayName, color: '#4338ca', bg: '#e0e7ff' }
  if (params.isDayOff)   return { label: 'วันหยุด', color: '#0891b2', bg: '#e0f2fe' }
  if (params.isOffsite)  return { label: 'นอกสถานที่', color: '#9333ea', bg: '#faf5ff' }
  for (const [key, status] of NOTE_STATUS_FALLBACK) if (note.includes(key)) return status
  if (params.dow === 0 || params.dow === 6) {
    const wr = params.weekendRule ?? 'OFF'
    if (wr !== 'WORK') return { label: 'เสาร์/อาทิตย์', color: '#94a3b8', bg: '#fafafa' }
    // เสาร์/อาทิตย์ที่ต้องทำงาน (rule = WORK) → ตกไปเกณฑ์ขาดงานเหมือนวันธรรมดา
  }
  // วันธรรมดา (หรือเสาร์-อาทิตย์ที่ต้องทำงาน) ที่ผ่านมาแล้ว ไม่มี record / ลา / หยุด = ไม่ได้มาทำงาน
  if (params.isPast) return { label: 'ขาดงาน', color: '#dc2626', bg: '#fee2e2' }
  return { label: '—', color: '#94a3b8', bg: '#fff' }
}

const AVATAR_PALETTES = [
  ['#fde68a','#78350f'], ['#bfdbfe','#1e3a8a'], ['#bbf7d0','#14532d'],
  ['#fecaca','#7f1d1d'], ['#ddd6fe','#4c1d95'], ['#B2C0D4','#7c2d12'],
]
function avatarPalette(id: string) {
  const i = id.charCodeAt(id.length - 1) % AVATAR_PALETTES.length
  return AVATAR_PALETTES[i]
}

type Tab = 'overview' | 'attendance' | 'leave' | 'hr' | 'docs' | 'info'

// ── Overview Tab ──────────────────────────────────────────────────────────────
function OverviewTab({ employeeId, emp }: { employeeId: string; emp?: any }) {
  const now = new Date()
  const year = now.getFullYear()
  const month = now.getMonth() + 1
  const start = `${year}-${String(month).padStart(2,'0')}-01`
  const end   = `${year}-${String(month).padStart(2,'0')}-${String(daysInMonth(year, month)).padStart(2,'0')}`

  const { data: attData } = useQuery({
    queryKey: ['attendance', employeeId, start, end],
    queryFn: () => axios.get('/api/v1/admin/attendance', { params: { employeeId, startDate: start, endDate: end } }).then((r: any) => r.data.data ?? []),
  })
  const { data: balData } = useQuery({
    queryKey: ['leave-balances', employeeId, year],
    queryFn: () => axios.get('/api/v1/admin/leave-balances', { params: { employeeId, year } }).then((r: any) => r.data.data ?? []),
  })
  const { data: leaveData } = useQuery({
    queryKey: ['leave-requests', employeeId],
    queryFn: () => axios.get('/api/v1/admin/leave-requests', { params: { employeeId } }).then((r: any) => r.data.data ?? []),
  })
  const { data: dayoffData } = useQuery({
    queryKey: ['weekly-off', employeeId],
    queryFn: () => axios.get('/api/v1/admin/weekly-off', { params: { employeeId } }).then((r: any) => r.data.data ?? []),
  })
  const { data: offsiteData } = useQuery({
    queryKey: ['offsite-checkins', employeeId],
    queryFn: () => axios.get('/api/v1/admin/offsite-checkins', { params: { employeeId } }).then((r: any) => r.data.data ?? []),
  })
  const { data: holidayData } = useQuery({
    queryKey: ['holidays', year],
    queryFn: () => axios.get('/api/v1/super-admin/holidays', { params: { year } }).then((r: any) => r.data.data ?? []),
  })

  const records = attData ?? []
  const balances = balData ?? []
  const leaves   = leaveData ?? []
  const leaveByDate  = useMemo(() => buildLeaveByDate(leaveData ?? []), [leaveData])
  const dayoffDates  = useMemo(() => buildDayoffDates(dayoffData ?? []), [dayoffData])
  const offsiteDates = useMemo(() => buildOffsiteDates(offsiteData ?? []), [offsiteData])
  const holidayByDate = useMemo(() => buildHolidayByDate(holidayData ?? [], emp), [holidayData, emp])

  const [statPopup, setStatPopup] = useState<null | 'วันทำงาน' | 'มาสาย' | 'ขาดงาน' | 'วันลา'>(null)
  const stats = useMemo(() => {
    const present = records.filter((r: any) => r.check_in_at)
    const late    = records.filter((r: any) => r.is_late)
    const absent  = records.filter((r: any) => r.is_absent)
    const fine    = records.reduce((s: number, r: any) => s + Number(r.fine ?? 0) + Number(r.carried_fine ?? 0), 0)
    return {
      work:   present.length,
      late:   late.length,
      absent: absent.length,
      fine,
      leave:  leaves.filter((l: any) => l.status === 'APPROVED').length,
    }
  }, [records, leaves])

  function bal(type: string, field: 'used_days' | 'total_days') {
    const b = balances.find((b: any) => b.leave_type === type)
    return b ? (b[field] ?? 0) : 0
  }

  const leaveTypes = [
    { key: 'SICK',     label: 'ลาป่วย',  icon: <Thermometer size={16}/>,   color: '#dc2626', bg: '#fee2e2' },
    { key: 'PERSONAL', label: 'ลากิจ',   icon: <ClipboardList size={16}/>, color: '#d97706', bg: '#fef3c7' },
    { key: 'VACATION', label: 'พักร้อน', icon: <Sun size={16}/>,           color: '#059669', bg: '#d1fae5' },
    { key: 'MATERNITY',label: 'ลาคลอด',  icon: <RefreshCw size={16}/>,     color: '#2563eb', bg: '#dbeafe' },
  ]

  const fmtDay = (d: string) => new Date(d.slice(0, 10) + 'T00:00:00').toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' })
  const timeOf = (t?: string | null) => t ? new Date(t).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '-'
  const statRows: StatRow[] = !statPopup ? [] : statPopup === 'วันลา'
    ? leaves.filter((l: any) => l.status === 'APPROVED').map((l: any) => ({
        key: l.id, primary: leaveTypes.find(t => t.key === l.leave_type)?.label ?? l.leave_type,
        secondary: l.reason || undefined,
        right: l.start_date.slice(0, 10) === l.end_date.slice(0, 10) ? fmtDay(l.start_date) : `${fmtDay(l.start_date)} – ${fmtDay(l.end_date)}` }))
    : [...records].filter((r: any) => statPopup === 'วันทำงาน' ? r.check_in_at : statPopup === 'มาสาย' ? r.is_late : r.is_absent)
        .sort((a: any, b: any) => (a.date ?? '').slice(0, 10).localeCompare((b.date ?? '').slice(0, 10)))
        .map((r: any) => ({ key: r.id ?? r.date, primary: fmtDay(r.date),
          secondary: r.check_in_at ? `เข้า ${timeOf(r.check_in_at)} · ออก ${timeOf(r.check_out_at)}` : undefined,
          right: Number(r.fine ?? 0) + Number(r.carried_fine ?? 0) > 0 ? `ปรับ ${Number(r.fine ?? 0) + Number(r.carried_fine ?? 0)} ฿` : undefined }))

  const recent = [...records].sort((a: any, b: any) => (b.date ?? '').slice(0,10).localeCompare((a.date ?? '').slice(0,10))).slice(0, 7)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        {statPopup && <StatDetailModal title={`${statPopup} · ${MONTH_TH[month-1]} ${year}`} color="#244B83" rows={statRows} onClose={() => setStatPopup(null)} />}
        <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#64748b', marginBottom: 10 }}>สถิติเดือน{MONTH_TH[month-1]} {year}</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(84px,1fr))', gap: 10 }}>
          {([
            { label: 'วันทำงาน', value: stats.work,   icon: <CheckCircle2 size={18}/>, color: '#059669', bg: '#d1fae5' },
            { label: 'มาสาย',   value: stats.late,   icon: <Clock size={18}/>,        color: '#d97706', bg: '#fef3c7' },
            { label: 'ขาดงาน',  value: stats.absent, icon: <XCircle size={18}/>,      color: '#dc2626', bg: '#fee2e2' },
            { label: 'วันลา',   value: stats.leave,  icon: <CalendarDays size={18}/>, color: '#2563eb', bg: '#dbeafe' },
          ] as { label: string; value: number; icon: ReactNode; color: string; bg: string }[]).map(s => (
            <div key={s.label} role="button" tabIndex={0} title={`กดเพื่อดูรายการ "${s.label}"`}
              onClick={() => setStatPopup(s.label as any)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStatPopup(s.label as any) } }}
              style={{ background: s.bg, borderRadius: 12, padding: '14px 12px', textAlign: 'center', border: `1px solid ${s.color}20`, cursor: 'pointer' }}>
              <div style={{ marginBottom: 4, color: s.color, display: 'flex', justifyContent: 'center' }}>{s.icon}</div>
              <div style={{ fontSize: '1.4rem', fontWeight: 800, color: s.color, lineHeight: 1 }}>{s.value}</div>
              <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: 4 }}>{s.label}</div>
            </div>
          ))}
        </div>
        {stats.fine > 0 && (
          <div style={{ marginTop: 10, padding: '8px 14px', borderRadius: 10, background: '#fdf2f8', border: '1px solid #fbcfe8', fontSize: '0.8rem', color: '#be185d', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Wallet size={14} /> ค่าปรับสาย/ขาดรวมเดือนนี้: {stats.fine} ฿
          </div>
        )}
      </div>

      {emp && (() => {
        const p = resolveEmpPolicy(emp)
        const RULE_TH: Record<string, string> = { WORK: 'ทำงาน', OFF: 'หยุด', OFFSITE: 'นอกสถานที่' }
        const chip = (label: string, value: string, ok: boolean) => (
          <div key={label} style={{ background: ok ? '#f0fdf4' : '#fef2f2', border: `1px solid ${ok ? '#bbf7d0' : '#fecaca'}`, borderRadius: 12, padding: '12px 14px' }}>
            <div style={{ fontSize: '0.72rem', color: '#64748b', marginBottom: 3 }}>{label}</div>
            <div style={{ fontSize: '0.95rem', fontWeight: 800, color: ok ? '#15803d' : '#b91c1c' }}>{value}</div>
          </div>
        )
        return (
          <div>
            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#64748b', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
              นโยบายวันหยุด / การลา <span style={{ fontWeight: 400, color: '#94a3b8' }}>(resolved จากกลุ่ม/ฝ่าย/แผนก/ตำแหน่ง/สถานะพนักงาน)</span>
              <InfoTooltip content="กรอบเขียว = ค่าที่ใช้งานอยู่เป็นปกติ (สิทธิ์เปิด/วันหยุด), กรอบแดง = ค่าตรงข้ามเกณฑ์ปกติ (สิทธิ์ปิด/ต้องมาทำงาน) — แก้ค่าตั้งต้นได้ที่ผังองค์กรหรือสถานะพนักงาน ไม่ใช่แก้ตรงนี้" width={290} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 10 }}>
              {chip('สิทธิ์จองวันหยุด', p.booking ? 'เปิด' : 'ปิด', p.booking)}
              {chip('สิทธิ์การลา', p.leave ? 'เปิด' : 'ปิด', p.leave)}
              {chip('วันเสาร์', RULE_TH[p.sat] ?? p.sat, p.sat !== 'WORK')}
              {chip('วันอาทิตย์', RULE_TH[p.sun] ?? p.sun, p.sun !== 'WORK')}
              {chip('จองวันหยุด/เดือน', `${p.quota} วัน`, true)}
            </div>
          </div>
        )
      })()}

      <div>
        <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#64748b', marginBottom: 10 }}>โควต้าวันลาคงเหลือ</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(84px,1fr))', gap: 10 }}>
          {leaveTypes.map(lt => {
            const used  = bal(lt.key, 'used_days')
            const quota = bal(lt.key, 'total_days')
            const rem   = quota - used   // ติดลบได้ — แอดมินลงวันลาให้เกินโควต้าแล้วต้องเห็นเป็น -1 ไม่ใช่ 0
            const over  = rem < 0
            const pct   = quota === 0 ? (used > 0 ? 100 : 0) : Math.min(100, Math.round((used / quota) * 100))
            const barColor = pct >= 100 ? '#dc2626' : pct >= 80 ? '#f59e0b' : '#10b981'
            return (
              <div key={lt.key} style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                  <span style={{ color: lt.color }}>{lt.icon}</span>
                  <span style={{ fontSize: '0.78rem', fontWeight: 700, color: lt.color }}>{lt.label}</span>
                </div>
                <div style={{ fontSize: '1.5rem', fontWeight: 800, color: over ? '#dc2626' : quota === 0 ? '#94a3b8' : lt.color, lineHeight: 1 }}>
                  {quota === 0 && !over ? '—' : rem}
                  {(quota > 0 || over) && <span style={{ fontSize: '0.75rem', fontWeight: 400, color: '#94a3b8', marginLeft: 2 }}>/{quota} วัน</span>}
                </div>
                {(quota > 0 || over) && (
                  <>
                    <div style={{ height: 5, borderRadius: 99, background: '#E6ECF4', overflow: 'hidden', margin: '8px 0 4px' }}>
                      <div style={{ height: '100%', width: `${pct}%`, background: barColor, borderRadius: 99 }} />
                    </div>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>ใช้ไป {used} วัน ({pct}%)</div>
                  </>
                )}
              </div>
            )
          })}
        </div>
      </div>

      <div>
        <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#64748b', marginBottom: 10 }}>บันทึกล่าสุด 7 วัน</div>
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, overflow: 'hidden' }}>
          {recent.length === 0 && (
            <div style={{ padding: '32px 0', textAlign: 'center', color: '#94a3b8', fontSize: '0.875rem' }}>ยังไม่มีบันทึก</div>
          )}
          {recent.map((r: any, idx: number) => {
            const dateStr0 = (r.date ?? '').slice(0, 10)
            const dow0 = new Date(dateStr0 + 'T00:00:00').getDay()
            const { label, color, bg } = resolveDayStatus({
              recs: [r], dow: dow0, leaveLabel: leaveByDate.get(dateStr0), holidayName: holidayByDate.get(dateStr0), weekendRule: weekendRuleFor(emp, dow0, dateStr0, dayoffDates), isDayOff: dayoffDates.has(dateStr0), isOffsite: offsiteDates.has(dateStr0), isPast: dateStr0 < todayLocalStr(),
            })
            const dateStr = (r.date ?? '').slice(0, 10)
            const d = new Date(dateStr + 'T00:00:00')
            const dayNames = ['อา','จ','อ','พ','พฤ','ศ','ส']
            return (
              <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '11px 16px', borderBottom: idx < recent.length - 1 ? '1px solid #f8fafc' : 'none' }}>
                <div style={{ width: 130, flexShrink: 0 }}>
                  <div style={{ fontSize: '0.7rem', fontWeight: 700, color: '#64748b' }}>{dayNames[d.getDay()]}</div>
                  <div style={{ fontSize: '0.85rem', fontWeight: 800, color: '#0f172a' }}>{thDate(dateStr)}</div>
                </div>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, padding: '3px 9px', borderRadius: 99, background: bg, color, flexShrink: 0 }}>{label}</span>
                <div style={{ flex: 1, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                  {r.check_in_at  && <span style={{ fontSize: '0.8rem', color: '#374151' }}>เข้า <strong>{fmtTime(r.check_in_at)}</strong></span>}
                  {r.check_out_at && <span style={{ fontSize: '0.8rem', color: '#374151' }}>ออก <strong>{fmtTime(r.check_out_at)}</strong></span>}
                  {r.late_minutes > 0 && <span style={{ fontSize: '0.75rem', color: '#d97706' }}>สาย {r.late_minutes} นาที</span>}
                  {r.note && <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>{r.note}</span>}
                  <MapLink lat={r.gps_lat} lng={r.gps_lng} />
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

// ── Attendance Tab ────────────────────────────────────────────────────────────
function AttendanceTab({ employeeId, emp }: { employeeId: string; emp?: any }) {
  const [month, setMonth] = useState(() => new Date().getMonth() + 1)
  const [year,  setYear]  = useState(() => new Date().getFullYear())
  const [showMonthPicker, setShowMonthPicker] = useState(false)

  const start = `${year}-${String(month).padStart(2,'0')}-01`
  const end   = `${year}-${String(month).padStart(2,'0')}-${String(daysInMonth(year, month)).padStart(2,'0')}`

  const { data, isLoading } = useQuery({
    queryKey: ['attendance', employeeId, start, end],
    queryFn: () => axios.get('/api/v1/admin/attendance', { params: { employeeId, startDate: start, endDate: end } }).then((r: any) => r.data.data ?? []),
  })
  const records: any[] = data ?? []

  // ลา / วันหยุด / นอกสถานที่ ตัวจริง — cross-reference เข้าไปแทนการเดาจาก note-text
  // อย่างเดียว (note-text ใช้ได้แค่กับข้อมูลเก่าที่ migrate มาจาก Firebase)
  const { data: leaveData } = useQuery({
    queryKey: ['leave-requests', employeeId],
    queryFn: () => axios.get('/api/v1/admin/leave-requests', { params: { employeeId } }).then((r: any) => r.data.data ?? []),
  })
  const { data: dayoffData } = useQuery({
    queryKey: ['weekly-off', employeeId],
    queryFn: () => axios.get('/api/v1/admin/weekly-off', { params: { employeeId } }).then((r: any) => r.data.data ?? []),
  })
  const { data: offsiteData } = useQuery({
    queryKey: ['offsite-checkins', employeeId],
    queryFn: () => axios.get('/api/v1/admin/offsite-checkins', { params: { employeeId } }).then((r: any) => r.data.data ?? []),
  })
  const { data: holidayData } = useQuery({
    queryKey: ['holidays', year],
    queryFn: () => axios.get('/api/v1/super-admin/holidays', { params: { year } }).then((r: any) => r.data.data ?? []),
  })
  const leaveByDate   = useMemo(() => buildLeaveByDate(leaveData ?? []), [leaveData])
  const dayoffDates   = useMemo(() => buildDayoffDates(dayoffData ?? []), [dayoffData])
  const offsiteDates  = useMemo(() => buildOffsiteDates(offsiteData ?? []), [offsiteData])
  const holidayByDate = useMemo(() => buildHolidayByDate(holidayData ?? [], emp), [holidayData, emp])

  const byDate = useMemo(() => {
    const m = new Map<string, any[]>()
    for (const r of records) {
      const k = (r.date ?? '').slice(0, 10)
      if (!k) continue
      if (!m.has(k)) m.set(k, [])
      m.get(k)!.push(r)
    }
    return m
  }, [records])

  const summary = useMemo(() => {
    let work = 0, late = 0, absent = 0, leave = 0, fine = 0
    for (let day = 1; day <= daysInMonth(year, month); day++) {
      const dateKey = `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`
      const recs = byDate.get(dateKey)
      for (const r of recs ?? []) fine += Number(r.fine ?? 0) + Number(r.carried_fine ?? 0)
      const status = resolveDayStatus({
        recs, dow: new Date(dateKey).getDay(),
        leaveLabel: leaveByDate.get(dateKey), holidayName: holidayByDate.get(dateKey), weekendRule: weekendRuleFor(emp, new Date(dateKey).getDay(), dateKey, dayoffDates), isDayOff: dayoffDates.has(dateKey), isOffsite: offsiteDates.has(dateKey), isPast: dateKey < todayLocalStr(),
      })
      if (status.label === 'ขาด' || status.label === 'ขาดงาน') absent++
      else if (holidayByDate.get(dateKey) === status.label || ['วันหยุด','พักร้อน','ลากิจ','ลาป่วย','ลาคลอด','ชดเชย','นอกสถานที่'].includes(status.label)) leave++
      else if (status.label === 'มาปกติ') work++
      else if (status.label.startsWith('สาย')) { work++; late++ }
    }
    return { work, late, absent, leave, fine }
  }, [byDate, year, month, leaveByDate, dayoffDates, offsiteDates])

  function prevMonth() { if (month === 1) { setMonth(12); setYear(y => y-1) } else setMonth(m => m-1) }
  function nextMonth() { if (month === 12) { setMonth(1); setYear(y => y+1) } else setMonth(m => m+1) }

  const dayNames = ['อา','จ','อ','พ','พฤ','ศ','ส']

  return (
    <div>
      <div style={{ marginBottom: 16 }}>
        <MonthNav label={`${MONTH_TH[month-1]} ${year} (${year+543})`} onPrev={prevMonth} onNext={nextMonth} onLabelClick={() => setShowMonthPicker(s => !s)}>
        {showMonthPicker && (
          <>
            <div onClick={() => setShowMonthPicker(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
            <div style={{ position: 'absolute', top: 'calc(100% + 6px)', left: '50%', transform: 'translateX(-50%)', zIndex: 41, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', padding: 10, display: 'flex', gap: 6 }}>
              <select value={month} onChange={e => setMonth(Number(e.target.value))}
                style={{ padding: '6px 8px', borderRadius: 7, border: '1px solid #e2e8f0', fontSize: '0.82rem', fontFamily: 'inherit', background: '#fff', cursor: 'pointer' }}>
                {MONTH_TH.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
              </select>
              <select value={year} onChange={e => setYear(Number(e.target.value))}
                style={{ padding: '6px 8px', borderRadius: 7, border: '1px solid #e2e8f0', fontSize: '0.82rem', fontFamily: 'inherit', background: '#fff', cursor: 'pointer' }}>
                {Array.from({ length: 6 }, (_, i) => new Date().getFullYear() - 2 + i).map(y => (
                  <option key={y} value={y}>{y + 543}</option>
                ))}
              </select>
            </div>
          </>
        )}
        </MonthNav>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        {[
          { label: `ทำงาน ${summary.work} วัน`,   color: '#059669', bg: '#d1fae5' },
          { label: `สาย ${summary.late} ครั้ง`,   color: '#d97706', bg: '#fef3c7' },
          { label: `ขาด ${summary.absent} วัน`,   color: '#dc2626', bg: '#fee2e2' },
          { label: `หยุด/ลา ${summary.leave} วัน`, color: '#0891b2', bg: '#e0f2fe' },
          ...(summary.fine > 0 ? [{ label: `ค่าปรับรวม ${summary.fine} ฿`, color: '#be185d', bg: '#fdf2f8' }] : []),
        ].map(s => (
          <span key={s.label} style={{ fontSize: '0.78rem', fontWeight: 700, padding: '5px 12px', borderRadius: 99, background: s.bg, color: s.color }}>{s.label}</span>
        ))}
      </div>

      {isLoading ? (
        <div style={{ textAlign: 'center', padding: 40, color: '#94a3b8' }}>กำลังโหลด...</div>
      ) : (
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, overflowX: 'auto' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '90px 80px 90px 90px 120px 1fr', minWidth: 620, background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
            {['วันที่','วัน','เวลาเข้า','เวลาออก','สถานะ','หมายเหตุ'].map(h => (
              <div key={h} style={{ padding: '9px 12px', fontSize: '0.68rem', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: 4 }}>
                {h}
                {h === 'สถานะ' && <InfoTooltip content="สาย ระดับ 1/2 = ระดับความรุนแรงของการมาสาย มีผลต่อค่าปรับที่คิดต่างกัน — ขาดงาน คือวันทำงานที่ไม่มีการเช็คอินและไม่มีใบลา/วันหยุดรองรับ" width={280} />}
              </div>
            ))}
          </div>
          {Array.from({ length: daysInMonth(year, month) }, (_, i) => {
            const dayNum = i + 1
            const dateKey = `${year}-${String(month).padStart(2,'0')}-${String(dayNum).padStart(2,'0')}`
            const recs = byDate.get(dateKey)
            const r = recs?.[0]
            const dow = new Date(dateKey).getDay()
            const note = r?.note ?? ''
            const { label, color, bg } = resolveDayStatus({
              recs, dow, leaveLabel: leaveByDate.get(dateKey), holidayName: holidayByDate.get(dateKey), weekendRule: weekendRuleFor(emp, dow, dateKey, dayoffDates), isDayOff: dayoffDates.has(dateKey), isOffsite: offsiteDates.has(dateKey), isPast: dateKey < todayLocalStr(),
            })
            return (
              <div key={dateKey} style={{
                display: 'grid', gridTemplateColumns: '90px 80px 90px 90px 120px 1fr', minWidth: 620,
                borderBottom: dayNum < daysInMonth(year, month) ? '1px solid #f8fafc' : 'none',
                background: bg,
              }}>
                <div style={{ padding: '9px 12px', fontSize: '0.8rem', fontWeight: 700, color: '#0f172a', display: 'flex', alignItems: 'center' }}>{dateKey.slice(8)}</div>
                <div style={{ padding: '9px 12px', fontSize: '0.78rem', color: '#64748b', display: 'flex', alignItems: 'center' }}>{dayNames[dow]}</div>
                <div style={{ padding: '9px 12px', fontFamily: 'monospace', fontSize: '0.82rem', color: '#059669', display: 'flex', alignItems: 'center', fontWeight: 600 }}>
                  {fmtTime(r?.check_in_at) ?? '—'}
                </div>
                <div style={{ padding: '9px 12px', fontFamily: 'monospace', fontSize: '0.82rem', color: '#374151', display: 'flex', alignItems: 'center' }}>
                  {fmtTime(r?.check_out_at) ?? '—'}
                </div>
                <div style={{ padding: '9px 8px', display: 'flex', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '3px 8px', borderRadius: 10, background: `${color}20`, color, lineHeight: 1.25 }}>{label}</span>
                </div>
                <div style={{ padding: '9px 12px', fontSize: '0.75rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {note && note !== label ? note : ''}
                  <MapLink lat={r?.gps_lat} lng={r?.gps_lng} />
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ── Leave Tab ─────────────────────────────────────────────────────────────────
function LeaveTab({ employeeId }: { employeeId: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ['leave-requests', employeeId],
    queryFn: () => axios.get('/api/v1/admin/leave-requests', { params: { employeeId } }).then((r: any) => r.data.data ?? []),
  })
  const requests: any[] = data ?? []
  const [page, setPage] = useState(1)
  const PAGE_SIZE = 10
  const totalPages = Math.max(1, Math.ceil(requests.length / PAGE_SIZE))
  const paginated = requests.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  const STATUS_COLOR: Record<string, { color: string; bg: string }> = {
    PENDING:  { color: '#d97706', bg: '#fef3c7' },
    APPROVED: { color: '#059669', bg: '#d1fae5' },
    REJECTED: { color: '#dc2626', bg: '#fee2e2' },
  }
  const STATUS_LABEL: Record<string, string> = {
    PENDING: 'รอ', APPROVED: 'อนุมัติ', REJECTED: 'ปฏิเสธ',
  }
  const TYPE_COLOR: Record<string, { color: string; label: string }> = {
    SICK:      { color: '#dc2626', label: 'ลาป่วย' },
    PERSONAL:  { color: '#d97706', label: 'ลากิจ' },
    VACATION:  { color: '#059669', label: 'พักร้อน' },
    MATERNITY: { color: '#2563eb', label: 'ลาคลอด' },
  }

  if (isLoading) return <div style={{ textAlign: 'center', padding: 40, color: '#94a3b8' }}>กำลังโหลด...</div>

  if (requests.length === 0) {
    return (
      <div style={{ textAlign: 'center', padding: '60px 0', color: '#94a3b8' }}>
        <div style={{ marginBottom: 8, display: 'flex', justifyContent: 'center', opacity: 0.4 }}><CalendarDays size={40}/></div>
        <div style={{ fontSize: '0.9rem' }}>ยังไม่มีประวัติการลา</div>
      </div>
    )
  }

  return (
    <div>
    <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, overflowX: 'auto' }}>
      <div style={{ display: 'grid', gridTemplateColumns: '130px 130px 80px 1fr 90px', minWidth: 620, background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
        {['ประเภท','ช่วงวันที่','จำนวน','เหตุผล','สถานะ'].map(h => (
          <div key={h} style={{ padding: '9px 12px', fontSize: '0.68rem', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase' }}>{h}</div>
        ))}
      </div>
      {paginated.map((r: any, idx: number) => {
        // ถ้า reason มี prefix [ประเภทเดิม] จาก Firebase → แสดงชื่อเดิมแทน
        const originalType = r.reason?.match(/^\[(.+?)\]/)?.[1]
        const baseLabel = TYPE_COLOR[r.leave_type]?.label ?? r.leave_type
        const tc = {
          color: TYPE_COLOR[r.leave_type]?.color ?? '#64748b',
          label: originalType ?? baseLabel,
        }
        const sc = STATUS_COLOR[r.status] ?? { color: '#64748b', bg: '#E6ECF4' }
        return (
          <div key={r.id} style={{ display: 'grid', gridTemplateColumns: '130px 130px 80px 1fr 90px', minWidth: 620, borderBottom: idx < paginated.length - 1 ? '1px solid #f8fafc' : 'none' }}>
            <div style={{ padding: '11px 12px', display: 'flex', alignItems: 'center' }}>
              <span style={{ fontSize: '0.8rem', fontWeight: 700, padding: '3px 9px', borderRadius: 99, background: `${tc.color}20`, color: tc.color }}>{tc.label}</span>
            </div>
            <div style={{ padding: '11px 12px', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 600, color: '#0f172a' }}>{thDate(r.start_date)}</div>
              {r.end_date && r.end_date.slice(0,10) !== r.start_date?.slice(0,10) && (
                <div style={{ fontSize: '0.72rem', color: '#94a3b8' }}>ถึง {thDate(r.end_date)}</div>
              )}
            </div>
            <div style={{ padding: '11px 12px', display: 'flex', alignItems: 'center' }}>
              <span style={{ fontSize: '0.9rem', fontWeight: 800, color: '#0f172a' }}>{r.days ?? 1}</span>
              <span style={{ fontSize: '0.72rem', color: '#94a3b8', marginLeft: 3 }}>วัน</span>
            </div>
            <div style={{ padding: '11px 12px', display: 'flex', alignItems: 'center' }}>
              <span style={{ fontSize: '0.8rem', color: '#374151', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{(r.reason ?? '—').replace(/^\[.+?\]\s*/, '')}</span>
            </div>
            <div style={{ padding: '11px 12px', display: 'flex', alignItems: 'center' }}>
              <span style={{ fontSize: '0.72rem', fontWeight: 700, padding: '3px 9px', borderRadius: 99, background: sc.bg, color: sc.color }}>{STATUS_LABEL[r.status] ?? r.status}</span>
            </div>
          </div>
        )
      })}
    </div>
    <Pagination page={page} totalPages={totalPages} onChange={setPage} totalItems={requests.length} itemLabel="รายการ" />
    </div>
  )
}

// ── Info Tab ──────────────────────────────────────────────────────────────────
const ADMIN_ROLE_LABEL: Record<string, string> = {
  ADMIN: 'แอดมิน', MANAGER: 'ผู้จัดการ', EXECUTIVE: 'ผู้บริหาร (ดูอย่างเดียว)', DEPT_HEAD: 'หัวหน้าแผนก',
}

function AdminAccessCard({ emp }: { emp: any }) {
  const qc = useQueryClient()
  const { showToast } = useToast()
  // จำกัดการ "ให้/ถอนสิทธิ์แอดมิน" เฉพาะ root admin (feedback 2026-09-28 "คนที่
  // จะแบ่งสิทธิ์ได้ต้องเป็นผู้ดูแลระบบ") — backend บล็อกไว้แล้ว (requireRootAdmin()
  // ใน employee.route.ts) จุดนี้แค่ซ่อน control ฝั่ง UI ให้ตรงกัน ไม่ให้เห็นปุ่ม
  // ที่กดแล้วโดน 403 อยู่ดี — ยังโชว์สถานะปัจจุบันได้ตามปกติ (read-only)
  const isRootAdmin = useAuthStore(s => s.isRootAdmin)
  const myRole = useAuthStore(s => s.role)
  const canManage = isRootAdmin || myRole === 'SUPER_ADMIN'
  const current = emp.admin_user as { id: string; email: string; role: string; is_active: boolean; is_root_admin?: boolean } | null | undefined
  const active = !!current?.is_active

  const [role, setRole]   = useState<string>(active ? current!.role : '')
  const [email, setEmail] = useState('')
  const [tempPw, setTempPw] = useState<string | null>(null)
  const [confirmRevoke, setConfirmRevoke] = useState(false)
  // แก้ username/email ของบัญชีที่มีอยู่แล้ว — feedback 2026-09-16: "ถอดสิทธิ์แล้ว
  // มันไม่เปลี่ยน User ให้ อยากเปลี่ยน user เป็น username เอง" (เดิม backend ไม่มี
  // ทางแก้ email ของบัญชีที่สร้างไปแล้วเลย ต่อให้ถอนสิทธิ์/ให้สิทธิ์ใหม่ก็ยังใช้
  // email เดิมตลอดไป ต้องแก้ backend คู่กันด้วย — ดู setEmployeeAdminAccess())
  const [editingEmail, setEditingEmail] = useState(false)
  const [newEmail, setNewEmail] = useState('')

  const mut = useMutation({
    mutationFn: (body: any) => axios.patch(`/api/v1/admin/employees/${emp.id}/admin-access`, body).then(r => r.data.data),
    onSuccess: (data: any) => {
      qc.invalidateQueries({ queryKey: ['employee', emp.id] })
      if (data?.temp_password) setTempPw(data.temp_password)
      setEmail('')
      setEditingEmail(false)
      showToast('success', data?.temp_password ? 'สร้างบัญชีแอดมินให้พนักงานแล้ว' : 'อัปเดตสิทธิ์เรียบร้อย')
    },
    onError: (e: any) => showToast('error', e.response?.data?.error?.message || 'ดำเนินการไม่สำเร็จ'),
  })

  function saveUsername() {
    const trimmed = newEmail.trim()
    if (!trimmed || !current) return
    mut.mutate({ role: current.role, email: trimmed })
  }

  const needEmail = !current && !!role
  // login identifier ไม่บังคับรูปแบบอีเมลแล้ว — ใช้เป็น username ล้วนก็ได้ (feedback 2026-09-14)
  const canSave = role !== '' && role !== (active ? current!.role : '') && (!needEmail || email.trim().length > 0)

  return (
    <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: '16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ width: 30, height: 30, borderRadius: 8, background: '#eef2ff', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#4338ca' }}><Users size={15} /></div>
        <div>
          <div style={{ fontSize: '0.86rem', fontWeight: 700, color: '#0f172a' }}>สิทธิ์เข้าเว็บแอดมิน</div>
          <div style={{ fontSize: '0.72rem', color: '#64748b' }}>พนักงานคนนี้จะเห็นเมนู "สลับไปเว็บแอดมิน" ในแอป LINE</div>
        </div>
      </div>

      {current && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: '0.8rem', background: active ? '#f0fdf4' : '#f8fafc', border: `1px solid ${active ? '#bbf7d0' : '#e2e8f0'}`, borderRadius: 8, padding: '8px 12px' }}>
          {active ? <CheckCircle2 size={14} color="#16a34a" /> : <XCircle size={14} color="#94a3b8" />}
          <span style={{ fontWeight: 700, color: active ? '#15803d' : '#64748b' }}>{active ? 'เปิดใช้งาน' : 'ปิดใช้งาน (ถอนสิทธิ์แล้ว)'}</span>
          {editingEmail ? (
            <>
              <input value={newEmail} onChange={e => setNewEmail(e.target.value)} placeholder="อีเมลหรือ username ใหม่" autoFocus
                style={{ flex: '1 1 160px', padding: '4px 8px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: '0.78rem', fontFamily: 'inherit' }}
                onKeyDown={e => { if (e.key === 'Enter') saveUsername(); if (e.key === 'Escape') setEditingEmail(false) }} />
              <button onClick={saveUsername} disabled={!newEmail.trim() || mut.isPending}
                style={{ padding: '3px 10px', borderRadius: 6, border: 'none', background: 'var(--action-primary)', color: '#fff', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer', opacity: (!newEmail.trim() || mut.isPending) ? 0.6 : 1 }}>
                บันทึก
              </button>
              <button onClick={() => setEditingEmail(false)}
                style={{ padding: '3px 10px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff', fontSize: '0.72rem', cursor: 'pointer' }}>
                ยกเลิก
              </button>
            </>
          ) : (
            <>
              <span style={{ color: '#475569' }}>· {current.email} · {current.is_root_admin ? 'ผู้ดูแลระบบ' : (ADMIN_ROLE_LABEL[current.role] ?? current.role)}</span>
              {canManage && (
                <button onClick={() => { setNewEmail(current.email); setEditingEmail(true) }}
                  style={{ display: 'flex', alignItems: 'center', gap: 3, padding: '3px 8px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff', fontSize: '0.7rem', fontWeight: 600, color: '#475569', cursor: 'pointer' }}>
                  <Pencil size={10} /> แก้ไข username
                </button>
              )}
            </>
          )}
        </div>
      )}

      {canManage ? (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 160px' }}>
            <label style={{ fontSize: '0.74rem', fontWeight: 600, color: '#475569', display: 'block', marginBottom: 4 }}>บทบาท</label>
            <select value={role} onChange={e => setRole(e.target.value)}
              style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #d1d5db', fontSize: '0.82rem', background: '#fff' }}>
              <option value="">— ไม่มีสิทธิ์แอดมิน —</option>
              {Object.keys(ADMIN_ROLE_LABEL).map(r => <option key={r} value={r}>{ADMIN_ROLE_LABEL[r]}</option>)}
            </select>
          </div>
          {needEmail && (
            <div style={{ flex: '1 1 180px' }}>
              <label style={{ fontSize: '0.74rem', fontWeight: 600, color: '#475569', display: 'block', marginBottom: 4 }}>อีเมลหรือ Username สำหรับล็อกอิน *</label>
              <input type="text" value={email} onChange={e => setEmail(e.target.value)} placeholder="name@company.com หรือ username"
                style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #d1d5db', fontSize: '0.82rem' }} />
            </div>
          )}
          <button disabled={!canSave || mut.isPending}
            onClick={() => mut.mutate({ role, email: needEmail ? email.trim() : undefined })}
            style={{ padding: '8px 18px', borderRadius: 8, border: 'none', background: canSave && !mut.isPending ? 'var(--action-primary)' : '#e2e8f0', color: canSave && !mut.isPending ? '#fff' : '#94a3b8', fontSize: '0.82rem', fontWeight: 700, cursor: canSave && !mut.isPending ? 'pointer' : 'not-allowed', whiteSpace: 'nowrap' }}>
            {mut.isPending ? 'กำลังบันทึก...' : current ? 'เปลี่ยนบทบาท' : 'สร้างบัญชีแอดมิน'}
          </button>
          {active && (
            <button onClick={() => setConfirmRevoke(true)}
              style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #fca5a5', background: '#fff', color: '#dc2626', fontSize: '0.8rem', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}>
              ถอนสิทธิ์
            </button>
          )}
        </div>
      ) : (
        <p style={{ margin: 0, fontSize: '0.76rem', color: '#94a3b8' }}>เฉพาะผู้ดูแลระบบ (บัญชีแรกที่ตั้งบริษัท) เท่านั้นที่ให้/ถอนสิทธิ์แอดมินได้</p>
      )}

      {tempPw && (
        <div style={{ background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 8, padding: '10px 12px', fontSize: '0.8rem' }}>
          <div style={{ fontWeight: 700, color: '#92400e', marginBottom: 3 }}>รหัสผ่านชั่วคราว (แสดงครั้งเดียว)</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <code style={{ fontSize: '0.95rem', fontWeight: 700, color: '#0f172a', background: '#fff', padding: '3px 10px', borderRadius: 6, border: '1px solid #fde68a' }}>{tempPw}</code>
            <button onClick={() => { navigator.clipboard?.writeText(tempPw); showToast('success', 'คัดลอกแล้ว') }}
              style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff', fontSize: '0.72rem', cursor: 'pointer' }}>คัดลอก</button>
          </div>
          <div style={{ color: '#b45309', marginTop: 4, fontSize: '0.72rem' }}>ส่งให้พนักงาน — ระบบจะบังคับตั้งรหัสใหม่ตอนล็อกอินครั้งแรก · หัวหน้าแผนก: ตั้งแผนกที่ดูแลได้ที่ การตั้งค่า → ผู้ใช้งาน</div>
        </div>
      )}

      {confirmRevoke && (
        <ConfirmDialog
          title="ถอนสิทธิ์เข้าเว็บแอดมิน?"
          message={`${current?.email} จะเข้าเว็บแอดมินไม่ได้อีก (บัญชีถูกปิดใช้งาน ไม่ถูกลบ — เปิดคืนได้ภายหลัง)`}
          confirmLabel="ถอนสิทธิ์"
          onConfirm={() => { setConfirmRevoke(false); setRole(''); mut.mutate({ role: null }) }}
          onCancel={() => setConfirmRevoke(false)}
        />
      )}
    </div>
  )
}

const ADDRESS_LABELS: [string, string][] = [
  ['house', 'บ้านเลขที่'], ['road', 'ถนน'], ['soi', 'ซอย'], ['moo', 'หมู่บ้าน'],
  ['sub', 'ตำบล/แขวง'], ['district', 'อำเภอ/เขต'], ['province', 'จังหวัด'], ['zip', 'รหัสไปรษณีย์'],
]
function fmtAddress(a: Record<string, string> | null | undefined): string {
  if (!a) return '—'
  const parts = ADDRESS_LABELS.map(([k]) => a[k]?.trim()).filter(Boolean)
  return parts.length ? parts.join(' ') : '—'
}

// กล่องหัวข้อย่อย — ใช้ซ้ำสำหรับที่อยู่/ผู้ติดต่อฉุกเฉิน/การศึกษา/ทักษะ ในแท็บข้อมูลส่วนตัว
function InfoSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, overflow: 'hidden' }}>
      <div style={{ padding: '10px 16px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', fontSize: '0.78rem', fontWeight: 700, color: '#64748b' }}>{title}</div>
      <div style={{ padding: '13px 16px' }}>{children}</div>
    </div>
  )
}

// สถานะทดลองงาน (ใช้วันครบที่กรอกไว้ ไม่มีก็คำนวณจากนโยบายบริษัทกี่เดือน)
function useProbInfo(emp: any) {
  const { data } = useQuery<{ probation_months: number | null }>({ queryKey: ['tenant-settings'], queryFn: () => axios.get('/api/v1/admin/tenant-settings').then(r => r.data.data) })
  return emp ? probationInfo(emp, data?.probation_months) : null
}

function InfoTab({ emp, onResetLine }: { emp: any; onResetLine: () => void }) {
  const probInfo = useProbInfo(emp)
  const rows = [
    { label: 'รหัสพนักงาน',   value: emp.employee_code,  mono: true },
    { label: 'คำนำหน้า',      value: emp.prefix || '—' },
    { label: 'ชื่อ-สกุล',     value: `${emp.first_name} ${emp.last_name}` },
    { label: 'ชื่อเล่น',      value: emp.nickname ?? '—' },
    { label: 'เลขบัตรประชาชน', value: emp.id_card || '—', mono: true },
    { label: 'วันเกิด',       value: emp.birthdate ? `${thDate(emp.birthdate)} (อายุ ${yearsFrom(emp.birthdate)} ปี)` : '—' },
    { label: 'หมู่เลือด',      value: emp.blood_type || '—' },
    { label: 'อีเมล',         value: emp.email || '—' },
    { label: 'เบอร์โทร',      value: emp.phone ?? '—', mono: true },
    { label: 'เบอร์สำรอง',    value: emp.phone_alt || '—', mono: true },
    { label: 'แผนก',          value: deptName(emp.department) },
    { label: 'สาขาหลัก',      value: emp.branch?.name ?? '—' },
    { label: 'สาขารอง (เช็คอินได้)', value: (emp.extra_branches ?? []).map((eb: any) => eb.branch.name).join(', ') || '—' },
    { label: 'ประเภทพนักงาน',  value: emp.emp_type || '—' },
    { label: 'เงินเดือน',      value: emp.salary ? `${Number(emp.salary).toLocaleString()} บาท` : '—' },
    { label: 'วันที่เริ่มงาน', value: thDate(emp.hired_at) },
    { label: 'อายุงาน',       value: tenureFrom(emp.hired_at) },
    { label: 'สถานะ',         value: (emp.is_active ? 'ปฏิบัติงานอยู่' : 'ไม่ได้ปฏิบัติงาน') + (probInfo ? ` · ${probInfo.label}` : '') },
  ]

  const addrCurrent = emp.address_current ?? emp.address_id // ไม่ตั้งที่อยู่ปัจจุบันแยก = ใช้ตามบัตรประชาชน
  const emergencyContacts: { name: string; relation: string; phone: string }[] = emp.emergency_contacts ?? []
  const educations: { level: string; institution: string; field: string; year: string }[] = emp.educations ?? []
  const skills: { name: string; level: string }[] = emp.skills ?? []

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, overflow: 'hidden' }}>
        {rows.map((r, i) => (
          <div key={r.label} style={{ display: 'flex', borderBottom: i < rows.length - 1 ? '1px solid #f8fafc' : 'none' }}>
            <div style={{ width: 140, padding: '13px 16px', background: '#f8fafc', fontSize: '0.78rem', fontWeight: 700, color: '#64748b', flexShrink: 0 }}>{r.label}</div>
            <div style={{ flex: 1, padding: '13px 16px', fontSize: '0.875rem', color: '#0f172a', fontFamily: r.mono ? 'monospace' : 'inherit', fontWeight: r.mono ? 600 : 400 }}>{r.value}</div>
          </div>
        ))}
      </div>

      {(emp.address_id || emp.address_current) && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
          <InfoSection title="ที่อยู่ตามบัตรประชาชน">
            <p style={{ margin: 0, fontSize: '0.85rem', color: '#0f172a', lineHeight: 1.6 }}>{fmtAddress(emp.address_id)}</p>
          </InfoSection>
          <InfoSection title="ที่อยู่ปัจจุบัน">
            <p style={{ margin: 0, fontSize: '0.85rem', color: '#0f172a', lineHeight: 1.6 }}>{fmtAddress(addrCurrent)}</p>
          </InfoSection>
        </div>
      )}

      {emergencyContacts.length > 0 && (
        <InfoSection title="ผู้ติดต่อฉุกเฉิน">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {emergencyContacts.map((c, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: '0.85rem', color: '#0f172a', paddingBottom: i < emergencyContacts.length - 1 ? 10 : 0, borderBottom: i < emergencyContacts.length - 1 ? '1px solid #f8fafc' : 'none' }}>
                <strong>{c.name || '—'}</strong>
                {c.relation && <span style={{ color: '#64748b' }}>({c.relation})</span>}
                {c.phone && <span style={{ fontFamily: 'monospace', marginLeft: 'auto' }}>{c.phone}</span>}
              </div>
            ))}
          </div>
        </InfoSection>
      )}

      {educations.length > 0 && (
        <InfoSection title="ประวัติการศึกษา">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {educations.map((ed, i) => (
              <div key={i} style={{ fontSize: '0.85rem', color: '#0f172a', paddingBottom: i < educations.length - 1 ? 10 : 0, borderBottom: i < educations.length - 1 ? '1px solid #f8fafc' : 'none' }}>
                <strong>{ed.level || '—'}</strong>{ed.year && ` (${ed.year})`}
                {ed.institution && <span style={{ color: '#64748b' }}> · {ed.institution}</span>}
                {ed.field && <span style={{ color: '#64748b' }}> · {ed.field}</span>}
              </div>
            ))}
          </div>
        </InfoSection>
      )}

      {skills.length > 0 && (
        <InfoSection title="ทักษะ">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {skills.map((s, i) => (
              <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: '#374151', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 99, padding: '4px 12px' }}>
                {s.name} <span style={{ color: '#94a3b8', fontWeight: 400 }}>· {s.level}</span>
              </span>
            ))}
          </div>
        </InfoSection>
      )}

      {emp.notes && (
        <InfoSection title="หมายเหตุ">
          <p style={{ margin: 0, fontSize: '0.85rem', color: '#0f172a', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{emp.notes}</p>
        </InfoSection>
      )}

      <div style={{ background: '#fff', border: `1px solid ${emp.line_user_id ? '#e2e8f0' : '#fde68a'}`, borderRadius: 12, overflow: 'hidden' }}>
        <div style={{ display: 'flex' }}>
          <div style={{ width: 140, padding: '13px 16px', background: emp.line_user_id ? '#f8fafc' : '#fffbeb', fontSize: '0.78rem', fontWeight: 700, color: '#64748b', flexShrink: 0 }}>Line Account</div>
          <div style={{ flex: 1, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            {emp.line_user_id ? (
              <>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.72rem', fontWeight: 700, padding: '3px 10px', borderRadius: 99, background: '#dcfce7', color: '#15803d' }}><CheckCircle2 size={12} /> ผูกแล้ว</span>
                <span style={{ fontFamily: 'monospace', fontSize: '0.75rem', color: '#94a3b8' }}>
                  {emp.line_user_id.slice(0, 8)}••••{emp.line_user_id.slice(-4)}
                </span>
                <button
                  onClick={onResetLine}
                  style={{ marginLeft: 'auto', padding: '4px 12px', borderRadius: 7, border: '1px solid #fca5a5', background: '#fff', color: '#dc2626', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer' }}
                >
                  Reset LINE
                </button>
              </>
            ) : (
              <>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.72rem', fontWeight: 700, padding: '3px 10px', borderRadius: 99, background: '#fef3c7', color: '#92400e' }}><AlertTriangle size={12} /> ยังไม่ผูก</span>
                <span style={{ fontSize: '0.78rem', color: '#b45309' }}>พนักงานต้องกดลิงก์ยืนยันตัวตนก่อนใช้ LIFF</span>
              </>
            )}
          </div>
        </div>
      </div>

      <AdminAccessCard emp={emp} />
    </div>
  )
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function EmployeeDetailPage() {
  const isMobile = useIsMobile()
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [sp] = useSearchParams()
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<Tab>(() => {
    const t = sp.get('tab') as Tab | null
    return t && ['overview', 'attendance', 'leave', 'hr', 'docs', 'info'].includes(t) ? t : 'overview'
  })
  const [inviteSent, setInviteSent] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const { showToast } = useToast()
  const ef = useAuthStore(s => s.enabledFeatures)
  const hrOn = (k: string) => !ef || ef[k] !== false
  const showHr = hrOn('employee_documents') || hrOn('probation') || hrOn('disciplinary')

  const { data, isLoading, isError } = useQuery({
    queryKey: ['employee', id],
    queryFn: () => axios.get(`/api/v1/admin/employees/${id}`).then((r: any) => r.data.data ?? null),
    enabled: !!id,
  })

  const emp = data
  const probInfo = useProbInfo(emp)
  // พื้นที่ที่พนักงานคนนี้ดูแล (หน้า "พื้นที่รับผิดชอบ")
  const { data: myAreas = [] } = useQuery<{ id: string; code: string; name: string }[]>({
    queryKey: ['work-areas', 'employee', id],
    queryFn: () => axios.get('/api/v1/admin/work-areas', { params: { employeeId: id } }).then((r: any) => r.data.data ?? []),
    enabled: !!id,
  })

  function handleSendInvite() {
    setInviteSent(true)
    setTimeout(() => setInviteSent(false), 3000)
  }

  async function savePhoto(url: string | null) {
    try {
      await axios.patch(`/api/v1/admin/employees/${id}`, { photo_url: url })
      queryClient.invalidateQueries({ queryKey: ['employee', id] })
      queryClient.invalidateQueries({ queryKey: ['employees'] })
      showToast('success', url ? 'อัปเดตรูปโปรไฟล์แล้ว' : 'ลบรูปโปรไฟล์แล้ว')
    } catch {
      showToast('error', 'บันทึกรูปไม่สำเร็จ')
    }
  }

  async function doResetLine() {
    setConfirmReset(false)
    setResetting(true)
    try {
      await axios.delete(`/api/v1/admin/employees/${id}/line`)
      queryClient.invalidateQueries({ queryKey: ['employee', id] })
      showToast('success', 'รีเซ็ต LINE แล้ว — พนักงานต้องผูกบัญชีใหม่ผ่าน LIFF')
    } catch {
      showToast('error', 'เกิดข้อผิดพลาด กรุณาลองใหม่')
    } finally {
      setResetting(false)
    }
  }

  if (isLoading) {
    return <div style={{ padding: 60, textAlign: 'center', color: '#94a3b8' }}>กำลังโหลด...</div>
  }

  if (isError || !emp) {
    return (
      <div style={{ padding: 40, textAlign: 'center' }}>
        <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'center', opacity: 0.4 }}><Users size={36}/></div>
        <div style={{ fontSize: '1rem', color: '#64748b' }}>ไม่พบข้อมูลพนักงาน</div>
        <button onClick={() => navigate('/employee')} style={{ marginTop: 16, padding: '8px 20px', borderRadius: 8, border: 'none', background: '#244B83', color: '#fff', cursor: 'pointer' }}>
          <ChevronLeft size={14} style={{ display: 'inline', marginRight: 4 }}/>กลับรายการ
        </button>
      </div>
    )
  }

  const fullName = `${emp.first_name} ${emp.last_name}`
  const nickname = emp.nickname ?? fullName.slice(0, 2)
  const [avatarBg, avatarText] = avatarPalette(emp.id)

  const TABS: { key: Tab; label: string; icon: ReactNode }[] = [
    { key: 'overview',   label: 'ภาพรวม',        icon: <BarChart2 size={15}/> },
    { key: 'attendance', label: 'ประวัติเช็คอิน', icon: <ClipboardList size={15}/> },
    { key: 'leave',      label: 'วันลา',          icon: <Umbrella size={15}/> },
    ...(showHr ? [{ key: 'hr' as Tab, label: 'เอกสาร & วินัย', icon: <Folder size={15}/> }] : []),
    { key: 'docs',       label: 'ออกเอกสาร',      icon: <FileText size={15}/> },
    { key: 'info',       label: 'ข้อมูลส่วนตัว',  icon: <Info size={15}/> },
  ]

  return (
    <div style={{ minHeight: '100vh', flexShrink: 0, background: '#f8fafc' }}>

      {/* ── Profile Header ── */}
      <div style={{ background: '#fff', borderBottom: '1px solid #e2e8f0', padding: isMobile ? '16px' : '20px 28px' }}>
        <button
          onClick={() => navigate('/employee')}
          style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', cursor: 'pointer', color: '#64748b', fontSize: '0.84rem', marginBottom: 16, padding: 0 }}
        >
          <ChevronLeft size={16}/> รายการพนักงาน
        </button>

        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 20, flexWrap: 'wrap' }}>
          <AvatarUpload
            value={emp.photo_url}
            fallback={nickname.slice(0, 2)}
            size={78}
            onChange={savePhoto}
          />

          <div style={{ flex: 1, minWidth: 200 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h1 style={{ fontSize: '1.3rem', fontWeight: 800, color: '#0f172a', margin: 0 }}>{fullName}</h1>
              <InfoTooltip size="md" title="ข้อมูลพนักงาน" width={310} content={
                <ul style={{ margin: 0, paddingLeft: 16 }}>
                  <li>หน้ารวมข้อมูลพนักงานคนนี้ แบ่งเป็นแท็บ: ภาพรวม / ประวัติเช็คอิน / วันลา / เอกสาร &amp; วินัย / ออกเอกสาร / ข้อมูลส่วนตัว</li>
                  <li><b style={{ color: '#059669' }}>● ปฏิบัติงาน</b> / <b style={{ color: '#dc2626' }}>○ ไม่ได้ปฏิบัติงาน</b> = สถานะใช้งานบัญชี แยกจาก "สถานะพนักงาน" (ลาออก/เลิกจ้างฯลฯ) ที่ตั้งในหน้ารายชื่อ</li>
                  <li><b>ผูก Line แล้ว</b> = เชื่อมบัญชี LINE เช็คอินผ่าน LIFF ได้ — กด "Reset LINE" เพื่อให้พนักงานผูกบัญชีใหม่ (เช่น เปลี่ยนเครื่อง/ผูกผิดคน)</li>
                </ul>
              } />
              <span style={{ fontSize: '0.8rem', color: '#64748b' }}>({nickname})</span>
              <span style={{
                fontSize: '0.72rem', fontWeight: 700, padding: '3px 10px', borderRadius: 99,
                background: emp.is_active ? '#d1fae5' : '#fee2e2',
                color: emp.is_active ? '#059669' : '#dc2626',
              }}>{emp.is_active ? '● ปฏิบัติงาน' : '○ ไม่ได้ปฏิบัติงาน'}</span>
              {emp.line_user_id ? (
                <>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.72rem', fontWeight: 700, padding: '3px 10px', borderRadius: 99, background: '#dcfce7', color: '#15803d', border: '1px solid #86efac' }}>
                    <CheckCircle2 size={12} /> ผูก Line แล้ว
                  </span>
                  <button
                    onClick={() => setConfirmReset(true)}
                    disabled={resetting}
                    style={{ padding: '3px 10px', borderRadius: 99, border: '1px solid #fca5a5', background: '#fff5f5', color: '#dc2626', fontSize: '0.72rem', fontWeight: 700, cursor: resetting ? 'not-allowed' : 'pointer', opacity: resetting ? 0.6 : 1 }}
                  >
                    {resetting ? '...' : 'Reset LINE'}
                  </button>
                </>
              ) : (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.72rem', fontWeight: 700, padding: '3px 10px', borderRadius: 99, background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a' }}>
                  <AlertTriangle size={12} /> ยังไม่ผูก Line
                </span>
              )}
            </div>

            <div style={{ display: 'flex', gap: 14, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontFamily: 'monospace', fontSize: '0.82rem', background: '#E6ECF4', padding: '3px 10px', borderRadius: 7, color: '#374151', fontWeight: 600 }}>{emp.employee_code}</span>
              {emp.department && <span style={{ fontSize: '0.82rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: 4 }}><Folder size={13}/>{deptName(emp.department)}</span>}
              {emp.phone && <span style={{ fontSize: '0.82rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: 4 }}><Phone size={13}/>{emp.phone}</span>}
              {emp.hired_at && <span style={{ fontSize: '0.82rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: 4 }}><CalendarDays size={13}/>เริ่มงาน {thDate(emp.hired_at)} ({tenureFrom(emp.hired_at)})</span>}
              {probInfo && (() => { const c = { ok: ['#dcfce7', '#15803d'], warn: ['#fef3c7', '#92400e'], late: ['#fee2e2', '#dc2626'], bad: ['#fee2e2', '#dc2626'] }[probInfo.tone]; return <span style={{ fontSize: '0.74rem', fontWeight: 700, padding: '3px 10px', borderRadius: 99, background: c[0], color: c[1] }}>{probInfo.label}</span> })()}
            </div>

            {myAreas.length > 0 && (
              <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: 600 }}>ดูแลพื้นที่:</span>
                {myAreas.map(a => <span key={a.id} title={a.name} style={{ fontSize: '0.74rem', fontWeight: 700, padding: '3px 10px', borderRadius: 99, background: '#E6ECF4', color: '#244B83' }}>{a.code} · {a.name}</span>)}
              </div>
            )}

            {emp.branch && (
              <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
                <span title="สาขาหลัก" style={{ fontSize: '0.75rem', fontWeight: 600, padding: '3px 10px', borderRadius: 99, background: '#F4F6F9', color: '#131C45', border: '1px solid #B2C0D4', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <Building2 size={11}/>{emp.branch.name}{(emp.extra_branches ?? []).length > 0 && <span style={{ fontWeight: 500, color: '#64748b' }}> · หลัก</span>}
                </span>
                {(emp.extra_branches ?? []).map((eb: any) => (
                  <span key={eb.branch.id} title="สาขารอง — เช็คอินได้ที่สาขานี้ด้วย" style={{ fontSize: '0.75rem', fontWeight: 600, padding: '3px 10px', borderRadius: 99, background: '#fff', color: '#475569', border: '1px dashed #B2C0D4', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Building2 size={11}/>{eb.branch.name}<span style={{ fontWeight: 500, color: '#94a3b8' }}> · รอง</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        {!emp.line_user_id && (
          <div style={{ marginTop: 16, padding: '12px 16px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 10, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <AlertTriangle size={20} style={{ color: '#d97706', flexShrink: 0 }}/>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#92400e' }}>พนักงานยังไม่ได้ผูก Line account</div>
              <div style={{ fontSize: '0.75rem', color: '#b45309', marginTop: 2 }}>ไม่สามารถเช็คอินผ่าน Line LIFF ได้จนกว่าจะผูก account</div>
            </div>
            {inviteSent ? (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.82rem', fontWeight: 700, color: '#059669', background: '#d1fae5', padding: '6px 14px', borderRadius: 8 }}><CheckCircle2 size={13} /> ส่งแล้ว!</span>
            ) : (
              <button
                onClick={handleSendInvite}
                style={{ padding: '7px 16px', borderRadius: 8, border: 'none', background: '#f59e0b', color: '#fff', fontSize: '0.82rem', fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
              >
                <Smartphone size={14}/>ส่งลิงก์ผูก Line
              </button>
            )}
          </div>
        )}

        <TabBar tabs={TABS} value={tab} onChange={setTab} style={{ marginTop: 20, marginBottom: 0 }} />
      </div>

      <div style={{ padding: isMobile ? '16px' : '24px 28px' }}>
        {tab === 'overview'   && <OverviewTab   employeeId={emp.id} emp={emp} />}
        {tab === 'attendance' && <AttendanceTab employeeId={emp.id} emp={emp} />}
        {tab === 'leave'      && <LeaveTab      employeeId={emp.id} />}
        {tab === 'hr'         && <HrLifecyclePanel employeeId={emp.id} emp={emp} features={{ employee_documents: hrOn('employee_documents'), probation: hrOn('probation'), disciplinary: hrOn('disciplinary') }} />}
        {tab === 'docs'       && <EmployeeDocsTab employeeId={emp.id} />}
        {tab === 'info'       && <InfoTab       emp={emp} onResetLine={() => setConfirmReset(true)} />}
      </div>

      {confirmReset && (
        <ConfirmDialog
          variant="warning"
          title="รีเซ็ต LINE ของพนักงานคนนี้?"
          message={`${emp.first_name} ${emp.last_name} จะต้องผูกบัญชี LINE ใหม่อีกครั้งผ่าน LIFF`}
          confirmLabel="รีเซ็ต LINE"
          onConfirm={doResetLine}
          onCancel={() => setConfirmReset(false)}
        />
      )}
    </div>
  )
}
