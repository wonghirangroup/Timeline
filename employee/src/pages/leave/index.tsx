// employee/src/pages/leave/index.tsx
import { useState, useCallback, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ChevronLeft, ChevronRight, Calendar, CalendarDays, Palmtree, FileText,
  Flag, Users, ClipboardList, Lock, Send, Loader2, CheckCircle2, AlertTriangle, Repeat, X, Check, BookOpen, Pencil,
} from 'lucide-react'
import { COLOR } from '../../components/ui/tokens'
import { showResult } from '../../components/ui/ResultDialog'
import { DayOffGuide } from '../../components/ui/DayOffGuide'
import { ThaiDatePicker, BottomSheet } from '../../components/ui'
import { api } from '../../lib/axios'
import { useAuthStore } from '../../stores/authStore'
import { avatarUrl } from '../../lib/upload'

// ─── Types ────────────────────────────────────────────────────────────────────
interface LeaveBalance { leave_type: string; total_days: number; used_days: number }
interface LeaveRequest {
  id: string; leave_type: string; start_date: string; end_date: string
  days: number; reason: string | null; status: 'PENDING' | 'APPROVED' | 'REJECTED'
  reviewed_at: string | null; reject_note: string | null
  leave_period?: 'FULL' | 'MORNING' | 'AFTERNOON' | 'CUSTOM'
  start_time?: string | null; end_time?: string | null
}
function leavePeriodBadge(r: { leave_period?: string; start_time?: string | null; end_time?: string | null }): string {
  if (r.leave_period === 'MORNING') return 'ครึ่งเช้า'
  if (r.leave_period === 'AFTERNOON') return 'ครึ่งบ่าย'
  if (r.leave_period === 'CUSTOM') return r.start_time && r.end_time ? `${r.start_time}–${r.end_time}` : 'ระบุเวลา'
  return ''
}
interface ColleagueOff {
  id: string; week_start: string; day_of_week: number; status: 'PENDING' | 'APPROVED' | 'REJECTED'
  employee: { id: string; first_name: string; last_name: string; nickname: string | null; photo_url?: string | null; branch?: { name: string } | null }
  same_branch?: boolean     // เพื่อนสาขาเดียวกัน (หลัก/เสริม) — ปฏิทินเห็นทุกสาขา แต่การสลับวันหยุด/ชนตำแหน่งนับเฉพาะสาขาเดียวกัน
  same_position?: boolean   // true = เพื่อนร่วมตำแหน่งเดียวกัน (กันจองซ้ำวันหยุดในตำแหน่งเดียวกัน)
}
interface ColleagueLeave {
  id: string; leave_type: string; start_date: string; end_date: string
  label?: string | null; custom_type?: { name: string; color: string } | null
  leave_period?: 'FULL' | 'MORNING' | 'AFTERNOON' | 'CUSTOM'; days?: number
  employee: { id: string; first_name: string; last_name: string; nickname: string | null; photo_url?: string | null; branch?: { name: string } | null }
  same_branch?: boolean; same_position?: boolean
}
interface WeeklyOffRecord {
  id: string; week_start: string; day_of_week: number; status: 'PENDING' | 'APPROVED' | 'REJECTED'
  employee: { id: string; first_name: string; last_name: string; nickname: string | null }
  swapped_with?: string | null // ชื่อคนที่สลับวันหยุดด้วย (ถ้าวันนี้มาจากการสลับ) — มีเฉพาะใน "own" ของ month-view
  replaces_request_id?: string | null // คำขอ "เปลี่ยนวัน": แถวนี้คือวันใหม่ที่ขอ ชี้ไปหาวันเดิมที่อนุมัติแล้ว (รอแอดมินอนุมัติ)
}
interface PeriodStatus { is_open: boolean; deadline: string | null; note: string | null }
interface SwapRequestRow {
  id: string; status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'CANCELED'
  requester: { id: string; first_name: string; last_name: string; nickname: string | null }
  target: { id: string; first_name: string; last_name: string; nickname: string | null }
  requester_date: string | null   // วันที่ผู้ขอมีอยู่ (จะยกให้)
  target_date: string | null      // วันที่เป้าหมายมีอยู่ (อยากได้)
}

const pad = (n: number) => String(n).padStart(2, '0')

function resolveDate(weekStart: string, dayOfWeek: number): string {
  const d = new Date(weekStart.slice(0, 10) + 'T00:00:00Z')
  if (d.getUTCDay() === dayOfWeek) return weekStart.slice(0, 10)
  const offset = dayOfWeek === 0 ? 6 : dayOfWeek - 1
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}

// ─── Constants ────────────────────────────────────────────────────────────────
const STATUS_CFG = {
  PENDING:  { label: 'รอพิจารณา', color: '#D97706', bg: 'rgba(217,119,6,0.1)' },
  APPROVED: { label: 'อนุมัติแล้ว', color: '#16A34A', bg: 'rgba(22,163,74,0.1)' },
  REJECTED: { label: 'ไม่อนุมัติ',  color: '#DC2626', bg: 'rgba(220,38,38,0.1)' },
}
// ประเภทมาตรฐานที่พนักงานขอผ่านฟอร์มนี้ได้ (ตรงกับ enum ที่ POST /employee/leave-requests รับ)
// COMPENSATE (วันหยุดชดเชย) เปิดให้ยื่นเองได้แล้ว — ใช้โควต้าชดเชยที่แอดมินกำหนด/ได้จากมาทำงานวันหยุด
const LEAVE_TYPES = [
  { code: 'SICK',       label: 'ลาป่วย',       color: '#3B82F6' },
  { code: 'PERSONAL',   label: 'ลากิจ',        color: '#8B5CF6' },
  { code: 'VACATION',   label: 'พักร้อน',      color: '#F59E0B' },
  { code: 'MATERNITY',  label: 'ลาคลอด',      color: '#EC4899' },
  { code: 'COMPENSATE', label: 'วันหยุดชดเชย', color: '#10B981' },
]
const DISPLAY_LEAVE_TYPES = LEAVE_TYPES
// ป้าย/สีลาของเพื่อนร่วมงาน — ลำดับเดียวกับปฏิทินรวมของแอดมิน: ป้าย [..] ใน reason > ประเภทที่ tenant กำหนดเอง > ประเภทมาตรฐาน (ทุกประเภทแสดง รวมชดเชย/อื่นๆ)
function colleagueLeaveCfg(l: ColleagueLeave) {
  const std = DISPLAY_LEAVE_TYPES.find(t => t.code === l.leave_type)
  const period = l.leave_period === 'MORNING' ? 'ครึ่งเช้า' : l.leave_period === 'AFTERNOON' ? 'ครึ่งบ่าย' : l.leave_period === 'CUSTOM' ? 'ระบุเวลา' : ''
  return {
    label: l.label || l.custom_type?.name || std?.label || 'ลา',
    color: l.custom_type?.color || std?.color || '#64748B',
    period,
  }
}
const MONTHS_TH   = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.']
const MONTHS_LONG = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม']
const DAYS_SHORT  = ['อา','จ','อ','พ','พฤ','ศ','ส']
const DAYS_MED    = ['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัส','ศุกร์','เสาร์']

