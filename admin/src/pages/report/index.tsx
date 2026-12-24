// admin/src/pages/report/index.tsx — Attendance History Report
import { useState, useMemo, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { CalendarDays, CalendarOff, Palmtree, Thermometer, Baby, ClipboardList, X, Check, AlertTriangle, AlertOctagon, Search, Wallet, Download, MapPin, LayoutGrid, Table2, BarChart3, Clock, ArrowLeft, Flag, Landmark, Building2, Gift } from 'lucide-react'
import { api } from '../../lib/axios'
import { useIsMobile } from '../../hooks/useIsMobile'
import InfoTooltip from '../../components/ui/InfoTooltip'
import ReportBarChart from '../../components/shared/ReportBarChart'
import { avatarUrl } from '../../lib/upload'
import { fmtThaiDate } from '../../lib/format'
import { OrgFilterBar, EMPTY_ORG_FILTER, buildEmployeeOrgMap, matchesOrgFilter } from '../../components/shared/OrgFilterBar'
import type { OrgFilterValue } from '../../components/shared/OrgFilterBar'
import ReportExportBar from '../../components/shared/ReportExportBar'
import PdfExportModal from './PdfExportModal'
import PageLinks from '../../components/ui/PageLinks'
import { downloadCsv } from '../../lib/exportCsv'
import { printTable } from '../../lib/printTable'
import MonthNav from '../../components/ui/MonthNav'

interface AttendanceRecord {
  id: string
  date: string
  check_in_at:  string | null
  check_out_at: string | null
  is_late:      boolean
  late_minutes?: number
  is_absent:    boolean
  fine:         string
  carried_fine: string
  note:         string | null
  employee: {
    id: string
    first_name: string
    last_name:  string
    nickname:   string | null
    employee_code: string
    branch: { id: string; name: string }
  }
  shift: { id: string; name: string; start_time: string; end_time: string }
}

interface Employee { id: string; first_name: string; last_name: string; nickname: string | null; photo_url: string | null; employee_code: string; branch: { id: string; name: string; group_id?: string | null }; hired_at?: string | null; position_id?: string | null; checkin_exempt?: boolean; branch_id?: string; department?: string | null; status?: string; status_effective_date?: string | null }
interface HolidayRow { id: string; name: string; date: string; type?: string; target_branches?: string[] | null; target_departments?: string[] | null; employee_includes?: string[] | null; employee_excludes?: string[] | null }
// วันหยุดแถวนี้ใช้กับพนักงานคนนี้ไหม (mirror holidayAppliesTo ฝั่ง server: ยกเว้นรายคน > รวมรายคน > สาขา/แผนก; ว่าง = ทุกคน)
function holidayApplies(h: HolidayRow, emp: { id: string; branchId: string; department?: string | null }): boolean {
  if ((h.employee_excludes ?? []).includes(emp.id)) return false
  if ((h.employee_includes ?? []).includes(emp.id)) return true
  const branches = h.target_branches ?? [], depts = h.target_departments ?? []
  const deptCode = (emp.department ?? '').slice(0, 2).trim()
  return (branches.length === 0 || branches.includes(emp.branchId)) && (depts.length === 0 || depts.some(d => String(d).slice(0, 2).trim() === deptCode))
}
const HOLIDAY_KIND: Record<string, { label: string; bg: string; color: string; Icon: typeof Flag }> = {
  NATIONAL:  { label: 'วันหยุดนักขัตฤกษ์',  bg: '#ccfbf1', color: '#0f766e', Icon: Flag },
  RELIGIOUS: { label: 'วันสำคัญทางศาสนา',   bg: '#e0e7ff', color: '#4338ca', Icon: Landmark },
  COMPANY:   { label: 'วันหยุดบริษัท',      bg: '#e2e8f0', color: '#334155', Icon: Building2 },
}
const COMP_STYLE = { label: 'วันหยุดชดเชย', bg: '#cffafe', color: '#0e7490' }
interface ApiPosition { id: string; department?: { id: string; division?: { group_id?: string | null } | null } | null }

interface LeaveRequest {
  id: string
  employee_id: string
  leave_type: string
  start_date: string
  end_date: string
  status: string
  reason: string | null
  days?: number
  leave_period?: 'FULL' | 'MORNING' | 'AFTERNOON' | 'CUSTOM'
  start_time?: string | null
  end_time?: string | null
}

function fmtTime(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' })
}
function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate()
}
function toYMD(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

const MONTHS_TH = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน',
                   'กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม']

// รายวันที่ "ไม่มีข้อมูล" → "3, 7 ก.ย." (ตัดที่ 6 วันแรก กันล้นการ์ด)
function fmtMissingDates(dates: string[]): string {
  const shown = dates.slice(0, 6).map(dk => {
    const d = new Date(dk + 'T00:00:00')
    return `${d.getDate()} ${MONTHS_TH[d.getMonth()].slice(0, 3)}`
  }).join(', ')
  return dates.length > 6 ? `${shown} และอีก ${dates.length - 6} วัน` : shown
}
const DAYS_TH = ['อา','จ','อ','พ','พฤ','ศ','ส']

// รายวันที่ "ไม่มีข้อมูล" แบบกดได้ทีละวัน — พาไปหน้า "เช็คอินวันนี้" ที่วันนั้น +
// เปิดโมดัลลงบันทึกให้พนักงานคนนี้ทันที (อัปเดตให้มีข้อมูล)
function MissingDateChips({ dates, onOpen }: { dates: string[]; onOpen: (dateKey: string) => void }) {
  const shown = dates.slice(0, 6)
  const extra = dates.length - shown.length
  return (
    <>
      {shown.map((dk, i) => {
        const d = new Date(dk + 'T00:00:00')
        return (
          <span key={dk}>
            <button
              onClick={e => { e.stopPropagation(); onOpen(dk) }}
              title={`ไปลงบันทึกให้วันที่ ${dk}`}
              style={{ background: 'none', border: 'none', padding: 0, margin: 0, font: 'inherit', color: 'inherit', textDecoration: 'underline', textUnderlineOffset: 2, cursor: 'pointer' }}
            >
              {d.getDate()} {MONTHS_TH[d.getMonth()].slice(0, 3)}
            </button>
            {i < shown.length - 1 ? ', ' : ''}
          </span>
        )
      })}
      {extra > 0 && ` และอีก ${extra} วัน`}
    </>
  )
}

// ตัวกรองสถานะรายวัน — มา=มาปกติ · สาย=มาสาย (ระดับ 1/2) · ขาด=ขาด (ไม่รวม "ไม่มีข้อมูล" ซึ่งมีปุ่มกรองแยก) · ลา=ใบลาที่อนุมัติ (ไม่รวมวันหยุดประจำ/นักขัตฤกษ์)
type StatusKey = 'ok' | 'late' | 'absent' | 'leave'
const STATUS_FILTERS: { key: StatusKey; label: string; bg: string; fg: string }[] = [
  { key: 'ok',     label: 'มา',   bg: '#dcfce7', fg: '#15803d' },
  { key: 'late',   label: 'สาย',  bg: '#fef3c7', fg: '#92400e' },
  { key: 'absent', label: 'ขาด',  bg: '#fee2e2', fg: '#dc2626' },
  { key: 'leave',  label: 'ลา',   bg: '#ede9fe', fg: '#6d28d9' },
]
function statusKeyOf(ci: { status: string; tip: string | ReactNode }): StatusKey | null {
  const tip = String(ci.tip ?? '')
  if (ci.status === 'ok') return 'ok'
  if (ci.status === 'late' || ci.status === 'late2') return 'late'
  if (ci.status === 'absent') return tip.startsWith('ไม่มีข้อมูล') ? null : 'absent'
  if (ci.status === 'leave' || ci.status === 'sick' || ci.status === 'vacation' || ci.status === 'personal') return tip.includes('หยุด') ? null : 'leave'
  return null
}

function initials(first: string, last: string) {
  return (first.charAt(0) + last.charAt(0)).toUpperCase()
}

