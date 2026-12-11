// admin/src/pages/dashboard/index.tsx
import { useState, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { X, Megaphone, FileText, FileClock, CheckCircle2, AlertTriangle, XCircle, CalendarDays, ClipboardList, Clock, Users, BarChart2, Zap, MapPin, UserMinus, UserPlus, ChevronDown, TrendingUp, TrendingDown, DoorOpen, Target, FileWarning, Building2, Palmtree } from 'lucide-react'
import { useIsMobile } from '../../hooks/useIsMobile'
import { api } from '../../lib/axios'
import InfoTooltip from '../../components/ui/InfoTooltip'
import { OrgFilterBar, EMPTY_ORG_FILTER, buildEmployeeOrgMap, matchesOrgFilter } from '../../components/shared/OrgFilterBar'
import type { OrgFilterValue } from '../../components/shared/OrgFilterBar'
import SetupChecklist from '../../components/shared/SetupChecklist'
import { useAuthStore } from '../../stores/authStore'
import { SkeletonCard, SkeletonRows } from '../../components/ui/Skeleton'
import Modal from '../../components/ui/Modal'
import PageLinks from '../../components/ui/PageLinks'
import StatDetailModal from '../../components/ui/StatDetailModal'
import { avatarUrl } from '../../lib/upload'
import PersonAvatar from '../../components/ui/PersonAvatar'
import { groupRows } from '../../components/ui/StatDetailModal'
import { fmtThaiMonth } from '../../lib/format'
import AttendanceMap from '../attendance/AttendanceMap'
import { buildMapData } from '../attendance/mapData'

// ─── Range KPI types ────────────────────────────────────────────────────────
type RangePreset = 'today' | '7d' | '1m' | '3m' | '6m' | 'year' | 'custom'

interface RangePerson { id: string; first_name: string; last_name: string; nickname: string | null; employee_code: string; photo_url?: string | null; branch: { id: string; name: string } | null; late_count?: number; status_to?: string; reason?: string | null; effective_date?: string | null }
interface OffTodayPerson extends RangePerson { label: string }
interface OffTodayResult { count: number; employees: OffTodayPerson[] }
interface DashboardSummary {
  totalEmployees: number
  late:     { count: number; employees: RangePerson[] }
  resigned: { count: number; employees: RangePerson[] }
  newHires: { count: number; employees: RangePerson[] }
}

const RANGE_PRESETS: { id: RangePreset; label: string }[] = [
  { id: 'today', label: 'วันนี้' },
  { id: '7d',    label: '7 วัน' },
  { id: '1m',    label: '1 เดือน' },
  { id: '3m',    label: '3 เดือน' },
  { id: '6m',    label: '6 เดือน' },
  { id: 'year',  label: 'ปีนี้' },
  { id: 'custom', label: 'เลือกเดือน' },
]

function isoDate(d: Date) { return d.toISOString().slice(0, 10) }

// คำนวณช่วงวันที่จาก preset — ทุกอันนับถอยหลังจากวันนี้ (rolling window) ยกเว้น
// custom ที่ล็อกเป็นเดือนปฏิทินที่เลือก
function resolveRange(preset: RangePreset, customMonth: string): { startDate: string; endDate: string } {
  const today = new Date()
  const endDate = isoDate(today)
  if (preset === 'custom') {
    const [y, m] = customMonth.split('-').map(Number)
    // ห้ามใช้ isoDate กับเที่ยงคืนเวลาไทย — จะได้วันก่อนสิ้นเดือน
    return { startDate: `${customMonth}-01`, endDate: `${customMonth}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}` }
  }
  const start = new Date(today)
  if (preset === 'today') { /* ช่วงเดียวกับ endDate */ }
  else if (preset === '7d')   start.setDate(start.getDate() - 6)
  else if (preset === '1m')   start.setMonth(start.getMonth() - 1)
  else if (preset === '3m')   start.setMonth(start.getMonth() - 3)
  else if (preset === '6m')   start.setMonth(start.getMonth() - 6)
  else if (preset === 'year') start.setFullYear(start.getFullYear() - 1)
  return { startDate: isoDate(start), endDate }
}

const STATUS_TO_TH: Record<string, string> = { RESIGNED: 'ลาออก', TERMINATED: 'เลิกจ้าง', INACTIVE: 'ไม่ใช้งาน' }

function personLabel(p: RangePerson) {
  const full = `${p.first_name} ${p.last_name}`.trim()
  return p.nickname ? `${full} (${p.nickname})` : full
}

// ─── Range KPI card — คลิกแล้วเปิด popup รายชื่อ (เดิมขยายการ์ดในหน้า ทำให้การ์ดสูงไม่เท่ากัน ดันเลย์เอาต์) ────────────────────────────────────
function RangeKpiCard({ label, count, unit, color, bg, icon, people, emptyLabel, extraLine, noteLine }: {
  label: string; count: number; unit: string; color: string; bg: string; icon: React.ReactNode
  people: RangePerson[]; emptyLabel: string; extraLine?: (p: RangePerson) => string | null; noteLine?: (p: RangePerson) => string | null
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="premium-card" style={{ padding: 0, overflow: 'hidden' }}>
      <button onClick={() => count > 0 && setOpen(true)}
        style={{ width: '100%', padding: '18px 20px', border: 'none', background: 'var(--bg-card)', cursor: count > 0 ? 'pointer' : 'default', textAlign: 'left', fontFamily: 'inherit' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
          {/* ไอคอนแบดจ์ gradient แทนพื้นจางเดิม — ปรับ "ความรู้สึก" จาก reference
              สีสันสดที่ user ส่งมา (feedback 2026-09-15 "คุมธีมส้มไปเลย") ยังใช้สี
              ความหมายเดิม (color/bg ต่อ card) แค่เพิ่มมิติให้มีชีวิตชีวาขึ้น */}
          <div style={{ width: 36, height: 36, borderRadius: 10, background: `color-mix(in srgb, ${color} 16%, white)`, display: 'flex', alignItems: 'center', justifyContent: 'center', color, boxShadow: 'none' }}>{icon}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: '30px', fontWeight: 800, color, lineHeight: 1 }}>{count}</span>
          </div>
        </div>
        <div style={{ fontSize: '13px', color: 'var(--text-muted)', fontWeight: 600, marginTop: 8 }}>{label} <span style={{ fontWeight: 400 }}>({unit})</span></div>
      </button>
      {open && (
        <Modal onClose={() => setOpen(false)} width={440} labelledBy="kpi-modal-title">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '18px 20px', borderBottom: '1px solid #E6ECF4', position: 'sticky', top: 0, background: '#fff', zIndex: 1 }}>
            <div style={{ width: 36, height: 36, borderRadius: 10, background: `color-mix(in srgb, ${color} 16%, white)`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', flexShrink: 0 }}>{icon}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div id="kpi-modal-title" style={{ fontSize: '15px', fontWeight: 800, color: 'var(--text-main)' }}>{label}</div>
              <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{count} {unit}</div>
            </div>
            <button onClick={() => setOpen(false)} aria-label="ปิด" style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8', display: 'flex', padding: 4 }}><X size={18} /></button>
          </div>
          <div>
            {people.length === 0 ? (
              <div style={{ padding: '24px 20px', fontSize: '13px', color: 'var(--text-muted)', textAlign: 'center' }}>{emptyLabel}</div>
            ) : groupRows(people, p => p.branch?.name).map(g => (
              <div key={g.name}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '7px 20px', background: '#f1f5f9', borderTop: '1px solid #e2e8f0', fontSize: '12px', fontWeight: 800, color: '#334155', position: 'sticky', top: 0, zIndex: 1 }}>
                  <span>{g.name}</span><span style={{ color: '#64748b', fontWeight: 700 }}>{g.items.length} คน</span>
                </div>
                {g.items.map((p, i) => {
                  const extra = extraLine?.(p)
                  const note = noteLine?.(p)
                  return (
                    <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 20px', borderBottom: i < g.items.length - 1 ? '1px solid #f1f5f9' : 'none' }}>
                      <PersonAvatar name={p.first_name || p.nickname || '?'} photoUrl={p.photo_url} size={38} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: '13.5px', fontWeight: 700, color: 'var(--text-main)' }}>{personLabel(p)}</div>
                        <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', marginTop: 1 }}>{p.employee_code}</div>
                        {note && <div style={{ fontSize: '11.5px', color: '#475569', marginTop: 3, lineHeight: 1.4, wordBreak: 'break-word' }}>{note}</div>}
                      </div>
                      {extra && <span style={{ fontSize: '11.5px', fontWeight: 700, color, background: bg, borderRadius: 99, padding: '3px 10px', flexShrink: 0 }}>{extra}</span>}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        </Modal>
      )}
    </div>
  )
}

// ─── Range KPI section ────────────────────────────────────────────────────────
function RangeKpiSection({ branchFilter, offToday }: { branchFilter: string; offToday: OffTodayPerson[] }) {
  const isMobile = useIsMobile()
  const now = useMemo(() => new Date(), [])
  // Default = วันนี้ ไม่ใช่ 7 วัน (feedback 2026-09-15: "เอาวันนี้ขึ้นก่อนเมื่อกดมาหน้า dashboard")
  const [preset, setPreset] = useState<RangePreset>('today')
  const [customMonth, setCustomMonth] = useState(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`)

  const { startDate, endDate } = useMemo(() => resolveRange(preset, customMonth), [preset, customMonth])

  const { data: summary, isLoading } = useQuery<DashboardSummary>({
    queryKey: ['admin', 'dashboard-summary', startDate, endDate, branchFilter],
    queryFn: () => api.get('/api/v1/admin/dashboard/summary', {
      params: { startDate, endDate, branchId: branchFilter === 'all' ? undefined : branchFilter },
    }).then(r => r.data.data),
  })

  const isYearView = preset === 'year'
  const total = summary?.totalEmployees ?? 0
  const resignPct  = isYearView && total > 0 ? (summary!.resigned.count / total * 100) : null
  const newHirePct = isYearView && total > 0 ? (summary!.newHires.count / total * 100) : null

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
        <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.1em', display: 'flex', alignItems: 'center', gap: 6 }}>
          ภาพรวมตามช่วงเวลา
          <InfoTooltip title="ภาพรวมแดชบอร์ด" width={300} content={
            <ul style={{ margin: 0, paddingLeft: 16 }}>
              <li>สรุปข้อมูลพนักงานทั้งบริษัท แบ่งเป็นการ์ด KPI ตามช่วงเวลาที่เลือกด้านนี้ (มาสาย/ลาออก-เลิกจ้าง-ไม่ใช้งาน/เข้าใหม่) และสถานะเช็คอินวันนี้แบบเรียลไทม์ด้านล่าง</li>
              <li>กดการ์ดไหนก็ได้เพื่อดูรายชื่อแบบละเอียด</li>
              <li>เลือกมุมมอง "ปีนี้" เพื่อดูเปอร์เซ็นต์อัตราลาออก/เข้าใหม่เทียบกับพนักงานทั้งหมดด้วย</li>
            </ul>
          } />
        </div>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {RANGE_PRESETS.map(p => (
            <button key={p.id} onClick={() => setPreset(p.id)}
              style={{ padding: '5px 12px', borderRadius: 99, border: 'none', cursor: 'pointer', fontSize: '12px', fontWeight: 700,
                background: preset === p.id ? 'linear-gradient(180deg, #2563EB, #1740B8)' : 'rgba(214,228,248,0.7)', color: preset === p.id ? '#fff' : '#475569', boxShadow: preset === p.id ? '0 4px 12px rgba(23,64,184,0.3)' : 'none' }}>
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {preset === 'custom' && (
        <div style={{ marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start' }}>
          <input type="month" value={customMonth} onChange={e => setCustomMonth(e.target.value)}
            style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #e5e7eb', fontSize: '13px', fontFamily: 'inherit', background: '#fff' }} />
          <span style={{ fontSize: '11px', color: 'var(--text-muted)', paddingLeft: 2 }}>{fmtThaiMonth(customMonth)}</span>
        </div>
      )}

      {isLoading || !summary ? (
        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'repeat(4, minmax(0, 1fr))', gap: 16 }}>
          <SkeletonCard /><SkeletonCard /><SkeletonCard /><SkeletonCard />
        </div>
      ) : (
        <>
          {/* minmax(0,1fr) ไม่ใช่ 1fr เฉยๆ — กันช่อง grid ถูกดันกว้างเกิน track
              ตัวเองตาม min-content เวลาตัวเลข/ป้ายยาวๆ ไม่มีที่ยุบ ทำให้ทั้งหน้า
              เลื่อนแนวนอนได้บนจอแคบ (feedback 2026-09-16: "ยังไม่ Responsive mobile") */}
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'repeat(4, minmax(0, 1fr))', gap: 16 }}>
            <RangeKpiCard label="มาสาย" unit="คน" count={summary.late.count} color="#d97706" bg="var(--warning-bg)"
              icon={<AlertTriangle size={18} />} people={summary.late.employees} emptyLabel="ไม่มีใครมาสายในช่วงนี้"
              extraLine={p => p.late_count ? `${p.late_count} ครั้ง` : null} />
            <RangeKpiCard label="ลาออก / เลิกจ้าง / ไม่ใช้งาน" unit="คน" count={summary.resigned.count} color="#dc2626" bg="#fef2f2"
              icon={<UserMinus size={18} />} people={summary.resigned.employees} emptyLabel="ไม่มีใครลาออกหรือถูกปิดใช้งานในช่วงนี้"
              extraLine={p => STATUS_TO_TH[p.status_to ?? ''] ?? null}
              noteLine={p => {
                const d = p.effective_date ? `มีผล ${new Date(p.effective_date).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' })}` : null
                const parts = [d, p.reason ? `หมายเหตุ: ${p.reason}` : null].filter(Boolean)
                return parts.length ? parts.join(' · ') : null
              }} />
            <RangeKpiCard label="เข้าใหม่" unit="คน" count={summary.newHires.count} color="#16a34a" bg="var(--success-bg)"
              icon={<UserPlus size={18} />} people={summary.newHires.employees} emptyLabel="ไม่มีคนเข้าใหม่ในช่วงนี้" />
            {/* หยุดวันนี้ = ข้อมูลของ "วันนี้" เสมอ ไม่ตามช่วงเวลาที่เลือกด้านบน (ลา + วันหยุดประจำที่อนุมัติแล้ว) */}
            <RangeKpiCard label="หยุดวันนี้" unit="คน" count={offToday.length} color="#0891b2" bg="#e0f2fe"
              icon={<Palmtree size={18} />} people={offToday} emptyLabel="วันนี้ไม่มีใครหยุด"
              extraLine={p => (p as OffTodayPerson).label} />
          </div>

          {isYearView && (
            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))', gap: 16, marginTop: 16 }}>
              <div className="premium-card" style={{ padding: '16px 20px', display: 'flex', alignItems: 'center', gap: 14 }}>
                <div style={{ width: 36, height: 36, borderRadius: 10, background: '#fef2f2', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#dc2626', flexShrink: 0 }}><TrendingDown size={18} /></div>
                <div>
                  <div style={{ fontSize: '20px', fontWeight: 800, color: '#dc2626' }}>{resignPct?.toFixed(1)}%</div>
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)', fontWeight: 600 }}>อัตราลาออก/เลิกจ้าง/ไม่ใช้งาน (จากพนักงานทั้งหมด {total} คน)</div>
                </div>
              </div>
              <div className="premium-card" style={{ padding: '16px 20px', display: 'flex', alignItems: 'center', gap: 14 }}>
                <div style={{ width: 36, height: 36, borderRadius: 10, background: 'var(--success-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#16a34a', flexShrink: 0 }}><TrendingUp size={18} /></div>
                <div>
                  <div style={{ fontSize: '20px', fontWeight: 800, color: '#16a34a' }}>{newHirePct?.toFixed(1)}%</div>
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)', fontWeight: 600 }}>อัตราเข้าใหม่ (จากพนักงานทั้งหมด {total} คน)</div>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}

// ─── Types ────────────────────────────────────────────────────────────────────
interface ApiRecord {
  id: string
  employee_id: string
  check_in_at:  string | null
  check_out_at: string | null
  is_late:      boolean
  late_minutes: number
  is_absent:    boolean
  gps_lat?: number | string | null
  gps_lng?: number | string | null
  check_in_method?: string | null
  is_outside_area?: boolean
  employee: {
    id: string; first_name: string; last_name: string
    nickname: string | null; employee_code: string; photo_url?: string | null
    branch: { id: string; name: string }
  }
  shift: { id: string; name: string; branch_id?: string | null; late_threshold_2: string | null }
}
interface ApiBranch   { id: string; name: string; lat?: number | string | null; lng?: number | string | null; gps_radius?: number | null }
interface ApiEmployee { id: string; branch_id: string; photo_url?: string | null; first_name?: string; last_name?: string; nickname?: string | null; branch: { id: string; name: string; group_id?: string | null }; position_id?: string | null; checkin_exempt?: boolean }
interface ApiLeave    { id: string; status: string }
interface ApiPosition { id: string; department?: { id: string; division?: { group_id?: string | null } | null } | null }

// OFF = ไม่มีบันทึกเช็คอินและไม่ต้องเช็คอินวันนี้ (ลา/หยุดที่อนุมัติแล้ว หรือถูกตั้งเป็น "ไม่ต้องเช็คอิน" เช่น ผู้บริหาร) — ไม่นับเป็น "ยังไม่เช็ค"
type DashStatus = 'ON_TIME' | 'LATE_1' | 'LATE_2' | 'ABSENT' | 'PENDING' | 'OFF'

const STATUS_CFG: Record<DashStatus, { label: string; color: string; bg: string; dot: string }> = {
  ON_TIME: { label: 'มาปกติ',    color: '#16a34a', bg: '#dcfce7', dot: '#22c55e' },
  LATE_1:  { label: 'มาสาย',    color: '#d97706', bg: '#fef3c7', dot: '#f59e0b' },
  LATE_2:  { label: 'สายมาก',   color: '#dc2626', bg: '#fee2e2', dot: '#ef4444' },
  ABSENT:  { label: 'ขาด',      color: '#7f1d1d', bg: '#fef2f2', dot: '#dc2626' },
  PENDING: { label: 'ยังไม่เช็ค', color: '#64748b', bg: '#E6ECF4', dot: '#94a3b8' },
  OFF:     { label: 'หยุด/ไม่ต้องเช็ค', color: '#0369a1', bg: '#e0f2fe', dot: '#38bdf8' },
}

function toMins(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

function deriveStatus(r: ApiRecord | null): DashStatus {
  if (!r || !r.check_in_at) return 'PENDING'
  if (r.is_absent) return 'ABSENT'
  if (!r.is_late) return 'ON_TIME'
  // เทียบกับ late_threshold_2 จริงของกะ แทนการ hardcode 20 นาที
  if (r.shift.late_threshold_2) {
    const ci = new Date(r.check_in_at)
    const bkk = new Date(ci.toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }))
    const ciMins = bkk.getHours() * 60 + bkk.getMinutes()
    if (ciMins >= toMins(r.shift.late_threshold_2)) return 'LATE_2'
  }
  return 'LATE_1'
}

function fmtTime(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hour12: false })
}

function todayStr() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function DashboardPage() {
  const navigate  = useNavigate()
  const isMobile  = useIsMobile()
  const today     = useMemo(todayStr, [])
  const [orgFilter, setOrgFilter] = useState<OrgFilterValue>(EMPTY_ORG_FILTER)
  // 'all' sentinel คงไว้เพื่อ RangeKpiSection (ยิง branchId param ไป server) — derive จาก orgFilter
  const branchFilter = orgFilter.branchId || 'all'

  const { data: branches = [] } = useQuery<ApiBranch[]>({
    queryKey: ['admin', 'branches'],
    queryFn: () => api.get('/api/v1/admin/branches').then(r => r.data.data),
  })

  const { data: employees = [] } = useQuery<ApiEmployee[]>({
    queryKey: ['admin', 'employees'],
    queryFn: () => api.get('/api/v1/admin/employees').then(r => r.data.data),
  })
  const { data: positions = [] } = useQuery<ApiPosition[]>({
    queryKey: ['positions'],
    queryFn: () => api.get('/api/v1/admin/positions').then(r => r.data.data),
  })
  const employeeOrgMap = useMemo(() => buildEmployeeOrgMap(employees, positions), [employees, positions])

  const { data: records = [], isLoading: recordsLoading } = useQuery<ApiRecord[]>({
    queryKey: ['admin', 'attendance', today],
    queryFn: () => api.get('/api/v1/admin/attendance', { params: { date: today } }).then(r => r.data.data),
    refetchInterval: 60_000,
  })

  const { data: pendingLeaves = [] } = useQuery<ApiLeave[]>({
    queryKey: ['admin', 'leave-requests', 'PENDING'],
    queryFn: () => api.get('/api/v1/admin/leave-requests', { params: { status: 'PENDING' } }).then(r => r.data.data),
  })

  // ── พนักงานที่หยุดวันนี้ (feedback 2026-09-15: "ขาดการ์ด พนักงานที่หยุดวันนี้") ──
  const { data: offToday } = useQuery<OffTodayResult>({
    queryKey: ['admin', 'dashboard', 'off-today', today, branchFilter],
    queryFn: () => api.get('/api/v1/admin/dashboard/off-today', {
      params: { date: today, branchId: branchFilter === 'all' ? undefined : branchFilter },
    }).then(r => r.data.data),
  })
  const offTodayFiltered = useMemo(
    () => (offToday?.employees ?? []).filter(p => matchesOrgFilter(employeeOrgMap[p.id], orgFilter)),
    [offToday, employeeOrgMap, orgFilter],
  )

  // ── HR lifecycle alerts (feature-gated — 403 = ปิดอยู่ ก็แค่ว่างไป) ──
  const ef = useAuthStore(s => s.enabledFeatures)
  const featOn = (k: string) => !ef || ef[k] !== false
  const { data: expiringDocs = [] } = useQuery<any[]>({
    queryKey: ['admin', 'documents', 'expiring'], enabled: featOn('employee_documents'),
    queryFn: () => api.get('/api/v1/admin/documents/expiring').then(r => r.data.data).catch(() => []),
  })
  const [probOpen, setProbOpen] = useState(false)
  const { data: probationDue = [] } = useQuery<any[]>({
    queryKey: ['admin', 'probation', 'due'], enabled: featOn('probation'),
    queryFn: () => api.get('/api/v1/admin/probation/due').then(r => r.data.data).catch(() => []),
  })
  const { data: pendingResignations = [] } = useQuery<any[]>({
    queryKey: ['admin', 'resignations', 'PENDING'], enabled: featOn('resignation'),
    queryFn: () => api.get('/api/v1/admin/resignations', { params: { status: 'PENDING' } }).then(r => r.data.data).catch(() => []),
  })


  // ── Merge employees + records into rows ───────────────────────────────────
  // scope ด้วยรายชื่อพนักงานที่ยังใช้งานอยู่ (employees, มาจาก /admin/employees
  // ซึ่ง default กรอง status=ACTIVE อยู่แล้ว) เป็นหลักเสมอ — เดิมวนจาก records
  // ก่อน (เช็คอินของวันนี้ทั้งหมด ไม่กรองสถานะพนักงาน) ทำให้คนที่ลาออกไปแล้วแต่
  // ยังมีข้อมูลเช็คอินของวันนี้ค้างอยู่ (พบ 3 คน) โผล่มานับรวมเป็น "ทั้งหมด" ด้วย
  // ตัวเลขเลยไม่ตรงกับหน้าอื่นๆ ที่กรองเฉพาะพนักงาน active (feedback 2026-09-30:
  // "ทำไม Dashboard มี 30" ในขณะที่หน้าโควต้าวันลาแสดง 28)
  const offTodayIds = useMemo(() => new Set((offToday?.employees ?? []).map(p => p.id)), [offToday])
  const allRows = useMemo(() => {
    const byEmpId = new Map(records.map(r => [r.employee_id, r]))

    return employees.map(e => {
      const r = byEmpId.get(e.id) ?? null
      return {
        key: e.id, empId: e.id,
        name: (e as any).first_name ? `${(e as any).first_name} ${(e as any).last_name}` : e.id,
        nickname: (e as any).nickname ?? null,
        photo_url: e.photo_url,
        branch: e.branch,
        record: r,
        // ไม่มีบันทึกเช็คอิน แต่วันนี้หยุด/ลา หรือเป็นคนที่ไม่ต้องเช็คอิน → ไม่นับเป็น "ยังไม่เช็ค" (ถ้าเช็คอินมาแล้วนับตามจริง)
        status: (!r?.check_in_at && ((e as any).checkin_exempt || offTodayIds.has(e.id))) ? ('OFF' as DashStatus) : deriveStatus(r),
      }
    })
  }, [records, employees, offTodayIds])

  const filtered = useMemo(() =>
    allRows.filter(r => matchesOrgFilter(employeeOrgMap[r.empId], orgFilter)),
  [allRows, orgFilter, employeeOrgMap])

  // มินิแมพใต้รายชื่อวันนี้ — คนที่เช็คอินแล้วตามตัวกรององค์กร (ไม่ผูกกับการ์ดสถานะที่กดกรองรายชื่อ)
  const miniMap = useMemo(() => buildMapData(
    filtered.filter(r => r.record?.check_in_at).map(r => ({
      key: r.key, name: r.name, nickname: r.nickname, code: r.record!.employee.employee_code, photoUrl: r.photo_url,
      employeeBranchName: r.branch?.name, statusLabel: STATUS_CFG[r.status].label, color: STATUS_CFG[r.status].color, record: r.record,
    })), branches, fmtTime), [filtered, branches])

  const onTime  = filtered.filter(r => r.status === 'ON_TIME').length
  const late    = filtered.filter(r => r.status === 'LATE_1' || r.status === 'LATE_2').length
  const pending = filtered.filter(r => r.status === 'PENDING').length
  const offCount = filtered.filter(r => r.status === 'OFF').length
  const total   = filtered.length

  // ── กดการ์ด KPI เพื่อกรอง "รายชื่อวันนี้" ───────────────────────────────
  type TodayFilter = 'ALL' | 'ON_TIME' | 'LATE' | 'PENDING' | 'OFF'
  const [todayFilter, setTodayFilter] = useState<TodayFilter>('ALL')
  // มือถือ: ไม่โชว์รายชื่อทั้งหมดตั้งแต่แรก (ยาวเกินไป มองว่ายาก) — ต้องแตะการ์ด
  // สถานะก่อนถึงเปิดรายชื่อ (feedback 2026-09-15: "กดการ์ดแล้วค่อยขึ้นรายชื่อ")
  const [mobileListRevealed, setMobileListRevealed] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  // กดการ์ด = ตั้งตัวกรองรายชื่อ + เปิด popup รายชื่อของหมวดนั้น (feedback 2026-10-06)
  const [statPopup, setStatPopup] = useState(false)
  const pickFilter = (f: TodayFilter) => {
    setTodayFilter(f)
    setMobileListRevealed(true)
    setStatPopup(true)
  }
  const showList = !isMobile || mobileListRevealed
  const listFiltered = useMemo(() => {
    if (todayFilter === 'ALL') return filtered
    if (todayFilter === 'LATE') return filtered.filter(r => r.status === 'LATE_1' || r.status === 'LATE_2')
    return filtered.filter(r => r.status === todayFilter)
  }, [filtered, todayFilter])
  const FILTER_LABEL: Record<Exclude<TodayFilter, 'ALL'>, string> = { ON_TIME: 'เข้างานปกติ', LATE: 'มาสาย', PENDING: 'ยังไม่เช็ค', OFF: 'หยุด/ไม่ต้องเช็ค' }

  const pendingLeaveCount = pendingLeaves.length

  const adminName = useAuthStore(s => s.name)
  const hr = new Date().getHours()
  const greetTh = hr < 12 ? 'สวัสดีตอนเช้า' : hr < 17 ? 'สวัสดีตอนบ่าย' : 'สวัสดีตอนเย็น'
  const greetEn = hr < 12 ? 'Good Morning' : hr < 17 ? 'Good Afternoon' : 'Good Evening'
  const todayTh = new Date().toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const checkedIn = filtered.filter(r => r.record?.check_in_at).length
  const mustCheckin = total - offCount   // ไม่นับคนที่หยุด/ลา/ไม่ต้องเช็คอิน

  return (
    <div className="dash-sky">
      <style>{`
        .dash-sky .premium-card { border-radius: 24px; border: 1.5px solid #E3ECF8; box-shadow: 0 6px 22px rgba(36,75,131,0.08); }
        .dash-sky .premium-card:hover { box-shadow: 0 10px 30px rgba(36,75,131,0.14); }
        .dash-sky .dash-hero-stat { background: rgba(255,255,255,0.22); border: 1px solid rgba(255,255,255,0.32); border-radius: 18px; padding: 10px 16px; min-width: 96px; }
      `}</style>

      {/* ── แบนเนอร์ทักทาย (โทนเดียวกับแอปพนักงาน) ───────────────── */}
      <div style={{ position: 'relative', overflow: 'hidden', borderRadius: 30, marginBottom: 24, padding: isMobile ? '22px 20px' : '28px 32px', minHeight: 150,
        background: 'linear-gradient(135deg, #4FA3FF 0%, #2F86F2 50%, #1F6FE0 100%)', boxShadow: '0 12px 30px rgba(31,111,224,0.25)' }}>
        <span aria-hidden="true" style={{ position: 'absolute', left: -70, bottom: -60, width: 280, height: 140, borderRadius: '50%', background: 'rgba(120,185,255,0.40)' }} />
        <span aria-hidden="true" style={{ position: 'absolute', right: 120, bottom: -80, width: 360, height: 150, borderRadius: '50%', background: 'rgba(80,150,250,0.45)' }} />
        <span aria-hidden="true" style={{ position: 'absolute', left: 30, top: -60, width: 240, height: 110, borderRadius: '50%', background: 'rgba(150,200,255,0.28)' }} />
        <span aria-hidden="true" style={{ position: 'absolute', right: 230, top: 24, color: '#FFD76A', fontSize: '1.1rem' }}>✦</span>
        <div style={{ position: 'relative', zIndex: 2, maxWidth: isMobile ? '64%' : '70%' }}>
          <div style={{ fontSize: '0.95rem', color: 'rgba(255,255,255,0.9)', fontWeight: 500 }}>YooNai HR · {todayTh}</div>
          <div style={{ fontWeight: 800, fontSize: isMobile ? '1.6rem' : '2.2rem', color: '#fff', lineHeight: 1.15, marginTop: 4, textShadow: '0 2px 10px rgba(0,40,120,0.25)' }}>{greetTh}{adminName ? ` ${adminName}` : ''}</div>
          <div style={{ fontSize: '1rem', color: 'rgba(255,255,255,0.85)', marginTop: 2 }}>{greetEn}</div>
          <div style={{ display: 'flex', gap: 10, marginTop: 16, flexWrap: 'wrap' }}>
            <div className="dash-hero-stat"><div style={{ fontSize: '0.78rem', color: 'rgba(255,255,255,0.85)' }}>เช็คอินแล้ว</div><div style={{ fontSize: '1.5rem', fontWeight: 800, color: '#fff', lineHeight: 1.1 }}>{checkedIn}<span style={{ fontSize: '0.85rem', fontWeight: 600, opacity: 0.85 }}> / {mustCheckin} คน</span></div></div>
            <div className="dash-hero-stat"><div style={{ fontSize: '0.78rem', color: 'rgba(255,255,255,0.85)' }}>มาสายวันนี้</div><div style={{ fontSize: '1.5rem', fontWeight: 800, color: '#fff', lineHeight: 1.1 }}>{late}<span style={{ fontSize: '0.85rem', fontWeight: 600, opacity: 0.85 }}> คน</span></div></div>
            <div className="dash-hero-stat"><div style={{ fontSize: '0.78rem', color: 'rgba(255,255,255,0.85)' }}>ใบลารออนุมัติ</div><div style={{ fontSize: '1.5rem', fontWeight: 800, color: '#fff', lineHeight: 1.1 }}>{pendingLeaveCount}<span style={{ fontSize: '0.85rem', fontWeight: 600, opacity: 0.85 }}> ใบ</span></div></div>
          </div>
        </div>
        <img src="/dashboard/owl-wave.webp" alt="" aria-hidden="true" draggable={false}
          style={{ position: 'absolute', right: isMobile ? -20 : 36, top: isMobile ? 14 : 10, width: isMobile ? 120 : 190, height: isMobile ? 120 : 190, objectFit: 'contain', pointerEvents: 'none', userSelect: 'none', zIndex: 1 }} />
      </div>

    <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'minmax(0, 1fr) 380px', gap: 24, alignItems: 'start' }}>

      {/* ── Left Column ───────────────────────────────────────────── */}
      {/* บนมือถือ: ให้ "รายชื่อวันนี้" (คอลัมน์ขวา) ขึ้นก่อน เมตร/KPI ลงล่าง */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 24, order: isMobile ? 2 : 1 }}>

        {/* ── รายการตั้งค่าเริ่มต้น (โผล่ตอน tenant ใหม่) ──────────────── */}
        <SetupChecklist />

        {/* ── ภาพรวมตามช่วงเวลา (Dashboard requirement) ──────────────── */}
        <RangeKpiSection branchFilter={branchFilter} offToday={offTodayFiltered} />

        {/* ── Action required ──────────────────────────────────────── */}
        {(pendingLeaveCount > 0 || pendingResignations.length > 0 || probationDue.length > 0 || expiringDocs.length > 0) && (
          <div>
            <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 5 }}>
              <Zap size={12} style={{ color: '#f59e0b' }}/> ต้องดำเนินการ
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16 }}>
              {pendingLeaveCount > 0 && (
                <button onClick={() => navigate('/leave')} className="premium-card"
                  style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '16px', cursor: 'pointer', textAlign: 'left', background: 'var(--warning-bg)', border: '1.5px solid #fcd34d' }}>
                  <div style={{ width: 38, height: 38, borderRadius: 10, background: '#fde68a', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#d97706', flexShrink: 0 }}><ClipboardList size={19}/></div>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '13.5px', color: 'var(--text-main)' }}>ใบลา รออนุมัติ</div>
                    <div style={{ fontSize: '12px', color: 'var(--warning)', fontWeight: 600, marginTop: 2 }}>{pendingLeaveCount} รายการ</div>
                  </div>
                </button>
              )}
              {pendingResignations.length > 0 && (
                <button onClick={() => navigate('/resignations')} className="premium-card"
                  style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '16px', cursor: 'pointer', textAlign: 'left', background: '#fef2f2', border: '1.5px solid #fca5a5' }}>
                  <div style={{ width: 38, height: 38, borderRadius: 10, background: '#fecaca', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#dc2626', flexShrink: 0 }}><DoorOpen size={19}/></div>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '13.5px', color: 'var(--text-main)' }}>คำขอลาออก</div>
                    <div style={{ fontSize: '12px', color: '#dc2626', fontWeight: 600, marginTop: 2 }}>{pendingResignations.length} รายการ</div>
                  </div>
                </button>
              )}
              {probationDue.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <button onClick={() => probationDue.length === 1 ? navigate(`/employee/${probationDue[0].id}?tab=hr`) : setProbOpen(o => !o)} className="premium-card"
                    style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '16px', cursor: 'pointer', textAlign: 'left', background: '#fffbeb', border: '1.5px solid #fcd34d' }}>
                    <div style={{ width: 38, height: 38, borderRadius: 10, background: '#fde68a', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#d97706', flexShrink: 0 }}><Target size={19}/></div>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '13.5px', color: 'var(--text-main)' }}>ครบทดลองงาน — ต้องประเมิน</div>
                      <div style={{ fontSize: '12px', color: '#d97706', fontWeight: 600, marginTop: 2 }}>{probationDue.length} คน{probationDue.length > 1 ? (probOpen ? ' · ซ่อนรายชื่อ' : ' · กดเพื่อดูรายชื่อ') : ''}</div>
                    </div>
                  </button>
                  {probOpen && probationDue.length > 1 && (
                    <div style={{ background: '#fff', border: '1px solid #fcd34d', borderRadius: 10, overflow: 'hidden' }}>
                      {probationDue.map((p: any) => (
                        <button key={p.id} onClick={() => navigate(`/employee/${p.id}?tab=hr`)}
                          style={{ display: 'flex', width: '100%', justifyContent: 'space-between', gap: 10, padding: '9px 14px', background: 'none', border: 'none', borderBottom: '1px solid #fef3c7', cursor: 'pointer', textAlign: 'left', fontSize: '12.5px', color: 'var(--text-main)' }}>
                          <span style={{ fontWeight: 600 }}>{p.nickname || p.first_name} {p.last_name}</span>
                          <span style={{ color: (p.days_left ?? 0) < 0 ? '#dc2626' : '#d97706', fontWeight: 600, whiteSpace: 'nowrap' }}>
                            {p.remaining_text ? ((p.days_left ?? 0) <= 0 ? p.remaining_text : `อีก ${p.remaining_text}`) : ''}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {expiringDocs.length > 0 && (
                <button onClick={() => navigate(`/employee/${expiringDocs[0].employee.id}`)} className="premium-card"
                  style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '16px', cursor: 'pointer', textAlign: 'left', background: '#F4F6F9', border: '1.5px solid #FFCC99' }}>
                  <div style={{ width: 38, height: 38, borderRadius: 10, background: '#B2C0D4', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#131C45', flexShrink: 0 }}><FileWarning size={19}/></div>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '13.5px', color: 'var(--text-main)' }}>เอกสารใกล้/หมดอายุ</div>
                    <div style={{ fontSize: '12px', color: '#131C45', fontWeight: 600, marginTop: 2 }}>{expiringDocs.length} ฉบับ</div>
                  </div>
                </button>
              )}
            </div>
          </div>
        )}

        {/* ── KPI cards ────────────────────────────────────────────── */}
        <div>
          <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
            เรียลไทม์วันนี้ · สถานะพนักงาน
            <InfoTooltip width={290} content={
              <ul style={{ margin: 0, paddingLeft: 16 }}>
                <li><b>สายมาก</b> = เช็คอินช้ากว่าเกณฑ์สายขั้นที่ 2 ของกะ (ต่างจาก "มาสาย" ที่ยังอยู่ในเกณฑ์สายขั้นแรก)</li>
                <li>จุดสีด้านขวาของแต่ละคนในรายชื่อวันนี้ (คอลัมน์ขวา) บอกสถานะเดียวกับสีการ์ดพวกนี้</li>
              </ul>
            } />
          </div>
          <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: 12 }}>แตะการ์ดเพื่อดูรายชื่อในหมวดนั้น</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 16 }}>
            {([
              // "ทั้งหมด" เปลี่ยนจากฟ้า(info) เป็นส้ม(แบรนด์) — ไม่ใช่สถานะเชิงความหมาย
              // (success/warning) เหมือนอีก 3 การ์ด เลยเหมาะเป็นจุดที่ใช้สีแบรนด์แทน
              // (feedback 2026-09-15 "คุมธีมส้มไปเลย") ส่วนอีก 3 การ์ดคงสีความหมายเดิม
              { label: 'ทั้งหมด',    value: total,   filter: 'ALL' as TodayFilter,     icon: <Users size={18}/>,         color: 'var(--accent-primary)', ring: '#244B83' },
              { label: 'เข้างานปกติ', value: onTime,  filter: 'ON_TIME' as TodayFilter, icon: <CheckCircle2 size={18}/>,  color: 'var(--success)', ring: '#10b981' },
              { label: 'มาสาย',      value: late,    filter: 'LATE' as TodayFilter,    icon: <AlertTriangle size={18}/>, color: 'var(--warning)', ring: '#f59e0b' },
              { label: 'ยังไม่เช็ค', value: pending, filter: 'PENDING' as TodayFilter, icon: <Clock size={18}/>,         color: '#64748b', ring: '#94a3b8' },
            ]).map(card => {
              const active = todayFilter === card.filter
              return (
                <button key={card.label} onClick={() => pickFilter(card.filter)} className="premium-card"
                  aria-pressed={active}
                  style={{ padding: '20px', border: active ? `2px solid ${card.ring}` : '2px solid transparent', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', background: 'var(--bg-card)', boxShadow: active ? `0 0 0 3px ${card.ring}22` : undefined, transition: 'border-color 0.15s, box-shadow 0.15s' }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 10 }}>
                    <div style={{ width: 36, height: 36, borderRadius: 10, background: `color-mix(in srgb, ${card.color} 16%, white)`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: card.color, boxShadow: 'none' }}>
                      {card.icon}
                    </div>
                    <span style={{ fontSize: '36px', fontWeight: 800, color: card.color, lineHeight: 1 }}>{card.value}</span>
                  </div>
                  <div style={{ fontSize: '13px', color: 'var(--text-muted)', fontWeight: 600 }}>{card.label}</div>
                </button>
              )
            })}
          </div>
        </div>

        {statPopup && (
          <StatDetailModal title={`${todayFilter === 'ALL' ? 'พนักงานทั้งหมด' : FILTER_LABEL[todayFilter]} · วันนี้`} count={listFiltered.length}
            color={todayFilter === 'ON_TIME' ? '#10b981' : todayFilter === 'LATE' ? '#f59e0b' : todayFilter === 'PENDING' ? '#64748b' : '#244B83'}
            empty="ไม่มีคนในหมวดนี้" onClose={() => setStatPopup(false)}
            rows={listFiltered.map(r => ({ key: r.key, group: r.branch?.name ?? 'ไม่ระบุสาขา', avatar: { name: r.name, photoUrl: r.photo_url }, primary: `${r.name}${r.nickname ? ` (${r.nickname})` : ''}`,
              right: `${fmtTime(r.record?.check_in_at ?? null)} · ${STATUS_CFG[r.status].label}` }))} />
        )}

        {/* ── ไปหน้ากิจกรรม (สลับกลับมาได้จากปุ่ม "ภาพรวม" ในแต่ละหน้า) ──────────── */}
        <PageLinks links={[
          { to: '/ot', label: 'OT', icon: <FileClock size={14} />, permKey: 'ot', feature: 'ot_management' },
          { to: '/announcement', label: 'ประกาศ & ข้อความ', icon: <Megaphone size={14} />, permKey: 'announcement', feature: 'announcement' },
          { to: '/offsite', label: 'เช็คอินนอกสถานที่', icon: <MapPin size={14} />, permKey: 'offsite', feature: 'gps_checkin' },
          { to: '/resignations', label: 'คำขอลาออก', icon: <DoorOpen size={14} />, permKey: 'resignation', feature: 'resignation' },
          { to: '/document-requests', label: 'ขอเอกสาร HR', icon: <FileText size={14} />, permKey: 'document_request', feature: 'document_request' },
        ]} />

        {/* ── Quick links ──────────────────────────────────────────── */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 16 }}>
          {[
            { label: 'จัดการพนักงาน', icon: <Users size={20}/>,    path: '/employee' },
            { label: 'รายงานเช็คชื่อ', icon: <BarChart2 size={20}/>, path: '/attendance' },
            { label: 'จัดการกะ',       icon: <Clock size={20}/>,    path: '/shift' },
          ].map(q => (
            <button key={q.path} onClick={() => navigate(q.path)} className="premium-card"
              style={{ padding: '16px', border: '1px solid #B2C0D4', cursor: 'pointer', background: '#fff', textAlign: 'center', fontFamily: 'inherit' }}>
              <div style={{ width: 40, height: 40, borderRadius: 10, background: 'linear-gradient(135deg, #6581A8, #244B83)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 10px', color: '#fff', boxShadow: '0 4px 10px rgba(36,75,131,0.3)' }}>{q.icon}</div>
              <div style={{ fontSize: '13px', fontWeight: 700, color: '#1e293b' }}>{q.label}</div>
            </button>
          ))}
        </div>
      </div>

      {/* ── Right Column (รายชื่อวันนี้) ──────────────────────────── */}
      <div ref={listRef} style={{ display: 'flex', flexDirection: 'column', gap: 16, order: isMobile ? 1 : 2, height: isMobile ? 'auto' : 'calc(100vh - 110px)', scrollMarginTop: 12 }}>

        {/* Org filter */}
        <div>
          <OrgFilterBar value={orgFilter} onChange={setOrgFilter} />
        </div>

        {/* List card */}
        <div className="premium-card" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div style={{ padding: '16px 20px', borderBottom: '1px solid rgba(0,0,0,0.04)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#f8fafc', flexShrink: 0, gap: 10 }}>
            <span style={{ fontWeight: 700, fontSize: '15px', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              รายชื่อวันนี้
              {todayFilter !== 'ALL' && (
                <button onClick={() => setTodayFilter('ALL')}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '11px', fontWeight: 700, color: '#475569', background: '#e2e8f0', border: 'none', borderRadius: 99, padding: '3px 8px 3px 10px', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>
                  {FILTER_LABEL[todayFilter]} <XCircle size={13}/>
                </button>
              )}
            </span>
            <span style={{ fontSize: '12px', color: 'var(--text-muted)', fontWeight: 600, background: '#e2e8f0', padding: '2px 10px', borderRadius: 99, flexShrink: 0 }}>{listFiltered.length} คน</span>
          </div>

          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            {!showList ? (
              <div style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                <div style={{ marginBottom: 12, opacity: 0.4, display: 'flex', justifyContent: 'center' }}><Users size={40}/></div>
                <div style={{ fontWeight: 600, fontSize: '13px' }}>แตะการ์ดสถานะด้านล่างเพื่อดูรายชื่อ</div>
              </div>
            ) : recordsLoading && listFiltered.length === 0 ? (
              <SkeletonRows rows={8} />
            ) : listFiltered.length === 0 ? (
              <div style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                <div style={{ marginBottom: 12, opacity: 0.4, display: 'flex', justifyContent: 'center' }}><CalendarDays size={40}/></div>
                <div style={{ fontWeight: 600, fontSize: '13px' }}>{todayFilter === 'ALL' ? 'ไม่มีข้อมูล' : `ไม่มีคนในหมวด "${FILTER_LABEL[todayFilter]}"`}</div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {listFiltered.map((row, i) => {
                  const s = STATUS_CFG[row.status]
                  return (
                    <div key={row.key} onClick={() => navigate(`/employee/${row.empId}`)}
                      style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 20px', borderBottom: i < listFiltered.length - 1 ? '1px solid rgba(0,0,0,0.03)' : 'none', background: 'var(--bg-card)', transition: 'background 0.2s', cursor: 'pointer' }}
                      onMouseEnter={e => { (e.currentTarget as HTMLDivElement).style.background = '#f8fafc' }}
                      onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.background = 'var(--bg-card)' }}
                    >
                      <div style={{ width: 36, height: 36, borderRadius: '50%', flexShrink: 0, overflow: 'hidden', background: row.photo_url ? '#e2e8f0' : `linear-gradient(135deg, hsl(${(i * 47) % 360},60%,60%), hsl(${(i * 47 + 30) % 360},70%,45%))`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '13px', fontWeight: 800, color: '#fff' }}>
                        {row.photo_url
                          ? <img src={avatarUrl(row.photo_url, 72) ?? row.photo_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                          : row.name.charAt(0)}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: '13px', color: 'var(--text-main)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {row.name}{row.nickname ? ` (${row.nickname})` : ''}
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {fmtTime(row.record?.check_in_at ?? null)} · {s.label}
                        </div>
                        {row.branch?.name && (
                          <div style={{ fontSize: '10.5px', color: 'var(--text-faint)', marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'flex', alignItems: 'center', gap: 3 }}>
                            <Building2 size={10} style={{ flexShrink: 0 }} /> {row.branch.name}
                          </div>
                        )}
                      </div>
                      <div style={{ flexShrink: 0, width: 8, height: 8, borderRadius: '50%', background: s.dot }} />
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>

        {/* มินิแมพ — เช็คอินวันนี้เช็คจากที่ไหนบ้าง (เฉพาะจอคอม) */}
        {!isMobile && (
          <div className="premium-card" style={{ flexShrink: 0, overflow: 'hidden' }}>
            <div style={{ padding: '10px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#f8fafc', borderBottom: '1px solid rgba(0,0,0,0.04)' }}>
              <span style={{ fontWeight: 700, fontSize: '13px', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <MapPin size={14} /> แผนที่เช็คอินวันนี้
                <span style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 600 }}>{miniMap.people.filter(p => p.source !== 'none').length}/{miniMap.people.length} คน</span>
              </span>
              <a href="/shift?view=map" onClick={e => { e.preventDefault(); navigate('/shift?view=map') }} style={{ fontSize: '11px', fontWeight: 700, color: '#244B83', textDecoration: 'none' }}>ดูแผนที่เต็ม →</a>
            </div>
            <AttendanceMap compact people={miniMap.people} branches={miniMap.branches} />
          </div>
        )}
      </div>
    </div>
    </div>
  )
}