// ─── Helpers ──────────────────────────────────────────────────────────────────
function fmtDate(s: string) {
  const d = new Date(s.slice(0, 10) + 'T00:00:00')
  return `${d.getDate()} ${MONTHS_TH[d.getMonth()]} ${d.getFullYear() + 543}`
}
// รูปแบบเต็ม "จันทร์ที่ 21 ตุลาคม 2569" — ใช้เฉพาะจุดที่ยังไม่มีชื่อวันโชว์แยกอยู่แล้ว
// (feedback: วันที่สั้นแบบ "1 ก.ย. 2569" เดาไม่ออกว่าวันอะไร อยากได้เต็มแบบนี้)
function fmtDateFull(s: string) {
  const d = new Date(s.slice(0, 10) + 'T00:00:00')
  return `${DAYS_MED[d.getDay()]}ที่ ${d.getDate()} ${MONTHS_LONG[d.getMonth()]} ${d.getFullYear() + 543}`
}
function fmtDateShort(s: string) {
  const d = new Date(s.slice(0, 10) + 'T00:00:00')
  return `${DAYS_SHORT[d.getDay()]} ${d.getDate()}`
}
// นับวันทำงานในช่วงที่เลือก — เสาร์/อาทิตย์นับเป็นวันทำงานถ้ากติกาของพนักงานคนนั้นไม่ใช่ 'OFF'
// (WORK = ทำงาน, OFFSITE = ทำงานนอกสถานที่ ก็ยังเป็นวันทำงาน) · ไม่ส่งกติกา = ถือว่าหยุดเสาร์-อาทิตย์เหมือนเดิม
type WeekendRule = 'WORK' | 'OFF' | 'OFFSITE' | null | undefined
function countDays(start: string, end: string, rules?: { sat?: WeekendRule; sun?: WeekendRule }) {
  if (!start || !end) return 0
  const s = new Date(start), e = new Date(end)
  const satWork = !!rules?.sat && rules.sat !== 'OFF', sunWork = !!rules?.sun && rules.sun !== 'OFF'
  let n = 0; const c = new Date(s)
  while (c <= e) {
    const dow = c.getDay()
    if ((dow !== 0 && dow !== 6) || (dow === 6 && satWork) || (dow === 0 && sunWork)) n++
    c.setDate(c.getDate() + 1)
  }
  return n
}
function getMonthStr(d: Date) { return d.toISOString().slice(0, 7) }
function addMonths(ym: string, n: number) {
  const [yy, mm] = ym.split('-').map(Number)
  const d = new Date(yy, mm - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
function fmtMonthTH(ym: string) {
  const [yy, mm] = ym.split('-').map(Number)
  return `${MONTHS_LONG[mm - 1]} ${yy + 543}`
}
function getDaysInMonth(ym: string) { const [yy, mm] = ym.split('-').map(Number); return new Date(yy, mm, 0).getDate() }
// จำนวนเสาร์+อาทิตย์ในเดือนนั้น (ใช้กับสถานะที่โควต้า = เสาร์-อาทิตย์ของเดือน) — ต้องตรงกับ weekendDaysInMonth ฝั่ง server
function countWeekendDays(ym: string) {
  const [yy, mm] = ym.split('-').map(Number)
  let n = 0
  for (let d = 1; d <= new Date(yy, mm, 0).getDate(); d++) { const w = new Date(yy, mm - 1, d).getDay(); if (w === 0 || w === 6) n++ }
  return n
}
function getFirstDow(ym: string)    { const [yy, mm] = ym.split('-').map(Number); return new Date(yy, mm - 1, 1).getDay() }
function toDateStr(ym: string, d: number) { return `${ym}-${String(d).padStart(2, '0')}` }
// เหมือน toDateStr แต่รับ day ที่ overflow นอกเดือนได้ (0, -1, daysInMonth+1, ...)
// ให้ Date object ของ JS normalize เดือน/ปีให้เอง — ใช้เติมวันของเดือนก่อน/ถัดไปในช่อง
// ปฏิทินที่เกินขอบเดือน ให้ตารางเต็มทุกแถว 7 ช่อง (อา-ส) เสมอ
function cellDateStr(ym: string, day: number): string {
  const [y, m] = ym.split('-').map(Number)
  const d = new Date(y, m - 1, day)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

type Tab = 'calendar' | 'booking' | 'request'

interface Holiday { date: string; name: string }

// รูปโปรไฟล์เพื่อนร่วมงานในลิสต์ "เพื่อนร่วมงานหยุด/ลาวันนี้" — feedback
// 2026-09-30: "เพิ่มโปรไฟล์ของพนักงานแต่ละคนใน เมนูลา tab ปฏิทิน" (เดิมมีแค่
// ไอคอนวันหยุด/วันลา ไม่รู้หน้าตาว่าเป็นใคร) ไม่มีรูปก็ fallback เป็นตัวอักษร
// แรกของชื่อบนพื้นสีไล่เฉด เหมือนหน้าโปรไฟล์ตัวเอง
function ColleagueAvatar({ name, photoUrl, seed }: { name: string; photoUrl?: string | null; seed: number }) {
  return (
    <div style={{
      width: 28, height: 28, borderRadius: '50%', flexShrink: 0, overflow: 'hidden',
      background: photoUrl ? '#e2e8f0' : `linear-gradient(135deg, hsl(${(seed * 47) % 360},60%,60%), hsl(${(seed * 47 + 30) % 360},70%,45%))`,
      display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.68rem', fontWeight: 800, color: '#fff',
    }}>
      {photoUrl
        ? <img src={avatarUrl(photoUrl, 56) ?? photoUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        : name.charAt(0)}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// Personal Calendar Tab
// ═══════════════════════════════════════════════════════════════════════════════
function PersonalCalendar({ employeeId, requests, holidays, statusType, myRules, onBooking }: {
  employeeId: string; requests: LeaveRequest[]; holidays: Holiday[]
  // กติกาเสาร์/อาทิตย์ที่ server resolve จาก cascade แล้ว (สถานะ→ตำแหน่ง→…→กลุ่ม) + โหมดโควต้า "เสาร์-อาทิตย์ของเดือน"
  myRules?: { saturday_rule?: string | null; sunday_rule?: string | null; pool?: boolean }
  statusType?: { saturday_rule?: 'WORK' | 'OFF' | 'OFFSITE'; sunday_rule?: 'WORK' | 'OFF' | 'OFFSITE'; off_on_public_holiday?: boolean } | null
  onBooking: () => void
}) {
  const today     = new Date().toISOString().slice(0, 10)
  const thisMonth = today.slice(0, 7)
  const [month,  setMonth]  = useState(thisMonth)
  const [selDay, setSelDay] = useState<string | null>(null)
  // 'all' = ปฏิทินรวมเพื่อนร่วมงาน · 'mine' = เฉพาะวันหยุดของฉัน (หยุดที่จอง + ลา + นักขัตฤกษ์ที่มีสิทธิ์ + เสาร์-อาทิตย์ที่มีสิทธิ์หยุด)
  const [mode, setMode] = useState<'all' | 'mine'>('all')

  const totalDays  = getDaysInMonth(month)
  const firstDow   = getFirstDow(month)
  const totalCells = Math.ceil((totalDays + firstDow) / 7) * 7

  // วันหยุดประจำ (จองผ่านแท็บ "จองหยุด") ของตัวเอง + เพื่อนร่วมงาน — เดิม
  // component นี้ไม่เคยดึงข้อมูลนี้เลย (getMyOff คืน null ตายตัว, colleagues
  // prop ส่ง [] ตายตัว) ปฏิทินเลยไม่เคยโชว์วันที่จองไว้จริง โชว์ได้แค่ "หยุด
  // ประจำ (ตามสถานะ)" ที่คำนวณจาก saturday_rule/sunday_rule เท่านั้น — ผูก
  // เข้ากับ endpoint เดียวกับที่ SwapPickerSheet/MonthlyBatchBooking ใช้อยู่
  // แล้ว (queryKey ตรงกัน ไม่ fetch ซ้ำถ้าเปิดแท็บอื่นมาก่อน) feedback
  // 2026-09-14: "ปฏิทิน รวมเฉพาะของตัวเอง ว่าตัวเองมีหยุดวันไหนบ้าง รวมหยุด
  // ประจำเดือน + ลา"
  const offQ = useQuery<{ own: WeeklyOffRecord[]; colleagues: ColleagueOff[]; colleagueLeaves: ColleagueLeave[] }>({
    queryKey: ['employee', 'weekly-off-view', employeeId, month],
    queryFn:  () => api.get('/employee/weekly-off/month-view', { params: { employeeId, month } }).then((r: any) => r.data.data),
    enabled:  !!employeeId,
  })
  const own = offQ.data?.own ?? []
  // เพื่อนร่วมสาขา (วันหยุดประจำ + วันลาอนุมัติแล้ว) — เคยตัดออกตาม feedback
  // 2026-09-15 ("ให้ขึ้นแค่ของเราก็พอ") ตอนนี้กลับมาเปิดอีกครั้งตามที่ขอใหม่
  // 2026-09-30: "ให้เห็นวันหยุดวันลาของแต่ละคนเลย แยกสีเพื่อน/เรา"
  const colleaguesOff    = offQ.data?.colleagues ?? []
  const colleagueLeaves  = offQ.data?.colleagueLeaves ?? []

  const getMyOff    = (d: string) => own.find(o => o.status !== 'REJECTED' && resolveDate(o.week_start, o.day_of_week) === d) ?? null
  const getMyLeaves = (d: string) => requests.filter(r => r.start_date.slice(0, 10) <= d && r.end_date.slice(0, 10) >= d && r.status !== 'REJECTED')
  const getHoliday  = (d: string) => holidays.find(h => h.date === d) ?? null
  const getColleaguesOff   = (d: string) => colleaguesOff.filter(o => o.status === 'APPROVED' && resolveDate(o.week_start, o.day_of_week) === d)
  // start_date/end_date จาก server เป็น ISO เต็ม (2026-11-05T00:00:00.000Z) ต้องตัดเหลือวันที่ก่อนเทียบ ไม่งั้นลาที่เริ่ม/วันเดียวไม่ขึ้นในปฏิทิน
  const getColleagueLeaves = (d: string) => colleagueLeaves.filter(l => l.start_date.slice(0, 10) <= d && l.end_date.slice(0, 10) >= d)

  const myOffThisMonth = own.filter(o => o.status === 'APPROVED').length

  // ── สิทธิ์หยุดของฉันในแต่ละวัน (ใช้ในโหมด "วันหยุดของฉัน") ──
  // นักขัตฤกษ์: รายการที่ server ส่งมาเป็นของที่ใช้กับฉันอยู่แล้ว (สาขา/แผนก/รายบุคคล) — แต่จะได้หยุดจริงก็ต่อเมื่อสถานะพนักงานไม่ปิด "หยุดวันนักขัตฤกษ์"
  //   (ไม่มีสถานะ = ได้หยุด ตรงกับ server) · เสาร์/อาทิตย์: ตามกติกาที่ resolve แล้ว ไม่ใช่ WORK = หยุด; โหมดโควต้าเสาร์-อาทิตย์ของเดือน ถ้าเดือนนั้นมีวันหยุดจองที่อนุมัติแล้ว → ใช้วันที่จองแทน ไม่นับเสาร์-อาทิตย์เป็นวันหยุดอัตโนมัติ
  const holidayEntitled = statusType ? statusType.off_on_public_holiday !== false : true
  const poolBooked = !!myRules?.pool && own.some(o => o.status === 'APPROVED')
  const weekendOff = (dow: number) => {
    if (poolBooked) return false
    const rule = dow === 6 ? (myRules?.saturday_rule ?? statusType?.saturday_rule ?? 'OFF') : dow === 0 ? (myRules?.sunday_rule ?? statusType?.sunday_rule ?? 'OFF') : 'WORK'
    return rule === 'OFF'
  }

  const selMyOff   = selDay ? getMyOff(selDay)    : null
  const selLeaves  = selDay ? getMyLeaves(selDay)  : []
  const selHol     = selDay ? getHoliday(selDay)   : null
  const selColOff  = selDay && mode === 'all' ? getColleaguesOff(selDay)   : []
  const selColLeaves = selDay && mode === 'all' ? getColleagueLeaves(selDay) : []
  const selDow = selDay ? new Date(selDay + 'T00:00:00Z').getUTCDay() : -1
  const selWeekendOff = selDay ? ((selDow === 6 || selDow === 0) && weekendOff(selDow)) : false
  const selEmpty   = !selMyOff && !selLeaves.length && !selHol && !selColOff.length && !selColLeaves.length && !(mode === 'mine' && selWeekendOff)

  return (
    <div>
      {/* ── Calendar ─────────────────────────────────────────── */}
      <div style={{ padding: '4px 0', marginBottom: 16 }}>
        {/* สลับโหมด: ปฏิทินรวมเพื่อนร่วมงาน / วันหยุดของฉัน */}
        <div style={{ display: 'flex', gap: 6, padding: 5, borderRadius: 99, background: '#EAF2FF', marginBottom: 12 }}>
          {([['all', 'ปฏิทินรวม'], ['mine', 'วันหยุดของฉัน']] as const).map(([k, label]) => (
            <button key={k} onClick={() => { setMode(k); setSelDay(null) }} aria-pressed={mode === k}
              style={{ flex: 1, padding: '9px 6px', borderRadius: 99, border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: '0.92rem', fontWeight: 800,
                background: mode === k ? '#fff' : 'transparent', color: mode === k ? '#1D6FE0' : '#64748B', boxShadow: mode === k ? '0 3px 10px rgba(29,111,224,0.18)' : 'none' }}>
              {label}
            </button>
          ))}
        </div>

        {/* Month nav */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <button onClick={() => { setMonth(m => addMonths(m, -1)); setSelDay(null) }}
            style={{ background: '#EEF4FF', border: '1px solid #D5E3FA', borderRadius: 14, width: 46, height: 46, alignItems: 'center', justifyContent: 'center', cursor: 'pointer', display: 'flex', boxShadow: '0 3px 8px rgba(36,75,131,0.10)' }}>
            <ChevronLeft size={22} color="#1D4ED8" strokeWidth={2.6} />
          </button>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontWeight: 800, fontSize: '1.3rem', color: '#0B1B4D' }}>{fmtMonthTH(month)}</div>
            {month === thisMonth && (
              <div style={{ fontSize: '0.88rem', color: '#1D6FE0', fontWeight: 700, marginTop: 2 }}>
                หยุดแล้ว {myOffThisMonth} วัน เดือนนี้
              </div>
            )}
          </div>
          <button onClick={() => { setMonth(m => addMonths(m, 1)); setSelDay(null) }}
            style={{ background: '#EEF4FF', border: '1px solid #D5E3FA', borderRadius: 14, width: 46, height: 46, alignItems: 'center', justifyContent: 'center', cursor: 'pointer', display: 'flex', boxShadow: '0 3px 8px rgba(36,75,131,0.10)' }}>
            <ChevronRight size={22} color="#1D4ED8" strokeWidth={2.6} />
          </button>
        </div>

        {/* Day headers */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 3, marginBottom: 6 }}>
          {DAYS_SHORT.map((d, i) => (
            <div key={d} style={{ textAlign: 'center', fontSize: '0.9rem', fontWeight: 800, paddingBottom: 2,
              color: i === 0 ? '#EF1D2B' : i === 6 ? '#2563EB' : '#475569' }}>{d}</div>
          ))}
        </div>

        {/* Calendar cells */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 3 }}>
          {Array.from({ length: totalCells }, (_, i) => {
            const day = i - firstDow + 1
            if (day < 1 || day > totalDays) return <div key={i} style={{ height: 72 }} />

            const dateStr   = toDateStr(month, day)
            const myOff     = getMyOff(dateStr)
            const myLeaves  = getMyLeaves(dateStr)
            const holiday   = getHoliday(dateStr)
            const colOffN   = getColleaguesOff(dateStr).length
            const colLeaveN = getColleagueLeaves(dateStr).length
            const colCount  = colOffN + colLeaveN
            const isToday   = dateStr === today
            const isSel     = selDay === dateStr
            const isApprOff = myOff?.status === 'APPROVED'
            const isPendOff = myOff?.status === 'PENDING'
            const firstLeave = myLeaves[0]
            const lCfg = firstLeave ? (firstLeave.leave_type === 'OTHER' && (firstLeave as any).custom_type ? { label: (firstLeave as any).custom_type.name, color: (firstLeave as any).custom_type.color } : DISPLAY_LEAVE_TYPES.find(t => t.code === firstLeave.leave_type)) : null
            const isPast     = dateStr < today
            // หยุด/ทำงานนอกสถานที่อัตโนมัติตามเงื่อนไขสถานะพนักงาน — เสาร์/อาทิตย์มี 3 สถานะ
            // (ทำงานปกติ/หยุด/นอกสถานที่) เผื่อกรณี office หยุดอาทิตย์แต่เสาร์ต้องออกไปทำงานนอกสถานที่
            const dow = new Date(dateStr + 'T00:00:00Z').getUTCDay()
            const dayRule = dow === 6 ? statusType?.saturday_rule : dow === 0 ? statusType?.sunday_rule : undefined
            const mine = mode === 'mine'
            const isAutoOff     = mine
              ? ((dow === 6 || dow === 0) && weekendOff(dow)) || (!!holiday && holidayEntitled)
              : dayRule === 'OFF' || (!!holiday && !!statusType?.off_on_public_holiday)
            const isAutoOffsite = mine ? false : dayRule === 'OFFSITE'
            // โหมดวันหยุดของฉัน: วันที่ไม่ได้หยุดอะไรเลยจางลง (ไม่ใช่วันหยุด/ลา)
            const isMyDayOff = isApprOff || isPendOff || !!firstLeave || (mine && isAutoOff)

            // Cell background rules — easy to read at a glance
            let cellBg = '#fff'
            if (isAutoOffsite) cellBg = '#FAF5FF'
            if (isAutoOff)   cellBg = '#F0F9FF'
            if (holiday)     cellBg = '#FFF1F2'
            if (isApprOff)   cellBg = '#EAF2FF'
            if (isPendOff)   cellBg = '#FFFBEB'

            return (
              <button key={i} onClick={() => setSelDay(p => p === dateStr ? null : dateStr)}
                style={{
                  position: 'relative',
                  height: 72, borderRadius: 14, border: isSel ? '2.5px solid #1D6FE0'
                    : isApprOff ? '1.5px solid #93C5FD'
                    : isPendOff ? '1.5px dashed #FCD34D'
                    : '1px solid #EEF2F9',
                  cursor: 'pointer', background: cellBg,
                  display: 'flex', flexDirection: 'column', alignItems: 'center',
                  paddingTop: 7, paddingBottom: 5, gap: 3,
                  opacity: mine ? (isMyDayOff ? 1 : 0.4) : (isPast && !myOff && !myLeaves.length ? 0.45 : 1),
                  transition: 'all 0.12s', fontFamily: 'inherit',
                  boxShadow: isApprOff || isSel ? '0 2px 8px rgba(36,75,131,0.15)' : 'none',
                }}>

                {/* Date number */}
                <div style={{
                  width: 32, height: 32, borderRadius: '50%', fontSize: '1.05rem', fontWeight: 800,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  color: isToday ? '#fff' : holiday ? '#EF1D2B' : isApprOff ? '#1D4ED8' : '#0B1B4D',
                  background: isToday ? '#0B2A8A' : 'transparent',
                }}>{day}</div>

                {/* My day-off mark — big and clear */}
                {isApprOff && !firstLeave && (
                  <div style={{ fontSize: '0.78rem', color: '#1D6FE0', fontWeight: 800, lineHeight: 1 }}>หยุด</div>
                )}
                {isPendOff && !firstLeave && (
                  <div style={{ fontSize: '0.62rem', color: '#D97706', fontWeight: 700, lineHeight: 1 }}>รออนุมัติ</div>
                )}
                {isAutoOffsite && !isApprOff && !isPendOff && !firstLeave && (
                  <div style={{ fontSize: '0.58rem', color: '#9333EA', fontWeight: 700, lineHeight: 1, textAlign: 'center' }}>นอกสถานที่</div>
                )}
                {isAutoOff && !isAutoOffsite && !isApprOff && !isPendOff && !firstLeave && (
                  <div style={{ fontSize: '0.62rem', color: '#0284C7', fontWeight: 700, lineHeight: 1 }}>{mine ? (holiday ? 'นักขัตฯ' : 'หยุด') : 'หยุดประจำ'}</div>
                )}

                {/* Leave bar */}
                {firstLeave && lCfg && (
                  <div style={{ maxWidth: '92%', padding: '1px 7px', borderRadius: 99, background: `${lCfg.color}1F`, border: `1px solid ${lCfg.color}55`, color: lCfg.color, fontSize: '0.66rem', fontWeight: 800, lineHeight: 1.4, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', opacity: firstLeave.status === 'PENDING' ? 0.7 : 1 }}>
                    {lCfg.label}{myLeaves.length > 1 ? ` +${myLeaves.length - 1}` : ''}
                  </div>
                )}

                {/* เพื่อนร่วมงานหยุด/ลา — คนละสีกับของเรา (เตา/teal) กันสับสนว่าใครหยุด
                    (feedback 2026-09-30: "แยกสีไว้ว่าอันไหนเป็นของเพื่อน อันของเรา") */}
                {!mine && colCount > 0 && (
                  <div style={{ position: 'absolute', bottom: 4, left: 0, right: 0, display: 'flex', justifyContent: 'center', gap: 3 }}>
                    {colOffN > 0 && (
                      <span style={{ minWidth: 19, height: 19, borderRadius: 99, background: '#10B981', color: '#fff', fontSize: '0.7rem', fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1 }}>{colOffN}</span>
                    )}
                    {colLeaveN > 0 && (
                      <span style={{ minWidth: 19, height: 19, borderRadius: 99, background: '#F97316', color: '#fff', fontSize: '0.7rem', fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1 }}>{colLeaveN}</span>
                    )}
                  </div>
                )}
              </button>
            )
          })}
        </div>

        {mode === 'mine' && (() => {
          let offFixed = 0, holidayDays = 0, weekendDays = 0, leaveDays = 0
          for (let d = 1; d <= totalDays; d++) {
            const ds = toDateStr(month, d)
            const dw = new Date(ds + 'T00:00:00Z').getUTCDay()
            const hol = getHoliday(ds)
            const lv = getMyLeaves(ds).length > 0
            const booked = getMyOff(ds)?.status === 'APPROVED'
            if (lv) leaveDays++
            else if (booked) offFixed++
            else if (hol && holidayEntitled) holidayDays++
            else if ((dw === 6 || dw === 0) && weekendOff(dw)) weekendDays++
          }
          const chips = [
            { label: 'หยุดที่จอง', n: offFixed, c: '#1D6FE0', bg: '#EAF2FF' },
            { label: 'นักขัตฤกษ์', n: holidayDays, c: '#BE123C', bg: '#FFF1F2' },
            { label: 'เสาร์-อาทิตย์', n: weekendDays, c: '#0284C7', bg: '#F0F9FF' },
            { label: 'วันลา', n: leaveDays, c: '#7C3AED', bg: '#F5F3FF' },
          ]
          return (
            <div style={{ marginTop: 14, padding: '12px 14px', borderRadius: 18, background: '#fff', border: '1.5px solid #DCE8F8' }}>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontWeight: 800, color: '#0B1B4D', fontSize: '1rem' }}>สรุป {fmtMonthTH(month)}</span>
                <span style={{ fontWeight: 800, color: '#1D6FE0', fontSize: '1rem' }}>หยุด/ลารวม {offFixed + holidayDays + weekendDays + leaveDays} วัน</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                {chips.map(c => (
                  <div key={c.label} style={{ background: c.bg, borderRadius: 12, padding: '8px 4px', textAlign: 'center' }}>
                    <div style={{ fontSize: '1.2rem', fontWeight: 800, color: c.c, lineHeight: 1.1 }}>{c.n}</div>
                    <div style={{ fontSize: '0.68rem', color: c.c, fontWeight: 700, marginTop: 2 }}>{c.label}</div>
                  </div>
                ))}
              </div>
              {(!holidayEntitled && holidays.some(h => h.date.slice(0, 7) === month)) && (
                <div style={{ marginTop: 8, fontSize: '0.74rem', color: '#92400E', background: '#FEF3C7', borderRadius: 10, padding: '6px 10px' }}>สถานะพนักงานของคุณไม่ได้หยุดวันนักขัตฤกษ์ — วันนักขัตฤกษ์ไม่นับเป็นวันหยุด</div>
              )}
            </div>
          )
        })()}

        {/* Legend */}
        <div style={{ display: 'flex', gap: '10px 16px', marginTop: 14, flexWrap: 'wrap', justifyContent: 'center', padding: '14px 12px', borderRadius: 20, background: '#F5F9FF', border: '1.5px solid #DCE8F8' }}>
          {[
            { bg: '#EAF2FF', border: '2px solid #93C5FD', label: 'วันหยุดของฉัน' },
            { bg: '#FFFBEB', border: '1.5px dashed #FCD34D', label: 'รออนุมัติ' },
            { bg: '#fff', border: '1.5px solid #e5e7eb', label: 'วันทำงาน', dot: '#3B82F6' },
            { bg: '#FFF1F2', border: '1px solid #fecdd3', label: 'วันหยุดราชการ' },
            ...(mode === 'all' ? [
              { bg: '#10B981', border: '1.5px solid #10B981', label: 'เพื่อนร่วมงานหยุด (จำนวนคน)' },
              { bg: '#F97316', border: '1.5px solid #F97316', label: 'เพื่อนร่วมงานลา (จำนวนคน)' },
            ] : []),
            ...(mode === 'mine' ? [{ bg: '#F0F9FF', border: '1.5px solid #BAE6FD', label: 'หยุดสุดสัปดาห์' }] : []),
            ...(mode === 'all' && statusType ? [
              { bg: '#F0F9FF', border: '1.5px solid #BAE6FD', label: 'หยุดประจำ (ตามสถานะ)' },
              { bg: '#FAF5FF', border: '1.5px solid #E9D5FF', label: 'ทำงานนอกสถานที่ (ตามสถานะ)' },
            ] : []),
          ].map((it, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <div style={{ width: 20, height: 20, borderRadius: 6, background: it.bg, border: it.border, flexShrink: 0 }} />
              <span style={{ fontSize: '0.8rem', color: '#475569', fontWeight: 500 }}>{it.label}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Selected day detail card */}
      {selDay && (
        <div style={{ marginBottom: 20, background: '#fff', borderRadius: 26, padding: 8, border: '2px solid #CFE0FA', boxShadow: '0 10px 30px rgba(59,130,246,0.18)' }}>
          <div style={{ position: 'relative', overflow: 'hidden', display: 'flex', alignItems: 'center', gap: 14, padding: '16px 14px', borderRadius: 20, background: 'linear-gradient(180deg, #DDEBFF, #EEF5FF)', marginBottom: 8 }}>
            <span aria-hidden="true" style={{ position: 'absolute', right: -20, bottom: -26, width: 120, height: 60, borderRadius: '50%', background: 'rgba(255,255,255,0.8)' }} />
            <div style={{ position: 'relative', width: 58, height: 58, borderRadius: 16, background: '#fff', boxShadow: '0 4px 12px rgba(29,111,224,0.25)', overflow: 'hidden', flexShrink: 0 }}>
              <div style={{ height: 18, background: '#2F7BF0' }} />
              <div style={{ textAlign: 'center', fontWeight: 800, fontSize: '1.45rem', color: '#1D6FE0', lineHeight: '38px' }}>{Number(selDay.slice(8, 10))}</div>
            </div>
            <div style={{ position: 'relative', minWidth: 0 }}>
              <div style={{ fontWeight: 800, fontSize: '1.15rem', color: '#0B1B4D' }}>{fmtDateFull(selDay)}</div>
              <div style={{ fontSize: '0.88rem', color: '#1D6FE0', fontWeight: 700, marginTop: 2 }}>{selEmpty ? 'ไม่มีกำหนดการวันนี้' : 'สรุปวันหยุด/ลาของวันนี้'}</div>
            </div>
          </div>
          <div style={{ padding: '4px 6px 8px' }}>

          {selEmpty && (
            <div style={{ textAlign: 'center', padding: '16px 0' }}>
              <Calendar size={32} color="#D1D5DB" style={{ marginBottom: 6 }} />
              <div style={{ fontSize: '0.82rem', color: '#6B7280' }}>ไม่มีกำหนดการในวันนี้</div>
              <button onClick={onBooking} style={{ marginTop: 12, padding: '8px 20px', borderRadius: 20, border: 'none', background: '#F4F6F9', color: '#244B83', fontSize: '0.8rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
                จองวันหยุดวันนี้ →
              </button>
            </div>
          )}

          {mode === 'mine' && selWeekendOff && (
            <div style={{ marginBottom: 10, padding: '10px 14px', borderRadius: 12, background: '#F0F9FF', border: '1px solid #BAE6FD', fontSize: '0.85rem', color: '#0369A1', fontWeight: 700 }}>
              {selDow === 6 ? 'วันเสาร์' : 'วันอาทิตย์'} — เป็นวันหยุดตามสิทธิ์ของคุณ
            </div>
          )}
          {mode === 'mine' && selHol && !holidayEntitled && (
            <div style={{ marginBottom: 10, padding: '10px 14px', borderRadius: 12, background: '#FEF3C7', border: '1px solid #FCD34D', fontSize: '0.8rem', color: '#92400E', fontWeight: 600 }}>
              สถานะพนักงานของคุณไม่ได้หยุดวันนักขัตฤกษ์ — วันนี้ไม่นับเป็นวันหยุด
            </div>
          )}

          {selHol && (
            <div style={{ marginBottom: 10, padding: '10px 14px', borderRadius: 12, background: '#FFF1F2', border: '1px solid #fecdd3', fontSize: '0.85rem', color: '#BE123C', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Flag size={15} /> {selHol.name}
            </div>
          )}

          {selMyOff && (() => {
            const s = STATUS_CFG[selMyOff.status]
            return (
              // กดการ์ดนี้ทั้งใบ → ไปแท็บ "จองหยุด" เลย (feedback 2026-09-15: "กด
              // จาก [ปฏิทิน] แล้วไปยังหน้าจองหยุดในเดือนนั้นๆ เลย") — เก็บ inline
              // detail (สลับกับใคร/สถานะ) ไว้ก่อนเผื่ออยากดูก่อนตัดสินใจกดต่อ
              <button onClick={onBooking} style={{
                width: '100%', textAlign: 'left', fontFamily: 'inherit', cursor: 'pointer',
                marginBottom: 8, display: 'flex', flexDirection: 'column', gap: 8,
                padding: '12px 14px', borderRadius: 12, background: '#F4F6F9', border: '1.5px solid #B2C0D4',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <Palmtree size={22} color="#244B83" />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 700, color: '#1A2B3C', fontSize: '0.88rem' }}>วันหยุดประจำ</div>
                    <div style={{ fontSize: '0.7rem', color: '#244B83', marginTop: 1 }}>แตะเพื่อไปหน้าจองหยุดเดือนนี้ →</div>
                  </div>
                  <span style={{ fontSize: '0.72rem', fontWeight: 700, color: s.color, background: s.bg, padding: '3px 10px', borderRadius: 99, flexShrink: 0 }}>{s.label}</span>
                </div>
                {selMyOff.swapped_with && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: '0.75rem', color: '#7C3AED', background: '#F5F3FF', border: '1px solid #DDD6FE', borderRadius: 8, padding: '5px 9px' }}>
                    <Repeat size={12} /> สลับวันหยุดกับ <b>{selMyOff.swapped_with}</b> แล้ว
                  </div>
                )}
              </button>
            )
          })()}

          {selLeaves.map(lr => {
            const cfg = lr.leave_type === 'OTHER' && (lr as any).custom_type ? { label: (lr as any).custom_type.name, color: (lr as any).custom_type.color } : DISPLAY_LEAVE_TYPES.find(t => t.code === lr.leave_type)
            const s   = STATUS_CFG[lr.status]
            if (!cfg) return null
            return (
              <div key={lr.id} style={{ marginBottom: 8, display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 12, background: `${cfg.color}10`, border: `1.5px solid ${cfg.color}30` }}>
                <CalendarDays size={22} color={cfg.color} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 700, color: '#1A2B3C', fontSize: '0.88rem' }}>{cfg.label}</div>
                  {lr.reason && <div style={{ fontSize: '0.73rem', color: '#6B7280', marginTop: 1 }}>{lr.reason}</div>}
                </div>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: s.color, background: s.bg, padding: '3px 10px', borderRadius: 99 }}>{s.label}</span>
              </div>
            )
          })}

          {/* เพื่อนร่วมงาน — สีเตา (teal) แยกจากโทนน้ำเงิน/สีประเภทลาของเราด้านบน
              ไม่โชว์เหตุผลการลาของเพื่อน (เรื่องส่วนตัวของแต่ละคน) */}
          {selColOff.length > 0 && (
            <div style={{ marginTop: selMyOff || selLeaves.length ? 12 : 0 }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#0D9488', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 5 }}>
                <Users size={15} /> เพื่อนร่วมงานหยุดวันนี้ ({selColOff.length})
              </div>
              {selColOff.map((o, i) => (
                <div key={o.id} style={{ marginBottom: 6, display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', borderRadius: 18, background: '#F4FBF8', border: '1px solid #CBEFE0' }}>
                  <ColleagueAvatar name={o.employee.nickname || o.employee.first_name} photoUrl={o.employee.photo_url} seed={i} />
                  <span style={{ flex: 1, fontSize: '0.82rem', fontWeight: 600, color: '#134E4A' }}>{o.employee.nickname || `${o.employee.first_name} ${o.employee.last_name}`}{o.same_branch === false && o.employee.branch?.name && <small style={{ display: 'block', fontWeight: 500, color: '#5B7F7B' }}>{o.employee.branch.name}</small>}</span>
                  <span style={{ fontSize: '0.8rem', color: '#0F9D6B', fontWeight: 800, background: '#DDF7EC', padding: '6px 12px', borderRadius: 99 }}>วันหยุดประจำ</span>
                </div>
              ))}
            </div>
          )}

          {selColLeaves.length > 0 && (
            <div style={{ marginTop: selMyOff || selLeaves.length || selColOff.length ? 12 : 0 }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#C2410C', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 5 }}>
                <CalendarDays size={15} /> เพื่อนร่วมงานลาวันนี้ ({selColLeaves.length})
              </div>
              {selColLeaves.map((l, i) => {
                const cfg = colleagueLeaveCfg(l)
                return (
                  <div key={l.id} style={{ marginBottom: 6, display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', borderRadius: 18, background: '#FFF7ED', border: '1px solid #FED7AA' }}>
                    <ColleagueAvatar name={l.employee.nickname || l.employee.first_name} photoUrl={l.employee.photo_url} seed={i} />
                    <span style={{ flex: 1, fontSize: '0.82rem', fontWeight: 600, color: '#7C2D12' }}>{l.employee.nickname || `${l.employee.first_name} ${l.employee.last_name}`}{l.same_branch === false && l.employee.branch?.name && <small style={{ display: 'block', fontWeight: 500, color: '#9A6A4F' }}>{l.employee.branch.name}</small>}</span>
                    <span style={{ fontSize: '0.74rem', fontWeight: 800, color: cfg.color, background: `${cfg.color}1F`, border: `1px solid ${cfg.color}55`, padding: '4px 10px', borderRadius: 99, whiteSpace: 'nowrap' }}>{cfg.label}{cfg.period ? ` · ${cfg.period}` : ''}</span>
                  </div>
                )
              })}
            </div>
          )}
          </div>
        </div>
      )}

      {/* ── Recent requests ──────────────────────────────────── */}
      <div>
        <div style={{ fontWeight: 700, fontSize: '0.82rem', color: '#6B7280', marginBottom: 10, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
          ประวัติการขอลาล่าสุด
        </div>
        {requests.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '20px 0', color: '#6B7280', fontSize: '0.82rem' }}>
            ยังไม่มีประวัติการลา
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {requests.slice(0, 5).map(r => {
              const s   = STATUS_CFG[r.status]
              const cfg = r.leave_type === 'OTHER' && (r as any).custom_type ? { label: (r as any).custom_type.name, color: (r as any).custom_type.color } : DISPLAY_LEAVE_TYPES.find(t => t.code === r.leave_type)
              return (
                <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', background: '#fff', borderRadius: 14, border: '1px solid #E6ECF4', boxShadow: '0 1px 4px rgba(0,0,0,0.04)' }}>
                  <div style={{ width: 40, height: 40, borderRadius: 12, background: `${cfg?.color ?? '#94A3B8'}18`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <CalendarDays size={19} color={cfg?.color ?? '#94A3B8'} />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: '0.88rem', color: '#1A2B3C' }}>{cfg?.label ?? r.leave_type}</div>
                    <div style={{ fontSize: '0.73rem', color: '#6B7280', marginTop: 2 }}>
                      {r.start_date === r.end_date ? fmtDateFull(r.start_date) : `${fmtDateFull(r.start_date)} – ${fmtDateFull(r.end_date)}`}
                      {leavePeriodBadge(r) ? ` · ${leavePeriodBadge(r)}` : ''} · {r.days} วัน
                    </div>
                  </div>
                  <span style={{ fontSize: '0.7rem', fontWeight: 700, color: s.color, background: s.bg, padding: '3px 10px', borderRadius: 99, whiteSpace: 'nowrap' }}>{s.label}</span>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// Weekly Off Booking Tab
// ═══════════════════════════════════════════════════════════════════════════════

const DISPLAY_TO_DOW = [1, 2, 3, 4, 5, 6, 0]  // display col (Mon→Sun) → backend day_of_week
const DAYS_DISPLAY   = ['จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส', 'อา']

function getThisWeekMonday(): string {
  const bkk = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }))
  const dow  = bkk.getDay()
  bkk.setDate(bkk.getDate() + (dow === 0 ? -6 : 1 - dow))
  return `${bkk.getFullYear()}-${pad(bkk.getMonth() + 1)}-${pad(bkk.getDate())}`
}
function addWeeks(mondayStr: string, n: number): string {
  const d = new Date(mondayStr + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n * 7)
  return d.toISOString().slice(0, 10)
}
function getWeekDays(mondayStr: string): string[] {
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(mondayStr + 'T00:00:00Z')
    d.setUTCDate(d.getUTCDate() + i)
    return d.toISOString().slice(0, 10)
  })
}
function fmtWeekRange(mondayStr: string): string {
  const days = getWeekDays(mondayStr)
  const m0 = new Date(days[0] + 'T00:00:00Z')
  const m6 = new Date(days[6] + 'T00:00:00Z')
  if (m0.getUTCMonth() === m6.getUTCMonth()) {
    return `${m0.getUTCDate()}–${m6.getUTCDate()} ${MONTHS_TH[m0.getUTCMonth()]} ${m0.getUTCFullYear() + 543}`
  }
  return `${m0.getUTCDate()} ${MONTHS_TH[m0.getUTCMonth()]} – ${m6.getUTCDate()} ${MONTHS_TH[m6.getUTCMonth()]} ${m6.getUTCFullYear() + 543}`
}

// ═══════════════════════════════════════════════════════════════════════════════
// Monthly Batch Booking Tab (weekly_off_mode = MONTHLY_BATCH)
// ต้องเลือกให้ครบทุกสัปดาห์ของเดือนก่อนถึงจะส่งคำขอได้ (all-or-nothing)
// ═══════════════════════════════════════════════════════════════════════════════

function getTodayStr(): string {
  const bkk = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }))
  return `${bkk.getFullYear()}-${pad(bkk.getMonth() + 1)}-${pad(bkk.getDate())}`
}
function getMondayOfDate(dateStr: string): string {
  const d = new Date(dateStr + 'T00:00:00Z')
  const day = d.getUTCDay()
  d.setUTCDate(d.getUTCDate() + (day === 0 ? -6 : 1 - day))
  return d.toISOString().slice(0, 10)
}
function addDaysStr(dateStr: string, n: number): string {
  const d = new Date(dateStr + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
// ทุกสัปดาห์ (Monday) ของเดือนนี้ — ไม่กรองอะไร ใช้สำหรับ match ประวัติที่ส่งไปแล้ว
// (รวมสัปดาห์ที่ผ่านไปแล้ว เพื่อให้ยังเห็น record เก่าในเดือนนี้ครบ)
function getAllWeeksOfMonth(month: string): string[] {
  const days = getDaysInMonth(month)
  const mondays = new Set<string>()
  for (let day = 1; day <= days; day++) mondays.add(getMondayOfDate(toDateStr(month, day)))
  return [...mondays].sort()
}
// จำนวนช่องของตารางปฏิทิน (อา-ส) — ต้องพอทั้งวันทุกวันของเดือน และทุกสัปดาห์ (จ-อา) ที่แตะเดือนนี้
// นับสัปดาห์แบบ จ-อา อย่างเดียวไม่พอ: เดือนที่วันสุดท้ายเป็นวันอาทิตย์ (เช่น 31 ม.ค. 2570) จะขาดแถวสุดท้าย
function getGridCells(month: string): number {
  const rows = Math.ceil((getFirstDow(month) + getDaysInMonth(month)) / 7)
  return Math.max(rows, getAllWeeksOfMonth(month).length) * 7
}
// สัปดาห์ที่ "ต้องเลือกให้ครบ" ในตัวเลือกปฏิทิน — ไม่นับสัปดาห์ที่ผ่านไปแล้วทั้งสัปดาห์
// (ถ้านับ ผู้ใช้จะติด deadlock: สัปดาห์ที่ผ่านไปแล้วทุกวันถูก disable จาก isPast
// แต่ requiredWeeks ยังนับรวมอยู่ → ไม่มีทางเลือกให้ครบ (0/6) ได้เลยถ้าเปิดดูกลางเดือน)
// สัปดาห์ปัจจุบัน (ที่ยังไม่จบ) ยังนับรวมอยู่ — เลือกได้แค่วันที่เหลือของสัปดาห์นั้น
function getWeeksOfMonth(month: string, todayStr: string): string[] {
  return getAllWeeksOfMonth(month).filter(monday => addDaysStr(monday, 6) >= todayStr)
}

// ── ขอสลับวันหยุดกับเพื่อน (self-service, feedback 2026-09-14) ────────────────
// เลือกเพื่อนที่มีวันหยุด "อนุมัติแล้ว" ในสาขา/เดือนเดียวกัน (colleagues จาก
// month-view คัดกรอง status === 'APPROVED' — เพื่อนที่ยังรอพิจารณาสลับไม่ได้)
// ส่งคำขอไปแล้วต้องรอเพื่อนกดยอมรับก่อน ถึงจะสลับจริง (ดู SwapRequestsPanel)
// ── ขอเปลี่ยนวันหยุดที่อนุมัติแล้ว ─────────────────────────────────────────────
// วันที่แอดมินอนุมัติแล้วพนักงานแก้/ลบเองไม่ได้ (เดิมกด "แก้ไขวันที่จอง" แล้วลบวันที่อนุมัติทิ้งหมดเดือน) — ต้องขอเปลี่ยนให้แอดมินอนุมัติ:
//   ขั้น 1 แสดงวันที่เคยจองและอนุมัติแล้ว ให้เลือกว่าจะเปลี่ยนวันไหน → ขั้น 2 เลือกวันใหม่ → ส่งคำขอ (วันเดิมยังอยู่จนกว่าแอดมินจะอนุมัติ)
function ChangeDaySheet({ employeeId, items, bookedDates, startMonth, todayStr, preselect, onClose }: {
  employeeId: string; items: WeeklyOffRecord[]; bookedDates: Set<string>; startMonth: string; todayStr: string; preselect?: WeeklyOffRecord; onClose: () => void
}) {
  const qc = useQueryClient()
  // preselect = กดมาจากปุ่มของวันนั้นโดยตรง (ข้ามขั้นเลือกวันที่จะเปลี่ยน)
  const [target, setTarget] = useState<WeeklyOffRecord | null>(preselect ?? null)
  const [vMonth, setVMonth] = useState(preselect ? resolveDate(preselect.week_start, preselect.day_of_week).slice(0, 7) : startMonth)
  const [newDate, setNewDate] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  const oldDate = target ? resolveDate(target.week_start, target.day_of_week) : ''
  const sendMutation = useMutation({
    mutationFn: () => api.post('/employee/weekly-off/change', { request_id: target!.id, new_date: newDate }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-history'] })
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-view'] })
      setDone(true)
    },
    onError: (err: any) => setErrorMsg(err.response?.data?.error?.message ?? 'เกิดข้อผิดพลาด กรุณาลองใหม่'),
  })

  function moveMonth(delta: number) {
    const [y, m] = vMonth.split('-').map(Number)
    const d = new Date(y, m - 1 + delta, 1)
    setVMonth(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`)
  }

  return (
    <BottomSheet onClose={onClose}>
      {done ? (
        <div style={{ padding: '18px 0', textAlign: 'center' }}>
          <CheckCircle2 size={36} color="#16A34A" style={{ marginBottom: 8 }} />
          <div style={{ fontWeight: 800, color: '#16A34A', fontSize: '1rem' }}>ส่งคำขอเปลี่ยนวันแล้ว</div>
          <div style={{ fontSize: '0.8rem', color: '#6B7280', marginTop: 6, lineHeight: 1.6 }}>
            วันเดิม {fmtDateFull(oldDate)} <b>ยังใช้ได้อยู่</b> จนกว่าแอดมินจะอนุมัติ<br />เมื่ออนุมัติแล้วจึงเปลี่ยนเป็น {fmtDateFull(newDate!)}
          </div>
          <button onClick={onClose} style={{ marginTop: 16, padding: '10px 28px', borderRadius: 12, border: 'none', background: COLOR.primary, color: '#fff', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>ตกลง</button>
        </div>
      ) : !target ? (
        <>
          <div style={{ fontWeight: 800, fontSize: '1rem', color: '#1A2B3C', marginBottom: 4 }}>แก้ไขวันที่จอง</div>
          <div style={{ fontSize: '0.78rem', color: '#6B7280', marginBottom: 14, lineHeight: 1.5 }}>
            นี่คือวันหยุดที่คุณจองไว้และแอดมินอนุมัติแล้ว เลือกวันที่ต้องการเปลี่ยน — การเปลี่ยนต้องรอแอดมินอนุมัติ ระหว่างนั้นวันเดิมยังใช้ได้ตามปกติ
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '50vh', overflowY: 'auto' }}>
            {items.map(r => (
              <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', border: '1px solid #BBF7D0', background: '#F0FDF4', borderRadius: 12 }}>
                <Palmtree size={20} color="#16A34A" />
                <div style={{ flex: 1, fontWeight: 700, fontSize: '0.85rem', color: '#1A2B3C' }}>{fmtDateFull(resolveDate(r.week_start, r.day_of_week))}</div>
                <button onClick={() => { setTarget(r); setNewDate(null); setErrorMsg(null); setVMonth(resolveDate(r.week_start, r.day_of_week).slice(0, 7)) }}
                  style={{ padding: '7px 14px', borderRadius: 10, border: 'none', background: COLOR.primary, color: '#fff', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 }}>
                  เปลี่ยนวันนี้
                </button>
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <div style={{ fontWeight: 800, fontSize: '1rem', color: '#1A2B3C', marginBottom: 4 }}>เลือกวันใหม่</div>
          <div style={{ fontSize: '0.8rem', color: '#6B7280', marginBottom: 12 }}>เปลี่ยนจาก <b style={{ color: '#16A34A' }}>{fmtDateFull(oldDate)}</b> ไปเป็น...</div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <button onClick={() => moveMonth(-1)} style={{ width: 34, height: 34, borderRadius: 10, border: '1px solid #E5E7EB', background: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><ChevronLeft size={16} /></button>
            <div style={{ fontWeight: 800, fontSize: '0.88rem', color: '#1A2B3C' }}>{fmtMonthTH(vMonth)}</div>
            <button onClick={() => moveMonth(1)} style={{ width: 34, height: 34, borderRadius: 10, border: '1px solid #E5E7EB', background: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><ChevronRight size={16} /></button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4 }}>
            {['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'].map(d => <div key={d} style={{ textAlign: 'center', fontSize: '0.68rem', fontWeight: 700, color: '#9CA3AF', padding: '2px 0' }}>{d}</div>)}
            {Array.from({ length: getFirstDow(vMonth) }).map((_, i) => <div key={`b${i}`} />)}
            {Array.from({ length: getDaysInMonth(vMonth) }, (_, i) => i + 1).map(d => {
              const ds = `${vMonth}-${pad(d)}`
              const isOld = ds === oldDate
              const blocked = ds < todayStr || bookedDates.has(ds)
              const sel = newDate === ds
              return (
                <button key={d} disabled={blocked || isOld} onClick={() => { setNewDate(ds); setErrorMsg(null) }}
                  style={{
                    height: 40, borderRadius: 10, fontFamily: 'inherit', fontSize: '0.85rem', fontWeight: 700, padding: 0,
                    border: `1.5px solid ${sel ? COLOR.primary : isOld ? '#86EFAC' : '#E5E7EB'}`,
                    background: sel ? COLOR.primary : isOld ? '#DCFCE7' : '#fff',
                    color: sel ? '#fff' : isOld ? '#16A34A' : blocked ? '#D1D5DB' : '#374151',
                    cursor: blocked || isOld ? 'not-allowed' : 'pointer',
                  }}>
                  {d}
                </button>
              )
            })}
          </div>
          <div style={{ fontSize: '0.68rem', color: '#9CA3AF', marginTop: 8 }}>เขียว = วันเดิมที่จะเปลี่ยน · เทา = เลือกไม่ได้ (ผ่านมาแล้ว หรือมีวันหยุดอยู่แล้ว)</div>
          {errorMsg && (
            <div style={{ marginTop: 12, padding: '10px 14px', borderRadius: 10, background: '#FEF2F2', color: '#DC2626', fontSize: '0.8rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
              <AlertTriangle size={14} /> {errorMsg}
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
            <button onClick={() => { setTarget(null); setErrorMsg(null) }} style={{ flex: 1, padding: '11px', borderRadius: 12, border: '1px solid #E5E7EB', background: '#fff', color: '#374151', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>ย้อนกลับ</button>
            <button onClick={() => sendMutation.mutate()} disabled={!newDate || sendMutation.isPending}
              style={{ flex: 2, padding: '11px', borderRadius: 12, border: 'none', background: COLOR.primary, color: '#fff', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', opacity: newDate ? 1 : 0.5 }}>
              {sendMutation.isPending ? 'กำลังส่ง...' : 'ส่งคำขอเปลี่ยนวัน (รอแอดมินอนุมัติ)'}
            </button>
          </div>
        </>
      )}
    </BottomSheet>
  )
}

function SwapPickerSheet({ employeeId, month, requesterOffId, onClose }: {
  employeeId: string; month: string; requesterOffId: string; onClose: () => void
}) {
  const qc = useQueryClient()
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)

  const colleagueQ = useQuery<{ own: WeeklyOffRecord[]; colleagues: ColleagueOff[]; colleagueLeaves: ColleagueLeave[] }>({
    queryKey: ['employee', 'weekly-off-view', employeeId, month],
    queryFn:  () => api.get('/employee/weekly-off/month-view', { params: { employeeId, month } }).then((r: any) => r.data.data),
  })
  const eligible = (colleagueQ.data?.colleagues ?? []).filter(c => c.status === 'APPROVED' && c.same_branch !== false)

  const swapMutation = useMutation({
    mutationFn: (targetOffId: string) => api.post('/employee/weekly-off/swap-requests', {
      employee_id: employeeId, requester_off_id: requesterOffId, target_off_id: targetOffId,
    }),
    onSuccess: (_data, targetOffId) => {
      setSentTo(targetOffId)
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-swap-requests'] })
    },
    onError: (err: any) => {
      const code = err.response?.data?.error?.code
      setErrorMsg(
        code === 'ALREADY_PENDING' ? 'มีคำขอสลับที่รอตอบรับผูกกับวันนี้อยู่แล้ว' :
        code === 'NOT_APPROVED'    ? 'สลับได้เฉพาะวันหยุดที่อนุมัติแล้วทั้งคู่' :
        'เกิดข้อผิดพลาด กรุณาลองใหม่'
      )
    },
  })

  return (
    <BottomSheet onClose={onClose}>
      <div style={{ fontWeight: 800, fontSize: '1rem', color: '#1A2B3C', marginBottom: 4 }}>ขอสลับวันหยุดกับเพื่อน</div>
      <div style={{ fontSize: '0.78rem', color: '#6B7280', marginBottom: 16 }}>
        เลือกเพื่อนที่มีวันหยุดอนุมัติแล้ว เพื่อขอสลับวันกัน — ต้องรอเพื่อนกดยอมรับก่อนถึงจะสลับจริง
      </div>

      {sentTo ? (
        <div style={{ padding: '16px 0', textAlign: 'center' }}>
          <CheckCircle2 size={32} color="#16A34A" style={{ marginBottom: 8 }} />
          <div style={{ fontWeight: 700, color: '#16A34A' }}>ส่งคำขอแล้ว</div>
          <div style={{ fontSize: '0.8rem', color: '#6B7280', marginTop: 4 }}>รอเพื่อนตอบรับ</div>
        </div>
      ) : eligible.length === 0 ? (
        <div style={{ padding: '24px 0', textAlign: 'center', color: '#9CA3AF', fontSize: '0.85rem' }}>
          {colleagueQ.isLoading ? 'กำลังโหลด...' : 'ยังไม่มีเพื่อนในสาขาที่มีวันหยุดอนุมัติแล้วในเดือนนี้'}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '50vh', overflowY: 'auto' }}>
          {eligible.map(c => (
            <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', border: '1px solid #E5E7EB', borderRadius: 12 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: '0.85rem', color: '#1A2B3C' }}>{c.employee.nickname || `${c.employee.first_name} ${c.employee.last_name}`}</div>
                <div style={{ fontSize: '0.75rem', color: '#6B7280' }}>{fmtDateFull(resolveDate(c.week_start, c.day_of_week))}</div>
              </div>
              <button onClick={() => swapMutation.mutate(c.id)} disabled={swapMutation.isPending}
                style={{ padding: '6px 14px', borderRadius: 10, border: 'none', background: COLOR.primary, color: '#fff', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 }}>
                ขอสลับ
              </button>
            </div>
          ))}
        </div>
      )}

      {errorMsg && (
        <div style={{ marginTop: 12, padding: '10px 14px', borderRadius: 10, background: '#FEF2F2', color: '#DC2626', fontSize: '0.8rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
          <AlertTriangle size={14} /> {errorMsg}
        </div>
      )}
    </BottomSheet>
  )
}

// ── คำขอสลับที่เกี่ยวกับตัวเอง (ขอไป/มีคนขอมา) ────────────────────────────────
// แสดงตลอดที่อยู่บนสุดของโหมด "วันหยุดประจำ" ไม่ผูกกับเดือน/สัปดาห์ที่กำลังดูอยู่
// เพราะคำขอสลับอาจข้ามเดือนได้ (เช่นจองไว้ปลายเดือนนี้ ขอสลับกับต้นเดือนหน้า)
function SwapRequestsPanel({ employeeId }: { employeeId: string }) {
  const qc = useQueryClient()
  const [busyId, setBusyId] = useState<string | null>(null)
  // เดิมกด "ยอมรับ" แล้วเงียบถ้า backend ปฏิเสธ (เช่นชนกับวันหยุดอื่นที่ตัวเองมีอยู่แล้ว)
  // ผู้ใช้เห็นว่าปุ่มกดไม่ติด งง — ต้องโชว์เหตุผลให้ชัด (feedback 2026-09-14)
  const [errorById, setErrorById] = useState<Record<string, string>>({})

  const { data: requests = [] } = useQuery<SwapRequestRow[]>({
    queryKey: ['employee', 'weekly-off-swap-requests', employeeId],
    queryFn:  () => api.get('/employee/weekly-off/swap-requests', { params: { employeeId } }).then((r: any) => r.data.data),
    enabled:  !!employeeId,
    refetchInterval: 30000, // เพื่อนอาจตอบรับระหว่างที่เปิดหน้าค้างไว้
  })

  const respondMutation = useMutation({
    mutationFn: ({ id, accept }: { id: string; accept: boolean }) =>
      api.post(`/employee/weekly-off/swap-requests/${id}/respond`, { employee_id: employeeId, accept }),
    onError: (err: any, { id }) => {
      const code = err.response?.data?.error?.code
      setErrorById(m => ({
        ...m,
        [id]: code === 'CONFLICT'     ? 'สลับไม่ได้ — คุณมีวันหยุดวันนั้นอยู่แล้ว (ชนกับที่จองไว้)' :
              code === 'NOT_APPROVED' ? 'สลับไม่ได้ — วันหยุดฝั่งใดฝั่งหนึ่งไม่ใช่สถานะอนุมัติแล้ว' :
              code === 'NOT_PENDING'  ? 'คำขอนี้ถูกตอบไปแล้ว' :
              'เกิดข้อผิดพลาด กรุณาลองใหม่',
      }))
    },
    onSettled: () => {
      setBusyId(null)
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-swap-requests'] })
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-history'] })
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-view'] })
    },
  })

  const incoming = requests.filter(r => r.status === 'PENDING' && r.target.id === employeeId)
  const outgoing = requests.filter(r => r.status === 'PENDING' && r.requester.id === employeeId)
  if (incoming.length === 0 && outgoing.length === 0) return null

  return (
    <div style={{ marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
      {incoming.map(r => {
        const name = r.requester.nickname || `${r.requester.first_name} ${r.requester.last_name}`
        return (
          <div key={r.id} style={{ padding: '12px 14px', borderRadius: 14, background: '#F5F3FF', border: '1px solid #DDD6FE' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
              <Repeat size={14} color="#7C3AED" />
              <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#5B21B6' }}>คำขอสลับวันหยุด</span>
            </div>
            <div style={{ fontSize: '0.82rem', color: '#374151', marginBottom: 10 }}>
              <b>{name}</b> ขอสลับวันหยุด <b>{r.target_date ? fmtDateFull(r.target_date) : '—'}</b> ของคุณ กับวันหยุด <b>{r.requester_date ? fmtDateFull(r.requester_date) : '—'}</b> ของเขา
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => { setBusyId(r.id); setErrorById(m => ({ ...m, [r.id]: '' })); respondMutation.mutate({ id: r.id, accept: true }) }} disabled={busyId === r.id}
                style={{ flex: 1, padding: '8px', borderRadius: 10, border: 'none', background: '#16A34A', color: '#fff', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                <Check size={14} /> ยอมรับ
              </button>
              <button onClick={() => { setBusyId(r.id); setErrorById(m => ({ ...m, [r.id]: '' })); respondMutation.mutate({ id: r.id, accept: false }) }} disabled={busyId === r.id}
                style={{ flex: 1, padding: '8px', borderRadius: 10, border: '1px solid #DC2626', background: 'transparent', color: '#DC2626', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                <X size={14} /> ปฏิเสธ
              </button>
            </div>
            {errorById[r.id] && (
              <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 10, background: '#FEF2F2', color: '#DC2626', fontSize: '0.76rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                <AlertTriangle size={13} /> {errorById[r.id]}
              </div>
            )}
          </div>
        )
      })}
      {outgoing.map(r => {
        const name = r.target.nickname || `${r.target.first_name} ${r.target.last_name}`
        return (
          <div key={r.id} style={{ padding: '10px 14px', borderRadius: 14, background: '#FFFBEB', border: '1px solid #FDE68A', fontSize: '0.8rem', color: '#92400E', display: 'flex', alignItems: 'center', gap: 6 }}>
            <Loader2 size={13} /> รอ <b>{name}</b> ตอบรับคำขอสลับวันหยุด
          </div>
        )
      })}
    </div>
  )
}

function MonthlyBatchBooking({ employeeId, branchId, initialMonth }: { employeeId: string; branchId: string; initialMonth?: string | null }) {
  const qc = useQueryClient()
  const employee = useAuthStore(s => s.employee)
  const todayStr  = getTodayStr()
  const thisMonth = todayStr.slice(0, 7)
  const [month, setMonth] = useState(initialMonth || thisMonth)
  // โหมดโควต้า (มี employee_status_type): key = dateStr เอง, เลือกวันไหนก็ได้ไม่เกินโควต้า
  // โหมดเดิม (ไม่มีสถานะพนักงานผูก): key = mondayISO, บังคับ 1 วัน/สัปดาห์ให้ครบทุกสัปดาห์
  const [picks, setPicks] = useState<Record<string, string>>({})
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [swapPickerFor, setSwapPickerFor] = useState<string | null>(null) // WeeklyOffRequest.id ที่กำลังจะขอสลับ
  const [changeSheet, setChangeSheet] = useState(false) // เปิดหน้าเลือกวันที่จะขอเปลี่ยน
  // วันที่แตะล่าสุด — โชว์รายชื่อเพื่อนที่จองวันนั้นไปก่อนแล้วเฉพาะวันนี้วันเดียว
  // (ไม่โชว์ยาวทั้งเดือน เพราะถ้าพนักงานเยอะ list จะไหลยาวเกินไป — feedback 2026-09-15)
  const [viewDate, setViewDate] = useState<string | null>(null)

  // โควต้าจอง/เดือน — resolve จาก cascade 6 ชั้น ฝั่ง server (default 5) · ทุกคนเป็นโหมดโควต้า
  // poolMode: สถานะแบบ "โควต้า = จำนวนเสาร์-อาทิตย์ของเดือน" — โควต้าเปลี่ยนตามเดือนที่ดู · ไม่จองก็หยุดเสาร์-อาทิตย์ แต่ถ้าจองต้องจองให้ครบ
  const poolMode = employee?.off_quota_mode === 'WEEKENDS_IN_MONTH'
  const quota    = poolMode ? countWeekendDays(month) : (employee?.booking_quota ?? employee?.employee_status_type?.monthly_off_quota ?? 5)
  const hasQuota = true

  const requiredWeeks = getWeeksOfMonth(month, todayStr)
  const daysInMonth   = getDaysInMonth(month)
  const firstDow      = getFirstDow(month)
  const monthEndStr   = `${month}-${String(daysInMonth).padStart(2, '0')}`
  // เดือนนี้ผ่านไปหมดแล้วไหม (ไม่มีวันให้เลือกเหลือ) — เกณฑ์ต่างกันตามโหมด
  const noDaysLeft = hasQuota ? monthEndStr < todayStr : requiredWeeks.length === 0
  // ต้องใช้จำนวน "สัปดาห์ที่แตะเดือนนี้จริง" (ไม่ใช่แค่ปัดเศษจากจำนวนวัน) เป็นตัวกำหนด
  // ขนาดตาราง เพราะ 2 อย่างนี้ไม่เท่ากันเสมอไป — เคสท้ายเดือนที่วันสุดท้ายตรงกับวันจันทร์พอดี
  // (เช่น พ.ย. 2569 มี 30 วัน วันแรกเป็นอาทิตย์ → ปัดเศษได้พอดี 5 แถว แต่จริงๆ มี 6 สัปดาห์ที่
  // แตะเดือนนี้ เพราะสัปดาห์สุดท้ายเริ่มวันที่ 30 พ.ย. ยาวไปจนถึง 6 ธ.ค.) ถ้าใช้แค่ปัดเศษจะขาด
  // แถวสุดท้ายไป ทำให้เลือกวันของสัปดาห์ที่ 6 (ต้องเลือกให้ครบ) ไม่ได้เลย
  const totalCells    = getGridCells(month)

  const periodQ = useQuery<PeriodStatus>({
    queryKey: ['employee', 'weekly-off-period', branchId, month],
    queryFn:  () => api.get('/employee/weekly-off/period-status', { params: { branchId, month } }).then((r: any) => r.data.data),
    enabled:  !!branchId,
  })
  const historyQ = useQuery<WeeklyOffRecord[]>({
    queryKey: ['employee', 'weekly-off-history', employeeId],
    queryFn:  () => api.get('/employee/weekly-off', { params: { employeeId } }).then((r: any) => r.data.data),
    enabled:  !!employeeId,
  })
  const colleagueQ = useQuery<{ own: WeeklyOffRecord[]; colleagues: ColleagueOff[]; colleagueLeaves: ColleagueLeave[] }>({
    queryKey: ['employee', 'weekly-off-view', employeeId, month],
    queryFn:  () => api.get('/employee/weekly-off/month-view', { params: { employeeId, month } }).then((r: any) => r.data.data),
    enabled:  !!employeeId,
  })

  const isOpen     = periodQ.data?.is_open ?? false
  const allOwn     = historyQ.data ?? []
  // "คำขอเปลี่ยนวัน" (แถวที่ชี้ไปหาวันเดิม): ที่ยังรออนุมัติ แสดงเป็นหมายเหตุใต้วันเดิม ไม่นับเป็นวันจองเพิ่ม / ที่ไม่อนุมัติ ซ่อน
  const pendingChangeOf = new Map(allOwn.filter(r => r.replaces_request_id && r.status === 'PENDING').map(r => [r.replaces_request_id as string, r]))
  // นับตาม "วันที่หยุดจริง" ของเดือนที่ดูอยู่ ไม่ใช่ตามสัปดาห์ที่คาบเกี่ยวเดือน — เดิมวันที่ 30 ต.ค. (สัปดาห์เดียวกับ 1 พ.ย.) ถูกนับเป็นโควต้าของ พ.ย. ด้วย
  // ทำให้พนักงานใหม่จอง ต.ค. 1 วันแล้วเหลือจอง พ.ย. ได้แค่ 3 จากโควต้า 4 (เซิร์ฟเวอร์นับตามวันจริงอยู่แล้ว)
  const ownThisMonth = allOwn.filter(r => resolveDate(r.week_start, r.day_of_week).slice(0, 7) === month && !(r.replaces_request_id && r.status !== 'APPROVED'))
  const colleagues = colleagueQ.data?.colleagues ?? []
  const colleagueLeaves = colleagueQ.data?.colleagueLeaves ?? []   // เพื่อนลา/พักร้อน (อนุมัติแล้ว) ทุกสาขา
  const leavesOnDate = (d: string) => colleagueLeaves.filter(l => l.start_date.slice(0, 10) <= d && l.end_date.slice(0, 10) >= d)
  // รายชื่อเพื่อน "ทุกคน" (ไม่ใช่แค่ร่วมตำแหน่งเดียวกันเหมือนเดิม) ที่จองวันไหน
  // ไปแล้วบ้าง — โชว์ให้เห็นชัดว่า "ใคร" จองวันไหนก่อน เพื่อจะได้ทักไปคุยขอ
  // สลับวันหยุดกันได้ตรงคน ไม่ใช่แค่จุดสีเฉยๆ (feedback 2026-09-15: "จองทีหลัง
  // แล้วต้องเห็นรายชื่อเพื่อนที่จองก่อนเมื่อกดไปยังวันที่ต้องการจอง")
  const conflictsByDate: Record<string, ColleagueOff[]> = {}
  for (const c of colleagues) {
    const d = resolveDate(c.week_start, c.day_of_week)
    ;(conflictsByDate[d] ??= []).push(c)
  }
  const pickedCount = Object.keys(picks).length
  // จองเพิ่มได้เรื่อยๆ ไม่ต้องยกเลิกของเดิมที่อนุมัติแล้วก่อน (feedback 2026-09-30:
  // "จองไป 3 วันอนุมัติแล้ว จะจองต่ออีก 2 วันโดยไม่แก้อันเดิม") — โควต้าที่เหลือ
  // ให้จองใหม่ = โควต้ารวม ลบจำนวนที่จองไปแล้ว (ไม่ว่าจะ PENDING หรือ APPROVED)
  const remainingQuota = Math.max(0, quota - ownThisMonth.length)
  const bookedDateSet  = new Set([...ownThisMonth, ...pendingChangeOf.values()].map(r => resolveDate(r.week_start, r.day_of_week)))
  // วันที่อนุมัติแล้วและยังไม่มีคำขอเปลี่ยนค้างอยู่ = เลือก "เปลี่ยนวัน" ได้
  const changeable = ownThisMonth.filter(r => r.status === 'APPROVED' && !pendingChangeOf.has(r.id))
  // poolMode ต้องเลือกให้ครบพอดี (เท่าจำนวนเสาร์-อาทิตย์ของเดือนที่ยังเหลือให้จอง) ส่งไม่ครบไม่ได้
  const complete     = poolMode ? (remainingQuota > 0 && pickedCount === remainingQuota) : hasQuota ? (pickedCount > 0 && pickedCount <= remainingQuota) : (pickedCount === requiredWeeks.length)

  const submitMutation = useMutation({
    mutationFn: () => api.post('/employee/weekly-off/monthly-batch', { employee_id: employeeId, month, dates: Object.values(picks) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-history'] })
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-view'] })
      const dates = Object.values(picks) as string[]
      showResult({ type: 'success', title: 'ส่งคำขอจองวันหยุดแล้ว', subtitle: 'รอผู้จัดการพิจารณา',
        details: [
          { label: 'เดือน', value: fmtMonthTH(month) },
          { label: 'จำนวน', value: `${dates.length} วัน` },
          { label: 'วันที่', value: [...dates].sort().map(fmtDateShort).join(', ') },
        ] })
      setPicks({}); setErrorMsg(null)
    },
    onError: (err: any) => {
      const code = err.response?.data?.error?.code
      setErrorMsg(
        code === 'ALREADY_REQUESTED' ? 'มีการขอวันหยุดสัปดาห์ใดสัปดาห์หนึ่งในเดือนนี้ไปแล้ว' :
        code === 'INCOMPLETE_MONTH'  ? 'กรุณาเลือกวันหยุดให้ครบทุกสัปดาห์ก่อนส่ง' :
        code === 'INCOMPLETE_QUOTA'  ? `ต้องจองวันหยุดให้ครบ ${quota} วัน (เท่าจำนวนเสาร์-อาทิตย์ของเดือนนี้) ก่อนส่ง` :
        code === 'OVER_QUOTA'        ? `เลือกวันหยุดเกินโควต้า (สูงสุด ${quota} วัน/เดือน)` :
        code === 'DUPLICATE_DATE'    ? 'เลือกวันที่ซ้ำกัน' :
        code === 'MONTHLY_CAP_EXCEEDED' ? (err.response?.data?.error?.message ?? 'รวมวันหยุด + พักร้อนเดือนนี้ครบเพดานแล้ว') :
        'เกิดข้อผิดพลาด กรุณาลองใหม่'
      )
    },
  })
  const cancelAllMutation = useMutation({
    // ยกเลิกได้เฉพาะที่ "รอพิจารณา" — วันที่อนุมัติแล้วลบเองไม่ได้ (ต้องขอเปลี่ยนวันให้แอดมินอนุมัติ)
    mutationFn: () => Promise.all(ownThisMonth.filter(r => r.status === 'PENDING').map(r => api.delete(`/employee/weekly-off/${r.id}`, { params: { employeeId } }))),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-history'] })
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-view'] })
      setErrorMsg(null)
    },
    onError: (err: any) => {
      const code = err.response?.data?.error?.code
      setErrorMsg(code === 'PERIOD_CLOSED' ? 'ช่วงเปิดรับจองของเดือนนี้ปิดแล้ว — แก้ไขไม่ได้' : code === 'APPROVED_LOCKED' ? 'วันที่อนุมัติแล้วแก้ไขเองไม่ได้ — กด "แก้ไขวันที่จอง" เพื่อขอเปลี่ยนวัน' : 'เกิดข้อผิดพลาด กรุณาลองใหม่')
      // อาจลบไปแล้วบางรายการก่อนเจอ error — sync ให้ตรงกับ DB จริง
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-history'] })
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-view'] })
    },
  })

  // ยกเลิกทีละรายการ: คำขอที่รอพิจารณา หรือ "คำขอเปลี่ยนวัน" ที่ยังรออนุมัติ (วันเดิมที่อนุมัติแล้วยังอยู่เหมือนเดิม)
  const cancelOneMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/employee/weekly-off/${id}`, { params: { employeeId } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-history'] })
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-view'] })
      setErrorMsg(null)
    },
    onError: (err: any) => setErrorMsg(err.response?.data?.error?.message ?? 'เกิดข้อผิดพลาด กรุณาลองใหม่'),
  })

  function changeMonth(delta: number) {
    setMonth(m => {
      const [y, mo] = m.split('-').map(Number)
      const d = new Date(y, mo - 1 + delta, 1)
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`
    })
    setPicks({}); setErrorMsg(null); setViewDate(null)
  }

  function toggleDay(dateStr: string) {
    setViewDate(dateStr)
    const key = hasQuota ? dateStr : getMondayOfDate(dateStr)
    setPicks(p => {
      if (p[key] === dateStr) { const next = { ...p }; delete next[key]; return next }
      if (hasQuota && Object.keys(p).length >= remainingQuota) return p   // เกินโควต้าที่เหลือ — ไม่เพิ่มวันใหม่
      return { ...p, [key]: dateStr }
    })
  }

  const navBtnStyle: React.CSSProperties = {
    width: 36, height: 36, borderRadius: 10, border: '1px solid rgba(0,0,0,0.08)',
    background: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
    flexShrink: 0, boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
  }

  const allSubmittedPending = ownThisMonth.length > 0 && ownThisMonth.every(r => r.status === 'PENDING')

  return (
    <div>
      {/* ── Month navigator ─────────────────────────────────────── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <button onClick={() => changeMonth(-1)} style={navBtnStyle}>
          <ChevronLeft size={18} color="#6B7D90" />
        </button>
        <div style={{ flex: 1, textAlign: 'center' }}>
          <div style={{ fontWeight: 800, fontSize: '0.9rem', color: '#1A2B3C' }}>{fmtMonthTH(month)}</div>
          <div style={{ fontSize: '0.68rem', marginTop: 2, fontWeight: 600, color: isOpen ? '#16A34A' : '#DC2626', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: isOpen ? '#16A34A' : '#DC2626', display: 'inline-block' }} />
            {isOpen ? 'เปิดรับการจอง' : 'ยังไม่เปิดรับการจอง'}
          </div>
        </div>
        <button onClick={() => changeMonth(1)} style={navBtnStyle}>
          <ChevronRight size={18} color="#6B7D90" />
        </button>
      </div>

      {periodQ.data?.note && (
        <div style={{ padding: '10px 14px', background: '#F4F6F9', borderRadius: 10, marginBottom: 12, fontSize: '0.8rem', color: '#244B83', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
          <ClipboardList size={14} /> {periodQ.data.note}
        </div>
      )}

      {/* ── Period closed ───────────────────────────────────────── */}
      {!isOpen && ownThisMonth.length === 0 && !periodQ.isLoading && (
        <div style={{ padding: '14px', background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 14, marginBottom: 14, textAlign: 'center' }}>
          <Lock size={26} color="#DC2626" style={{ marginBottom: 4 }} />
          <div style={{ fontWeight: 700, color: '#DC2626', fontSize: '0.88rem' }}>ยังไม่เปิดรับการจองเดือนนี้</div>
          <div style={{ fontSize: '0.75rem', color: '#6B7280', marginTop: 4 }}>รอประกาศจากผู้จัดการก่อนนะ</div>
        </div>
      )}

      {/* ── Already submitted this month — read-only summary ───── */}
      {ownThisMonth.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          {[...ownThisMonth].sort((a, b) => a.week_start.localeCompare(b.week_start)).map(r => {
            const cfg = STATUS_CFG[r.status]
            return (
              <div key={r.id} style={{
                display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px',
                background: cfg.bg, border: `1px solid ${cfg.color}33`, borderRadius: 14, marginBottom: 8,
              }}>
                <Palmtree size={22} color={cfg.color} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 700, color: '#1A2B3C', fontSize: '0.85rem' }}>
                    {fmtDateFull(resolveDate(r.week_start, r.day_of_week))}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: cfg.color, fontWeight: 700 }}>{cfg.label}</div>
                  {pendingChangeOf.get(r.id) && (
                    <div style={{ marginTop: 6, padding: '6px 9px', borderRadius: 8, background: '#FFFBEB', border: '1px solid #FDE68A', fontSize: '0.72rem', color: '#92400E', fontWeight: 600, lineHeight: 1.5 }}>
                      ขอเปลี่ยนเป็น <b>{fmtDateFull(resolveDate(pendingChangeOf.get(r.id)!.week_start, pendingChangeOf.get(r.id)!.day_of_week))}</b> · รอแอดมินอนุมัติ (วันเดิมยังใช้ได้)
                      <button onClick={() => cancelOneMutation.mutate(pendingChangeOf.get(r.id)!.id)} disabled={cancelOneMutation.isPending}
                        style={{ marginLeft: 8, padding: 0, border: 'none', background: 'none', color: '#DC2626', fontWeight: 700, fontSize: '0.72rem', cursor: 'pointer', fontFamily: 'inherit', textDecoration: 'underline' }}>
                        ยกเลิกการเปลี่ยน
                      </button>
                    </div>
                  )}
                </div>
                {r.status === 'PENDING' && !allSubmittedPending && (
                  <button onClick={() => cancelOneMutation.mutate(r.id)} disabled={cancelOneMutation.isPending}
                    style={{ padding: '6px 11px', borderRadius: 10, border: '1px solid #FCA5A5', background: '#fff', color: '#DC2626', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 }}>
                    ยกเลิก
                  </button>
                )}
                {r.status === 'APPROVED' && (
                  <button onClick={() => setSwapPickerFor(r.id)}
                    style={{ padding: '6px 11px', borderRadius: 10, border: `1px solid ${COLOR.primary}44`, background: '#fff', color: COLOR.primary, fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    <Repeat size={12} /> ขอสลับ
                  </button>
                )}
              </div>
            )
          })}
          {/* ยกเลิกทั้งเดือนได้เฉพาะตอนทุกวันยังรอพิจารณา — วันที่อนุมัติแล้วพนักงานลบเองไม่ได้ ต้อง "ขอเปลี่ยนวัน" ให้แอดมินอนุมัติ */}
          {allSubmittedPending && (
            <button onClick={() => cancelAllMutation.mutate()} disabled={cancelAllMutation.isPending}
              style={{ width: '100%', padding: '11px', borderRadius: 12, border: '1px solid #DC2626', background: 'transparent', color: '#DC2626', fontWeight: 700, fontSize: '0.85rem', cursor: 'pointer', fontFamily: 'inherit' }}>
              {cancelAllMutation.isPending ? '...' : 'ยกเลิกคำขอทั้งเดือน'}
            </button>
          )}
          {changeable.length > 0 && (
            <button onClick={() => setChangeSheet(true)}
              style={{ width: '100%', padding: '11px', borderRadius: 12, border: `1px solid ${COLOR.primary}`, background: 'transparent', color: COLOR.primary, fontWeight: 700, fontSize: '0.85rem', cursor: 'pointer', fontFamily: 'inherit', marginTop: allSubmittedPending ? 8 : 0 }}>
              แก้ไขวันที่จอง (ขอเปลี่ยนวัน)
            </button>
          )}
        </div>
      )}

      {changeSheet && (
        <ChangeDaySheet employeeId={employeeId} items={changeable} bookedDates={bookedDateSet} startMonth={month} todayStr={todayStr} onClose={() => setChangeSheet(false)} />
      )}

      {swapPickerFor && (
        <SwapPickerSheet
          employeeId={employeeId} month={month} requesterOffId={swapPickerFor}
          onClose={() => setSwapPickerFor(null)}
        />
      )}

      {/* ── เดือนที่ผ่านไปแล้วทั้งเดือน — ไม่มีวันให้จอง ───────── */}
      {isOpen && ownThisMonth.length === 0 && noDaysLeft && (
        <div style={{ padding: '14px', background: '#F9FAFB', border: '1px solid #E5E7EB', borderRadius: 14, textAlign: 'center', color: '#6B7D90', fontSize: '0.82rem' }}>
          เดือนนี้ผ่านไปแล้ว ไม่สามารถจองย้อนหลังได้
        </div>
      )}

      {/* ── Month grid picker — โชว์ต่อได้แม้จองไปแล้วบางวัน ถ้าโควต้ายังเหลือ
          (ไม่ต้องกด "ยกเลิกคำขอทั้งเดือน" ก่อนถึงจะจองเพิ่มได้) ───────────── */}
      {/* ปิดรับจองแล้วแต่ตัวเองมีวันจองอยู่ และโควต้ายังเหลือ → ยื่นคำขอจองเพิ่มได้ (feedback 2026-11-05) */}
      {(isOpen || (hasQuota && ownThisMonth.length > 0 && remainingQuota > 0)) && !noDaysLeft && (hasQuota ? remainingQuota > 0 : ownThisMonth.length === 0) && (
        <>
          {!isOpen && (
            <div style={{ marginBottom: 10, padding: '9px 12px', borderRadius: 12, background: '#FFFBEB', border: '1px solid #FDE68A', fontSize: '0.74rem', color: '#92400E', fontWeight: 600, lineHeight: 1.5 }}>
              เดือนนี้ปิดรับจองแล้ว แต่คุณยังเหลือโควต้า {remainingQuota} วัน — ยื่นคำขอจองเพิ่มได้ รอแอดมินอนุมัติ
            </div>
          )}
          <div style={{ fontSize: '0.78rem', color: '#6B7D90', fontWeight: 600, marginBottom: 10 }}>
            {hasQuota
              ? (ownThisMonth.length > 0
                  ? `จองไปแล้ว ${ownThisMonth.length} วัน — จองเพิ่มได้อีก ${remainingQuota} วัน (${pickedCount}/${remainingQuota})`
                  : `เลือกวันหยุดได้สูงสุด ${quota} วัน/เดือน (${pickedCount}/${quota})`)
              : `เลือกวันหยุด 1 วัน/สัปดาห์ ให้ครบทุกสัปดาห์ (${pickedCount}/${requiredWeeks.length})`}
          </div>
          {poolMode && (
            <div style={{ marginBottom: 12, padding: '12px 14px', borderRadius: 14, background: '#FFFBEB', border: '1px solid #FDE68A', fontSize: '0.78rem', color: '#92400E', lineHeight: 1.65 }}>
              <div style={{ fontWeight: 800, marginBottom: 4 }}>เดือนนี้มีเสาร์-อาทิตย์ {quota} วัน</div>
              ถ้า<b>ไม่จอง</b> คุณหยุดเสาร์-อาทิตย์ตามปกติ · ถ้า<b>จอง</b> ต้องจองให้ครบ <b>{remainingQuota} วัน</b> เลือกวันไหนก็ได้ ส่วนเสาร์-อาทิตย์ที่คุณไม่ได้ย้ายไปวันอื่น ต้องจองเป็นวันหยุดด้วย
              <div style={{ marginTop: 6, fontWeight: 700 }}>
                เลือกแล้ว {pickedCount}/{remainingQuota} · {pickedCount === remainingQuota ? 'ครบแล้ว กดส่งได้เลย' : `เหลืออีก ${remainingQuota - pickedCount} วัน`}
              </div>
              <button type="button" onClick={() => {
                  setPicks(p => {
                    const next = { ...p }
                    for (let d = 1; d <= daysInMonth && Object.keys(next).length < remainingQuota; d++) {
                      const ds = cellDateStr(month, d); const w = new Date(ds + 'T00:00:00').getDay()
                      if ((w === 0 || w === 6) && ds >= todayStr && !bookedDateSet.has(ds) && !(ds in next)) next[ds] = ds
                    }
                    return next
                  })
                }}
                style={{ marginTop: 8, padding: '7px 12px', borderRadius: 10, border: '1px solid #F59E0B', background: '#fff', color: '#B45309', fontWeight: 700, fontSize: '0.76rem', cursor: 'pointer', fontFamily: 'inherit' }}>
                เติมเสาร์-อาทิตย์ที่เหลือให้ครบ
              </button>
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 3, marginBottom: 4 }}>
            {DAYS_SHORT.map(d => <div key={d} style={{ textAlign: 'center', fontSize: '0.6rem', color: '#6B7280', fontWeight: 700, padding: '2px 0' }}>{d}</div>)}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 3, marginBottom: 16 }}>
            {Array.from({ length: totalCells }, (_, i) => {
              const day = i - firstDow + 1
              const inMonth = day >= 1 && day <= daysInMonth
              const dateStr = cellDateStr(month, day)
              const monday  = getMondayOfDate(dateStr)
              // ช่องนอกเดือน (เดือนก่อน/ถัดไป) เติมไว้ให้ตารางครบ 7 ช่องทุกแถว — เลือกได้
              // เฉพาะตอนที่สัปดาห์นั้นเป็นสัปดาห์ที่ "ต้องเลือกให้ครบ" ของเดือนนี้จริงๆ (สัปดาห์คาบ
              // เกี่ยวต้นเดือน/ท้ายเดือน) ไม่งั้นเป็นแค่ตัวเลขจางๆ ให้เห็นบริบทของสัปดาห์เฉยๆ
              const isRequiredWeek = requiredWeeks.includes(monday)
              const isPast     = dateStr < todayStr
              const key        = hasQuota ? dateStr : monday
              const isSel      = picks[key] === dateStr
              const isBooked   = bookedDateSet.has(dateStr)   // จองไปแล้ว (PENDING/APPROVED) — เลือกซ้ำไม่ได้
              const quotaFull  = hasQuota && !isSel && pickedCount >= remainingQuota
              const isPickable = hasQuota ? (inMonth && !isPast && !quotaFull && !isBooked) : (isRequiredWeek && !isPast)
              const dayLeaves = leavesOnDate(dateStr)
              const samePosition  = colleagues.some(c => c.same_position && resolveDate(c.week_start, c.day_of_week) === dateStr) || dayLeaves.some(l => l.same_position)
              const otherColleague = !samePosition && (colleagues.some(c => resolveDate(c.week_start, c.day_of_week) === dateStr) || dayLeaves.length > 0)
              return (
                <button key={i} disabled={(!isPickable && !isSel) || isBooked} onClick={() => toggleDay(dateStr)} title={isBooked ? 'จองไปแล้ว' : undefined} style={{
                  aspectRatio: '1', borderRadius: 10,
                  border: isSel ? `2px solid ${COLOR.primary}` : isBooked ? `1.5px solid ${COLOR.primary}55` : '1px solid #E5E7EB',
                  background: isSel ? COLOR.primary : isBooked ? `${COLOR.primary}14` : (!isPickable && !isSel) ? '#F9FAFB' : '#fff',
                  color: isSel ? '#fff' : isBooked ? COLOR.primary : !inMonth ? '#E5E7EB' : (!isPickable && !isSel) ? '#D1D5DB' : '#1A2B3C',
                  fontSize: '0.78rem', fontWeight: isSel || isBooked ? 800 : 500, cursor: isBooked ? 'default' : (isPickable || isSel) ? 'pointer' : 'not-allowed',
                  fontFamily: 'inherit', position: 'relative', padding: 0,
                }}>
                  {day >= 1 && day <= daysInMonth ? day : Number(dateStr.slice(8))}
                  {(samePosition || otherColleague) && (
                    <div style={{ position: 'absolute', bottom: 3, left: '50%', transform: 'translateX(-50%)', width: 4, height: 4, borderRadius: '50%', background: isSel ? 'rgba(255,255,255,0.8)' : samePosition ? '#DC2626' : '#F59E0B' }} />
                  )}
                </button>
              )
            })}
          </div>

          {viewDate && (conflictsByDate[viewDate] || leavesOnDate(viewDate).length > 0) && (() => {
            const list = conflictsByDate[viewDate] ?? []
            const leaveList = leavesOnDate(viewDate)
            const nm = (e: { nickname: string | null; first_name: string; last_name: string; branch?: { name: string } | null }, sameBranch?: boolean) =>
              (e.nickname || `${e.first_name} ${e.last_name}`) + (sameBranch === false && e.branch?.name ? ` (${e.branch.name})` : '')
            const hasSamePosition = list.some(c => c.same_position) || leaveList.some(l => l.same_position)
            return (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: '0.7rem', color: '#6B7280', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                  <Users size={11} /> เพื่อนที่จอง{fmtDateShort(viewDate)}ไปก่อนแล้ว — ยังจองได้ตามปกติ
                </div>
                <div style={{
                  display: 'flex', alignItems: 'baseline', gap: 6, fontSize: '0.74rem',
                  background: hasSamePosition ? '#FEF2F2' : '#FFFBEB', border: `1px solid ${hasSamePosition ? '#FECACA' : '#FDE68A'}`, borderRadius: 8, padding: '7px 10px',
                }}>
                  <span style={{ color: hasSamePosition ? '#7C2D12' : '#78350F' }}>
                    {[
                      ...list.map(c => nm(c.employee, c.same_branch)),
                      ...leaveList.map(l => `${nm(l.employee, l.same_branch)} ${DISPLAY_LEAVE_TYPES.find(t => t.code === l.leave_type)?.label ?? 'ลา'}`),
                    ].join(', ')}
                    {hasSamePosition ? ' (ตำแหน่งเดียวกัน — ต้องรอแอดมินพิจารณา)' : ' หยุด/ลาวันนี้ด้วย'}
                  </span>
                </div>
              </div>
            )
          })()}

          <button onClick={() => submitMutation.mutate()} disabled={!complete || submitMutation.isPending}
            style={{
              width: '100%', padding: '15px', borderRadius: 16, border: 'none', fontFamily: 'inherit',
              cursor: complete ? 'pointer' : 'not-allowed',
              background: complete ? COLOR.primary : 'rgba(0,0,0,0.08)',
              color: complete ? '#fff' : '#9CA3AF', fontSize: '1rem', fontWeight: 700,
              boxShadow: complete ? `0 4px 16px ${COLOR.primary}44` : 'none', marginBottom: 14,
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
            }}>
            {submitMutation.isPending
              ? <><Loader2 size={17} className="animate-spin" /> กำลังส่ง...</>
              : complete ? <><CheckCircle2 size={17} /> ส่งคำขอหยุด {pickedCount} วัน</>
              : poolMode ? `เลือกให้ครบ ${remainingQuota} วันก่อนส่ง (เลือกแล้ว ${pickedCount}/${remainingQuota})`
              : hasQuota ? `เลือกอย่างน้อย 1 วัน (เหลือโควต้า ${remainingQuota} วัน)`
              : `เลือกให้ครบทุกสัปดาห์ก่อน (${pickedCount}/${requiredWeeks.length})`}
          </button>
        </>
      )}

      {errorMsg && (
        <div style={{ padding: '10px 14px', borderRadius: 10, background: '#FEF2F2', color: '#DC2626', fontSize: '0.82rem', fontWeight: 600, marginBottom: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
          <AlertTriangle size={14} /> {errorMsg}
        </div>
      )}
    </div>
  )
}

function WeeklyBooking({ employeeId, branchId, initialMonth }: { employeeId: string; branchId: string; initialMonth?: string | null }) {
  const qc          = useQueryClient()
  const employee    = useAuthStore(s => s.employee)
  const quota       = employee?.booking_quota ?? 5
  const thisMonday  = getThisWeekMonday()
  // ถ้ามี initialMonth มา (กดจากลิงก์ "เปิดจองวันหยุดแล้ว") เริ่มที่สัปดาห์แรกของ
  // เดือนนั้นแทนสัปดาห์นี้ — โหมดจองรายสัปดาห์ไม่มีแนวคิด "กระโดดไปเดือน" ตรงๆ
  // เลยใช้จันทร์แรกของเดือนเป้าหมายแทน
  const [weekStart, setWeekStart] = useState(() => initialMonth ? getMondayOfDate(`${initialMonth}-01`) : thisMonday)
  const [selDows,   setSelDows]   = useState<Set<number>>(new Set()) // เลือกได้หลายวัน/สัปดาห์แล้ว (feedback 2026-09-14)
  const [errorMsg,  setErrorMsg]  = useState<string | null>(null)
  const [submitted, setSubmitted] = useState(false)
  const [swapPickerFor, setSwapPickerFor] = useState<string | null>(null)
  const [changeFor, setChangeFor] = useState<WeeklyOffRecord | null>(null)   // กด "ขอเปลี่ยนวัน" ของวันที่อนุมัติแล้ว

  const isCurrentWeek = weekStart === thisMonday
  const isPastWeek    = weekStart < thisMonday
  const month         = weekStart.slice(0, 7)

  function changeWeek(delta: number) {
    setWeekStart(w => addWeeks(w, delta))
    setSelDows(new Set()); setErrorMsg(null); setSubmitted(false)
  }

  function toggleDow(dow: number) {
    setSelDows(prev => {
      const next = new Set(prev)
      if (next.has(dow)) next.delete(dow)
      else next.add(dow)
      return next
    })
  }

  const navBtnStyle: React.CSSProperties = {
    width: 36, height: 36, borderRadius: 10, border: '1px solid rgba(0,0,0,0.08)',
    background: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
    flexShrink: 0, boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
  }

  const periodQ = useQuery<PeriodStatus>({
    queryKey: ['employee', 'weekly-off-period', branchId, month],
    queryFn:  () => api.get('/employee/weekly-off/period-status', { params: { branchId, month } }).then((r: any) => r.data.data),
    enabled:  !!branchId,
  })
  const historyQ = useQuery<WeeklyOffRecord[]>({
    queryKey: ['employee', 'weekly-off-history', employeeId],
    queryFn:  () => api.get('/employee/weekly-off', { params: { employeeId } }).then((r: any) => r.data.data),
    enabled:  !!employeeId,
  })
  const colleagueQ = useQuery<{ own: WeeklyOffRecord[]; colleagues: ColleagueOff[]; colleagueLeaves: ColleagueLeave[] }>({
    queryKey: ['employee', 'weekly-off-view', employeeId, month],
    queryFn:  () => api.get('/employee/weekly-off/month-view', { params: { employeeId, month } }).then((r: any) => r.data.data),
    enabled:  !!employeeId,
  })

  const isOpen      = periodQ.data?.is_open ?? false
  const allOwn      = historyQ.data ?? []
  const weekDays    = getWeekDays(weekStart)
  const mondayMonth = new Date(weekStart + 'T00:00:00Z').getUTCMonth()
  // จองได้หลายวัน/สัปดาห์แล้ว (feedback 2026-09-14) — เดิมมีได้แค่ 1 record/สัปดาห์
  const thisWeekOwns = allOwn.filter(r => r.week_start.slice(0, 10) === weekStart).sort((a, b) => DISPLAY_TO_DOW.indexOf(a.day_of_week) - DISPLAY_TO_DOW.indexOf(b.day_of_week))
  const bookedDows   = new Set(thisWeekOwns.map(r => r.day_of_week))
  // คำขอเปลี่ยนวันที่ยังรออนุมัติ (แถวใหม่ชี้ไปหาวันเดิม) + วันที่มีอยู่แล้วทั้งหมด ไว้กันเลือกวันซ้ำในหน้าเปลี่ยนวัน
  const pendingChangeOf = new Map(allOwn.filter(r => r.replaces_request_id && r.status === 'PENDING').map(r => [r.replaces_request_id as string, r]))
  const bookedDateSet    = new Set(allOwn.filter(r => r.status !== 'REJECTED').map(r => resolveDate(r.week_start, r.day_of_week)))
  const colleagues   = (colleagueQ.data?.colleagues ?? []).filter(c => c.week_start.slice(0, 10) === weekStart)
  const weekLeaveOn = (dow: number) => (colleagueQ.data?.colleagueLeaves ?? []).filter(l => { const d = resolveDate(weekStart, dow); return l.start_date.slice(0, 10) <= d && l.end_date.slice(0, 10) >= d })
  // โควต้าจอง/เดือน — นับวันที่จองไว้แล้ว (จริง) ในเดือนของสัปดาห์นี้ + วันที่กำลังเลือกเพิ่ม
  const monthUsed  = allOwn.filter(r => resolveDate(r.week_start, r.day_of_week).slice(0, 7) === month && r.status !== 'REJECTED').length
  const remaining  = Math.max(0, quota - monthUsed)
  const quotaFull  = remaining <= 0

  const submitMutation = useMutation({
    // ส่งทีละวัน (endpoint เดิมรับ day_of_week เดียว) — ทำแบบ sequential ไม่ใช่ Promise.all
    // เพื่อให้เช็คโควต้าที่ backend สะสมถูกต้องตามลำดับ ไม่ชนกันเองระหว่างเรียกพร้อมกัน
    mutationFn: async () => {
      for (const dow of selDows) {
        await api.post('/employee/weekly-off', { employee_id: employeeId, week_start: weekStart, day_of_week: dow })
      }
    },
    onSuccess:  () => {
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-history'] })
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-view'] })
      showResult({ type: 'success', title: 'ส่งคำขอจองวันหยุดแล้ว', subtitle: 'รอผู้จัดการพิจารณา',
        details: [
          { label: 'สัปดาห์', value: fmtWeekRange(weekStart) },
          { label: 'จำนวน', value: `${selDows.size} วัน` },
          { label: 'วันที่', value: [...selDows].map(d => resolveDate(weekStart, d)).sort().map(fmtDateShort).join(', ') },
        ] })
      setSubmitted(true); setErrorMsg(null); setSelDows(new Set())
    },
    onError: (err: any) => {
      // อาจสำเร็จไปแล้วบางวันก่อนเจอ error — sync กับ DB จริง แล้วเคลียร์ที่เลือกไว้ทิ้ง
      // ให้ผู้ใช้เห็นสถานะจริงแล้วเลือกใหม่ แทนที่จะค้างวันที่ส่งไปแล้วให้เลือกซ้ำ
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-history'] })
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-view'] })
      setSelDows(new Set())
      const code = err.response?.data?.error?.code
      setErrorMsg(code === 'ALREADY_REQUESTED' ? 'มีวันที่เลือกไว้บางวันถูกจองไปแล้ว — เช็คสถานะแล้วเลือกใหม่'
        : code === 'OVER_QUOTA' ? `จองวันหยุดเกินโควต้าของเดือนนี้แล้ว (${quota} วัน/เดือน)`
        : code === 'MONTHLY_CAP_EXCEEDED' ? 'รวมวันหยุด + พักร้อนเดือนนี้ครบเพดานแล้ว'
        : 'เกิดข้อผิดพลาดระหว่างส่งคำขอ — เช็คสถานะแล้วลองใหม่')
    },
  })
  const cancelMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/employee/weekly-off/${id}`, { params: { employeeId } }),
    onSuccess:  () => {
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-history'] })
      qc.invalidateQueries({ queryKey: ['employee', 'weekly-off-view'] })
      setSubmitted(false); setErrorMsg(null)
    },
    onError: (err: any) => {
      const code = err.response?.data?.error?.code
      setErrorMsg(code === 'PERIOD_CLOSED' ? 'ช่วงเปิดรับจองสัปดาห์นี้ปิดแล้ว — แก้ไขไม่ได้' : 'เกิดข้อผิดพลาด กรุณาลองใหม่')
    },
  })

  // ปิดรับจองแล้วแต่เดือนนี้ตัวเองมีวันจองอยู่และโควต้ายังเหลือ → ยื่นคำขอจองเพิ่มได้ (feedback 2026-11-05)
  const canBook = isCurrentWeek && (isOpen || monthUsed > 0) && !submitted && !quotaFull

  return (
    <div>
      {/* ── Week navigator ──────────────────────────────────────── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <button onClick={() => changeWeek(-1)} style={navBtnStyle}>
          <ChevronLeft size={18} color="#6B7D90" />
        </button>
        <div style={{ flex: 1, textAlign: 'center' }}>
          <div style={{ fontWeight: 800, fontSize: '0.9rem', color: '#1A2B3C' }}>{fmtWeekRange(weekStart)}</div>
          <div style={{ fontSize: '0.68rem', marginTop: 2, fontWeight: 600,
            color: isCurrentWeek ? (isOpen ? '#16A34A' : '#DC2626') : '#9CA3AF',
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
            {isCurrentWeek
              ? <><span style={{ width: 6, height: 6, borderRadius: '50%', background: isOpen ? '#16A34A' : '#DC2626', display: 'inline-block' }} />{isOpen ? 'เปิดรับการจอง' : 'ยังไม่เปิดรับการจอง'}</>
              : isPastWeek ? 'สัปดาห์ที่ผ่านมา' : 'สัปดาห์หน้า'}
          </div>
        </div>
        <button onClick={() => changeWeek(1)} disabled={isCurrentWeek} style={{ ...navBtnStyle, opacity: isCurrentWeek ? 0.3 : 1 }}>
          <ChevronRight size={18} color="#6B7D90" />
        </button>
      </div>

      {/* ── Admin note ──────────────────────────────────────────── */}
      {periodQ.data?.note && isCurrentWeek && (
        <div style={{ padding: '10px 14px', background: '#F4F6F9', borderRadius: 10, marginBottom: 12, fontSize: '0.8rem', color: '#244B83', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
          <ClipboardList size={14} /> {periodQ.data.note}
        </div>
      )}

      {/* ── Already booked this week (จองได้หลายวัน/สัปดาห์แล้ว — โชว์ทีละวัน) ── */}
      {thisWeekOwns.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
          {thisWeekOwns.map(r => (
            <div key={r.id} style={{
              background: r.status === 'APPROVED' ? '#F0FDF4' : '#FFFBEB',
              border: `1px solid ${r.status === 'APPROVED' ? 'rgba(22,163,74,0.25)' : '#FDE68A'}`,
              borderRadius: 16, padding: '16px',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <div style={{ fontWeight: 700, fontSize: '0.9rem', color: r.status === 'APPROVED' ? '#16A34A' : '#D97706', display: 'flex', alignItems: 'center', gap: 6 }}>
                  {r.status === 'APPROVED' ? <><CheckCircle2 size={15} /> อนุมัติแล้ว</> : <><Loader2 size={15} /> รอพิจารณา</>}
                </div>
                {/* ยกเลิกเองได้เฉพาะที่รอพิจารณา — วันที่อนุมัติแล้วต้องขอเปลี่ยนให้แอดมินอนุมัติ (ไม่ใช่ลบเอง) */}
                {isCurrentWeek && r.status === 'PENDING' && (
                  <button onClick={() => cancelMutation.mutate(r.id)} disabled={cancelMutation.isPending}
                    style={{ padding: '4px 12px', borderRadius: 99, border: '1px solid #DC2626', background: 'transparent', color: '#DC2626', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
                    {cancelMutation.isPending ? '...' : 'ยกเลิก'}
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Palmtree size={30} color={r.status === 'APPROVED' ? '#16A34A' : '#D97706'} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 700, color: '#1A2B3C' }}>
                    หยุดวัน{DAYS_DISPLAY[DISPLAY_TO_DOW.indexOf(r.day_of_week)]}
                  </div>
                  <div style={{ fontSize: '0.8rem', color: '#6B7280', marginTop: 2 }}>
                    {fmtDate(resolveDate(r.week_start, r.day_of_week))}
                  </div>
                </div>
                {r.status === 'APPROVED' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
                    <button onClick={() => setSwapPickerFor(r.id)}
                      style={{ padding: '6px 11px', borderRadius: 10, border: `1px solid ${COLOR.primary}44`, background: '#fff', color: COLOR.primary, fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                      <Repeat size={12} /> ขอสลับ
                    </button>
                    {!pendingChangeOf.has(r.id) && (
                      <button onClick={() => setChangeFor(r)}
                        style={{ padding: '6px 11px', borderRadius: 10, border: `1px solid ${COLOR.primary}44`, background: '#fff', color: COLOR.primary, fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                        <Pencil size={12} /> ขอเปลี่ยนวัน
                      </button>
                    )}
                  </div>
                )}
              </div>
              {pendingChangeOf.get(r.id) && (
                <div style={{ marginTop: 8, padding: '6px 9px', borderRadius: 8, background: '#FFFBEB', border: '1px solid #FDE68A', fontSize: '0.72rem', color: '#92400E', fontWeight: 600, lineHeight: 1.5 }}>
                  ขอเปลี่ยนเป็น <b>{fmtDateFull(resolveDate(pendingChangeOf.get(r.id)!.week_start, pendingChangeOf.get(r.id)!.day_of_week))}</b> · รอแอดมินอนุมัติ (วันเดิมยังใช้ได้)
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {swapPickerFor && (
        <SwapPickerSheet
          employeeId={employeeId} month={month} requesterOffId={swapPickerFor}
          onClose={() => setSwapPickerFor(null)}
        />
      )}

      {changeFor && (
        <ChangeDaySheet employeeId={employeeId} items={[changeFor]} preselect={changeFor} bookedDates={bookedDateSet} startMonth={month} todayStr={getTodayStr()} onClose={() => setChangeFor(null)} />
      )}

      {/* ── Period closed banner (current week, no booking) ────── */}
      {isCurrentWeek && !isOpen && thisWeekOwns.length === 0 && !periodQ.isLoading && (
        <div style={{ padding: '14px', background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 14, marginBottom: 14, textAlign: 'center' }}>
          <Lock size={26} color="#DC2626" style={{ marginBottom: 4 }} />
          <div style={{ fontWeight: 700, color: '#DC2626', fontSize: '0.88rem' }}>ยังไม่เปิดรับการจองสัปดาห์นี้</div>
          <div style={{ fontSize: '0.75rem', color: '#6B7280', marginTop: 4 }}>รอประกาศจากผู้จัดการก่อนนะ</div>
        </div>
      )}

      {/* ── Quota full (current week, open) ─────────────────────── */}
      {isCurrentWeek && isOpen && !submitted && quotaFull && (
        <div style={{ padding: '14px', background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 14, marginBottom: 14, textAlign: 'center' }}>
          <Lock size={26} color="#DC2626" style={{ marginBottom: 4 }} />
          <div style={{ fontWeight: 700, color: '#DC2626', fontSize: '0.88rem' }}>จองวันหยุดครบโควต้าของเดือนนี้แล้ว</div>
          <div style={{ fontSize: '0.75rem', color: '#6B7280', marginTop: 4 }}>โควต้า {quota} วัน/เดือน (ใช้ไป {monthUsed})</div>
        </div>
      )}

      {/* ── Submitted flash ─────────────────────────────────────── */}
      {submitted && (
        <div style={{ padding: '12px 16px', background: '#F0FDF4', border: '1px solid rgba(22,163,74,0.2)', borderRadius: 14, marginBottom: 14, textAlign: 'center', fontWeight: 700, color: '#16A34A', fontSize: '0.88rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
          <Send size={15} /> ส่งคำขอแล้ว รอผู้จัดการพิจารณา
        </div>
      )}

      {/* ── 7-day selector (current week, open) — เลือกได้หลายวัน ── */}
      {canBook && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: '0.78rem', color: '#6B7D90', fontWeight: 600, marginBottom: 10 }}>
            เลือกวันที่ต้องการหยุด (เหลือโควต้า {remaining} วัน){thisWeekOwns.length > 0 ? ' — เพิ่มวันหยุดสัปดาห์นี้ได้อีก' : ''}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 5 }}>
            {weekDays.map((dateStr, displayIdx) => {
              const dow  = DISPLAY_TO_DOW[displayIdx]
              const d    = new Date(dateStr + 'T00:00:00Z')
              const day  = d.getUTCDate()
              const mon  = MONTHS_TH[d.getUTCMonth()]
              const spanMonth = d.getUTCMonth() !== mondayMonth
              const isBooked = bookedDows.has(dow)
              const isSel = selDows.has(dow)
              const isSat = displayIdx === 5
              const isSun = displayIdx === 6
              const samePosition   = colleagues.some(c => c.same_position && c.day_of_week === dow) || weekLeaveOn(dow).some(l => l.same_position)
              const otherColleague = !samePosition && (colleagues.some(c => c.day_of_week === dow) || weekLeaveOn(dow).length > 0)
              // ปิดปุ่มถ้า: จองวันนี้ไปแล้ว, หรือยังไม่ได้เลือกวันนี้แต่เลือกครบโควต้าที่เหลือแล้ว
              const disabled = isBooked || (!isSel && selDows.size >= remaining)

              return (
                <button key={displayIdx} disabled={disabled} onClick={() => toggleDow(dow)}
                  style={{
                    borderRadius: 14, border: isSel ? `2.5px solid ${COLOR.primary}` : '1.5px solid #E5E7EB',
                    background: isSel ? COLOR.primary : isBooked ? '#F0FDF4' : isSat || isSun ? '#F9FAFB' : '#fff',
                    padding: '10px 2px 8px', cursor: disabled ? 'not-allowed' : 'pointer', textAlign: 'center',
                    fontFamily: 'inherit', transition: 'all 0.12s', position: 'relative', opacity: disabled && !isBooked ? 0.4 : 1,
                    boxShadow: isSel ? `0 4px 12px ${COLOR.primary}44` : '0 1px 3px rgba(0,0,0,0.05)',
                  }}>
                  <div style={{ fontSize: '0.6rem', fontWeight: 700, lineHeight: 1,
                    color: isSel ? 'rgba(255,255,255,0.8)' : isSun ? '#EF4444' : isSat ? '#3B82F6' : '#9CA3AF' }}>
                    {DAYS_DISPLAY[displayIdx]}
                  </div>
                  <div style={{ fontSize: '1rem', fontWeight: 800, color: isSel ? '#fff' : isBooked ? '#16A34A' : isSat || isSun ? '#6B7280' : '#1A2B3C', marginTop: 4, lineHeight: 1 }}>
                    {day}
                  </div>
                  {isBooked ? (
                    <div style={{ fontSize: '0.52rem', color: '#16A34A', marginTop: 3, fontWeight: 700 }}>จองแล้ว</div>
                  ) : spanMonth && (
                    <div style={{ fontSize: '0.52rem', color: isSel ? 'rgba(255,255,255,0.9)' : '#9CA3AF', marginTop: 3 }}>
                      {mon}
                    </div>
                  )}
                  {!isBooked && (samePosition || otherColleague) && (
                    <div style={{ position: 'absolute', bottom: 5, left: '50%', transform: 'translateX(-50%)',
                      width: 5, height: 5, borderRadius: '50%',
                      background: isSel ? 'rgba(255,255,255,0.9)' : samePosition ? '#DC2626' : '#F59E0B' }} />
                  )}
                </button>
              )
            })}
          </div>

          {selDows.size > 0 && (() => {
            const dayColleagues = colleagues.filter(c => selDows.has(c.day_of_week))
            const names = [...new Set(dayColleagues.map(c => c.employee.nickname || `${c.employee.first_name} ${c.employee.last_name}`))]
            return (
              <div style={{ marginTop: 12, padding: '10px 14px', background: `${COLOR.primary}0C`, border: `1px solid ${COLOR.primary}22`, borderRadius: 12 }}>
                <span style={{ fontSize: '0.85rem', color: COLOR.primary, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Calendar size={15} /> เลือกหยุด {[...selDows].sort((a, b) => DISPLAY_TO_DOW.indexOf(a) - DISPLAY_TO_DOW.indexOf(b)).map(dow => DAYS_DISPLAY[DISPLAY_TO_DOW.indexOf(dow)]).join(', ')} ({selDows.size} วัน)
                </span>
                {names.length > 0 && (
                  <div style={{ marginTop: 6, fontSize: '0.76rem', color: '#7C2D12' }}>
                    {dayColleagues.some(c => c.same_position) ? 'ชนกับ' : 'มีเพื่อนจองบางวันแล้ว:'} {names.join(', ')}
                  </div>
                )}
              </div>
            )
          })()}

          <div style={{ display: 'flex', gap: 10, marginTop: 8, paddingLeft: 2 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#F59E0B' }} />
              <span style={{ fontSize: '0.62rem', color: '#6B7280' }}>เพื่อนจองแล้ว</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#DC2626' }} />
              <span style={{ fontSize: '0.62rem', color: '#6B7280' }}>เพื่อนร่วมตำแหน่งจองแล้ว</span>
            </div>
          </div>
        </div>
      )}

      {/* ── Submit button ───────────────────────────────────────── */}
      {canBook && (
        <button onClick={() => submitMutation.mutate()} disabled={selDows.size === 0 || submitMutation.isPending}
          style={{
            width: '100%', padding: '15px', borderRadius: 16, border: 'none', fontFamily: 'inherit',
            cursor: selDows.size > 0 ? 'pointer' : 'not-allowed',
            background: selDows.size > 0 ? COLOR.primary : 'rgba(0,0,0,0.08)',
            color: selDows.size > 0 ? '#fff' : '#9CA3AF',
            fontSize: '1rem', fontWeight: 700,
            boxShadow: selDows.size > 0 ? `0 4px 16px ${COLOR.primary}44` : 'none',
            transition: 'all 0.2s', marginBottom: 16,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
          }}>
          {submitMutation.isPending
            ? <><Loader2 size={17} className="animate-spin" /> กำลังส่ง...</>
            : selDows.size > 0 ? <><CheckCircle2 size={17} /> ยืนยันจองหยุด {selDows.size} วัน</>
            : 'กดเลือกวันที่ต้องการหยุด'}
        </button>
      )}

      {errorMsg && (
        <div style={{ padding: '10px 14px', borderRadius: 10, background: '#FEF2F2', color: '#DC2626', fontSize: '0.82rem', fontWeight: 600, marginBottom: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
          <AlertTriangle size={14} /> {errorMsg}
        </div>
      )}

      {/* ── Colleagues this week ────────────────────────────────── */}
      {colleagues.length > 0 && (
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#6B7D90', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 5 }}>
            <Users size={13} /> เพื่อนร่วมสาขาที่หยุดสัปดาห์นี้
          </div>
          {colleagues.map(c => {
            const cfg  = STATUS_CFG[c.status]
            const name = c.employee.nickname ?? c.employee.first_name
            return (
              <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', background: '#F9FAFB', borderRadius: 10, marginBottom: 6 }}>
                <div style={{ width: 30, height: 30, borderRadius: '50%', background: '#4F46E5', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.75rem', fontWeight: 700, color: '#fff', flexShrink: 0 }}>
                  {c.employee.first_name.charAt(0)}
                </div>
                <div style={{ flex: 1, fontSize: '0.82rem', fontWeight: 600, color: '#1A2B3C' }}>{name}</div>
                <span style={{ fontSize: '0.68rem', fontWeight: 700, color: cfg.color, background: cfg.bg, padding: '2px 8px', borderRadius: 99 }}>
                  วัน{DAYS_DISPLAY[DISPLAY_TO_DOW.indexOf(c.day_of_week)]}
                </span>
                <span style={{ fontSize: '0.68rem', fontWeight: 700, color: '#6B7280' }}>{cfg.label}</span>
              </div>
            )
          })}
        </div>
      )}

      {/* ── History ─────────────────────────────────────────────── */}
      {allOwn.length > 0 && (
        <div>
          <div style={{ fontWeight: 700, fontSize: '0.78rem', color: '#6B7D90', marginBottom: 10, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            ประวัติการจองวันหยุด
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {[...allOwn].reverse().map(r => {
              const cfg   = STATUS_CFG[r.status]
              const range = fmtWeekRange(r.week_start.slice(0, 10))
              const date  = resolveDate(r.week_start, r.day_of_week)
              const dLabel = DAYS_DISPLAY[DISPLAY_TO_DOW.indexOf(r.day_of_week)]
              return (
                <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', background: '#fff', borderRadius: 14, border: '1px solid #E6ECF4', boxShadow: '0 1px 4px rgba(0,0,0,0.04)' }}>
                  <div style={{ width: 40, height: 40, borderRadius: 12, background: '#F4F6F9', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <Palmtree size={19} color={COLOR.primary} />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: '0.85rem', color: '#1A2B3C' }}>
                      หยุดวัน{dLabel} {fmtDate(date)}
                    </div>
                    <div style={{ fontSize: '0.72rem', color: '#6B7280', marginTop: 2 }}>{range}</div>
                  </div>
                  <span style={{ fontSize: '0.7rem', fontWeight: 700, color: cfg.color, background: cfg.bg, padding: '3px 10px', borderRadius: 99, whiteSpace: 'nowrap' }}>
                    {cfg.label}
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

// ── ใช้โควต้าพักร้อน/ชดเชยจากหน้าจองวันหยุด ─────────────────────────────────
// ต่างจาก MonthlyBatchBooking/WeeklyBooking ตรงที่ผลลัพธ์คือ LeaveRequest
// (ระบบวันลาเดิม, ผ่านการอนุมัติของแอดมินเหมือนขอลาปกติ) ไม่ใช่ WeeklyOffRequest —
// แค่ให้ "หยิบวันจากหน้าจองวันหยุด" แทนที่จะต้องไปกรอกฟอร์มวันที่ในแท็บ "ขอลา"
// โดยจำกัดจำนวนวันด้วยโควต้า LeaveBalance ที่แอดมินตั้งไว้ (ประเภทละก้อน)
const LEAVE_QUOTA_TYPES: { code: 'VACATION' | 'COMPENSATE'; label: string; color: string; reason: string }[] = [
  { code: 'VACATION',   label: 'พักร้อน', color: '#F59E0B', reason: 'ลาพักร้อน (จองผ่านหน้าจองวันหยุด)' },
  { code: 'COMPENSATE', label: 'ชดเชย',   color: '#10B981', reason: 'ใช้วันหยุดชดเชย (จองผ่านหน้าจองวันหยุด)' },
]

function LeaveQuotaBooking({ employeeId, balances, ownRequests }: {
  employeeId: string; balances: LeaveBalance[]; ownRequests: LeaveRequest[]
}) {
  const qc = useQueryClient()
  const todayStr  = getTodayStr()
  const [month, setMonth] = useState(todayStr.slice(0, 7))
  const [picks, setPicks] = useState<Set<string>>(new Set())
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  // ไม่ให้พนักงานเลือก "ชดเชย" เอง (feedback 2026-11-05 ตามที่เอาวันหยุดชดเชยออกจากหน้าลาแล้ว) — เหลือพักร้อนอย่างเดียว
  const availableTypes = LEAVE_QUOTA_TYPES.filter(t => t.code === 'VACATION')
  const [leaveType, setLeaveType] = useState<'VACATION' | 'COMPENSATE'>('VACATION')
  const activeType = availableTypes.find(t => t.code === leaveType) ?? availableTypes[0]

  const bal = balances.find(b => b.leave_type === activeType?.code)
  const remaining = bal ? bal.total_days - bal.used_days : 0
  const pickedCount = picks.size

  const daysInMonth = getDaysInMonth(month)
  const firstDow    = getFirstDow(month)
  const totalCells  = getGridCells(month)

  // เพื่อนร่วมสาขา/ตำแหน่งที่ลาทับเดือนนี้ — โชว์จุดสีบนปฏิทินเหมือนหน้าวันหยุดประจำ
  const colleagueQ = useQuery<Array<{ start_date: string; end_date: string; same_position?: boolean }>>({
    queryKey: ['employee', 'leave-colleagues', employeeId, month],
    queryFn: () => api.get('/employee/leave-requests/colleagues', { params: { employeeId, month } }).then((r: any) => r.data.data),
    enabled: !!employeeId,
  })
  const colleagueLeaves = colleagueQ.data ?? []
  const colleaguesOnDate = (dateStr: string) => colleagueLeaves.filter(c => c.start_date.slice(0, 10) <= dateStr && c.end_date.slice(0, 10) >= dateStr)

  // วันที่มีคำขอลาอื่นอยู่แล้ว (PENDING/APPROVED ทุกประเภท) — เลือกซ้ำไม่ได้ กันชน LEAVE_OVERLAP
  const takenDates = new Set(
    ownRequests
      .filter(r => r.status !== 'REJECTED')
      .flatMap(r => {
        const out: string[] = []
        let d = r.start_date.slice(0, 10)
        while (d <= r.end_date.slice(0, 10)) { out.push(d); d = addDaysStr(d, 1) }
        return out
      }),
  )

  function toggleDay(dateStr: string) {
    setPicks(p => {
      const next = new Set(p)
      if (next.has(dateStr)) { next.delete(dateStr); return next }
      if (next.size >= remaining) return p   // เกินโควต้า — ไม่เพิ่ม
      next.add(dateStr)
      return next
    })
  }

  const submitMutation = useMutation({
    mutationFn: async () => {
      // ส่งทีละวัน (sequential) — แต่ละวันเป็น LeaveRequest แยกกัน อนุมัติ/ปฏิเสธเป็นวันๆ ได้
      for (const d of picks) {
        await api.post('/employee/leave-requests', {
          employee_id: employeeId, leave_type: activeType?.code,
          start_date: d, end_date: d, days: 1, reason: activeType?.reason,
        })
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['employee', 'leave-requests'] })
      qc.invalidateQueries({ queryKey: ['employee', 'leave-balances'] })
      showResult({ type: 'success', title: 'ส่งคำขอลาแล้ว', subtitle: 'รอผู้จัดการอนุมัติ',
        details: [
          { label: 'ประเภทลา', value: String((activeType as any)?.label ?? (activeType as any)?.name ?? activeType?.code ?? '-') },
          { label: 'จำนวน', value: `${picks.size} วัน` },
          { label: 'วันที่', value: [...picks].sort().map(fmtDateShort).join(', ') },
        ] })
      setPicks(new Set()); setErrorMsg(null); setDone(true)
    },
    onError: (err: any) => {
      const code = err.response?.data?.error?.code
      setErrorMsg(
        code === 'LEAVE_OVERLAP'        ? 'มีวันลาที่ทับซ้อนกันอยู่แล้ว — บางวันอาจส่งไปแล้วก่อนเจอ error นี้' :
        code === 'INSUFFICIENT_BALANCE' ? 'วันลาคงเหลือไม่เพียงพอ' :
        code === 'MONTHLY_CAP_EXCEEDED' ? 'รวมวันหยุด + พักร้อนเดือนนี้ครบเพดานแล้ว' :
        'เกิดข้อผิดพลาด กรุณาลองใหม่'
      )
      qc.invalidateQueries({ queryKey: ['employee', 'leave-requests'] })
      qc.invalidateQueries({ queryKey: ['employee', 'leave-balances'] })
    },
  })

  function changeMonth(delta: number) {
    setMonth(m => addMonths(m, delta))
    setPicks(new Set()); setErrorMsg(null)
  }

  const navBtnStyle: React.CSSProperties = {
    width: 36, height: 36, borderRadius: 10, border: '1px solid rgba(0,0,0,0.08)',
    background: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
    flexShrink: 0, boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
  }

  if (availableTypes.length === 0) {
    return (
      <div style={{ padding: '14px', background: '#F9FAFB', border: '1px solid #E5E7EB', borderRadius: 14, textAlign: 'center', color: '#6B7D90', fontSize: '0.82rem' }}>
        ยังไม่มีโควต้าพักร้อน/ชดเชย — ติดต่อแอดมินให้ตั้งโควต้าให้ก่อน
      </div>
    )
  }

  if (done) {
    return (
      <div style={{ padding: '40px 20px', textAlign: 'center', background: '#F9FAFB', borderRadius: 18 }}>
        <Send size={44} color={COLOR.primary} className="animate-success-pop" style={{ marginBottom: 14 }} />
        <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#1A2B3C' }}>ส่งคำขอแล้ว!</div>
        <div style={{ fontSize: '0.82rem', color: '#6B7280', marginTop: 6, lineHeight: 1.6 }}>รอผู้จัดการพิจารณา<br />คุณจะได้รับแจ้งผลทาง LINE</div>
        <button onClick={() => setDone(false)}
          style={{ marginTop: 20, padding: '12px 28px', borderRadius: 14, border: 'none', cursor: 'pointer', background: COLOR.primary, color: '#fff', fontWeight: 700, fontSize: '0.9rem', fontFamily: 'inherit' }}>
          จองต่อ
        </button>
      </div>
    )
  }

  return (
    <div>
      {/* เลือกประเภทโควต้า */}
      {availableTypes.length > 1 && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          {availableTypes.map(t => {
            const active = leaveType === t.code
            return (
              <button key={t.code} onClick={() => { setLeaveType(t.code); setPicks(new Set()) }}
                style={{ flex: 1, padding: '10px 6px', borderRadius: 12, border: `2px solid ${active ? t.color : 'transparent'}`, cursor: 'pointer', background: active ? `${t.color}15` : 'rgba(0,0,0,0.04)', fontFamily: 'inherit' }}>
                <div style={{ fontSize: '0.8rem', fontWeight: 700, color: active ? t.color : '#6B7280' }}>{t.label}</div>
              </button>
            )
          })}
        </div>
      )}

      <div style={{ padding: '10px 14px', borderRadius: 12, border: `1.5px solid ${activeType?.color}30`, background: `${activeType?.color}0C`, marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontSize: '0.8rem', fontWeight: 600, color: '#6B7D90' }}>คงเหลือ ({activeType?.label})</span>
        <span style={{ fontSize: '0.95rem', fontWeight: 800, color: activeType?.color }}>{remaining} วัน</span>
      </div>

      {/* Month navigator */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <button onClick={() => changeMonth(-1)} style={navBtnStyle}><ChevronLeft size={18} color="#6B7D90" /></button>
        <div style={{ flex: 1, textAlign: 'center', fontWeight: 800, fontSize: '0.9rem', color: '#1A2B3C' }}>{fmtMonthTH(month)}</div>
        <button onClick={() => changeMonth(1)} style={navBtnStyle}><ChevronRight size={18} color="#6B7D90" /></button>
      </div>

      <div style={{ fontSize: '0.78rem', color: '#6B7D90', fontWeight: 600, marginBottom: 10 }}>
        เลือกวันที่ต้องการใช้โควต้า{activeType?.label} ({pickedCount}/{remaining})
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 3, marginBottom: 4 }}>
        {DAYS_SHORT.map(d => <div key={d} style={{ textAlign: 'center', fontSize: '0.6rem', color: '#6B7280', fontWeight: 700, padding: '2px 0' }}>{d}</div>)}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 3, marginBottom: 16 }}>
        {Array.from({ length: totalCells }, (_, i) => {
          const day = i - firstDow + 1
          const inMonth = day >= 1 && day <= daysInMonth
          const dateStr = cellDateStr(month, day)
          const isPast  = dateStr < todayStr
          const isTaken = takenDates.has(dateStr)
          const isSel   = picks.has(dateStr)
          const quotaFull = !isSel && pickedCount >= remaining
          const isPickable = inMonth && !isPast && !isTaken && !quotaFull
          const dayColleagues  = colleaguesOnDate(dateStr)
          const samePosition   = dayColleagues.some(c => c.same_position)
          const otherColleague = !samePosition && dayColleagues.length > 0
          return (
            <button key={i} disabled={!isPickable && !isSel} onClick={() => toggleDay(dateStr)} style={{
              aspectRatio: '1', borderRadius: 10, border: isSel ? `2px solid ${activeType?.color}` : '1px solid #E5E7EB',
              background: isSel ? activeType?.color : (!isPickable && !isSel) ? '#F9FAFB' : '#fff',
              color: isSel ? '#fff' : !inMonth ? '#E5E7EB' : isTaken ? '#FCA5A5' : (!isPickable && !isSel) ? '#D1D5DB' : '#1A2B3C',
              fontSize: '0.78rem', fontWeight: isSel ? 800 : 500, cursor: (isPickable || isSel) ? 'pointer' : 'not-allowed',
              fontFamily: 'inherit', padding: 0, position: 'relative',
            }}>
              {day >= 1 && day <= daysInMonth ? day : ''}
              {(samePosition || otherColleague) && (
                <div style={{ position: 'absolute', bottom: 3, left: '50%', transform: 'translateX(-50%)', width: 4, height: 4, borderRadius: '50%', background: isSel ? 'rgba(255,255,255,0.8)' : samePosition ? '#DC2626' : '#F59E0B' }} />
              )}
            </button>
          )
        })}
      </div>

      {colleagueLeaves.some(c => c.same_position) && (
        <div style={{ fontSize: '0.7rem', color: '#6B7280', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#DC2626', display: 'inline-block' }} />
          เพื่อนร่วมตำแหน่งเดียวกันลาวันนี้แล้ว — ยังขอได้ แอดมินจะเป็นคนพิจารณา
        </div>
      )}

      <button onClick={() => submitMutation.mutate()} disabled={pickedCount === 0 || submitMutation.isPending}
        style={{
          width: '100%', padding: '15px', borderRadius: 16, border: 'none', fontFamily: 'inherit',
          cursor: pickedCount > 0 ? 'pointer' : 'not-allowed',
          background: pickedCount > 0 ? (activeType?.color) : 'rgba(0,0,0,0.08)',
          color: pickedCount > 0 ? '#fff' : '#9CA3AF', fontSize: '1rem', fontWeight: 700,
          marginBottom: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
        }}>
        {submitMutation.isPending
          ? <><Loader2 size={17} className="animate-spin" /> กำลังส่ง...</>
          : pickedCount > 0 ? <><CheckCircle2 size={17} /> ส่งคำขอใช้{activeType?.label} {pickedCount} วัน</> : 'เลือกวันที่ต้องการก่อน'}
      </button>

      {errorMsg && (
        <div style={{ padding: '10px 14px', borderRadius: 10, background: '#FEF2F2', color: '#DC2626', fontSize: '0.82rem', fontWeight: 600, marginBottom: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
          <AlertTriangle size={14} /> {errorMsg}
        </div>
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// Main LeavePage
// ═══════════════════════════════════════════════════════════════════════════════
export default function LeavePage() {
  const employee = useAuthStore(s => s.employee)
  const qc       = useQueryClient()

  // เปิดตรงไปแท็บที่ระบุผ่าน ?tab= ได้ (ใช้กับลิงก์แจ้งเตือน Line ตอนแอดมินเปิดจองวันหยุด)
  const [tab, setTab] = useState<Tab>(() => {
    const t = new URLSearchParams(window.location.search).get('tab')
    return (t === 'booking' || t === 'request' || t === 'calendar') ? t : 'calendar'
  })
  // ?month= มาคู่กับ ?tab=booking เสมอตอนกดจากลิงก์แจ้งเตือน "เปิดจองวันหยุดแล้ว" —
  // ไม่งั้นแท็บจองจะเริ่มที่เดือนปัจจุบันแทนเดือนที่เพิ่งเปิดจองจริง (feedback 2026-09-16)
  const [initialMonth] = useState<string | null>(() => new URLSearchParams(window.location.search).get('month'))
  const [form,       setForm]      = useState({ leaveType: 'SICK', customTypeId: '', startDate: '', endDate: '', reason: '', period: 'FULL' as 'FULL' | 'MORNING' | 'AFTERNOON' | 'CUSTOM', startTime: '', endTime: '' })

  // ประเภทการลาที่ tenant กำหนดเอง — 403 (feature ปิด) = []
  const { data: customLeaveTypes = [] } = useQuery<{ id: string; name: string; color: string }[]>({
    queryKey: ['employee', 'leave-types'],
    // api instance มี baseURL = .../api/v1 อยู่แล้ว — /api/v1 ในนี้ซ้ำ ทำให้ 404
    // (feedback 2026-09-14, เจอจาก console error จริง)
    queryFn: () => api.get('/employee/leave-types').then(r => r.data.data).catch(() => []),
  })
  const [submitDone, setSubmitDone] = useState(false)
  const [errorMsg,   setErrorMsg]  = useState<string | null>(null)
  const [bookingMode, setBookingMode] = useState<'off' | 'leave'>('off')
  const [showDayOffGuide, setShowDayOffGuide] = useState(false)   // คู่มือจองหยุด/สลับ/แก้ไข

  const { data: balances = [] } = useQuery<LeaveBalance[]>({
    queryKey: ['employee', 'leave-balances', employee?.id],
    queryFn: () =>
      api.get('/employee/leave-balances', { params: { employeeId: employee?.id } })
         .then(r => r.data.data),
    enabled: !!employee?.id,
  })

  const { data: requests = [] } = useQuery<LeaveRequest[]>({
    queryKey: ['employee', 'leave-requests', employee?.id],
    queryFn: () =>
      api.get('/employee/leave-requests', { params: { employeeId: employee?.id } })
         .then(r => (r.data.data as any[]).map((x: any) => ({
           ...x,
           start_date: x.start_date?.slice(0, 10) ?? x.start_date,
           end_date:   x.end_date?.slice(0, 10)   ?? x.end_date,
         }))),
    enabled: !!employee?.id,
  })

  const { data: holidays = [] } = useQuery<Holiday[]>({
    queryKey: ['employee', 'holidays', employee?.id],
    queryFn: () =>
      api.get('/employee/holidays').then((r: any) => (r.data.data as any[]).map(h => ({
        date: h.date?.slice(0, 10) ?? h.date,
        name: h.name,
      }))),
    enabled: !!employee?.id,
  })

  // เสาร์/อาทิตย์ของพนักงานคนนี้ (server resolve จากสถานะ→ตำแหน่ง→…→กลุ่ม) — ใช้นับวันทำงานตอนขอลา
  const weekendRules = { sat: employee?.saturday_rule, sun: employee?.sunday_rule }

  const submitMutation = useMutation({
    mutationFn: (payload: object) =>
      api.post('/employee/leave-requests', payload).then(r => r.data.data),
    onSuccess: (created: any) => {
      qc.invalidateQueries({ queryKey: ['employee', 'leave-requests'] })
      qc.invalidateQueries({ queryKey: ['employee', 'leave-balances'] })
      {
        const sd = form.startDate, ed = form.endDate || form.startDate
        // พักร้อนที่เกินเพดานรวม หยุด+พักร้อน 10 วัน/เดือน — ส่งได้ แต่ต้องรอแอดมินพิจารณา (feedback 2026-10-14)
        const over = created?.over_limit_note as string | undefined
        showResult({ type: 'success', title: 'ส่งคำขอลาแล้ว', subtitle: over ? 'เกินเพดานหยุด+พักร้อน 10 วัน/เดือน — รอแอดมินพิจารณา' : 'รอผู้จัดการอนุมัติ',
          details: [
            ...(over ? [{ label: 'หมายเหตุ', value: over }] : []),
            { label: 'ช่วงวันที่', value: sd === ed ? fmtDateShort(sd) : `${fmtDateShort(sd)} – ${fmtDateShort(ed)}` },
            { label: 'จำนวน', value: `${countDays(sd, ed, weekendRules)} วัน` },
            ...(form.reason ? [{ label: 'เหตุผล', value: form.reason }] : []),
          ] })
      }
      setSubmitDone(true)
      setForm({ leaveType: 'SICK', customTypeId: '', startDate: '', endDate: '', reason: '', period: 'FULL', startTime: '', endTime: '' })
    },
    onError: (err: any) => {
      const code = err.response?.data?.error?.code
      if (code === 'LEAVE_BACKDATE_EXCEEDED') setErrorMsg('ยื่นลาย้อนหลังเกินกำหนดของบริษัท — ติดต่อแอดมินให้บันทึกให้')
      else if (code === 'LEAVE_OVERLAP')   setErrorMsg('มีวันลาที่ทับซ้อนกันอยู่แล้ว')
      else if (code === 'INSUFFICIENT_BALANCE') setErrorMsg('วันลาคงเหลือไม่เพียงพอ')
      else if (code === 'LEAVE_DISABLED')  setErrorMsg('สาขาของคุณปิดการลาประเภทนี้ — ยื่นได้เฉพาะลาป่วย/ลาคลอด')
      else if (code === 'INVALID_TIME_RANGE') setErrorMsg('ช่วงเวลาที่ลาไม่ถูกต้อง')
      else if (code === 'MONTHLY_CAP_EXCEEDED') setErrorMsg('รวมวันหยุด + พักร้อนเดือนนี้ครบเพดานแล้ว')
      else setErrorMsg('เกิดข้อผิดพลาด กรุณาลองใหม่')
    },
  })

  // FULL = นับช่วงวัน (ตัด ส-อา), MORNING/AFTERNOON = 0.5, CUSTOM = ชั่วโมง/8 ปัด 0.5
  function calcLeaveDays(): number {
    if (form.period === 'MORNING' || form.period === 'AFTERNOON') return 0.5
    if (form.period === 'CUSTOM') {
      const m = (t: string) => { const x = /^(\d{1,2}):(\d{2})$/.exec(t); return x ? +x[1] * 60 + +x[2] : NaN }
      const mins = m(form.endTime) - m(form.startTime)
      return Number.isFinite(mins) && mins > 0 ? Math.max(0.5, Math.round(mins / 60 / 8 * 2) / 2) : 0
    }
    return countDays(form.startDate, form.endDate, weekendRules)
  }

  const handleSubmitLeave = useCallback(() => {
    if (!form.startDate || !form.reason.trim()) return
    const partial = form.period !== 'FULL'
    const endDate = partial ? form.startDate : form.endDate
    if (!endDate) return
    if (form.period === 'CUSTOM' && (!form.startTime || !form.endTime)) { setErrorMsg('กรุณาระบุช่วงเวลา'); return }
    const days = calcLeaveDays()
    if (days === 0) { setErrorMsg(partial ? 'ช่วงเวลาที่เลือกไม่ถูกต้อง' : 'วันที่เลือกไม่มีวันทำงาน'); return }
    setErrorMsg(null)
    submitMutation.mutate({
      employee_id: employee?.id,
      leave_type:  form.leaveType,
      ...(form.leaveType === 'OTHER' ? { custom_type_id: form.customTypeId } : {}),
      start_date:  form.startDate,
      end_date:    endDate,
      days,
      reason: form.reason,
      leave_period: form.period,
      ...(form.period === 'CUSTOM' ? { start_time: form.startTime, end_time: form.endTime } : {}),
    })
  }, [form, employee, submitMutation])

  // leave_enabled=false → ยื่นได้เฉพาะลาป่วย/ลาคลอด (ลากิจ/พักร้อน/ชดเชย โดนบล็อก)
  const leaveRestricted = employee?.leave_enabled === false
  const availableLeaveTypes = leaveRestricted
    ? LEAVE_TYPES.filter(lt => lt.code === 'SICK' || lt.code === 'MATERNITY')
    : LEAVE_TYPES.filter(lt => lt.code !== 'COMPENSATE')   // ไม่ให้เลือก "วันหยุดชดเชย" ในฟอร์มขอลา (ใบลาชดเชยเดิมยังแสดงชื่อได้จาก LEAVE_TYPES)
  useEffect(() => {
    if (leaveRestricted && !availableLeaveTypes.some(lt => lt.code === form.leaveType)) {
      setForm(f => ({ ...f, leaveType: 'SICK' }))
    }
  }, [leaveRestricted, form.leaveType])

  // ยื่นลาย้อนหลังได้ถึงวันไหน — ตามนโยบายบริษัท (null = ไม่จำกัด → ให้ย้อนได้ถึงต้นปี)
  const minLeaveDate = (() => {
    const back = employee?.leave_backdate_days
    const d = new Date()
    d.setDate(d.getDate() - (back == null ? 366 : back))
    return d.toISOString().slice(0, 10)
  })()

  const days      = calcLeaveDays()
  const submitting = submitMutation.isPending

  // พรีวิวก่อนกดยื่น: ลาทับวันหยุด/วันลาของคนตำแหน่งเดียวกันไหม + ถูกหักกี่บาท (ตั้งอัตราที่หน้าแอดมิน → นโยบายการลา)
  const previewEnd = form.period === 'FULL' ? form.endDate : form.startDate
  const { data: conflictPreview } = useQuery<{ enabled: boolean; has_conflict: boolean; fee: number; days: { date: string; fee: number; with: string[] }[] }>({
    queryKey: ['employee', 'leave-conflict-preview', employee?.id, form.startDate, previewEnd],
    queryFn: () => api.get('/employee/leave-requests/conflict-preview', { params: { start_date: form.startDate, end_date: previewEnd } }).then((r: any) => r.data.data),
    enabled: !!employee?.id && !!form.startDate && !!previewEnd && previewEnd >= form.startDate,
    staleTime: 30_000,
  })
  const canSubmit  = !!form.startDate && (form.period !== 'FULL' || !!form.endDate) && !!form.reason.trim() && days > 0

  return (
    <div className="page-container lx-page" style={{ maxWidth: 430, margin: '0 auto', background: '#EAF4FF url(/checkin/bg.webp) center top / cover fixed no-repeat' }}>
      <style>{`
        @keyframes lx-owl { 0%, 100% { transform: translateY(0) rotate(0) } 50% { transform: translateY(-4px) rotate(-1deg) } }
        .lx-tab { transition: background .15s, transform .12s }
        .lx-tab:active { transform: scale(.96) }
        @media (prefers-reduced-motion: reduce) { .lx-owl { animation: none !important } }
      `}</style>
      <div style={{ padding: '16px 16px 120px' }}>

        {/* ── แบนเนอร์ชายหาด + นกฮูกนอนพักผ่อน ─────────────────── */}
        <div style={{ position: 'relative', overflow: 'hidden', borderRadius: 30, minHeight: 168,
          background: 'linear-gradient(180deg, #5BB8FF 0%, #A6DBFF 52%, #3AA9F2 52.5%, #1E8FE0 70%, #F4D9A6 70.5%, #F0CE92 100%)',
          boxShadow: '0 12px 30px rgba(27,110,240,0.25)' }}>
          <span aria-hidden="true" style={{ position: 'absolute', left: 130, top: 22, width: 96, height: 34, borderRadius: 99, background: 'rgba(255,255,255,0.85)' }} />
          <span aria-hidden="true" style={{ position: 'absolute', left: 160, top: 10, width: 56, height: 36, borderRadius: '50%', background: 'rgba(255,255,255,0.9)' }} />
          <span aria-hidden="true" style={{ position: 'absolute', right: 150, top: 34, width: 70, height: 26, borderRadius: 99, background: 'rgba(255,255,255,0.7)' }} />
          <span aria-hidden="true" style={{ position: 'absolute', left: 0, right: 0, top: '58%', height: 3, background: 'rgba(255,255,255,0.45)' }} />
          <div style={{ position: 'relative', zIndex: 1, padding: '24px 22px', maxWidth: '62%' }}>
            <div style={{ fontWeight: 800, fontSize: '2.2rem', color: '#0B2A8A', lineHeight: 1.1 }}>วันลา</div>
            <div style={{ fontSize: '0.88rem', color: '#0B2A6B', marginTop: 8, lineHeight: 1.45, fontWeight: 600 }}>
              {employee?.first_name} {employee?.last_name} · จัดการวันลา
            </div>
          </div>
          <img src="/checkin/owl-beach.webp" alt="" aria-hidden="true" draggable={false} className="lx-owl"
            style={{ position: 'absolute', right: -14, bottom: -10, width: 190, height: 190, objectFit: 'contain', zIndex: 2, pointerEvents: 'none' }} />
        </div>

        {/* ── วันลาคงเหลือ (แถบฟ้าแก้ว) ─────────────────────────── */}
        <div style={{ display: 'flex', marginTop: 14, borderRadius: 26, padding: '16px 6px', background: 'linear-gradient(180deg, #3CB4FF, #1479E0)', boxShadow: '0 10px 24px rgba(20,121,224,0.32), inset 0 1px 0 rgba(255,255,255,0.45)' }}>
          {/* ไม่โชว์วันหยุดชดเชยในแถบนี้ (feedback 2026-10-28) */}
          {balances.filter(b => b.leave_type !== 'COMPENSATE').map((b, i) => {
            const cfg = DISPLAY_LEAVE_TYPES.find(t => t.code === b.leave_type)
            return (
              <div key={b.leave_type} style={{ flex: 1, minWidth: 0, textAlign: 'center', padding: '0 4px', borderLeft: i ? '1px solid rgba(255,255,255,0.28)' : 'none' }}>
                <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{cfg?.label ?? b.leave_type}</div>
                <div style={{ marginTop: 4, color: '#fff', fontWeight: 800, fontSize: '1.9rem', lineHeight: 1.1, textShadow: '0 2px 8px rgba(0,60,160,0.35)' }}>
                  {b.total_days - b.used_days} <span style={{ fontSize: '0.8rem', fontWeight: 700, opacity: 0.95 }}>วัน</span>
                </div>
              </div>
            )
          })}
        </div>

        {/* ── แท็บ ─────────────────────────────────────────────── */}
        <div style={{ display: 'flex', alignItems: 'center', marginTop: 14, padding: 7, borderRadius: 26, background: 'rgba(235,243,254,0.96)', border: '1px solid #DCE8F8', boxShadow: '0 6px 20px rgba(36,75,131,0.08)' }}>
          {([
            { id: 'calendar', label: 'ปฏิทิน',   Icon: Calendar },
            { id: 'booking',  label: 'จองหยุด',  Icon: Palmtree },
            { id: 'request',  label: 'ขอลา',     Icon: FileText },
          ] as { id: Tab; label: string; Icon: typeof Calendar }[]).map(t => {
            const on = tab === t.id
            return (
              <button key={t.id} className="lx-tab" aria-pressed={on}
                onClick={() => { setTab(t.id); setSubmitDone(false); setErrorMsg(null) }}
                style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, padding: '14px 4px', borderRadius: 20, border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: '1rem', fontWeight: 800,
                  background: on ? '#fff' : 'transparent', color: on ? '#1D6FE0' : '#64748B', boxShadow: on ? '0 4px 14px rgba(29,111,224,0.18)' : 'none' }}>
                <t.Icon size={20} strokeWidth={2.2} /> {t.label}
              </button>
            )
          })}
        </div>

      {/* ── เนื้อหา ─────────────────────────────────────────────── */}
      <div style={{ marginTop: 14, background: 'rgba(255,255,255,0.94)', borderRadius: 28, padding: '18px 14px', border: '1px solid #E3ECF8', boxShadow: '0 6px 22px rgba(36,75,131,0.08)' }}>

        {/* ── ปฏิทิน ─────────────────────────────────────────── */}
        {tab === 'calendar' && (
          <PersonalCalendar employeeId={employee?.id ?? ''} requests={requests} holidays={holidays} statusType={employee?.employee_status_type}
            myRules={{ saturday_rule: employee?.saturday_rule, sunday_rule: employee?.sunday_rule, pool: employee?.off_quota_mode === 'WEEKENDS_IN_MONTH' }} onBooking={() => setTab('booking')} />
        )}

        {/* ── Request ─────────────────────────────────────────── */}
        {tab === 'request' && (
          submitDone ? (
            <div style={{ padding: '40px 20px', textAlign: 'center', background: '#F9FAFB', borderRadius: 18 }}>
              <Send size={44} color={COLOR.primary} className="animate-success-pop" style={{ marginBottom: 14 }} />
              <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#1A2B3C' }}>ส่งคำขอแล้ว!</div>
              <div style={{ fontSize: '0.82rem', color: '#6B7280', marginTop: 6, lineHeight: 1.6 }}>รอผู้จัดการพิจารณา<br />คุณจะได้รับแจ้งผลทาง LINE</div>
              <button onClick={() => { setSubmitDone(false); setTab('calendar') }}
                style={{ marginTop: 20, padding: '12px 28px', borderRadius: 14, border: 'none', cursor: 'pointer', background: COLOR.primary, color: '#fff', fontWeight: 700, fontSize: '0.9rem', fontFamily: 'inherit' }}>
                ดูประวัติ
              </button>
            </div>
          ) : (
            <div style={{ background: '#F9FAFB', borderRadius: 18, padding: '20px 16px' }}>
              {leaveRestricted && (
                <div style={{ marginBottom: 14, padding: '10px 14px', borderRadius: 12, background: '#FEF3C7', color: '#92400E', fontSize: '0.78rem', fontWeight: 600, display: 'flex', alignItems: 'flex-start', gap: 6, lineHeight: 1.5 }}>
                  <Lock size={14} style={{ flexShrink: 0, marginTop: 1 }} />
                  สาขาของคุณปิดการลากิจ/พักร้อน — ยื่นได้เฉพาะลาป่วยและลาคลอด
                </div>
              )}
              {/* Leave type — dropdown (รองรับประเภทมาตรฐาน + ของบริษัทได้ไม่จำกัด) */}
              {(() => {
                const selColor = form.leaveType === 'OTHER'
                  ? (customLeaveTypes.find(c => c.id === form.customTypeId)?.color ?? '#6B7280')
                  : (LEAVE_TYPES.find(t => t.code === form.leaveType)?.color ?? '#6B7280')
                return (
                  <div style={{ marginBottom: 16 }}>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#6B7D90', marginBottom: 8 }}>ประเภทการลา</div>
                    <div style={{ position: 'relative' }}>
                      <span style={{ position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)', width: 10, height: 10, borderRadius: '50%', background: selColor, pointerEvents: 'none' }} />
                      <select
                        value={form.leaveType === 'OTHER' ? `custom:${form.customTypeId}` : form.leaveType}
                        onChange={e => {
                          const v = e.target.value
                          if (v.startsWith('custom:')) setForm(f => ({ ...f, leaveType: 'OTHER', customTypeId: v.slice(7) }))
                          else setForm(f => ({ ...f, leaveType: v, customTypeId: '' }))
                        }}
                        style={{ width: '100%', padding: '13px 36px 13px 32px', borderRadius: 12, border: `1.5px solid ${selColor}55`, fontSize: '0.92rem', fontWeight: 700, color: '#1A2B3C', background: '#fff', boxSizing: 'border-box', fontFamily: 'inherit', appearance: 'none', WebkitAppearance: 'none' }}>
                        <optgroup label="ประเภทมาตรฐาน">
                          {availableLeaveTypes.map(lt => <option key={lt.code} value={lt.code}>{lt.label}</option>)}
                        </optgroup>
                        {!leaveRestricted && customLeaveTypes.length > 0 && (
                          <optgroup label="ประเภทของบริษัท">
                            {customLeaveTypes.map(ct => <option key={ct.id} value={`custom:${ct.id}`}>{ct.name}</option>)}
                          </optgroup>
                        )}
                      </select>
                      <span style={{ position: 'absolute', right: 14, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', color: '#9CA3AF', fontSize: '0.7rem' }}>▼</span>
                    </div>
                  </div>
                )
              })()}
              {/* Leave balance — field แยกต่างหาก อัปเดตตามประเภทที่เลือกอยู่ */}
              {form.leaveType !== 'OTHER' && (() => {
                const selCfg = LEAVE_TYPES.find(t => t.code === form.leaveType)!
                const selBal = balances.find(b => b.leave_type === form.leaveType)
                const remaining = selBal ? selBal.total_days - selBal.used_days : null
                return (
                  <div style={{ marginBottom: 16 }}>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#6B7D90', marginBottom: 6 }}>วันลาคงเหลือ ({selCfg.label})</div>
                    <div style={{
                      padding: '11px 14px', borderRadius: 12, border: `1.5px solid ${selCfg.color}30`,
                      background: `${selCfg.color}0C`, fontSize: '0.95rem', fontWeight: 800, color: selCfg.color,
                    }}>
                      {remaining !== null ? `${remaining} วัน` : '—'}
                    </div>
                  </div>
                )
              })()}
              {/* ช่วงการลา */}
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#6B7D90', marginBottom: 6 }}>ช่วงการลา</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {([
                    { v: 'FULL', label: 'เต็มวัน' },
                    { v: 'MORNING', label: 'ครึ่งเช้า' },
                    { v: 'AFTERNOON', label: 'ครึ่งบ่าย' },
                    { v: 'CUSTOM', label: 'ระบุเวลา' },
                  ] as const).map(o => {
                    const active = form.period === o.v
                    return (
                      <button key={o.v} onClick={() => setForm(f => ({ ...f, period: o.v }))}
                        style={{ padding: '8px 12px', borderRadius: 10, border: `2px solid ${active ? COLOR.primary : 'transparent'}`, background: active ? `${COLOR.primary}15` : 'rgba(0,0,0,0.04)', fontFamily: 'inherit', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700, color: active ? COLOR.primary : '#6B7280' }}>
                        {o.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              {form.period === 'CUSTOM' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 16 }}>
                  <div>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#6B7D90', marginBottom: 6 }}>ลาตั้งแต่เวลา</div>
                    <input type="time" value={form.startTime} onChange={e => setForm(f => ({ ...f, startTime: e.target.value }))}
                      style={{ width: '100%', padding: '11px 12px', borderRadius: 12, border: '1px solid #e5e7eb', fontSize: '0.9rem', background: '#fff', boxSizing: 'border-box', fontFamily: 'inherit' }} />
                  </div>
                  <div>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#6B7D90', marginBottom: 6 }}>ถึงเวลา</div>
                    <input type="time" value={form.endTime} onChange={e => setForm(f => ({ ...f, endTime: e.target.value }))}
                      style={{ width: '100%', padding: '11px 12px', borderRadius: 12, border: '1px solid #e5e7eb', fontSize: '0.9rem', background: '#fff', boxSizing: 'border-box', fontFamily: 'inherit' }} />
                  </div>
                </div>
              )}

              {/* Dates */}
              <div style={{ display: 'grid', gridTemplateColumns: form.period === 'FULL' ? '1fr 1fr' : '1fr', gap: 10, marginBottom: 16 }}>
                <div>
                  <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#6B7D90', marginBottom: 6 }}>{form.period === 'FULL' ? 'วันที่เริ่มลา' : 'วันที่ลา'}</div>
                  <ThaiDatePicker value={form.startDate} onChange={v => setForm(f => ({
                    ...f, startDate: v,
                    // ลาวันเดียว (กรณีส่วนใหญ่) ไม่อยากให้ต้องกดวันที่สิ้นสุดซ้ำอีกรอบ — auto
                    // เติมให้ตรงกับวันเริ่มไปก่อน ถ้าจะลาหลายวันค่อยไปแก้ "วันที่สิ้นสุด" เอง
                    // (ไม่ทับถ้าเคยเลือกช่วงหลายวันไว้แล้วและยังไม่ขัดกับวันเริ่มใหม่)
                    endDate: (!f.endDate || f.endDate < v) ? v : f.endDate,
                  }))} min={minLeaveDate} />
                </div>
                {form.period === 'FULL' && (
                  <div>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#6B7D90', marginBottom: 6 }}>วันที่สิ้นสุด</div>
                    <ThaiDatePicker value={form.endDate} onChange={v => setForm(f => ({ ...f, endDate: v }))} min={form.startDate || minLeaveDate} />
                  </div>
                )}
              </div>
              {form.period === 'FULL' && form.startDate && form.endDate && days === 0 && (
                <div role="alert" style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 10, background: '#FFFBEB', border: '1px solid #FDE68A', color: '#B45309', fontSize: '0.8rem', lineHeight: 1.6, display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                  <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                  <span>วันที่เลือกเป็นวันหยุดเสาร์-อาทิตย์ของคุณ ไม่มีวันทำงานให้ลา — เลือกวันอื่น หรือถ้าคุณทำงานวันนี้ ให้แจ้ง HR ตั้งค่าวันทำงานเสาร์-อาทิตย์ให้ถูกต้อง</span>
                </div>
              )}
              {days > 0 && (
                <div style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 8, background: `${COLOR.primary}08`, fontSize: '0.82rem', color: COLOR.primary, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Calendar size={14} /> {form.period === 'FULL' ? `รวม ${days} วันทำงาน` : `หักโควต้า ${days} วัน`}
                </div>
              )}
              {conflictPreview?.has_conflict && (
                <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 10, background: conflictPreview.fee > 0 ? '#FEF2F2' : '#FFFBEB', border: `1px solid ${conflictPreview.fee > 0 ? '#FECACA' : '#FDE68A'}`, color: conflictPreview.fee > 0 ? '#B91C1C' : '#B45309', fontSize: '0.8rem', lineHeight: 1.6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, marginBottom: 4 }}>
                    <AlertTriangle size={14} />
                    {conflictPreview.fee > 0 ? `ลาทับวันหยุดเพื่อนร่วมตำแหน่ง — ถูกหัก ${conflictPreview.fee.toLocaleString()} บาท` : 'มีเพื่อนตำแหน่งเดียวกันหยุด/ลาในวันนี้'}
                  </div>
                  {conflictPreview.days.map(d => (
                    <div key={d.date} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span>{new Date(d.date + 'T00:00:00').toLocaleDateString('th-TH', { day: 'numeric', month: 'short', weekday: 'short' })} · {d.with.join(', ')}</span>
                      {d.fee > 0 && <strong>{d.fee.toLocaleString()} บ.</strong>}
                    </div>
                  ))}
                  <div style={{ marginTop: 4, fontSize: '0.74rem', opacity: 0.85 }}>
                    {conflictPreview.fee > 0 ? 'ถ้าไม่ต้องการถูกหัก เลือกวันอื่นที่ไม่ตรงกับเพื่อนได้ — ยังกดยื่นได้ตามปกติ แอดมินจะเห็นยอดหักในคำขอ' : 'ยังยื่นได้ตามปกติ แอดมินจะพิจารณาตอนอนุมัติ'}
                  </div>
                </div>
              )}
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#6B7D90', marginBottom: 6 }}>เหตุผล *</div>
                <textarea value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))}
                  placeholder="ระบุเหตุผลในการลา..." rows={3}
                  style={{ width: '100%', padding: '12px 14px', borderRadius: 12, border: `1px solid #e5e7eb`, fontSize: '0.88rem', background: '#fff', outline: 'none', boxSizing: 'border-box', resize: 'none', lineHeight: 1.55, fontFamily: 'inherit' }} />
              </div>
              {errorMsg && <div style={{ marginBottom: 12, padding: '10px 14px', borderRadius: 10, background: '#FEF2F2', color: '#DC2626', fontSize: '0.82rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}><AlertTriangle size={14} /> {errorMsg}</div>}
              <button onClick={handleSubmitLeave} disabled={!canSubmit || submitting}
                style={{ width: '100%', padding: '15px', borderRadius: 14, border: 'none', cursor: canSubmit ? 'pointer' : 'not-allowed', background: canSubmit ? COLOR.primary : 'rgba(0,0,0,0.08)', color: canSubmit ? '#fff' : '#9CA3AF', fontSize: '1rem', fontWeight: 700, fontFamily: 'inherit', transition: 'all 0.2s', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                {submitting ? <><Loader2 size={17} className="animate-spin" /> กำลังส่ง...</> : <><Send size={17} /> ส่งคำขอลา</>}
              </button>
            </div>
          )
        )}

        {/* ── จองหยุด ─────────────────────────────────────────── */}
        {tab === 'booking' && (
          <>
            <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
              {([
                { id: 'off',   label: 'วันหยุดประจำ' },
                { id: 'leave', label: 'พักร้อน/ชดเชย' },
              ] as { id: 'off' | 'leave'; label: string }[]).map(m => {
                const active = bookingMode === m.id
                return (
                  <button key={m.id} onClick={() => setBookingMode(m.id)}
                    style={{ flex: 1, padding: '9px 6px', borderRadius: 12, border: `2px solid ${active ? COLOR.primary : 'transparent'}`, cursor: 'pointer', background: active ? `${COLOR.primary}15` : 'rgba(0,0,0,0.04)', fontFamily: 'inherit' }}>
                    <span style={{ fontSize: '0.8rem', fontWeight: 700, color: active ? COLOR.primary : '#6B7280' }}>{m.label}</span>
                  </button>
                )
              })}
            </div>

            {bookingMode === 'off' && (
              <button onClick={() => setShowDayOffGuide(true)}
                style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '11px 14px', marginBottom: 14, borderRadius: 14, border: '1px solid #D5E3FA', background: '#EEF4FF', color: '#1D4ED8', fontWeight: 700, fontSize: '0.85rem', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}>
                <BookOpen size={18} style={{ flexShrink: 0 }} />
                <span style={{ flex: 1 }}>ดูวิธีจองหยุด · สลับกับเพื่อน · ขอเปลี่ยนวัน</span>
                <ChevronRight size={16} style={{ flexShrink: 0 }} />
              </button>
            )}
            {showDayOffGuide && <DayOffGuide onClose={() => setShowDayOffGuide(false)} />}

            {bookingMode === 'off' && employee?.id && <SwapRequestsPanel employeeId={employee.id} />}

            {bookingMode === 'off' ? (
              employee?.booking_enabled === false ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: '32px 20px', textAlign: 'center' }}>
                  <div style={{ width: 48, height: 48, borderRadius: '50%', background: `${COLOR.primary}15`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Lock size={22} color={COLOR.primary} />
                  </div>
                  <p style={{ margin: 0, fontSize: '0.85rem', fontWeight: 700, color: '#374151' }}>สาขาของคุณไม่ต้องจองวันหยุด</p>
                  <p style={{ margin: 0, fontSize: '0.78rem', color: '#6B7280', maxWidth: 260 }}>
                    ระบบตั้งวันหยุดประจำให้อัตโนมัติแล้วตามตารางของกลุ่ม ถ้ามีข้อสงสัยติดต่อแอดมิน
                  </p>
                </div>
              ) : employee?.weekly_off_mode === 'MONTHLY_BATCH' ? (
                <MonthlyBatchBooking employeeId={employee?.id ?? ''} branchId={employee?.branch?.id ?? ''} initialMonth={initialMonth} />
              ) : (
                <WeeklyBooking employeeId={employee?.id ?? ''} branchId={employee?.branch?.id ?? ''} initialMonth={initialMonth} />
              )
            ) : employee?.leave_enabled === false ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: '32px 20px', textAlign: 'center' }}>
                <div style={{ width: 48, height: 48, borderRadius: '50%', background: `${COLOR.primary}15`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Lock size={22} color={COLOR.primary} />
                </div>
                <p style={{ margin: 0, fontSize: '0.85rem', fontWeight: 700, color: '#374151' }}>สาขาของคุณปิดการยื่นคำขอลา</p>
                <p style={{ margin: 0, fontSize: '0.78rem', color: '#6B7280', maxWidth: 260 }}>ถ้าจำเป็นต้องใช้วันพักร้อน/ชดเชย กรุณาติดต่อแอดมิน</p>
              </div>
            ) : (
              <LeaveQuotaBooking employeeId={employee?.id ?? ''} balances={balances} ownRequests={requests} />
            )}
          </>
        )}
      </div>
      </div>
    </div>
  )
}