// วันนี้ตามเวลาไทย (YYYY-MM-DD) — ไม่ใช้ toISOString() ตรงๆ เพราะเป็น UTC ช่วงเที่ยงคืน–7 โมงเช้าจะเพี้ยนไป 1 วัน
function bangkokToday(): string {
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10)
}
function addDaysYMD(ymd: string, n: number): string {
  const d = new Date(ymd + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

// แท็กส้มเล็ก "มาทำงานวันหยุด/วันลา" — ใช้ในแถวรายวัน (นับเป็นมาปกติ แต่ให้เห็นว่าวันนั้นเดิมเป็นวันหยุด/ลา)
function WorkedOffTag({ kind }: { kind: 'วันหยุด' | 'วันลา' }) {
  return (
    <span style={{ marginLeft: 6, display: 'inline-block', padding: '1px 7px', borderRadius: 99, background: '#ffedd5', color: '#c2410c', fontSize: '0.68rem', fontWeight: 700, whiteSpace: 'nowrap', verticalAlign: 'middle' }}>
      มาทำงาน{kind}
    </span>
  )
}

export default function ReportPage() {
  const now = new Date()
  const isMobile = useIsMobile()
  const navigate = useNavigate()
  // ไปหน้า "เช็คอินวันนี้" ที่วันนั้น + เปิดโมดัลลงบันทึกให้พนักงานคนนี้ (อัปเดตวัน "ไม่มีข้อมูล" ให้มี)
  const goFixMissingDay = (employeeId: string, dateKey: string) => navigate(`/shift?date=${dateKey}&employee=${employeeId}`)
  const [year,   setYear]   = useState(now.getFullYear())
  const [month,  setMonth]  = useState(now.getMonth() + 1)
  // orgFilter (feedback 2026-09-24: "ระบบ Export กลุ่ม/สาขา/แผนก/ฝ่าย") — branch
  // เดิมยังคง derive ออกมาไว้ (branch = orgFilter.branchId) เพราะทุก query ใน
  // หน้านี้ผูกกับ branchId param เดิมอยู่แล้วหลายจุด ไม่ต้องไล่แก้ signature หมด
  const [orgFilter, setOrgFilter] = useState<OrgFilterValue>(EMPTY_ORG_FILTER)
  const branch = orgFilter.branchId
  const [search, setSearch] = useState('')
  const [detail, setDetail] = useState<{ emp: string; date: string; records: AttendanceRecord[] } | null>(null)
  const [expandedEmp, setExpandedEmp] = useState<string | null>(null)
  const [showMonthPicker, setShowMonthPicker] = useState(false)
  const [onlyNoData, setOnlyNoData] = useState(false)

  // ── มุมมอง: ปฏิทิน (1 เดือนเต็ม) หรือ ช่วงเวลาที่กำหนดเอง (ข้ามเดือนได้) ──
  const [viewMode, setViewMode] = useState<'month' | 'range'>('month')
  // มุมมองการ์ด/ตาราง/กราฟ — เฉพาะโหมด 'month' บนจอใหญ่ (มือถือเป็นการ์ดเสมออยู่แล้ว)
  const [view, setView] = useState<'table' | 'card' | 'chart'>('table')
  const [rangeStart, setRangeStart] = useState(() => addDaysYMD(bangkokToday(), -29))
  const [rangeEnd,   setRangeEnd]   = useState(() => bangkokToday())
  const [expandedRangeEmp, setExpandedRangeEmp] = useState<string | null>(null)

  const startDate = toYMD(year, month, 1)
  const endDate   = toYMD(year, month, getDaysInMonth(year, month))
  const daysCount = getDaysInMonth(year, month)
  const days      = Array.from({ length: daysCount }, (_, i) => i + 1)

  // ช่วงเวลาที่ query จริง — ผูกกับเดือนที่เลือก หรือช่วงกำหนดเองแล้วแต่มุมมอง
  const queryStartDate = viewMode === 'range' ? rangeStart : startDate
  const queryEndDate   = viewMode === 'range' ? rangeEnd   : endDate

  // รายการวันที่ (YYYY-MM-DD) ในช่วงกำหนดเอง — ไม่ผูกกับปฏิทินเดือนเดียวเหมือน `days`
  const rangeDateKeys = useMemo(() => {
    if (viewMode !== 'range') return []
    const out: string[] = []
    // วันที่ว่าง/ไม่ถูกต้อง (เช่นกดล้างช่องวันที่) → ไม่คำนวณ กัน RangeError: Invalid time value
    const valid = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s + 'T00:00:00Z').getTime())
    if (!valid(rangeStart) || !valid(rangeEnd)) return out
    // เดินทีละวันแบบ UTC ล้วนๆ (สตริง YYYY-MM-DD ไม่มีเวลา/โซนมาเกี่ยว) — วันสุดท้ายที่เลือกต้องรวมด้วย
    for (let k = rangeStart; k <= rangeEnd && out.length < 800; k = addDaysYMD(k, 1)) out.push(k)
    return out
  }, [viewMode, rangeStart, rangeEnd])

  // วันเช็คอินแรกสุดของแต่ละคน (employee_id → YYYY-MM-DD) — ใช้แทน hired_at เป็นจุดเริ่ม
  // นับ "ไม่มีข้อมูล" เพราะแม่นกว่า (ยึดตามการใช้งานจริงในระบบ ไม่ใช่ข้อมูลกรอกมือ)
  const { data: firstCheckinMap = {} } = useQuery<Record<string, string>>({
    queryKey: ['admin', 'attendance-first-checkin', branch],
    queryFn:  () => api.get('/api/v1/admin/attendance/first-checkin', { params: { ...(branch ? { branchId: branch } : {}) } }).then((r: any) => r.data.data),
  })

  const { data: records = [], isLoading: loadingRecords, refetch } = useQuery<AttendanceRecord[]>({
    queryKey: ['admin', 'attendance-report', viewMode, year, month, rangeStart, rangeEnd, branch],
    queryFn:  () => api.get('/api/v1/admin/attendance', {
      params: { startDate: queryStartDate, endDate: queryEndDate, ...(branch ? { branchId: branch } : {}) },
    }).then((r: any) => r.data.data),
  })

  const { data: leaveRecords = [] } = useQuery<LeaveRequest[]>({
    queryKey: ['admin', 'leave-report', year, month, branch],
    queryFn:  () => api.get('/api/v1/admin/leave-requests', {
      params: { ...(branch ? { branchId: branch } : {}) },
    }).then((r: any) => r.data.data),
  })

  // วันหยุด (WeeklyOffRequest) + นอกสถานที่ (OffsiteCheckin) จริง — cross-reference
  // เข้า cellInfo() แบบเดียวกับ leaveMap แทนที่จะพึ่ง note-text เดาอย่างเดียว
  const { data: dayoffRecords = [] } = useQuery<any[]>({
    queryKey: ['admin', 'dayoff-report', branch],
    queryFn:  () => api.get('/api/v1/admin/weekly-off', { params: { ...(branch ? { branchId: branch } : {}) } }).then((r: any) => r.data.data),
  })
  const { data: offsiteRecords = [] } = useQuery<any[]>({
    queryKey: ['admin', 'offsite-report', branch],
    queryFn:  () => api.get('/api/v1/admin/offsite-checkins', { params: { ...(branch ? { branchId: branch } : {}) } }).then((r: any) => r.data.data),
  })

  const holidayYears = useMemo(() => [...new Set([queryStartDate, queryEndDate].map(d => Number(d.slice(0, 4))))], [queryStartDate, queryEndDate])
  const { data: holidayRows = [] } = useQuery<HolidayRow[]>({
    queryKey: ['admin', 'holidays-report', holidayYears.join(',')],
    queryFn: async () => (await Promise.all(holidayYears.map(y => api.get('/api/v1/super-admin/holidays', { params: { year: y } }).then((r: any) => r.data.data as HolidayRow[])))).flat(),
  })

  const { data: allEmployeesRaw = [], isLoading: loadingEmployees } = useQuery<Employee[]>({
    queryKey: ['admin', 'employees', 'report-incl-left', branch],
    // เฉพาะพนักงานที่ยังใช้งานอยู่ — คนที่ลาออก/เลิกจ้างไปแล้วไม่ต้องขึ้นในรายงาน
    // (ดูประวัติของคนที่ออกไปแล้วได้ที่หน้าพนักงาน → ตั้งสถานะ "ทั้งหมด")
    queryFn:  () => api.get('/api/v1/admin/employees', {
      params: { ...(branch ? { branchId: branch } : {}), includeInactive: true },
    }).then((r: any) => r.data.data),
  })
  // พนักงานในรายงาน: ใช้งานอยู่ + ที่พ้นสภาพ (ลาออก/เลิกจ้าง/ไม่ใช้งาน) แต่ "วันที่มีผล" อยู่ในหรือหลังช่วงที่ดู — ยังทำงานบางส่วนของช่วงนี้ จึงต้องโชว์
  // (เดิมซ่อนทันทีที่เปลี่ยนสถานะ ทำให้เดือนที่เพิ่งลาออกหายไปทั้งแถว) · คนที่ไม่เคยระบุวันที่มีผล (ข้อมูลเก่า) ยังซ่อนเหมือนเดิม
  const allEmployees = useMemo(
    () => allEmployeesRaw.filter(e => !e.status || e.status === 'ACTIVE' || (!!e.status_effective_date && e.status_effective_date.slice(0, 10) >= queryStartDate)),
    [allEmployeesRaw, queryStartDate],
  )
  // วันที่มีผลของคนที่พ้นสภาพ → ช่องหลังวันนั้นเป็นสีเทา "พ้นสภาพแล้ว" ไม่นับขาด/ไม่มีข้อมูล
  const leftOnById = useMemo(() => new Map(allEmployees.filter(e => e.status && e.status !== 'ACTIVE' && e.status_effective_date).map(e => [e.id, e.status_effective_date!.slice(0, 10)])), [allEmployees])
  const { data: positions = [] } = useQuery<ApiPosition[]>({
    queryKey: ['positions'],
    queryFn: () => api.get('/api/v1/admin/positions').then((r: any) => r.data.data),
  })
  const employeeOrgMap = useMemo(() => buildEmployeeOrgMap(allEmployees, positions), [allEmployees, positions])
  const empById = useMemo(() => new Map(allEmployees.map(e => [e.id, e])), [allEmployees])
  const holidaysByDate = useMemo(() => {
    const m = new Map<string, HolidayRow[]>()
    for (const h of holidayRows) { const k = String(h.date).slice(0, 10); if (!m.has(k)) m.set(k, []); m.get(k)!.push(h) }
    return m
  }, [holidayRows])
  // วันหยุดนักขัตฤกษ์ที่ใช้กับพนักงานคนนี้ในวันนั้น (null = ไม่ใช่วันหยุดของคนนี้)
  function holidayFor(empId: string, dateKey: string): HolidayRow | null {
    const list = holidaysByDate.get(dateKey); if (!list) return null
    const e = empById.get(empId); if (!e) return null
    return list.find(h => holidayApplies(h, { id: e.id, branchId: e.branch?.id ?? e.branch_id ?? '', department: e.department })) ?? null
  }
  const exemptIds = useMemo(() => new Set(allEmployees.filter(e => e.checkin_exempt).map(e => e.id)), [allEmployees])
  // branch จัดการฝั่ง server แล้ว (param branchId ข้างบน) — เหลือกรองกลุ่ม/แผนก/
  // ตำแหน่งฝั่ง client เพิ่ม (เหมือน TeamCalendarTab.tsx)
  const orgFilterNoBranch: OrgFilterValue = { ...orgFilter, branchId: '' }

  const isLoading = loadingRecords || loadingEmployees

  // employee_id → date → { label, fraction } (fraction = 0.5 ถ้าลาครึ่งวัน/ระบุเวลาน้อยกว่าเต็มวัน)
  const leaveMap = useMemo(() => {
    const m = new Map<string, Map<string, { label: string; fraction: number; period?: string; fill?: boolean }>>()
    for (const l of leaveRecords) {
      if (l.status !== 'APPROVED') continue
      const start = new Date(l.start_date)
      const end   = new Date(l.end_date)
      const orig  = l.reason?.match(/^\[(.+?)\]/)?.[1] ?? l.leave_type
      const partial = l.leave_period && l.leave_period !== 'FULL'
      const fraction = partial ? Math.min(1, l.days ?? 0.5) : 1
      for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        // ข้ามเสาร์-อาทิตย์ — countDays() ตอนขอลาไม่นับวันหยุดสุดสัปดาห์เข้าจำนวนวันลา
        // อยู่แล้ว (เช่น ลาศุกร์-จันทร์ = 2 วันลา ไม่ใช่ 4) ไม่ควร label ทับเสาร์/อาทิตย์
        // เสาร์-อาทิตย์ที่คั่นกลางใบลาหลายวัน: โชว์เป็นช่องลาให้เห็นต่อเนื่อง (fill) แต่ไม่นับเป็นวันลา (countDays ไม่นับเสาร์-อาทิตย์)
        // เสาร์-อาทิตย์ที่เป็นวันแรก/วันสุดท้าย/ใบลาวันเดียว นับตามปกติ (เช่น พักร้อนวันเสาร์ที่ 24) — feedback 2026-10-28
        const key = d.toISOString().slice(0, 10)
        const isWeekend = d.getDay() === 0 || d.getDay() === 6
        const inside = isWeekend && key !== l.start_date.slice(0, 10) && key !== l.end_date.slice(0, 10)
        if (!m.has(l.employee_id)) m.set(l.employee_id, new Map())
        if (inside && m.get(l.employee_id)!.has(key)) continue   // มีใบลาจริงของวันนั้นอยู่แล้ว ไม่ทับ
        m.get(l.employee_id)!.set(key, { label: orig, fraction, period: l.leave_period, ...(inside ? { fill: true } : {}) })
      }
    }
    return m
  }, [leaveRecords])

  // week_start + day_of_week → วันที่จริง (เหมือน resolveDate ใน employee/leave/index.tsx)
  function resolveWeeklyOffDate(weekStart: string, dayOfWeek: number): string {
    const d = new Date(weekStart.slice(0, 10) + 'T00:00:00Z')
    if (d.getUTCDay() === dayOfWeek) return weekStart.slice(0, 10)
    const offset = dayOfWeek === 0 ? 6 : dayOfWeek - 1
    d.setUTCDate(d.getUTCDate() + offset)
    return d.toISOString().slice(0, 10)
  }
  const dayoffMap = useMemo(() => {
    const m = new Map<string, Set<string>>()
    for (const w of dayoffRecords) {
      if (w.status !== 'APPROVED') continue
      const empId = w.employee?.id ?? w.employee_id
      if (!m.has(empId)) m.set(empId, new Set())
      m.get(empId)!.add(resolveWeeklyOffDate(w.week_start, w.day_of_week))
    }
    return m
  }, [dayoffRecords])
  const offsiteMap = useMemo(() => {
    const m = new Map<string, Set<string>>()
    for (const o of offsiteRecords) {
      const empId = o.employee?.id ?? o.employee_id
      const key = (o.check_in_at ?? '').slice(0, 10)
      if (!key) continue
      if (!m.has(empId)) m.set(empId, new Set())
      m.get(empId)!.add(key)
    }
    return m
  }, [offsiteRecords])

  const empMap = useMemo(() => {
    const m = new Map<string, { info: AttendanceRecord['employee']; byDate: Map<string, AttendanceRecord[]> }>()
    for (const r of records) {
      const dateKey = r.date.slice(0, 10)
      if (!m.has(r.employee.id)) m.set(r.employee.id, { info: r.employee, byDate: new Map() })
      const emp = m.get(r.employee.id)!
      if (!emp.byDate.has(dateKey)) emp.byDate.set(dateKey, [])
      emp.byDate.get(dateKey)!.push(r)
    }
    return m
  }, [records])

  const employees = useMemo(() => {
    const list = allEmployees
      .filter(emp => matchesOrgFilter(employeeOrgMap[emp.id], orgFilterNoBranch))
      .map(emp => ({
        info: emp,
        byDate: empMap.get(emp.id)?.byDate ?? new Map<string, AttendanceRecord[]>(),
      }))
    if (!search.trim()) return list
    const q = search.toLowerCase()
    return list.filter(e =>
      e.info.first_name.toLowerCase().includes(q) ||
      e.info.last_name.toLowerCase().includes(q)  ||
      (e.info.nickname ?? '').toLowerCase().includes(q) ||
      e.info.employee_code.toLowerCase().includes(q)
    )
  }, [allEmployees, empMap, search, employeeOrgMap, orgFilterNoBranch])

  // ── หาว่าใครมีวัน "ไม่มีข้อมูล" บ้าง (ไม่ใช่ลา/หยุด/นอกสถานที่/วันหยุดสุดสัปดาห์ — แค่ไม่มี
  // record จริงๆ) และเป็นวันไหน — เฉพาะวันที่ผ่านมาแล้ว (ไม่นับวันอนาคตที่ยังไม่ถึง)
  const todayStr = bangkokToday()
  const activeDateKeys = useMemo(
    () => (viewMode === 'range' ? rangeDateKeys : days.map(d => toYMD(year, month, d))),
    [viewMode, rangeDateKeys, days, year, month],
  )
  // จุดเริ่มนับ "ไม่มีข้อมูล" ของแต่ละคน — ยึดวันเช็คอินแรกสุดในระบบเป็นหลัก (แม่นสุด
  // เพราะมาจากการใช้งานจริง) ถ้ายังไม่เคยเช็คอินเลยค่อย fallback ไปวันที่เข้างาน (กรอกมือ)
  const startBoundOf = (info: Employee): string | null => firstCheckinMap[info.id] ?? (info.hired_at ? info.hired_at.slice(0, 10) : null)

  const noDataByEmp = useMemo(() => {
    const m = new Map<string, string[]>()
    for (const { info, byDate } of employees) {
      const startBound = startBoundOf(info)
      const missing: string[] = []
      for (const dateKey of activeDateKeys) {
        if (dateKey > todayStr) continue
        if (startBound && dateKey < startBound) continue // ก่อนเริ่มใช้งานจริง — ไม่นับเป็น "ไม่มีข้อมูล"
        const ci = cellInfo(byDate.get(dateKey), info.employee_code, info.id, dateKey)
        if (ci.tip === 'ไม่มีข้อมูล') missing.push(dateKey)
      }
      if (missing.length > 0) m.set(info.id, missing)
    }
    return m
  }, [employees, activeDateKeys, todayStr, leaveMap, dayoffMap, offsiteMap, firstCheckinMap, holidaysByDate, empById, leftOnById])

  // จำนวนวันที่ "มาทำงานในวันหยุด/วันลา" ต่อคน ในช่วง/เดือนที่เลือก (ใช้เกณฑ์เดียวกับแท็กส้ม)
  const workedOffByEmp = useMemo(() => {
    const m = new Map<string, number>()
    for (const { info, byDate } of employees) {
      let n = 0
      for (const dk of activeDateKeys) if (workedOffKind(byDate.get(dk), info.id, dk)) n++
      if (n > 0) m.set(info.id, n)
    }
    return m
  }, [employees, activeDateKeys, leaveMap, dayoffMap, holidaysByDate, empById, leftOnById])

  const baseEmployees = onlyNoData ? employees.filter(e => noDataByEmp.has(e.info.id)) : employees

  // ── ตัวกรองสถานะรายวัน: มา / สาย / ขาด / ลา — กรองทั้งรายชื่อ (เฉพาะคนที่มีวันนั้นในช่วงที่ดู)
  // และรายวันในรายละเอียดที่กางออก / ช่องในตาราง (ช่องที่ไม่ตรงจางลง)
  const [statusFilter, setStatusFilter] = useState<StatusKey | ''>('')
  // วันของแต่ละคนที่ตรงแต่ละสถานะ (นับถึงวันนี้ ไม่นับก่อนเริ่มใช้งาน / เสาร์-อาทิตย์คั่นกลางใบลา)
  const statusDaysByEmp = useMemo(() => {
    const m = new Map<string, Record<StatusKey, number>>()
    for (const { info, byDate } of baseEmployees) {
      const t: Record<StatusKey, number> = { ok: 0, late: 0, absent: 0, leave: 0 }
      for (const dateKey of activeDateKeys) {
        if (dateKey > todayStr) continue
        const recs = byDate.get(dateKey)
        if (leaveMap.get(info.id)?.get(dateKey)?.fill && !recs?.some(r => r.check_in_at)) continue
        const k = statusKeyOf(cellInfo(recs, info.employee_code, info.id, dateKey, startBoundOf(info)))
        if (k) t[k]++
      }
      m.set(info.id, t)
    }
    return m
  }, [baseEmployees, activeDateKeys, todayStr, leaveMap, dayoffMap, offsiteMap, firstCheckinMap, holidaysByDate, empById, leftOnById]) // eslint-disable-line react-hooks/exhaustive-deps
  const statusTotals = useMemo(() => {
    const t: Record<StatusKey, number> = { ok: 0, late: 0, absent: 0, leave: 0 }
    for (const v of statusDaysByEmp.values()) { t.ok += v.ok; t.late += v.late; t.absent += v.absent; t.leave += v.leave }
    return t
  }, [statusDaysByEmp])
  const filteredEmployees = statusFilter ? baseEmployees.filter(e => (statusDaysByEmp.get(e.info.id)?.[statusFilter] ?? 0) > 0) : baseEmployees
  // วันที่จะแสดงในรายละเอียดรายวัน (กรองตามสถานะที่เลือก)
  function visibleKeysOf(info: Employee, byDate: Map<string, AttendanceRecord[]>, keys: string[]): string[] {
    if (!statusFilter) return keys
    return keys.filter(dk => statusKeyOf(cellInfo(byDate.get(dk), info.employee_code, info.id, dk, startBoundOf(info))) === statusFilter)
  }

  // ตรวจข้อมูลย้อนหลังทั้งหมด — สลับไปมุมมอง "ช่วงเวลา" แล้วดันจุดเริ่มไปวันเช็คอินแรกสุด
  // ของคนที่กำลังกรองอยู่ (ตัดข้อมูลแต่ละคนตาม startBoundOf ของตัวเองอยู่แล้วใน noDataByEmp)
  function auditSinceHire() {
    const startDates = employees.map(e => startBoundOf(e.info)).filter((d): d is string => !!d)
    const earliest = startDates.length > 0 ? startDates.reduce((a, b) => (a < b ? a : b)) : (() => {
      const d = new Date(); d.setFullYear(d.getFullYear() - 1); return d.toISOString().slice(0, 10)
    })()
    setViewMode('range')
    setRangeStart(earliest)
    setRangeEnd(todayStr)
  }

  // ── สรุปรายพนักงานสำหรับมุมมอง "ช่วงเวลา" — นับจาก cellInfo() ทีละวันในช่วงที่เลือก ──
  const rangeSummary = useMemo(() => {
    if (viewMode !== 'range') return []
    return filteredEmployees.map(({ info, byDate }) => {
      let ok = 0, late = 0, absent = 0, leave = 0, fine = 0
      for (const dateKey of rangeDateKeys) {
        const recs = byDate.get(dateKey)
        const ci = cellInfo(recs, info.employee_code, info.id, dateKey, startBoundOf(info))
        const status = ci.status
        if (status === 'ok') ok++
        else if (status === 'late' || status === 'late2') late++
        else if (status === 'absent') absent++
        else if (status === 'leave' || status === 'sick' || status === 'vacation' || status === 'holiday' || status === 'offsite' || status === 'personal') leave += (ci as any).leaveFraction ?? 1
        for (const r of recs ?? []) fine += Number(r.fine) + Number(r.carried_fine)
      }
      return { info, byDate, ok, late, absent, leave, fine }
    })
  }, [viewMode, filteredEmployees, rangeDateKeys])

  // มีเวลาเช็คอินจริงในวันที่ระบบถือว่าเป็นวันหยุด/วันลา (จองหยุดไว้ / ลาที่อนุมัติ / หมายเหตุเขียนว่าหยุด-ลา) → นับเป็นมาทำงานปกติ
  // แต่ติดแท็ก "มาทำงานวันหยุด/วันลา" ไว้ให้เห็น (คืนค่า null ถ้าเป็นวันทำงานปกติ)
  function workedOffKind(recs: AttendanceRecord[] | undefined, empId: string, dateKey: string): 'วันหยุด' | 'วันลา' | null {
    if (!recs?.some(r => r.check_in_at) || recs.some(r => r.is_absent)) return null
    const leaveE = leaveMap.get(empId)?.get(dateKey)
    const leaveType = leaveE?.fill ? undefined : leaveE?.label
    if (leaveType) return ['หยุด', 'หยุดนักขัตฤกษ์', 'COMPENSATE'].includes(leaveType) ? 'วันหยุด' : 'วันลา'
    if (dayoffMap.get(empId)?.has(dateKey)) return 'วันหยุด'
    if (holidayFor(empId, dateKey)) return 'วันหยุด'
    const note = recs.map(r => r.note ?? '').join(' ')
    if (note.includes('วันหยุด')) return 'วันหยุด'
    if (note.includes('พักร้อน') || note.includes('ลากิจ')) return 'วันลา'
    return null
  }

  // สรุปเดือนของพนักงาน 1 คน จากสถานะของแต่ละช่อง (นับถึงวันนี้ ไม่นับเสาร์-อาทิตย์ที่ไม่มีข้อมูล/วันที่ยังไม่ถึง)
  // เดิมคอลัมน์ "รวม" นับแค่จำนวนวันที่มีบันทึกเช็คอินช่วงจันทร์-ศุกร์ ไม่แยกลา/หยุด/ขาด ทำให้ตัวเลขไม่ตรงกับช่องสีที่เห็น (feedback 2026-10-22)
  function monthTally(info: Employee, byDate: Map<string, AttendanceRecord[]>) {
    const t = { ok: 0, late: 0, leave: 0, off: 0, absent: 0, offsite: 0 }
    for (const d of days) {
      const dateKey = toYMD(year, month, d)
      if (dateKey > todayStr) continue
      const ci = cellInfo(byDate.get(dateKey), info.employee_code, info.id, dateKey, startBoundOf(info))
      if (leaveMap.get(info.id)?.get(dateKey)?.fill && !byDate.get(dateKey)?.some(r => r.check_in_at)) continue   // เสาร์-อาทิตย์คั่นกลางใบลา: โชว์อย่างเดียว ไม่นับ
      const st = ci.status as string
      if (st === 'ok') t.ok++
      else if (st === 'late' || st === 'late2') t.late++
      else if (st === 'absent') t.absent++
      else if (st === 'offsite') t.offsite++
      else if (st === 'holiday') t.off++
      else if (st === 'leave' || st === 'sick' || st === 'vacation' || st === 'personal') {
        // 'leave' รวมทั้งใบลาทั่วไป และวันหยุด (หยุดประจำ/นักขัตฤกษ์/ชดเชย) — แยกด้วยคำว่า "หยุด" ในป้าย
        if (st === 'leave' && String(ci.tip).includes('หยุด')) t.off++
        else t.leave++
      }
    }
    return { ...t, total: t.ok + t.late + t.leave + t.off + t.absent + t.offsite }
  }

  function cellInfo(recs: AttendanceRecord[] | undefined, empCode: string, empId: string, dateKey: string, hiredAt?: string | null) {
    const base = cellInfoBase(recs, empCode, empId, dateKey, hiredAt)
    const workedOff = workedOffKind(recs, empId, dateKey)
    return workedOff ? { ...base, tip: `${base.tip} · มาทำงาน${workedOff}`, workedOff } : { ...base, workedOff: null as 'วันหยุด' | 'วันลา' | null }
  }

  function cellInfoBase(recs: AttendanceRecord[] | undefined, empCode: string, empId: string, dateKey: string, hiredAt?: string | null) {
    if (hiredAt && dateKey < hiredAt.slice(0, 10)) {
      return { bg: '#fafafa', label: null as ReactNode, color: 'var(--text-muted)', tip: 'ก่อนเริ่มใช้ระบบ', status: 'weekend' as const }
    }
    // พ้นสภาพแล้ว (วันที่มีผลผ่านไปแล้ว) และไม่มีเช็คอินจริง → เทา ไม่นับขาด/ไม่มีข้อมูล
    const leftOn = leftOnById.get(empId)
    if (leftOn && dateKey > leftOn && !recs?.some(r => r.check_in_at)) {
      return { bg: '#f3f4f6', label: null as ReactNode, color: 'var(--text-muted)', tip: 'พ้นสภาพแล้ว', status: 'weekend' as const }
    }
    // คนที่ตั้งเป็น "ไม่ต้องเช็คอิน" (เช่น ผู้บริหาร) — วันที่ไม่มีบันทึกเช็คอินไม่นับเป็นขาด (ถ้ามาเช็คอินเองยังนับตามจริงด้านล่าง)
    if (exemptIds.has(empId) && !recs?.some(r => r.check_in_at)) {
      return { bg: '#f3f4f6', label: null as ReactNode, color: 'var(--text-muted)', tip: 'ไม่ต้องเช็คอิน', status: 'weekend' as const }
    }
    const dow     = new Date(dateKey + 'T00:00:00').getDay()
    const dept    = empCode.split('-')[1] ?? ''
    const leaveEntry = leaveMap.get(empId)?.get(dateKey)
    const leaveType = leaveEntry?.label
    const half = !!leaveEntry && leaveEntry.fraction < 1
    const halfSuffix = half ? ' (ครึ่งวัน)' : ''
    // มีเช็คอินจริงในวันนั้น → ยึดตามการเช็คอินจริงเสมอ กัน case ที่มี
    // record หยุด/ลา ที่จองไว้ล่วงหน้า (จาก schedule เดิม) แต่พนักงานมาทำงานจริง
    const hasRealCheckin = !!recs?.some(r => r.check_in_at)

    if (leaveType && !hasRealCheckin) {
      const lf = leaveEntry!.fraction
      if (leaveType === 'COMPENSATE')
        return { bg: COMP_STYLE.bg, label: <Gift size={13} />, color: COMP_STYLE.color, tip: COMP_STYLE.label + halfSuffix, status: 'leave', leaveFraction: lf }
      if (leaveType === 'หยุดนักขัตฤกษ์')
        return { bg: HOLIDAY_KIND.NATIONAL.bg, label: <Flag size={13} />, color: HOLIDAY_KIND.NATIONAL.color, tip: HOLIDAY_KIND.NATIONAL.label + halfSuffix, status: 'leave', leaveFraction: lf }
      if (leaveType === 'หยุด')
        return { bg: '#e0f2fe', label: <CalendarOff size={13} />, color: '#0369a1', tip: 'หยุดประจำ (จองไว้)' + halfSuffix, status: 'leave', leaveFraction: lf }
      if (leaveType === 'SICK' || leaveType === 'ลาป่วย')
        return { bg: '#fee2e2', label: <Thermometer size={13} />, color: '#dc2626', tip: 'ลาป่วย' + halfSuffix, status: 'sick', leaveFraction: lf }
      if (leaveType === 'VACATION' || leaveType === 'พักร้อน' || leaveType === 'ลาพักร้อน')
        return { bg: '#fef9c3', label: <Palmtree size={13} />, color: '#ca8a04', tip: 'พักร้อน' + halfSuffix, status: 'vacation', leaveFraction: lf }
      if (leaveType === 'PERSONAL' || leaveType === 'ลากิจ')
        return { bg: '#ede9fe', label: <ClipboardList size={13} />, color: '#7c3aed', tip: 'ลากิจ' + halfSuffix, status: 'personal', leaveFraction: lf }
      if (leaveType === 'MATERNITY')
        return { bg: '#fce7f3', label: <Baby size={13} />, color: '#be185d', tip: 'ลาคลอด' + halfSuffix, status: 'leave', leaveFraction: lf }
      return { bg: '#e0f2fe', label: <ClipboardList size={13} />, color: '#0369a1', tip: leaveType + halfSuffix, status: 'leave', leaveFraction: lf }
    }

    if (!hasRealCheckin && dayoffMap.get(empId)?.has(dateKey)) {
      return { bg: '#e0f2fe', label: <CalendarOff size={13} />, color: '#0369a1', tip: 'หยุดประจำ (จองไว้)', status: 'holiday' }
    }
    const hol = !hasRealCheckin ? holidayFor(empId, dateKey) : null
    if (hol) {
      const k = HOLIDAY_KIND[hol.type ?? 'NATIONAL'] ?? HOLIDAY_KIND.NATIONAL
      return { bg: k.bg, label: <k.Icon size={13} />, color: k.color, tip: `${k.label} · ${hol.name}`, status: 'holiday' }
    }
    if (!hasRealCheckin && offsiteMap.get(empId)?.has(dateKey)) {
      return { bg: '#f3e8ff', label: <MapPin size={13} />, color: '#9333ea', tip: 'นอกสถานที่', status: 'offsite' }
    }

    const isWeekendOff = (dow === 0 || dow === 6) && dept === '02'
    if (!recs || recs.length === 0) {
      if (isWeekendOff) return { bg: '#f3f4f6', label: null as ReactNode, color: 'var(--text-muted)', tip: 'วันหยุดสุดสัปดาห์', status: 'weekend' }
      if (dow === 0 || dow === 6) return { bg: '#f3f4f6', label: null as ReactNode, color: 'var(--text-muted)', tip: '', status: 'weekend' }
      // วันที่ยังมาไม่ถึง ไม่มีใครเช็คอินได้ — ไม่ใช่ "ขาด" (ลา/หยุด/นอกสถานที่ที่จองไว้ล่วงหน้าถูกจัดการไปแล้วด้านบน จึงยังแสดงตามปกติ)
      if (dateKey > todayStr) return { bg: '#f8fafc', label: <Clock size={12} />, color: '#cbd5e1', tip: 'ยังไม่ถึงวัน', status: 'upcoming' as const }
      return { bg: '#fee2e2', label: <X size={13} />, color: '#ef4444', tip: 'ไม่มีข้อมูล', status: 'absent' }
    }

    // นับขาดจาก field จริง (is_absent) ก่อนเสมอ — มาเช็คอินจริงแต่สายเกินเกณฑ์
    // ไม่ต้องพึ่ง note-text sniffing แบบเดิมอีกต่อไป
    if (recs.some(r => r.is_absent)) return { bg: '#fee2e2', label: <X size={13} />, color: '#ef4444', tip: 'ขาด (สายเกินกำหนด)', status: 'absent' }

    const note = recs.map(r => r.note ?? '').join(' ')
    // มาทำงานจริง (มีเวลาเช็คอิน) ในวันที่หมายเหตุเขียนว่าหยุด/ลา → ถือเป็นการมาเช็คอินปกติ ไม่ใช่วันหยุด
    if (!hasRealCheckin && note.includes('วันหยุด')) return { bg: '#e0f2fe', label: <CalendarOff size={13} />, color: '#0369a1', tip: 'วันหยุด', status: 'holiday' }
    if (!hasRealCheckin && note.includes('พักร้อน')) return { bg: '#fef9c3', label: <Palmtree size={13} />, color: '#ca8a04', tip: 'พักร้อน', status: 'vacation' }
    if (!hasRealCheckin && note.includes('ลากิจ'))   return { bg: '#ede9fe', label: <ClipboardList size={13} />, color: '#7c3aed', tip: 'ลากิจ', status: 'personal' }
    if (note.includes('ขาดงาน')) return { bg: '#fee2e2', label: <X size={13} />, color: '#ef4444', tip: 'ขาดงาน', status: 'absent' }
    if (note.includes('ระดับ 2'))  return { bg: '#fde8d8', label: <AlertOctagon size={13} />, color: '#131C45', tip: 'มาสาย ระดับ 2', status: 'late2' }
    if (note.includes('ระดับ 1') || recs.some(r => r.is_late)) return { bg: '#fef3c7', label: <AlertTriangle size={13} />, color: '#92400e', tip: 'มาสาย', status: 'late' }
    return { bg: '#dcfce7', label: <Check size={13} />, color: '#15803d', tip: 'มาปกติ', status: 'ok' }
  }

  function prevMonth() { if (month === 1) { setYear(y => y - 1); setMonth(12) } else setMonth(m => m - 1) }
  function nextMonth() { if (month === 12) { setYear(y => y + 1); setMonth(1) } else setMonth(m => m + 1) }

  // ── Export CSV ──────────────────────────────────────────────────────────────
  function buildCsvRows(empList: typeof employees, dateKeys: string[] = days.map(d => toYMD(year, month, d))) {
    const header = ['รหัสพนักงาน','ชื่อ','นามสกุล','ชื่อเล่น','สาขา','วันที่','วัน','กะ','เวลาเข้า','เวลาออก','สถานะ','สาย','ค่าปรับ','หมายเหตุ']
    const rows: string[][] = []
    for (const { info, byDate } of empList) {
      const startBound = startBoundOf(info)
      for (const dateKey of dateKeys) {
        if (startBound && dateKey < startBound) continue // ก่อนเริ่มใช้งานจริง — ไม่ต้องมีแถวเลย
        const dow     = new Date(dateKey + 'T00:00:00').getDay()
        const recs    = byDate.get(dateKey)
        const leaveEntry = leaveMap.get(info.id)?.get(dateKey)
        const hasRealCheckin = !!recs?.some(r => r.check_in_at)
        if (leaveEntry && leaveEntry.fill && !hasRealCheckin) continue
        if (leaveEntry && !hasRealCheckin) {
          const half = leaveEntry.fraction < 1
          rows.push([info.employee_code, info.first_name, info.last_name, info.nickname ?? '', info.branch.name,
            dateKey, DAYS_TH[dow], '', '', '', half ? 'ลา (ครึ่งวัน)' : 'ลา', '', '', leaveEntry.label + (half ? ' (ครึ่งวัน)' : '')])
          continue
        }
        if (!recs || recs.length === 0) {
          if (dow === 0 || dow === 6) continue
          if (dateKey > todayStr) continue // ยังไม่ถึงวัน — ไม่ใช่ขาด
          rows.push([info.employee_code, info.first_name, info.last_name, info.nickname ?? '', info.branch.name,
            dateKey, DAYS_TH[dow], '', '', '', 'ขาด', '', '', ''])
          continue
        }
        for (const r of recs) {
          const { tip } = cellInfo([r], info.employee_code, info.id, dateKey)
          const totalFine = Number(r.fine) + Number(r.carried_fine)
          rows.push([
            info.employee_code, info.first_name, info.last_name, info.nickname ?? '', info.branch.name,
            dateKey, DAYS_TH[dow], r.shift.name,
            fmtTime(r.check_in_at), fmtTime(r.check_out_at),
            tip || (r.is_absent ? 'ขาด' : r.is_late ? 'สาย' : 'ปกติ'),
            r.is_late ? '✓' : '',
            totalFine > 0 ? String(totalFine) : '',
            r.note ?? '',
          ])
        }
      }
    }
    return [header, ...rows]
  }

  // พิมพ์ / PDF แบบตารางวันหยุด+วันลา (เลือกคน/สถานะ/สาขา/ประเภทได้) — รายชื่อตั้งต้น = พนักงานตามตัวกรองกลุ่ม/แผนก (ไม่ผูกกับช่องค้นหา)
  const [showPdf, setShowPdf] = useState(false)
  // พักร้อนคงเหลือ (โควต้า − ใช้ไป) ของปีที่ดูอยู่ — โหลดเฉพาะตอนเปิดหน้าต่างพิมพ์/Excel · ปีอ้างอิงจากวันสุดท้ายของช่วงที่แสดง
  const pdfYear = Number((activeDateKeys[activeDateKeys.length - 1] ?? '').slice(0, 4)) || year
  const { data: vacBalances, isLoading: vacLoading, isError: vacError } = useQuery<any[]>({
    queryKey: ['admin', 'leave-balances', 'employees', pdfYear],
    queryFn: () => api.get('/api/v1/admin/leave-balances/employees', { params: { year: pdfYear } }).then(r => r.data.data),
    enabled: showPdf,
    retry: false,
  })
  const vacationRemaining = useMemo(() => {
    if (!vacBalances) return undefined
    const m: Record<string, number> = {}
    for (const b of vacBalances) m[b.employee_id] = (b.vacation?.total ?? 0) - (b.vacation?.used ?? 0)
    return m
  }, [vacBalances])
  const pdfList = useMemo(() => allEmployees
    .filter(emp => matchesOrgFilter(employeeOrgMap[emp.id], orgFilterNoBranch))
    .map(emp => ({ info: emp, byDate: empMap.get(emp.id)?.byDate ?? new Map<string, AttendanceRecord[]>() })), [allEmployees, empMap, employeeOrgMap, orgFilterNoBranch])
  const pdfByEmp = useMemo(() => new Map(pdfList.map(e => [e.info.id, e])), [pdfList])
  function pdfCell(empId: string, dateKey: string) {
    const e = pdfByEmp.get(empId)
    if (!e) return { status: 'weekend', tip: '', fill: false }
    const ci = cellInfo(e.byDate.get(dateKey), e.info.employee_code, e.info.id, dateKey, startBoundOf(e.info))
    const fill = !!leaveMap.get(e.info.id)?.get(dateKey)?.fill && !e.byDate.get(dateKey)?.some(r => r.check_in_at)
    return { status: String(ci.status), tip: String(ci.tip), fill }
  }

  function exportAll() {
    if (viewMode === 'range') downloadCsv(buildCsvRows(filteredEmployees, rangeDateKeys), `รายงาน_${rangeStart}_ถึง_${rangeEnd}.csv`)
    else downloadCsv(buildCsvRows(filteredEmployees), `รายงาน_${MONTHS_TH[month-1]}_${year+543}.csv`)
  }
  function exportOne(emp: typeof employees[0]) {
    const name = `${emp.info.first_name}_${emp.info.last_name}`
    if (viewMode === 'range') downloadCsv(buildCsvRows([emp], rangeDateKeys), `รายงาน_${name}_${rangeStart}_ถึง_${rangeEnd}.csv`)
    else downloadCsv(buildCsvRows([emp]), `รายงาน_${name}_${MONTHS_TH[month-1]}_${year+543}.csv`)
  }

  // ── รายงานมาสาย (ใช้ตอนเลือกตัวกรอง "สาย"): สายวันไหน · เช็คอินเวลาอะไร · สายกี่นาที ──────────────
  const bkkMins = (iso: string) => { const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000); return d.getUTCHours() * 60 + d.getUTCMinutes() }
  const shiftStartMins = (s: string | undefined) => { const m = /^(\d{1,2}):(\d{2})/.exec(s ?? ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null }
  function buildLateRows(empList: typeof employees) {
    const out: { info: Employee; dateKey: string; shift: string; shiftStart: string; checkIn: string; minutes: number; level: string; fine: number; note: string }[] = []
    for (const { info, byDate } of empList) {
      const startBound = startBoundOf(info)
      for (const dateKey of activeDateKeys) {
        if (dateKey > todayStr) continue
        if (startBound && dateKey < startBound) continue
        for (const r of byDate.get(dateKey) ?? []) {
          const st = String(cellInfo([r], info.employee_code, info.id, dateKey).status)
          if (st !== 'late' && st !== 'late2') continue
          const ss = shiftStartMins(r.shift.start_time)
          // นาทีสาย: ใช้ค่าที่ระบบบันทึกไว้ ถ้าเป็น 0 (เช่นแก้สถานะมือ) คำนวณจากเวลาเช็คอินเทียบเวลากะ
          const minutes = (r.late_minutes ?? 0) > 0 ? r.late_minutes! : (r.check_in_at && ss !== null ? Math.max(0, bkkMins(r.check_in_at) - ss) : 0)
          out.push({
            info, dateKey, shift: r.shift.name, shiftStart: ss === null ? '' : `${String(Math.floor(ss / 60)).padStart(2, '0')}:${String(ss % 60).padStart(2, '0')}`,
            checkIn: fmtTime(r.check_in_at), minutes, level: (r.note ?? '').includes('ระดับ 2') ? 'ระดับ 2' : 'ระดับ 1',
            fine: Number(r.fine) + Number(r.carried_fine), note: r.note ?? '',
          })
        }
      }
    }
    return out
  }
  const lateRangeLabel = () => viewMode === 'range' ? `${fmtThaiDate(rangeStart)} – ${fmtThaiDate(rangeEnd)}` : `${MONTHS_TH[month - 1]} ${year + 543}`
  function exportLateCsv() {
    const rows = buildLateRows(filteredEmployees)
    const header = ['รหัสพนักงาน', 'ชื่อ', 'นามสกุล', 'ชื่อเล่น', 'สาขา', 'วันที่', 'วัน', 'กะ', 'เวลาเข้างานตามกะ', 'เวลาเช็คอินจริง', 'สาย (นาที)', 'ระดับ', 'ค่าปรับ (บาท)', 'หมายเหตุ']
    const body = rows.map(r => [
      r.info.employee_code, r.info.first_name, r.info.last_name, r.info.nickname ?? '', r.info.branch.name,
      r.dateKey, DAYS_TH[new Date(r.dateKey + 'T00:00:00').getDay()], r.shift, r.shiftStart, r.checkIn, String(r.minutes), r.level, r.fine > 0 ? String(r.fine) : '', r.note,
    ])
    downloadCsv([header, ...body], viewMode === 'range' ? `รายงานมาสาย_${rangeStart}_ถึง_${rangeEnd}.csv` : `รายงานมาสาย_${MONTHS_TH[month - 1]}_${year + 543}.csv`)
  }
  function printLate() {
    const rows = buildLateRows(filteredEmployees)
    const totalMin = rows.reduce((s, r) => s + r.minutes, 0)
    const people = new Set(rows.map(r => r.info.id)).size
    const ok = printTable({
      title: 'รายงานมาสาย',
      subtitle: `${lateRangeLabel()} · สาย ${rows.length} ครั้ง ${people} คน · รวม ${totalMin} นาที`,
      headers: ['รหัส', 'พนักงาน', 'สาขา', 'วันที่', 'กะ (เริ่ม)', 'เช็คอินจริง', 'สาย (นาที)', 'ระดับ', 'ค่าปรับ (฿)'],
      colWidths: ['9%', '22%', '12%', '16%', '11%', '9%', '8%', '6%', '7%'],
      rightCols: [5, 6, 8],
      orientation: 'landscape',
      rows: rows.map(r => [
        r.info.employee_code, `${r.info.first_name} ${r.info.last_name}${r.info.nickname ? ` (${r.info.nickname})` : ''}`, r.info.branch.name,
        `${DAYS_TH[new Date(r.dateKey + 'T00:00:00').getDay()]} ${fmtThaiDate(r.dateKey)}`, `${r.shift}${r.shiftStart ? ` (${r.shiftStart})` : ''}`,
        r.checkIn, r.minutes, r.level, r.fine > 0 ? r.fine : '',
      ]),
    })
    if (!ok) window.alert('เบราว์เซอร์บล็อกหน้าต่างป๊อปอัป — อนุญาตป๊อปอัปแล้วลองใหม่')
  }

  const totalPresent = [...empMap.values()].reduce((s, e) => s + e.byDate.size, 0)
  const totalLate    = records.filter(r => r.is_late).length
  const totalAbsent  = records.filter(r => r.is_absent).length
  const totalFine    = records.reduce((s, r) => s + Number(r.fine) + Number(r.carried_fine), 0)

  // แนวโน้มรายวันในเดือนที่เลือก — ใช้กับมุมมองกราฟ (เฉพาะโหมดปฏิทิน)
  const dailyTrend = useMemo(() => {
    if (viewMode !== 'month') return []
    return days.map(d => {
      const dateKey = toYMD(year, month, d)
      const dayRecords = records.filter(r => r.date.slice(0, 10) === dateKey)
      return {
        day: String(d),
        checkin: dayRecords.length,
        late: dayRecords.filter(r => r.is_late).length,
        absent: dayRecords.filter(r => r.is_absent).length,
      }
    })
  }, [records, days, year, month, viewMode])

  // ── Status dot color for mobile mini-bar ────────────────────────────────────
  function dotColor(status: string) {
    if (status === 'ok')       return '#22c55e'
    if (status === 'late')     return '#f59e0b'
    if (status === 'late2')    return '#244B83'
    if (status === 'absent')   return '#ef4444'
    if (status === 'weekend')  return '#e5e7eb'
    if (status === 'leave' || status === 'holiday') return '#38bdf8'
    if (status === 'sick')     return '#f87171'
    if (status === 'vacation') return '#fde047'
    if (status === 'personal') return '#a78bfa'
    return '#e5e7eb'
  }

  return (
    <div style={{ maxWidth: '100%' }}>
      {/* Header */}
      <div style={{ marginBottom: 16, display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
        <h2 style={{ margin: '0 0 2px', fontSize: isMobile ? '1.05rem' : '1.2rem', fontWeight: 700 }}>รายงานการเข้างาน</h2>
        {!isMobile && <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>ประวัติการมาทำงานรายพนักงานแต่ละวัน</p>}
        <p className="print-only" style={{ margin: '4px 0 0', fontSize: '0.85rem', color: '#374151' }}>
          {viewMode === 'range' ? `${fmtThaiDate(rangeStart)} – ${fmtThaiDate(rangeEnd)}` : `${MONTHS_TH[month - 1]} ${year + 543}`}
          {' · '}พิมพ์เมื่อ {fmtThaiDate(todayStr)}
        </p>
        </div>
        <PageLinks className="no-print" links={[
          { to: '/shift', label: 'กลับไปเช็คอิน', icon: <ArrowLeft size={14} />, permKey: 'shift' },
          { to: '/offsite', label: 'เช็คอินนอกสถานที่', icon: <MapPin size={14} />, permKey: 'offsite', feature: 'gps_checkin' },
          { to: '/leave', label: 'การลา และ วันหยุด', icon: <CalendarDays size={14} />, permKey: 'leave', feature: 'leave_management' },
        ]} />
      </div>

      {/* Filters — ซ่อนตอนพิมพ์ เหลือแค่หัวเรื่อง + ตาราง */}
      <div className="no-print" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
        {/* View mode toggle */}
        <div style={{ display: 'flex', background: '#f3f4f6', borderRadius: 9, padding: 2 }}>
          {([['month', 'ปฏิทิน'], ['range', 'ช่วงเวลา']] as const).map(([v, label]) => (
            <button key={v} onClick={() => setViewMode(v)}
              style={{ padding: '6px 14px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: '0.8rem', fontWeight: viewMode === v ? 700 : 500, background: viewMode === v ? '#fff' : 'transparent', color: viewMode === v ? '#244B83' : 'var(--text-muted)', boxShadow: viewMode === v ? '0 1px 3px rgba(0,0,0,.08)' : 'none' }}>
              {label}
            </button>
          ))}
        </div>

        <button onClick={auditSinceHire} title="ตรวจข้อมูลย้อนหลังทั้งหมดของแต่ละคน ตั้งแต่วันเช็คอินแรกสุดในระบบ (หรือวันที่เข้างานถ้ายังไม่เคยเช็คอิน) ไม่ใช่แค่เดือน/ช่วงที่เลือกอยู่"
          style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '6px 12px', borderRadius: 9, border: '1px solid #ddd6fe', background: '#f5f3ff', color: '#6d28d9', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer', fontFamily: 'inherit' }}>
          <AlertTriangle size={13} /> ตรวจตั้งแต่เริ่มใช้งาน
        </button>

        {/* Card/Table toggle — เฉพาะโหมดปฏิทินบนจอใหญ่ (มือถือเป็นการ์ดเสมออยู่แล้ว, ช่วงเวลาเป็นการ์ดเสมออยู่แล้ว) */}
        {viewMode === 'month' && !isMobile && (
          <div style={{ display: 'flex', background: '#f3f4f6', borderRadius: 9, padding: 2 }}>
            {([['table', 'ตาราง', Table2], ['card', 'การ์ด', LayoutGrid], ['chart', 'กราฟ', BarChart3]] as const).map(([v, label, Icon]) => (
              <button key={v} onClick={() => setView(v)}
                style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '6px 14px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: '0.8rem', fontWeight: view === v ? 700 : 500, background: view === v ? '#fff' : 'transparent', color: view === v ? '#244B83' : 'var(--text-muted)', boxShadow: view === v ? '0 1px 3px rgba(0,0,0,.08)' : 'none' }}>
                <Icon size={13} /> {label}
              </button>
            ))}
          </div>
        )}

        {viewMode === 'range' ? (
          /* Custom date range */
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: '#fff', border: '1px solid #e5e7eb', borderRadius: 10, padding: '6px 10px' }}>
              <input type="date" value={rangeStart} onChange={e => e.target.value && setRangeStart(e.target.value)} max={rangeEnd}
                style={{ border: 'none', fontSize: '0.8rem', fontFamily: 'inherit', color: '#374151', background: 'none' }} />
              <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>–</span>
              <input type="date" value={rangeEnd} onChange={e => e.target.value && setRangeEnd(e.target.value)} min={rangeStart} max={todayStr}
                style={{ border: 'none', fontSize: '0.8rem', fontFamily: 'inherit', color: '#374151', background: 'none' }} />
              <button type="button" onClick={() => { setRangeStart(`${todayStr.slice(0, 4)}-01-01`); setRangeEnd(todayStr) }}
                style={{ marginLeft: 4, padding: '3px 10px', borderRadius: 99, border: '1px solid #e5e7eb', background: '#f9fafb', color: '#244B83', fontSize: '0.74rem', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                ปีนี้
              </button>
            </div>
            <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', paddingLeft: 2 }}>
              {fmtThaiDate(rangeStart)} – {fmtThaiDate(rangeEnd)}
            </span>
          </div>
        ) : (
        /* Month nav */
        <MonthNav label={`${MONTHS_TH[month - 1]} ${year + 543}`} onPrev={prevMonth} onNext={nextMonth} onLabelClick={() => setShowMonthPicker(s => !s)}>

          {showMonthPicker && (
            <>
              <div onClick={() => setShowMonthPicker(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
              <div style={{ position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 41, background: '#fff', border: '1px solid #e5e7eb', borderRadius: 10, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', padding: 10, display: 'flex', gap: 6 }}>
                <select value={month} onChange={e => setMonth(Number(e.target.value))}
                  style={{ padding: '6px 8px', borderRadius: 7, border: '1px solid #e5e7eb', fontSize: '0.82rem', fontFamily: 'inherit', background: '#fff', cursor: 'pointer' }}>
                  {MONTHS_TH.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                </select>
                <select value={year} onChange={e => setYear(Number(e.target.value))}
                  style={{ padding: '6px 8px', borderRadius: 7, border: '1px solid #e5e7eb', fontSize: '0.82rem', fontFamily: 'inherit', background: '#fff', cursor: 'pointer' }}>
                  {Array.from({ length: 6 }, (_, i) => now.getFullYear() - 2 + i).map(y => (
                    <option key={y} value={y}>{y + 543}</option>
                  ))}
                </select>
              </div>
            </>
          )}
        </MonthNav>
        )}

        <OrgFilterBar value={orgFilter} onChange={setOrgFilter} />

        <div style={{ position: 'relative', flex: '1 1 140px', minWidth: 0 }}>
          <Search size={13} color="var(--text-muted)" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }} />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="ค้นหา..."
            style={{ width: '100%', padding: '8px 10px 8px 30px', borderRadius: 8, border: '1px solid #e5e7eb', fontSize: '0.82rem', boxSizing: 'border-box' }} />
        </div>

        <button onClick={() => refetch()} style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', cursor: 'pointer', fontSize: '0.85rem' }}>↻</button>

        <InfoTooltip title="รายงานการเข้างาน" width={320} content={
          <ul style={{ margin: 0, paddingLeft: 16 }}>
            <li>ประวัติการมาทำงานรายวันของพนักงานแต่ละคน มีสองมุมมองเวลา: <b>ปฏิทิน</b> (ทั้งเดือน) และ <b>ช่วงเวลา</b> (กำหนดวันที่เองได้ ข้ามเดือนได้)</li>
            <li>โหมดปฏิทินสลับได้ 3 แบบ: <b>ตาราง</b> (ตารางสีรายวัน) / <b>การ์ด</b> / <b>กราฟ</b> (แนวโน้มเช็คอิน/สาย/ขาดรายวัน)</li>
            <li>สีในตาราง/จุด หมายถึงสถานะวันนั้น เช่น เขียว=มาปกติ เหลือง=สาย แดง=ขาด ฟ้า=ลา/หยุด ม่วง=นอกสถานที่ (ดูคำอธิบายเต็มที่แถบตำนานเหนือตาราง)</li>
          </ul>
        } />
      </div>

      {/* Stats row */}
      {!isLoading && employees.length > 0 && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: '#dcfce7', borderRadius: 8, padding: '5px 12px', fontSize: '0.78rem', color: '#15803d', fontWeight: 600 }}><Check size={12} /> มา {totalPresent} ครั้ง</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: '#fef3c7', borderRadius: 8, padding: '5px 12px', fontSize: '0.78rem', color: '#92400e', fontWeight: 600 }}><AlertTriangle size={12} /> สาย {totalLate}</span>
          {totalAbsent > 0 && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: '#fee2e2', borderRadius: 8, padding: '5px 12px', fontSize: '0.78rem', color: '#dc2626', fontWeight: 600 }}><X size={12} /> ขาด {totalAbsent}</span>}
          {(() => {
            const days = filteredEmployees.reduce((n, e) => n + (workedOffByEmp.get(e.info.id) ?? 0), 0)
            const people = filteredEmployees.filter(e => workedOffByEmp.has(e.info.id)).length
            return days > 0 ? (
              <span title="วันที่มีเวลาเช็คอินจริงทั้งที่เป็นวันหยุดที่จองไว้ / วันลา — นับรวมในจำนวน มา แล้ว"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: '#ffedd5', borderRadius: 8, padding: '5px 12px', fontSize: '0.78rem', color: '#c2410c', fontWeight: 600 }}>
                มาทำงานวันหยุด/ลา {days} วัน ({people} คน)
              </span>
            ) : null
          })()}
          {totalFine > 0 && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: '#fdf2f8', borderRadius: 8, padding: '5px 12px', fontSize: '0.78rem', color: '#be185d', fontWeight: 600 }}><Wallet size={12} /> ค่าปรับรวม {totalFine} ฿</span>}
          {noDataByEmp.size > 0 && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <button onClick={() => setOnlyNoData(v => !v)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: onlyNoData ? '#7c3aed' : '#ede9fe', borderRadius: 8, padding: '5px 12px', fontSize: '0.78rem', color: onlyNoData ? '#fff' : '#6d28d9', fontWeight: 700, border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}>
                <AlertTriangle size={12} /> ไม่มีข้อมูล {noDataByEmp.size} คน{onlyNoData ? ' ✕' : ''}
              </button>
              <InfoTooltip width={300} content="นับเฉพาะวันที่ผ่านมาแล้ว ไม่รวมวันหยุดสุดสัปดาห์/ลา/นอกสถานที่ และนับตั้งแต่วันเช็คอินแรกสุดของแต่ละคนในระบบ (หรือวันที่เริ่มงานถ้ายังไม่เคยเช็คอิน) ไม่ใช่ตั้งแต่ต้นเดือนเสมอไป" />
            </span>
          )}
          <span style={{ background: '#f3f4f6', borderRadius: 8, padding: '5px 12px', fontSize: '0.78rem', color: 'var(--text-muted)', fontWeight: 600 }}>{filteredEmployees.length} คน</span>
          <ReportExportBar onExportCsv={statusFilter === 'late' ? exportLateCsv : exportAll} onPrint={statusFilter === 'late' ? printLate : () => setShowPdf(true)} disabled={filteredEmployees.length === 0} mobile={isMobile} />
        </div>
      )}

      {/* ตัวกรองสถานะรายวัน: มา / สาย / ขาด / ลา (ตัวเลข = จำนวนคน-วันในช่วงที่ดู) */}
      {!isLoading && employees.length > 0 && (
        <div className="no-print" style={{ display: 'flex', gap: 6, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-muted)', marginRight: 2 }}>กรองสถานะ</span>
          <button onClick={() => setStatusFilter('')} aria-pressed={!statusFilter}
            style={{ padding: '5px 12px', borderRadius: 8, border: `1px solid ${!statusFilter ? '#244B83' : '#e5e7eb'}`, background: !statusFilter ? '#244B83' : '#fff', color: !statusFilter ? '#fff' : '#374151', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
            ทั้งหมด
          </button>
          {STATUS_FILTERS.map(f => {
            const on = statusFilter === f.key
            return (
              <button key={f.key} onClick={() => setStatusFilter(on ? '' : f.key)} aria-pressed={on}
                title={f.key === 'absent' ? 'ขาด = ขาดงาน/สายเกินเกณฑ์ขาด (ไม่รวม "ไม่มีข้อมูล" ซึ่งมีปุ่มกรองแยก)' : f.key === 'leave' ? 'ลา = ใบลาที่อนุมัติ (ไม่รวมวันหยุดประจำ/นักขัตฤกษ์)' : undefined}
                style={{ padding: '5px 12px', borderRadius: 8, border: `1px solid ${on ? f.fg : 'transparent'}`, background: f.bg, color: f.fg, fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', outline: on ? `2px solid ${f.fg}` : 'none', outlineOffset: 1 }}>
                {f.label} {statusTotals[f.key].toLocaleString()}{on ? ' ✕' : ''}
              </button>
            )
          })}
          {statusFilter && <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>แสดงเฉพาะคนที่มีสถานะนี้ และเฉพาะวันที่ตรงสถานะ</span>}
          {statusFilter === 'late' && <span style={{ fontSize: '0.72rem', color: '#92400e', fontWeight: 600 }}>· Export CSV / พิมพ์ PDF ตอนนี้ = รายการมาสาย (วันไหน · เช็คอินกี่โมง · สายกี่นาที)</span>}
        </div>
      )}

      {showPdf && (
        <PdfExportModal
          rows={pdfList.map(e => ({ info: e.info as any }))}
          dateKeys={activeDateKeys}
          title={viewMode === 'range' ? `ตารางวันหยุด/วันลา ${fmtThaiDate(rangeStart)} – ${fmtThaiDate(rangeEnd)}` : `ตารางวันหยุด/วันลา ${MONTHS_TH[month - 1]} ${year + 543}`}
          cellOf={pdfCell}
          vacationRemaining={vacationRemaining}
          vacationLoading={vacLoading}
          vacationError={vacError}
          onClose={() => setShowPdf(false)}
        />
      )}

      {isLoading && <div style={{ textAlign: 'center', padding: 60, color: 'var(--text-muted)' }}>กำลังโหลด...</div>}
      {!isLoading && filteredEmployees.length === 0 && (
        <div style={{ textAlign: 'center', padding: 60, color: 'var(--text-muted)' }}>
          {onlyNoData ? 'ไม่มีใครที่มีสถานะ "ไม่มีข้อมูล" ในช่วงนี้' : search.trim() ? 'ไม่พบพนักงานที่ค้นหา' : 'ไม่พบข้อมูลพนักงาน'}
        </div>
      )}

      {/* ── RANGE VIEW: สรุปรายพนักงานในช่วงเวลาที่กำหนดเอง (ไม่ใช่ grid ปฏิทิน) ── */}
      {!isLoading && viewMode === 'range' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {rangeSummary.length === 0 && (
            <div style={{ textAlign: 'center', padding: 60, color: 'var(--text-muted)' }}>
              {search.trim() ? 'ไม่พบพนักงานที่ค้นหา' : 'ไม่พบข้อมูลพนักงาน'}
            </div>
          )}
          {rangeSummary.map(({ info, byDate, ok, late, absent, leave, fine }) => {
            const isExpanded = expandedRangeEmp === info.id
            return (
              <div key={info.id} style={{ background: '#fff', borderRadius: 14, border: '1px solid #E6ECF4', boxShadow: '0 2px 8px rgba(0,0,0,0.05)', overflow: 'hidden' }}>
                <div onClick={() => setExpandedRangeEmp(isExpanded ? null : info.id)}
                  style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px', cursor: 'pointer' }}>
                  <div style={{ width: 42, height: 42, borderRadius: '50%', overflow: 'hidden', flexShrink: 0, background: info.photo_url ? '#e2e8f0' : 'linear-gradient(135deg,#244B83,#244B83)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 700, fontSize: '0.85rem' }}>
                    {info.photo_url
                      ? <img src={avatarUrl(info.photo_url, 84) ?? info.photo_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      : initials(info.first_name, info.last_name)}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: '0.9rem', color: '#111827', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <button onClick={e => { e.stopPropagation(); navigate(`/employee/${info.id}`) }}
                        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', color: '#244B83', textDecoration: 'underline', textUnderlineOffset: 2, fontWeight: 700, fontSize: '0.9rem' }}>
                        {info.first_name} {info.last_name}
                      </button>
                      {info.nickname && <span style={{ fontWeight: 400, fontSize: '0.75rem', color: 'var(--text-muted)' }}>({info.nickname})</span>}
                    </div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: 1 }}>{info.employee_code} · {info.branch.name}</div>
                    <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '0.68rem', fontWeight: 600, color: '#15803d', background: '#dcfce7', borderRadius: 6, padding: '2px 7px' }}><Check size={10} /> {ok}</span>
                      {late > 0 && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '0.68rem', fontWeight: 600, color: '#92400e', background: '#fef3c7', borderRadius: 6, padding: '2px 7px' }}><AlertTriangle size={10} /> {late}</span>}
                      {absent > 0 && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '0.68rem', fontWeight: 600, color: '#dc2626', background: '#fee2e2', borderRadius: 6, padding: '2px 7px' }}><X size={10} /> {absent}</span>}
                      {leave > 0 && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '0.68rem', fontWeight: 600, color: '#0369a1', background: '#e0f2fe', borderRadius: 6, padding: '2px 7px' }}><CalendarOff size={10} /> {+leave.toFixed(1)}</span>}
                      {fine > 0 && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '0.68rem', fontWeight: 600, color: '#be185d', background: '#fdf2f8', borderRadius: 6, padding: '2px 7px' }}><Wallet size={10} /> {fine} ฿</span>}
                      {workedOffByEmp.has(info.id) && <span title="มาทำงานในวันหยุด/วันลา (นับรวมใน มา แล้ว)" style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '0.68rem', fontWeight: 700, color: '#c2410c', background: '#ffedd5', borderRadius: 6, padding: '2px 7px' }}>มาวันหยุด/ลา {workedOffByEmp.get(info.id)}</span>}
                    </div>
                    {noDataByEmp.has(info.id) && (
                      <div style={{ marginTop: 5, fontSize: '0.68rem', color: '#7c3aed', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 3 }} title={fmtMissingDates(noDataByEmp.get(info.id)!)}>
                        <AlertTriangle size={11} /> ไม่มีข้อมูล: <MissingDateChips dates={noDataByEmp.get(info.id)!} onOpen={dk => goFixMissingDay(info.id, dk)} />
                      </div>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                    <div style={{ fontSize: '0.7rem', color: isExpanded ? '#244B83' : 'var(--text-muted)' }}>{isExpanded ? '▲' : '▼'}</div>
                    <button onClick={e => { e.stopPropagation(); exportOne({ info, byDate }) }}
                      style={{ padding: '3px 8px', borderRadius: 6, border: '1px solid #e5e7eb', background: '#f9fafb', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex', alignItems: 'center' }}>
                      <Download size={11} />
                    </button>
                  </div>
                </div>

                {/* Expanded: day-by-day breakdown ในช่วงที่เลือก */}
                {isExpanded && (
                  <div style={{ borderTop: '1px solid #f3f4f6' }}>
                    {visibleKeysOf(info, byDate, rangeDateKeys).map((dateKey, idx, visKeys) => {
                      const d = new Date(dateKey + 'T00:00:00')
                      const dow = d.getDay()
                      const recs = byDate.get(dateKey)
                      const { bg, label, color, tip, status, workedOff } = cellInfo(recs, info.employee_code, info.id, dateKey, startBoundOf(info))
                      const firstRec = recs?.[0]
                      // ช่วงที่เลือกอาจคาบเกี่ยวหลายเดือน (เช่นปุ่ม "ตรวจตั้งแต่เริ่มใช้งาน")
                      // แต่ละแถวมีแค่วันที่+วัน ไม่มีเดือน ดูแล้วสับสนว่าเป็นเดือนไหน —
                      // เลยแทรกหัวข้อเดือนคั่นทุกครั้งที่เดือนเปลี่ยน
                      const prevKey = idx > 0 ? visKeys[idx - 1] : null
                      const showMonthDivider = !prevKey || new Date(prevKey + 'T00:00:00').getMonth() !== d.getMonth() || new Date(prevKey + 'T00:00:00').getFullYear() !== d.getFullYear()
                      return (
                        <div key={dateKey}>
                          {showMonthDivider && (
                            <div style={{ padding: '7px 16px', background: '#f8fafc', fontSize: '0.72rem', fontWeight: 700, color: '#64748b', borderBottom: '1px solid #E6ECF4', position: 'sticky', top: 0, zIndex: 1 }}>
                              {MONTHS_TH[d.getMonth()]} {d.getFullYear() + 543}
                            </div>
                          )}
                          {status !== 'weekend' && (
                            <div
                              onClick={() => recs?.length && setDetail({ emp: `${info.first_name} ${info.last_name}`, date: dateKey, records: recs })}
                              style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 16px', borderBottom: '1px solid #f9fafb', cursor: recs?.length ? 'pointer' : 'default' }}>
                              <div style={{ width: 34, textAlign: 'center', flexShrink: 0 }}>
                                <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#374151' }}>{d.getDate()}</div>
                                <div style={{ fontSize: '0.6rem', color: 'var(--text-muted)' }}>{DAYS_TH[dow]}</div>
                              </div>
                              <div style={{ width: 24, height: 24, borderRadius: 6, background: bg, display: 'flex', alignItems: 'center', justifyContent: 'center', color, flexShrink: 0 }}>{label}</div>
                              <div style={{ flex: 1, minWidth: 0, fontSize: '0.75rem', color: '#374151' }}>{workedOff ? tip.replace(` · มาทำงาน${workedOff}`, '') : tip}{workedOff && <WorkedOffTag kind={workedOff} />}</div>
                              {firstRec && <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontFamily: 'monospace' }}>{fmtTime(firstRec.check_in_at)}</div>}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* ── CARD VIEW: Employee cards (มือถือเสมอ, จอใหญ่ตอนเลือกมุมมองการ์ด) ── */}
      {!isLoading && filteredEmployees.length > 0 && (isMobile || view === 'card') && viewMode === 'month' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {filteredEmployees.map(({ info, byDate }) => {
            const tally       = monthTally(info, byDate)
            const presentDays = tally.ok + tally.late
            const lateDays    = tally.late
            const workingDays = days.filter(d => {
              const dow = new Date(year, month - 1, d).getDay()
              return dow !== 0 && dow !== 6
            }).length
            const isExpanded = expandedEmp === info.id

            return (
              <div key={info.id} style={{ background: '#fff', borderRadius: 14, border: '1px solid #E6ECF4', boxShadow: '0 2px 8px rgba(0,0,0,0.05)', overflow: 'hidden' }}>
                {/* Card header */}
                <div
                  onClick={() => setExpandedEmp(isExpanded ? null : info.id)}
                  style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px', cursor: 'pointer' }}
                >
                  {/* Avatar */}
                  <div style={{
                    width: 42, height: 42, borderRadius: '50%', overflow: 'hidden', flexShrink: 0,
                    background: info.photo_url ? '#e2e8f0' : 'linear-gradient(135deg,#244B83,#244B83)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    color: '#fff', fontWeight: 700, fontSize: '0.85rem',
                  }}>
                    {info.photo_url
                      ? <img src={avatarUrl(info.photo_url, 84) ?? info.photo_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      : initials(info.first_name, info.last_name)}
                  </div>

                  {/* Name + summary */}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: '0.9rem', color: '#111827', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <button onClick={e => { e.stopPropagation(); navigate(`/employee/${info.id}`) }}
                        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', color: '#244B83', textDecoration: 'underline', textUnderlineOffset: 2, fontWeight: 700, fontSize: '0.9rem' }}>
                        {info.first_name} {info.last_name}
                      </button>
                      {info.nickname && <span style={{ fontWeight: 400, fontSize: '0.75rem', color: 'var(--text-muted)' }}>({info.nickname})</span>}
                    </div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: 1 }}>{info.employee_code} · {info.branch.name}</div>
                    {/* Progress bar */}
                    <div style={{ marginTop: 8 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }} title="รวม = มาตรง + สาย + ลา + หยุด + ขาด + นอกสถานที่ (นับถึงวันนี้)">รวม {tally.total} · <b style={{ color: '#15803d' }}>มาตรง {tally.ok}</b> · <b style={{ color: '#92400e' }}>สาย {tally.late}</b> · <b style={{ color: '#6d28d9' }}>ลา {tally.leave}</b> · <b style={{ color: '#0369a1' }}>หยุด {tally.off}</b>{tally.absent > 0 && <> · <b style={{ color: '#dc2626' }}>ขาด {tally.absent}</b></>}{tally.offsite > 0 && <> · <b style={{ color: '#9333ea' }}>นอก {tally.offsite}</b></>}</span>
                                                {workedOffByEmp.has(info.id) && <span title="มาทำงานในวันหยุด/วันลา" style={{ fontSize: '0.68rem', color: '#c2410c', fontWeight: 700 }}>มาวันหยุด/ลา {workedOffByEmp.get(info.id)} วัน</span>}
                      </div>
                      <div style={{ height: 5, background: '#f3f4f6', borderRadius: 3, overflow: 'hidden' }}>
                        <div style={{
                          height: '100%', borderRadius: 3,
                          width: `${Math.round((presentDays / Math.max(workingDays, 1)) * 100)}%`,
                          background: lateDays > 0 ? 'linear-gradient(90deg,#22c55e,#f59e0b)' : 'linear-gradient(90deg,#22c55e,#16a34a)',
                        }} />
                      </div>
                    </div>
                    {noDataByEmp.has(info.id) && (
                      <div style={{ marginTop: 6, fontSize: '0.68rem', color: '#7c3aed', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 3 }} title={fmtMissingDates(noDataByEmp.get(info.id)!)}>
                        <AlertTriangle size={11} /> ไม่มีข้อมูล: <MissingDateChips dates={noDataByEmp.get(info.id)!} onOpen={dk => goFixMissingDay(info.id, dk)} />
                      </div>
                    )}
                  </div>

                  {/* Right side */}
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                    <div style={{ fontSize: '0.7rem', color: isExpanded ? '#244B83' : 'var(--text-muted)' }}>
                      {isExpanded ? '▲' : '▼'}
                    </div>
                    <button
                      onClick={e => { e.stopPropagation(); exportOne({ info, byDate }) }}
                      style={{ padding: '3px 8px', borderRadius: 6, border: '1px solid #e5e7eb', background: '#f9fafb', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                    ><Download size={11} /></button>
                  </div>
                </div>

                {/* Mini dot bar */}
                <div style={{ paddingInline: 16, paddingBottom: 12 }}>
                  <div style={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
                    {days.map(d => {
                      const dow = new Date(year, month - 1, d).getDay()
                      const dateKey = toYMD(year, month, d)
                      const recs = byDate.get(dateKey)
                      const { status } = cellInfo(recs, info.employee_code, info.id, dateKey, startBoundOf(info))
                      const isToday = dateKey === todayStr
                      return (
                        <div
                          key={d}
                          title={`${d} ${DAYS_TH[dow]}`}
                          style={{
                            width: 8, height: 8, borderRadius: '50%',
                            background: dotColor(status),
                            border: isToday ? '2px solid #244B83' : 'none',
                            flexShrink: 0,
                          }}
                        />
                      )
                    })}
                  </div>
                  {/* Dot legend inline */}
                  <div style={{ display: 'flex', gap: 10, marginTop: 6, fontSize: '0.6rem', color: 'var(--text-muted)' }}>
                    {[['#22c55e','มา'],['#f59e0b','สาย'],['#ef4444','ขาด'],['#38bdf8','ลา'],['#e5e7eb','หยุด']].map(([c, l]) => (
                      <span key={l} style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                        <span style={{ width: 7, height: 7, borderRadius: '50%', background: c, display: 'inline-block' }} />
                        {l}
                      </span>
                    ))}
                  </div>
                </div>

                {/* Expanded: day list */}
                {isExpanded && (
                  <div style={{ borderTop: '1px solid #f3f4f6' }}>
                    {days.map(d => {
                      const dow = new Date(year, month - 1, d).getDay()
                      const dateKey = toYMD(year, month, d)
                      const recs = byDate.get(dateKey)
                      const { bg, label, color, tip, status, workedOff } = cellInfo(recs, info.employee_code, info.id, dateKey, startBoundOf(info))
                      if (status === 'weekend') return null
                      if (statusFilter && statusKeyOf({ status, tip }) !== statusFilter) return null
                      const firstRec = recs?.[0]
                      return (
                        <div
                          key={d}
                          onClick={() => recs?.length && setDetail({ emp: `${info.first_name} ${info.last_name}`, date: dateKey, records: recs })}
                          style={{
                            display: 'flex', alignItems: 'center', gap: 12,
                            padding: '10px 16px', borderBottom: '1px solid #f9fafb',
                            cursor: recs?.length ? 'pointer' : 'default',
                            background: recs?.length ? undefined : '#fafafa',
                          }}
                        >
                          {/* Date */}
                          <div style={{ width: 36, flexShrink: 0, textAlign: 'center' }}>
                            <div style={{ fontSize: '0.85rem', fontWeight: 700, color: '#374151' }}>{d}</div>
                            <div style={{ fontSize: '0.62rem', color: 'var(--text-muted)' }}>{DAYS_TH[dow]}</div>
                          </div>

                          {/* Status badge */}
                          <div style={{ width: 28, height: 28, borderRadius: 7, background: bg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.68rem', fontWeight: 700, color, flexShrink: 0 }}>
                            {label}
                          </div>

                          {/* Time info */}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            {firstRec ? (
                              <>
                                <div style={{ fontSize: '0.78rem', fontWeight: 600, color: '#374151' }}>{firstRec.shift.name}</div>
                                <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                                  เข้า {fmtTime(firstRec.check_in_at)} · ออก {fmtTime(firstRec.check_out_at)}
                                  {recs && recs.length > 1 && <span style={{ color: '#244B83', marginLeft: 4 }}>+{recs.length - 1} กะ</span>}
                                </div>
                              </>
                            ) : (
                              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>{workedOff ? tip.replace(` · มาทำงาน${workedOff}`, '') : (tip || '—')}{workedOff && <WorkedOffTag kind={workedOff} />}</div>
                            )}
                          </div>

                          {firstRec?.is_late && (
                            <span style={{ fontSize: '0.65rem', background: '#fef3c7', color: '#92400e', borderRadius: 5, padding: '2px 6px', fontWeight: 700, flexShrink: 0 }}>สาย</span>
                          )}
                          {recs?.length ? <span style={{ color: '#d1d5db', fontSize: '0.7rem' }}>›</span> : null}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* ── CHART VIEW: แนวโน้มรายวัน (จอใหญ่ตอนเลือกมุมมองกราฟ) ───────────────── */}
      {!isLoading && filteredEmployees.length > 0 && !isMobile && view === 'chart' && viewMode === 'month' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <p style={{ margin: 0, fontSize: '0.72rem', color: 'var(--text-muted)' }}>แนวโน้มเช็คอิน/มาสาย/ขาด รายวันตลอดเดือน {MONTHS_TH[month - 1]} {year + 543}</p>
          <ReportBarChart
            data={dailyTrend}
            xKey="day"
            series={[
              { key: 'checkin', label: 'เช็คอิน', color: '#16a34a' },
              { key: 'late', label: 'มาสาย', color: '#d97706' },
              { key: 'absent', label: 'ขาด', color: '#dc2626' },
            ]}
          />
        </div>
      )}

      {/* ── TABLE VIEW: Matrix table (จอใหญ่ตอนเลือกมุมมองตาราง) ───────────────── */}
      {!isLoading && filteredEmployees.length > 0 && !isMobile && view === 'table' && viewMode === 'month' && (
        <>
          {/* Legend */}
          <div style={{ display: 'flex', gap: 10, marginBottom: 12, fontSize: '0.75rem', color: 'var(--text-muted)', overflowX: 'auto', paddingBottom: 4, flexWrap: 'wrap' }}>
            {[
              { bg: '#dcfce7', sym: <Check size={11} />,         label: 'มาปกติ' },
              { bg: '#fef3c7', sym: <AlertTriangle size={11} />, label: 'มาสาย 1' },
              { bg: '#fde8d8', sym: <AlertOctagon size={11} />,  label: 'มาสาย 2' },
              { bg: '#fee2e2', sym: <X size={11} />,             label: 'ขาด' },
              { bg: '#e0f2fe', sym: <CalendarOff size={11} />,   label: 'หยุดประจำ (จองไว้)' },
              { bg: HOLIDAY_KIND.NATIONAL.bg,  sym: <Flag size={11} color={HOLIDAY_KIND.NATIONAL.color} />,       label: 'นักขัตฤกษ์' },
              { bg: HOLIDAY_KIND.RELIGIOUS.bg, sym: <Landmark size={11} color={HOLIDAY_KIND.RELIGIOUS.color} />,  label: 'ศาสนา' },
              { bg: HOLIDAY_KIND.COMPANY.bg,   sym: <Building2 size={11} color={HOLIDAY_KIND.COMPANY.color} />,   label: 'หยุดบริษัท' },
              { bg: COMP_STYLE.bg,             sym: <Gift size={11} color={COMP_STYLE.color} />,                  label: 'ชดเชย' },
              { bg: '#ede9fe', sym: <ClipboardList size={11} />, label: 'ลากิจ' },
              { bg: '#fef9c3', sym: <Palmtree size={11} />,      label: 'พักร้อน' },
              { bg: '#fee2e2', sym: <Thermometer size={11} />,   label: 'ป่วย' },
              { bg: '#fce7f3', sym: <Baby size={11} />,          label: 'ลาคลอด' },
              { bg: '#f3e8ff', sym: <MapPin size={11} />,        label: 'นอกสถานที่' },
              { bg: '#f3f4f6', sym: null,                        label: 'เสาร์/อา' },
              { bg: '#f8fafc', sym: <Clock size={11} color="#cbd5e1" />, label: 'ยังไม่ถึงวัน' },
              { bg: '#ffedd5', sym: <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#f97316', display: 'inline-block' }} />, label: 'มาทำงานวันหยุด/ลา' },
            ].map(({ bg, sym, label }) => (
              <span key={label} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ background: bg, padding: '1px 7px', borderRadius: 4, display: 'inline-flex', alignItems: 'center' }}>{sym}</span>
                {label}
              </span>
            ))}
            <span style={{ color: 'var(--text-muted)' }}>กดวันที่มีข้อมูลเพื่อดูเวลา</span>
          </div>

          <div className="report-table-scroll" style={{ overflowX: 'auto', borderRadius: 12, border: '1px solid #e5e7eb', background: '#fff' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: '0.78rem' }}>
              <thead>
                <tr style={{ background: '#f9fafb' }}>
                  <th style={{ padding: '10px 14px', textAlign: 'left', fontWeight: 700, borderBottom: '1px solid #e5e7eb', position: 'sticky', left: 0, background: '#f9fafb', minWidth: 180, zIndex: 1, borderRight: '1px solid #e5e7eb' }}>
                    พนักงาน
                  </th>
                  {days.map(d => {
                    const dow = new Date(year, month - 1, d).getDay()
                    return (
                      <th key={d} style={{ padding: '6px 1px', textAlign: 'center', borderBottom: '1px solid #e5e7eb', minWidth: 30, color: (dow === 0 || dow === 6) ? '#d1d5db' : 'var(--text-dark)', fontWeight: 600 }}>
                        <div style={{ fontSize: '0.72rem' }}>{d}</div>
                        <div style={{ fontSize: '0.62rem', fontWeight: 400, color: 'var(--text-muted)' }}>{DAYS_TH[dow]}</div>
                      </th>
                    )
                  })}
                  <th style={{ padding: '10px 8px', textAlign: 'center', borderBottom: '1px solid #e5e7eb', minWidth: 84, fontWeight: 700, borderLeft: '1px solid #e5e7eb' }}>รวม</th>
                </tr>
              </thead>
              <tbody>
                {filteredEmployees.map(({ info, byDate }) => {
                  const tally = monthTally(info, byDate)

                  return (
                    <tr key={info.id} style={{ borderBottom: '1px solid #f3f4f6' }}>
                      <td style={{ padding: '8px 14px', position: 'sticky', left: 0, background: '#fff', zIndex: 1, borderRight: '1px solid #e5e7eb' }}>
                        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6 }}>
                          <div>
                            <button onClick={() => navigate(`/employee/${info.id}`)}
                              style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>
                              <span style={{ fontWeight: 600, color: '#244B83', textDecoration: 'underline', textUnderlineOffset: 2 }}>{info.first_name} {info.last_name}</span>
                              {info.nickname && <span style={{ fontWeight: 400, color: 'var(--text-muted)', marginLeft: 4 }}>({info.nickname})</span>}
                            </button>
                            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 2 }}>{info.employee_code} · {info.branch.name}</div>
                            {noDataByEmp.has(info.id) && (
                              <div style={{ fontSize: '0.66rem', color: '#7c3aed', fontWeight: 600, marginTop: 2 }} title={fmtMissingDates(noDataByEmp.get(info.id)!)}>
                                ไม่มีข้อมูล: <MissingDateChips dates={noDataByEmp.get(info.id)!} onOpen={dk => goFixMissingDay(info.id, dk)} />
                              </div>
                            )}
                          </div>
                          <button onClick={() => exportOne({ info, byDate })} title="Export รายคน"
                            style={{ flexShrink: 0, padding: '2px 6px', borderRadius: 5, border: '1px solid #e5e7eb', background: '#f9fafb', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex', alignItems: 'center' }}>
                            <Download size={11} />
                          </button>
                        </div>
                      </td>

                      {days.map(d => {
                        const dateKey = toYMD(year, month, d)
                        const recs = byDate.get(dateKey)
                        const { bg, label, color, tip, workedOff, status } = cellInfo(recs, info.employee_code, info.id, dateKey, startBoundOf(info))
                        const dim = !!statusFilter && statusKeyOf({ status, tip }) !== statusFilter   // ช่องที่ไม่ตรงสถานะที่เลือก → จาง
                        return (
                          <td key={d} style={{ padding: 2, textAlign: 'center' }}>
                            <div
                              onClick={() => recs?.length && setDetail({ emp: `${info.first_name} ${info.last_name}`, date: dateKey, records: recs })}
                              title={tip}
                              style={{ width: 26, height: 26, borderRadius: 5, background: bg, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto', fontWeight: 700, cursor: recs?.length ? 'pointer' : 'default', color, position: 'relative', opacity: dim ? 0.15 : 1 }}
                            >{label}{workedOff && <span style={{ position: 'absolute', top: -3, right: -3, width: 9, height: 9, borderRadius: '50%', background: '#f97316', border: '1.5px solid #fff' }} />}</div>
                          </td>
                        )
                      })}

                      <td style={{ padding: '8px 4px', textAlign: 'center', borderLeft: '1px solid #e5e7eb' }}>
                        <div title="รวม = มาตรง + สาย + ลา + หยุด + ขาด + นอกสถานที่ (นับถึงวันนี้)" style={{ fontWeight: 800, color: '#0f172a', fontSize: '0.9rem' }}>รวม {tally.total}</div>
                        <div style={{ display: 'grid', gap: 1, marginTop: 3, fontSize: '0.64rem', lineHeight: 1.35, textAlign: 'left', paddingLeft: 6 }}>
                          <span style={{ color: '#15803d', fontWeight: 700 }}>มาตรง {tally.ok}</span>
                          <span style={{ color: '#92400e', fontWeight: 700 }}>สาย {tally.late}</span>
                          <span style={{ color: '#6d28d9', fontWeight: 700 }}>ลา {tally.leave}</span>
                          <span style={{ color: '#0369a1', fontWeight: 700 }}>หยุด {tally.off}</span>
                          {tally.absent > 0 && <span style={{ color: '#dc2626', fontWeight: 700 }}>ขาด {tally.absent}</span>}
                          {tally.offsite > 0 && <span style={{ color: '#9333ea', fontWeight: 700 }}>นอกสถานที่ {tally.offsite}</span>}
                          {workedOffByEmp.has(info.id) && <span title="มาทำงานในวันหยุด/วันลา (นับอยู่ใน มาตรง/สาย แล้ว)" style={{ color: '#c2410c', fontWeight: 700 }}>● มาวันหยุด {workedOffByEmp.get(info.id)}</span>}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Detail Modal */}
      {detail && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000, display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center' }}
          onClick={() => setDetail(null)}>
          <div style={{ background: '#fff', borderRadius: isMobile ? '16px 16px 0 0' : 14, padding: 24, width: isMobile ? '100%' : 'auto', minWidth: isMobile ? 0 : 320, maxWidth: 420, boxShadow: '0 20px 40px rgba(0,0,0,0.15)' }}
            onClick={e => e.stopPropagation()}>
            {isMobile && <div style={{ width: 36, height: 4, borderRadius: 2, background: '#e5e7eb', margin: '0 auto 16px' }} />}
            <h3 style={{ margin: '0 0 2px', fontSize: '1rem', fontWeight: 700 }}>{detail.emp}</h3>
            <p style={{ margin: '0 0 16px', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              {new Date(detail.date + 'T12:00:00Z').toLocaleDateString('th-TH', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
            </p>
            {detail.records.map(r => (
              <div key={r.id} style={{ background: '#f9fafb', borderRadius: 8, padding: '10px 14px', marginBottom: 8 }}>
                <div style={{ fontWeight: 600, fontSize: '0.85rem', marginBottom: 6 }}>{r.shift.name}</div>
                <div style={{ display: 'flex', gap: 20, fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                  <span>เข้า: <strong style={{ color: 'var(--text-dark)' }}>{fmtTime(r.check_in_at)}</strong></span>
                  <span>ออก: <strong style={{ color: 'var(--text-dark)' }}>{fmtTime(r.check_out_at)}</strong></span>
                </div>
                {r.is_absent
                  ? <div style={{ fontSize: '0.75rem', color: '#dc2626', marginTop: 5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}><X size={12} /> ขาด (สายเกินกำหนด)</div>
                  : r.is_late && <div style={{ fontSize: '0.75rem', color: '#92400e', marginTop: 5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}><AlertTriangle size={12} /> มาสาย</div>}
                {(Number(r.fine) + Number(r.carried_fine)) > 0 && (
                  <div style={{ fontSize: '0.75rem', color: '#be185d', marginTop: 3, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
                    <Wallet size={12} /> ค่าปรับ {Number(r.fine) + Number(r.carried_fine)} ฿
                    {Number(r.carried_fine) > 0 && <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> (รวมยกมา {Number(r.carried_fine)})</span>}
                  </div>
                )}
                {r.note && <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: 5 }}>{r.note}</div>}
              </div>
            ))}
            <button onClick={() => setDetail(null)}
              style={{ width: '100%', marginTop: 8, padding: '11px', borderRadius: 8, border: 'none', background: 'linear-gradient(135deg,#244B83,#244B83)', color: '#fff', cursor: 'pointer', fontWeight: 600, fontSize: '0.875rem' }}>
              ปิด
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
