import { useFeatureEnabled } from '../../hooks/useFeatureEnabled'
import { showResult } from '../../components/ui/ResultDialog'
import React, { useState, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Pencil, Trash2, X, Users, Search, Check, User, Upload, Plus, Clock, Building2, ChevronLeft, ChevronRight, CheckCircle2, Smartphone, Phone, MapPin, Network, CalendarDays, Landmark, IdCard, Table2, LayoutGrid, Download, Printer } from 'lucide-react'
import { downloadCsv } from '../../lib/exportCsv'
import { printTable } from '../../lib/printTable'
import { useNavigate } from 'react-router-dom'
import { useToast } from '../../components/ui/Toast'
import ConfirmDialog from '../../components/ui/ConfirmDialog'
import EmptyState from '../../components/ui/EmptyState'
import Button from '../../components/ui/Button'
import InfoTooltip from '../../components/ui/InfoTooltip'
import { useIsMobile } from '../../hooks/useIsMobile'
import { useSwipePage } from '../../hooks/useSwipePage'
import { useIsReadOnly } from '../../stores/authStore'
import { api } from '../../lib/axios'
import { deptName, fmtThaiDate, tenureText } from '../../lib/format'
import { avatarUrl } from '../../lib/upload'
import OrgStructurePage from '../org-structure'
import PolicyOverview from './PolicyOverview'
import { OrgFilterBar, EMPTY_ORG_FILTER, buildEmployeeOrgMap, matchesOrgFilter } from '../../components/shared/OrgFilterBar'
import type { OrgFilterValue } from '../../components/shared/OrgFilterBar'
import { PlanMeter } from '../../components/shared/PlanUsage'
import TabBar from '../../components/ui/TabBar'

interface ApiBranch {
  id: string
  name: string
}

type EmployeeStatusValue = 'ACTIVE' | 'INACTIVE' | 'RESIGNED' | 'TERMINATED'

// "15 ต.ค. 69" วันที่มีผลของสถานะที่ไม่ใช่ใช้งาน (ลาออก/เลิกจ้าง/ไม่ใช้งาน) — ว่างถ้าไม่มี
function leftOnText(e: { status: string; status_effective_date?: string | null }): string {
  if (e.status === 'ACTIVE' || !e.status_effective_date) return ''
  return new Date(e.status_effective_date.slice(0, 10) + 'T00:00:00').toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' })
}
interface ApiEmployee {
  id: string
  employee_code: string
  first_name: string
  last_name: string
  nickname: string | null
  department: string | null
  phone: string | null
  hired_at: string | null
  line_user_id: string | null
  is_active: boolean
  status: EmployeeStatusValue
  status_reason: string | null
  status_effective_date?: string | null   // วันที่สถานะปัจจุบันมีผล (วันทำงานสุดท้ายตอนลาออก)
  created_at: string
  branch_id: string
  branch: { id: string; name: string; group_id?: string | null }
  extra_branches?: { branch: { id: string; name: string } }[]
  weekly_off_mode: 'WEEKLY' | 'MONTHLY_BATCH'
  position_id: string | null
  position?: { id: string; name: string } | null
  employee_status_type_id: string | null
  employee_status_type?: { id: string; name: string; monthly_off_quota: number } | null
  booking_enabled_override?: boolean | null
  leave_enabled_override?: boolean | null
  late_fine_enabled_override?: boolean | null
  absent_fine_enabled_override?: boolean | null
  offsite_checkin_enabled?: boolean
  gps_checkin_enabled?: boolean
  checkin_exempt?: boolean
  probation_end_date?: string | null
  probation_result?: string | null
  probation_note?: string | null
  pending_fine?: string | number | null
  admin_user?: { role: string; is_active: boolean } | null
  photo_url?: string | null
  // ── ข้อมูลส่วนตัวเพิ่มเติม (feedback 2026-09-23) ──
  prefix?: string | null
  email?: string | null
  id_card?: string | null
  birthdate?: string | null
  blood_type?: string | null
  phone_alt?: string | null
  emergency_contacts?: { name: string; relation: string; phone: string }[] | null
  address_id?: AddressValue | null
  address_current?: AddressValue | null
  educations?: { level: string; institution: string; field: string; year: string }[] | null
  skills?: { name: string; level: string }[] | null
  emp_type?: string | null
  salary?: string | number | null
  notes?: string | null
}
export interface AddressValue { house?: string; road?: string; soi?: string; moo?: string; sub?: string; district?: string; province?: string; zip?: string }

function MiniAvatar({ url, name }: { url?: string | null; name: string }) {
  return (
    <span style={{ width: 28, height: 28, borderRadius: '50%', flexShrink: 0, overflow: 'hidden', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: url ? '#e2e8f0' : 'linear-gradient(135deg,#244B83,#244B83)', color: '#fff', fontSize: 12, fontWeight: 800 }}>
      {url ? <img src={avatarUrl(url, 56) ?? url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : (name.charAt(0) || '?')}
    </span>
  )
}

// ตำแหน่งผูก parent ชัดเจนเสมอ: Position → Department (แผนก) → Division (ฝ่าย)
interface ApiPosition {
  id: string
  name: string
  department?: { id: string; name: string; division?: { id: string; name: string; group_id: string } | null } | null
}
interface ApiGroup { id: string; name: string }
interface ApiStatusType { id: string; name: string; monthly_off_quota: number }

interface StatusLogEntry {
  id: string
  effective_date?: string | null
  from_status: EmployeeStatusValue | null
  to_status: EmployeeStatusValue
  reason: string
  changed_by: string | null
  created_at: string
}

const STATUS_CFG: Record<EmployeeStatusValue, { label: string; color: string; bg: string; border: string }> = {
  ACTIVE:     { label: 'ใช้งาน',     color: '#16a34a', bg: '#dcfce7', border: '#bbf7d0' },
  INACTIVE:   { label: 'ไม่ใช้งาน',  color: 'var(--text-muted)', bg: '#f3f4f6', border: '#e5e7eb' },
  RESIGNED:   { label: 'ลาออก',     color: '#244B83', bg: '#F4F6F9', border: '#B2C0D4' },
  TERMINATED: { label: 'เลิกจ้าง',  color: '#dc2626', bg: '#fef2f2', border: '#fecaca' },
}

const WEEKLY_OFF_MODE_LABEL: Record<'WEEKLY' | 'MONTHLY_BATCH', string> = {
  WEEKLY:        'รายสัปดาห์ (จองทีละสัปดาห์)',
  MONTHLY_BATCH: 'รายเดือน (ต้องจองครบทุกสัปดาห์)',
}


const DEPARTMENTS = [
  '01 ผู้บริหาร',
  '02 Office',
  '03 พนักงานขาย',
  '04 พนักงานขนส่ง',
]

// override สิทธิ์รายคน: '' = ใช้ค่าจากผังองค์กร, 'on'/'off' = บังคับ
type OverrideVal = '' | 'on' | 'off'
const toOverrideVal = (v?: boolean | null): OverrideVal => v === true ? 'on' : v === false ? 'off' : ''
const fromOverrideVal = (v: OverrideVal): boolean | null => v === 'on' ? true : v === 'off' ? false : null

const EMPTY_ADDR = { house: '', road: '', soi: '', moo: '', sub: '', district: '', province: '', zip: '' }
const EMPTY_FORM = {
  branch_id: '', full_name: '', nickname: '', department: '',
  phone: '', hired_at: '', weekly_off_mode: 'WEEKLY' as 'WEEKLY' | 'MONTHLY_BATCH',
  position_id: '', employee_status_type_id: '',
  booking_override: '' as OverrideVal, leave_override: '' as OverrideVal, late_fine_override: '' as OverrideVal, absent_fine_override: '' as OverrideVal,
  checkin_exempt: false,           // ไม่ต้องเช็คอิน (เช่น ผู้บริหาร)
  offsite_checkin_enabled: false, // สิทธิ์เช็คอินนอกสถานที่รายคน — default ปิด ต้องเปิดเอง
  gps_checkin_enabled: false,     // สิทธิ์เช็คอิน/เช็คเอาต์ด้วยพิกัดแทนสแกน QR — default ปิด
  extra_branch_ids: [] as string[], // สาขาเสริม นอกเหนือจากสาขาหลัก — เช็คอิน/ขึ้นในรายงานของสาขานี้ได้ด้วย
  // ── ข้อมูลส่วนตัวเพิ่มเติม (feedback 2026-09-23) — เดิมแก้ไขแล้วข้อมูลพวกนี้
  // หายไปหมดเพราะฟอร์มแก้ไขไม่เคยมีช่องพวกนี้เลยตั้งแต่แรก (ต่างจากตอนเพิ่ม) ──
  prefix: '', email: '', id_card: '', birthdate: '', blood_type: '', phone_alt: '',
  emergency_contacts: [] as { name: string; relation: string; phone: string }[],
  addr_id: { ...EMPTY_ADDR },
  addr_cur_same: false,
  addr_cur: { ...EMPTY_ADDR },
  educations: [] as { level: string; institution: string; field: string; year: string }[],
  skills: [] as { name: string; level: string }[],
  emp_type: '', salary: '', notes: '',
}

const input: React.CSSProperties = {
  width: '100%', padding: '10px 12px', fontSize: '14px',
  borderRadius: 8, border: '1px solid #e5e7eb',
  boxSizing: 'border-box', color: '#1f2937', fontFamily: 'inherit',
  background: '#fff',
}
const disabledInput: React.CSSProperties = {
  ...input, background: '#f9fafb', color: 'var(--text-muted)',
}
const label: React.CSSProperties = {
  display: 'block', fontSize: '13px', fontWeight: 600, color: '#374151', marginBottom: 6,
}
const required: React.CSSProperties = { color: '#ef4444', marginLeft: 2 }

export default function EmployeePage() {
  const { showToast } = useToast()
  const isMobile = useIsMobile()
  const isReadOnly = useIsReadOnly()
  const navigate = useNavigate()
  // เปิดตรงไปแท็บ "ผังองค์กร" ได้ผ่าน ?tab=org (ใช้กับ redirect จาก /org-structure เดิม)
  // feedback 2026-09-15: "เอากลุ่มและสถานะพนักงานมาไว้ Layer เดียวกับ พนักงาน/
  // สิทธิ์วันหยุด/การลา" — เดิมแท็บ "ผังองค์กร" ซ่อนแท็บย่อย 3 อัน (กลุ่ม/ผังองค์กร/
  // สถานะพนักงาน) ไว้ข้างใน ยกขึ้นมาเป็น top-level tab ทั้งหมดแล้ว
  const groupsOn = useFeatureEnabled('groups')   // แพ็กเกจแบบไม่แบ่งกลุ่ม (เช่น StartUp) = ซ่อนกลุ่ม + ผังองค์กร
  const [activeTab, setActiveTab] = useState<'employee' | 'groups' | 'org' | 'status' | 'policy'>(() => {
    const t = new URLSearchParams(window.location.search).get('tab')
    if (!groupsOn && (t === 'org' || t === 'groups')) return 'employee'
    return (t === 'org' || t === 'groups' || t === 'status' || t === 'policy') ? t : 'employee'
  })
  const swipeHandlers = useSwipePage(
    () => setPage(p => Math.min(totalPages, p + 1)),
    () => setPage(p => Math.max(1, p - 1)),
  )
  const qc = useQueryClient()

  const { data: employees = [], isLoading: loading } = useQuery<ApiEmployee[]>({
    // queryKey แยกจากหน้าอื่น ('employees','all') — หน้านี้ (+ org-structure/PolicyOverview
    // ที่เป็นแท็บย่อยในเส้นทาง /employee เดียวกัน) ตั้งใจให้เห็นคนไม่ Active ด้วย ต่างจาก
    // ทุกหน้าอื่นที่ต้อง active-only (feedback 2026-09-14: กันชนกับคีย์เดิม 'employees' เปล่าๆ
    // ที่หน้า shift/branch ก็เคยใช้ ทำให้บางทีได้ข้อมูลรวมคนไม่ Active มาปนโดยไม่ตั้งใจ)
    queryKey: ['employees', 'all'],
    queryFn: () => api.get('/api/v1/admin/employees', { params: { includeInactive: true } }).then(r => r.data.data),
  })
  const { data: branches = [] } = useQuery<ApiBranch[]>({
    queryKey: ['branches'],
    queryFn: () => api.get('/api/v1/admin/branches').then(r => r.data.data),
  })
  const { data: positions = [] } = useQuery<ApiPosition[]>({
    queryKey: ['positions'],
    queryFn: () => api.get('/api/v1/admin/positions').then(r => r.data.data),
  })
  const { data: groups = [] } = useQuery<ApiGroup[]>({
    queryKey: ['groups'],
    queryFn: () => api.get('/api/v1/admin/groups').then(r => r.data.data),
  })
  const { data: statusTypes = [] } = useQuery<ApiStatusType[]>({
    queryKey: ['employee-status-types'],
    queryFn: () => api.get('/api/v1/admin/employee-status-types').then(r => r.data.data),
  })
  // resolve ชื่อฝ่าย/แผนกของตำแหน่ง — ตอนนี้ parent ชัดเจนเสมอ ไม่ต้องไล่หลายทางแบบเดิม
  const positionDivisionName = (p: ApiPosition): string | null => p.department?.division?.name ?? null
  const positionDeptName     = (p: ApiPosition): string | null => p.department?.name ?? null
  const positionLabel = (p: ApiPosition) => {
    const parts = [positionDivisionName(p), positionDeptName(p), p.name].filter(Boolean)
    return parts.join(' ▸ ')
  }
  // แปลงค่า department string เดิม ("01 ผู้บริหาร") เป็นชื่อล้วน แล้วหา entry ของ DEPARTMENTS
  // ที่ชื่อตรงกับฝ่าย (Division) ที่ตำแหน่งนี้ผูกอยู่ — ใช้ auto-fill ช่อง "แผนก" เดิมตอนเลือกตำแหน่งก่อน
  const matchLegacyDept = (name: string | null): string | undefined => name ? DEPARTMENTS.find(d => deptName(d) === name) : undefined
  // เดิมกรองตำแหน่งตามช่อง "แผนก" แบบเก่า (01 ผู้บริหาร / 02 Office / 03 พนักงานขาย / 04 พนักงานขนส่ง) โดยเทียบกับชื่อฝ่ายในผังองค์กร —
  // พอผังองค์กรใช้ชื่อฝ่ายจริง (เช่น "ฝ่ายขายและปฏิบัติการ") ไม่มีตำแหน่งไหนตรงกับแผนกแบบเก่าเลย ช่องตำแหน่งเลยว่างเปล่าทั้งที่มีตำแหน่งในระบบ
  // (feedback 2026-10-05 "ฉันเพิ่มแล้วแต่ทำไมมันบอกไม่ระบุ") → ไม่กรองแล้ว โชว์ทุกตำแหน่ง (ป้ายบอก ฝ่าย ▸ แผนก ▸ ตำแหน่ง อยู่แล้ว) ช่อง "แผนก" เดิมเป็นข้อมูลแยก ไม่เกี่ยวกับตำแหน่ง
  const filterPositionsByDept = (list: ApiPosition[], _legacyDept: string) => list

  const [search, setSearch]           = useState('')
  const [listView, setListView]       = useState<'card' | 'table'>('table')
  const [orgFilter, setOrgFilter]     = useState<OrgFilterValue>(EMPTY_ORG_FILTER)
  const employeeOrgMap = useMemo(() => buildEmployeeOrgMap(employees, positions), [employees, positions])
  const [lineFilter, setLineFilter]   = useState<'' | 'linked' | 'unlinked'>('')
  // Default = เฉพาะพนักงานที่ใช้งานอยู่ (feedback 2026-09-15: "เอาคนที่มีสถานะใช้งานแทนทุกสถานะ")
  const [statusFilter, setStatusFilter] = useState<'' | EmployeeStatusValue>('ACTIVE')

  const [page, setPage]               = useState(1)
  const pageSize                      = isMobile ? 5 : 10
  const [filterSheetOpen, setFilterSheetOpen] = useState(false)

  const [modal, setModal]             = useState<'add' | 'edit' | null>(null)
  const [editTarget, setEditTarget]   = useState<ApiEmployee | null>(null)
  const [form, setForm]               = useState(EMPTY_FORM)
  const [saving, setSaving]           = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<ApiEmployee | null>(null)
  const [showEditOptional, setShowEditOptional] = useState(false) // toggle ข้อมูลส่วนตัวเพิ่มเติมในมอดัลแก้ไข (feedback 2026-09-23)

  // ── Add stepper state ────────────────────────────────────────────────────────
  const [addStep, setAddStep] = useState(1)
  const [addErrors, setAddErrors] = useState<{ first_name?: string; last_name?: string; nickname?: string; department?: string }>({})
  const [showOptionalFields, setShowOptionalFields] = useState(false)
  const [addForm, setAddForm] = useState({
    prefix: '', first_name: '', last_name: '', nickname: '',
    id_card: '', birthdate: '', blood_type: '', email: '', phone: '', phone_alt: '',
    emergency_contacts: [] as { name: string; relation: string; phone: string }[],
    addr_id: { house: '', road: '', soi: '', moo: '', sub: '', district: '', province: '', zip: '' },
    addr_cur_same: false,
    addr_cur: { house: '', road: '', soi: '', moo: '', sub: '', district: '', province: '', zip: '' },
    educations: [] as { level: string; institution: string; field: string; year: string }[],
    skills: [] as { name: string; level: string }[],
    emp_type: 'ประจำ', status: 'ทำงาน', hired_at: new Date().toISOString().slice(0, 10),
    salary: '', department: '', account_status: 'ปกติ', notes: '',
    branch_accesses: [] as { branch_id: string; branch_name: string }[],
    position_id: '', employee_status_type_id: '', group_id: '',
  })
  const af = addForm
  const setAf = (patch: Partial<typeof addForm>) => setAddForm(f => ({ ...f, ...patch }))

  const filtered = useMemo(() => employees.filter(e => {
    if (!matchesOrgFilter(employeeOrgMap[e.id], orgFilter)) return false
    if (statusFilter && e.status !== statusFilter) return false
    if (lineFilter === 'linked'   && !e.line_user_id) return false
    if (lineFilter === 'unlinked' &&  e.line_user_id) return false
    if (search) {
      const hay = `${e.first_name} ${e.last_name} ${e.nickname ?? ''} ${e.employee_code} ${e.phone ?? ''} ${e.department ?? ''}`.toLowerCase()
      if (!hay.includes(search.toLowerCase())) return false
    }
    return true
  }), [employees, employeeOrgMap, orgFilter, statusFilter, lineFilter, search])

  // Reset page when filters change
  React.useEffect(() => { setPage(1) }, [orgFilter, statusFilter, lineFilter, search])

  const totalPages = Math.ceil(filtered.length / pageSize)
  const paginated = useMemo(() => filtered.slice((page - 1) * pageSize, page * pageSize), [filtered, page])

  // Export CSV รายชื่อพนักงาน (ตามตัวกรองที่ตั้งไว้) — เจาะจงไม่เอาข้อมูลอ่อนไหว
  // (เลขบัตรประชาชน, เงินเดือน) ออกไปในไฟล์ ถึงจะมีสิทธิ์ดูในระบบก็ตาม กันหลุด
  // ไปอยู่ในไฟล์ที่ส่งต่อกันง่ายๆ โดยไม่ตั้งใจ (feedback 2026-10-01 "มีอะไรที่ยัง
  // จำเป็นต้อง Export อีกไหม" → รายชื่อพนักงานยังไม่มี export เลย)
  function exportCsv() {
    const header = ['รหัสพนักงาน', 'คำนำหน้า', 'ชื่อ', 'นามสกุล', 'ชื่อเล่น', 'สาขา', 'แผนก', 'ตำแหน่ง', 'สถานะพนักงาน', 'ประเภท', 'เบอร์โทร', 'อีเมล', 'วันที่เข้าทำงาน', 'สถานะบัญชี', 'ผูก Line']
    const body = filtered.map(e => [
      e.employee_code, e.prefix ?? '', e.first_name, e.last_name, e.nickname ?? '',
      e.branch.name, deptName(e.department) ?? e.department ?? '', e.position?.name ?? '',
      e.employee_status_type?.name ?? '', e.emp_type ?? '',
      e.phone ?? '', e.email ?? '', e.hired_at ? e.hired_at.slice(0, 10) : '',
      STATUS_CFG[e.status]?.label ?? e.status, e.line_user_id ? 'ผูกแล้ว' : 'ยังไม่ผูก',
    ])
    downloadCsv([header, ...body], `รายชื่อพนักงาน_${new Date().toISOString().slice(0, 10)}.csv`)
  }

  // พิมพ์ / PDF รายชื่อพนักงานตามตัวกรอง (ทุกหน้า) — คอลัมน์หลักเท่านั้น ไม่รวมอีเมล/ข้อมูลอ่อนไหว
  function printList() {
    const ok = printTable({
      title: 'รายชื่อพนักงาน',
      subtitle: activeFilterLabels.length ? activeFilterLabels.join(' · ') : 'ทุกคน',
      headers: ['รหัส', 'ชื่อ-สกุล', 'ชื่อเล่น', 'สาขา', 'แผนก', 'ตำแหน่ง', 'สถานะ', 'เบอร์โทร', 'วันที่เข้าทำงาน'],
      rows: filtered.map(e => [
        e.employee_code, `${e.prefix ?? ''}${e.first_name} ${e.last_name}`, e.nickname ?? '', e.branch.name,
        deptName(e.department) ?? e.department ?? '', e.position?.name ?? '', STATUS_CFG[e.status]?.label ?? e.status,
        e.phone ?? '', e.hired_at ? e.hired_at.slice(0, 10) : '',
      ]),
    })
    if (!ok) showToast('error', 'เบราว์เซอร์บล็อกหน้าต่างป๊อปอัป — อนุญาตป๊อปอัปแล้วลองใหม่')
  }

  // Export "ข้อมูลทั้งหมด" — ทุกคน (รวมลาออก/ไม่ใช้งาน ไม่สนตัวกรอง) ทุกฟิลด์ของแฟ้มพนักงาน
  // รวมข้อมูลอ่อนไหว (เลขบัตร, เงินเดือน, ที่อยู่) → มีหน้าต่างเตือนก่อน และไม่แสดงให้บทบาทอ่านอย่างเดียว
  // (ปุ่ม Export CSV ธรรมดายังตัดข้อมูลอ่อนไหวออกเหมือนเดิม)
  const [fullExportOpen, setFullExportOpen] = useState(false)
  // ขอบเขต: 'filtered' = ตามตัวกรองบนหน้า (สาขา/แผนก/สถานะ/Line/ค้นหา) · 'all' = ทุกคนไม่สนตัวกรอง
  const [fullExportScope, setFullExportScope] = useState<'filtered' | 'all'>('filtered')
  // สรุปตัวกรองที่ใช้อยู่ ไว้โชว์ในหน้าต่างยืนยัน (กันส่งออกผิดชุดโดยไม่รู้ตัว)
  const activeFilterLabels = [
    orgFilter.groupId && `กลุ่ม: ${groups.find(g => g.id === orgFilter.groupId)?.name ?? ''}`,
    orgFilter.branchId && `สาขา: ${branches.find(b => b.id === orgFilter.branchId)?.name ?? ''}`,
    orgFilter.departmentId && `แผนก: ${positions.find(p => p.department?.id === orgFilter.departmentId)?.department?.name ?? ''}`,
    orgFilter.positionId && `ตำแหน่ง: ${positions.find(p => p.id === orgFilter.positionId)?.name ?? ''}`,
    statusFilter && `สถานะ: ${STATUS_CFG[statusFilter as EmployeeStatusValue]?.label ?? statusFilter}`,
    lineFilter === 'linked' && 'Line: ผูกแล้ว',
    lineFilter === 'unlinked' && 'Line: ยังไม่ผูก',
    search && `ค้นหา: "${search}"`,
  ].filter(Boolean) as string[]
  function openFullExport() {
    setFullExportScope(activeFilterLabels.length > 0 ? 'filtered' : 'all')
    setFullExportOpen(true)
  }
  function exportFullCsv() {
    setFullExportOpen(false)
    const source = fullExportScope === 'filtered' ? filtered : employees
    // กัน Excel ตีความเป็นสูตร (ขึ้นต้นด้วย = + - @) → เว้นวรรคนำหน้า · เลขที่ขึ้นต้นด้วย 0 (เบอร์/บัตร/ไปรษณีย์) ใช้ ="..." กันเลขศูนย์หาย
    const safe = (v: unknown) => { const s = v == null ? '' : String(v); return /^[=+\-@\t\r]/.test(s) ? ' ' + s : s }
    const txt = (v: unknown) => { const s = v == null ? '' : String(v); return s ? `="${s.replace(/"/g, '""')}"` : '' }
    const d10 = (v?: string | null) => (v ? String(v).slice(0, 10) : '')
    const yn = (v?: boolean | null) => (v ? 'ใช่' : 'ไม่')
    const addr = (a?: AddressValue | null) => a ? [
      a.house && `เลขที่ ${a.house}`, a.moo && `หมู่ ${a.moo}`, a.soi && `ซอย ${a.soi}`, a.road && `ถนน ${a.road}`,
      a.sub && `ตำบล/แขวง ${a.sub}`, a.district && `อำเภอ/เขต ${a.district}`, a.province && `จังหวัด ${a.province}`, a.zip,
    ].filter(Boolean).join(' ') : ''
    const policy = (v?: boolean | null, on = 'ใช่', off = 'ไม่') => v === true ? on : v === false ? off : 'ตามชั้น'
    const header = [
      'รหัสพนักงาน', 'คำนำหน้า', 'ชื่อ', 'นามสกุล', 'ชื่อเล่น', 'เลขบัตรประชาชน', 'วันเกิด', 'หมู่เลือด', 'อีเมล', 'เบอร์โทร', 'เบอร์สำรอง',
      'ผู้ติดต่อฉุกเฉิน', 'ที่อยู่ตามบัตรประชาชน', 'ที่อยู่ปัจจุบัน', 'การศึกษา', 'ทักษะ',
      'กลุ่ม', 'สาขาหลัก', 'สาขาเสริม', 'ฝ่าย', 'แผนก', 'ตำแหน่ง', 'ประเภทการจ้าง', 'สถานะพนักงาน (โควต้าวันหยุด)', 'เงินเดือน',
      'วันที่เข้าทำงาน', 'อายุงาน', 'วันครบทดลองงาน', 'ผลทดลองงาน', 'หมายเหตุทดลองงาน',
      'สถานะ', 'วันที่สถานะมีผล', 'เหตุผลสถานะ', 'ผูก Line', 'บทบาทแอดมิน',
      'โหมดจองวันหยุด', 'สิทธิ์จองวันหยุด (รายคน)', 'สิทธิ์ยื่นลา (รายคน)', 'ปรับเมื่อสาย (รายคน)', 'ปรับเมื่อขาด (รายคน)',
      'เช็คอินนอกสถานที่ได้', 'ไม่ต้องเช็คอิน', 'ค่าปรับขาดค้างหัก', 'หมายเหตุ', 'วันที่สร้างข้อมูล',
    ]
    const body = source.map(e => {
      const pos = e.position as any
      const dept = pos?.department
      const division = dept?.division
      const groupName = groups.find(g => g.id === e.branch?.group_id)?.name ?? ''
      return [
        e.employee_code, e.prefix ?? '', e.first_name, e.last_name, e.nickname ?? '', txt(e.id_card), d10(e.birthdate), e.blood_type ?? '', e.email ?? '', txt(e.phone), txt(e.phone_alt),
        (e.emergency_contacts ?? []).map(c => `${c.name} (${c.relation}) ${c.phone}`).join(' | '),
        addr(e.address_id), addr(e.address_current ?? e.address_id),
        (e.educations ?? []).map(x => [x.level, x.institution, x.field, x.year].filter(Boolean).join(' ')).join(' | '),
        (e.skills ?? []).map(x => x.level ? `${x.name} (${x.level})` : x.name).join(' | '),
        groupName, e.branch?.name ?? '', (e.extra_branches ?? []).map(b => b.branch.name).join(' | '),
        division?.name ?? '', dept?.name ?? deptName(e.department) ?? '', pos?.name ?? '', e.emp_type ?? '', e.employee_status_type?.name ?? '', e.salary ?? '',
        d10(e.hired_at), e.hired_at ? tenureText(e.hired_at, e.status !== 'ACTIVE' ? e.status_effective_date : null) : '', d10(e.probation_end_date), e.probation_result ?? '', e.probation_note ?? '',
        STATUS_CFG[e.status]?.label ?? e.status, d10(e.status_effective_date), e.status_reason ?? '', e.line_user_id ? 'ผูกแล้ว' : 'ยังไม่ผูก', e.admin_user?.is_active ? e.admin_user.role : '',
        e.weekly_off_mode === 'MONTHLY_BATCH' ? 'รวมทั้งเดือน' : 'รายสัปดาห์',
        policy(e.booking_enabled_override, 'จองได้', 'จองไม่ได้'), policy(e.leave_enabled_override, 'ลาได้', 'ลาไม่ได้'),
        policy(e.late_fine_enabled_override, 'ปรับ', 'ไม่ปรับ'), policy(e.absent_fine_enabled_override, 'ปรับ', 'ไม่ปรับ'),
        yn(e.offsite_checkin_enabled), yn(e.checkin_exempt), e.pending_fine ?? '', e.notes ?? '', d10(e.created_at),
      ].map(c => (typeof c === 'string' && c.startsWith('="') ? c : safe(c)))
    })
    downloadCsv([header, ...body], `ข้อมูลพนักงาน${fullExportScope === 'filtered' ? 'ตามตัวกรอง' : 'ทั้งหมด'}_${new Date().toISOString().slice(0, 10)}.csv`)
    showToast('success', `ส่งออกข้อมูลพนักงาน ${source.length} คนแล้ว`)
  }

  function openAdd() {
    setAddStep(1)
    setAddForm({
      prefix: '', first_name: '', last_name: '', nickname: '',
      id_card: '', birthdate: '', blood_type: '', email: '', phone: '', phone_alt: '',
      emergency_contacts: [],
      addr_id: { house: '', road: '', soi: '', moo: '', sub: '', district: '', province: '', zip: '' },
      addr_cur_same: false,
      addr_cur: { house: '', road: '', soi: '', moo: '', sub: '', district: '', province: '', zip: '' },
      educations: [], skills: [],
      emp_type: 'ประจำ', status: 'ทำงาน', hired_at: new Date().toISOString().slice(0, 10),
      salary: '', department: '', account_status: 'ปกติ', notes: '',
      branch_accesses: [],
      position_id: '', employee_status_type_id: '',
      group_id: groups.length === 1 ? groups[0].id : '', // มีกลุ่มเดียว → เลือกให้อัตโนมัติ ไม่ต้องเลือกเอง
    })
    setEditTarget(null)
    setAddErrors({})
    setShowOptionalFields(false)
    setModal('add')
  }

  function openEdit(e: ApiEmployee) {
    const full_name = `${e.first_name} ${e.last_name}`.trim()
    const hasAddrData = (a?: AddressValue | null) => !!a && Object.values(a).some(v => (v ?? '').toString().trim())
    setForm({
      branch_id: e.branch_id,
      full_name,
      nickname: e.nickname ?? '',
      department: e.department ?? '',
      phone: e.phone ?? '',
      hired_at: e.hired_at ? e.hired_at.slice(0, 10) : '',
      weekly_off_mode: e.weekly_off_mode ?? 'WEEKLY',
      position_id: e.position_id ?? '',
      employee_status_type_id: e.employee_status_type_id ?? '',
      booking_override: toOverrideVal(e.booking_enabled_override),
      leave_override: toOverrideVal(e.leave_enabled_override),
      late_fine_override: toOverrideVal(e.late_fine_enabled_override),
      absent_fine_override: toOverrideVal(e.absent_fine_enabled_override),
      checkin_exempt: e.checkin_exempt ?? false,
      offsite_checkin_enabled: e.offsite_checkin_enabled ?? false,
      gps_checkin_enabled: e.gps_checkin_enabled ?? false,
      extra_branch_ids: (e.extra_branches ?? []).map(b => b.branch.id),
      // ── ข้อมูลส่วนตัวเพิ่มเติม (feedback 2026-09-23) ──
      prefix: e.prefix ?? '',
      email: e.email ?? '',
      id_card: e.id_card ?? '',
      birthdate: e.birthdate ? e.birthdate.slice(0, 10) : '',
      blood_type: e.blood_type ?? '',
      phone_alt: e.phone_alt ?? '',
      emergency_contacts: e.emergency_contacts ?? [],
      addr_id: { ...EMPTY_ADDR, ...(e.address_id ?? {}) },
      addr_cur_same: !hasAddrData(e.address_current),
      addr_cur: { ...EMPTY_ADDR, ...(e.address_current ?? {}) },
      educations: e.educations ?? [],
      skills: e.skills ?? [],
      emp_type: e.emp_type ?? '',
      salary: e.salary != null ? String(e.salary) : '',
      notes: e.notes ?? '',
    })
    setEditTarget(e)
    setShowEditOptional(false)
    setModal('edit')
  }

  function parseName(full: string): { first_name: string; last_name: string } {
    const parts = full.trim().split(/\s+/)
    return { first_name: parts[0] ?? '', last_name: parts.slice(1).join(' ') }
  }

  const addMutation = useMutation({
    mutationFn: (body: object) => api.post('/api/v1/admin/employees', body).then(r => r.data.data),
    onSuccess: (_, vars: any) => {
      qc.invalidateQueries({ queryKey: ['employees'] })
      qc.invalidateQueries({ queryKey: ['plan-usage'] })
      showToast('success', `เพิ่ม "${vars.first_name} ${vars.last_name}" สำเร็จ — ส่งลิงก์ยืนยัน Line ให้พนักงานด้วย`)
      showResult({ type: 'success', title: 'เพิ่มพนักงานสำเร็จ', subtitle: 'ส่งลิงก์ยืนยัน Line ให้พนักงานด้วยแล้ว',
        details: [
          { label: 'ชื่อ-สกุล', value: `${vars.first_name} ${vars.last_name}` },
          ...(vars.nickname ? [{ label: 'ชื่อเล่น', value: vars.nickname }] : []),
          ...(vars.phone ? [{ label: 'เบอร์โทร', value: vars.phone }] : []),
          ...(vars.hired_at ? [{ label: 'วันเริ่มงาน', value: vars.hired_at }] : []),
        ] })
      setSaving(false); setModal(null)
    },
    onError: (err: any) => {
      setSaving(false)
      showToast('error', err?.response?.data?.error?.code === 'LIMIT_REACHED'
        ? 'จำนวนพนักงานเต็มตามแพ็กเกจแล้ว — ติดต่อผู้ดูแลระบบเพื่อขยายแพ็กเกจ'
        : 'เพิ่มพนักงานไม่สำเร็จ')
    },
  })
  const updateMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: object }) => api.patch(`/api/v1/admin/employees/${id}`, body).then(r => r.data.data),
    onSuccess: (_, { body }: any) => {
      qc.invalidateQueries({ queryKey: ['employees'] })
      showToast('success', `บันทึกข้อมูลเรียบร้อย`)
      showResult({ type: 'success', title: 'บันทึกข้อมูลพนักงานแล้ว',
        details: [
          { label: 'ชื่อ-สกุล', value: `${body.first_name ?? ''} ${body.last_name ?? ''}`.trim() || '-' },
          ...(body.nickname ? [{ label: 'ชื่อเล่น', value: body.nickname }] : []),
          ...(body.phone ? [{ label: 'เบอร์โทร', value: body.phone }] : []),
          ...(body.hired_at ? [{ label: 'วันเริ่มงาน', value: body.hired_at }] : []),
        ] })
      setSaving(false); setModal(null)
    },
    onError: () => { showToast('error', 'บันทึกไม่สำเร็จ'); setSaving(false) },
  })
  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/api/v1/admin/employees/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['employees'] })
      showToast('success', `ลบพนักงาน "${deleteTarget?.first_name} ${deleteTarget?.last_name}" เรียบร้อย`)
      showResult({ type: 'deleted', title: 'ลบพนักงานแล้ว', details: [{ label: 'ชื่อ-สกุล', value: `${deleteTarget?.first_name ?? ''} ${deleteTarget?.last_name ?? ''}` }] })
      setDeleteTarget(null)
    },
    onError: () => showToast('error', 'ลบพนักงานไม่สำเร็จ'),
  })
  const [statusModalTarget, setStatusModalTarget] = useState<ApiEmployee | null>(null)

  async function handleAddSave() {
    setSaving(true)
    const branchId = af.branch_accesses[0]?.branch_id ?? branches[0]?.id ?? ''
    // สาขาที่เหลือจากที่เลือกไว้ในสเต็ป 5 (ตัวแรกใช้เป็นสาขาหลักแล้ว) = สาขาเสริม
    const extraBranchIds = af.branch_accesses.slice(1).map(a => a.branch_id)
    const hasAddr = (a: typeof af.addr_id) => Object.values(a).some(v => v.trim())
    const body = {
      branch_id: branchId,
      first_name: af.first_name || 'พนักงาน',
      last_name: af.last_name || 'ใหม่',
      nickname: af.nickname || undefined,
      department: af.department || undefined,
      phone: af.phone || undefined,
      hired_at: af.hired_at || undefined,
      position_id: af.position_id || undefined,
      employee_status_type_id: af.employee_status_type_id || undefined,
      extra_branch_ids: extraBranchIds.length ? extraBranchIds : undefined,
      // ── ข้อมูลส่วนตัวเพิ่มเติม (feedback 2026-09-23) ──
      prefix: af.prefix || undefined,
      email: af.email || undefined,
      id_card: af.id_card || undefined,
      birthdate: af.birthdate || undefined,
      blood_type: af.blood_type || undefined,
      phone_alt: af.phone_alt || undefined,
      emergency_contacts: af.emergency_contacts.filter(c => c.name.trim()).length ? af.emergency_contacts.filter(c => c.name.trim()) : undefined,
      address_id: hasAddr(af.addr_id) ? af.addr_id : undefined,
      address_current: !af.addr_cur_same && hasAddr(af.addr_cur) ? af.addr_cur : undefined,
      educations: af.educations.filter(e => e.institution.trim() || e.level.trim()).length ? af.educations.filter(e => e.institution.trim() || e.level.trim()) : undefined,
      skills: af.skills.filter(s => s.name.trim()).length ? af.skills.filter(s => s.name.trim()) : undefined,
      emp_type: af.emp_type || undefined,
      salary: af.salary ? Number(af.salary) : undefined,
      notes: af.notes || undefined,
    }
    addMutation.mutate(body)
  }

  async function handleSave() {
    if (!form.branch_id || !form.full_name.trim()) {
      showToast('error', 'กรุณากรอกชื่อ-สกุล และเลือกสาขา')
      return
    }
    const { first_name, last_name } = parseName(form.full_name)
    setSaving(true)
    if (editTarget) {
      const hasAddr = (a: typeof form.addr_id) => Object.values(a).some(v => v.trim())
      updateMutation.mutate({ id: editTarget.id, body: {
        branch_id: form.branch_id, first_name, last_name,
        nickname: form.nickname || undefined,
        department: form.department || undefined,
        phone: form.phone || undefined,
        hired_at: form.hired_at || undefined,
        weekly_off_mode: form.weekly_off_mode,
        position_id: form.position_id || null,
        employee_status_type_id: form.employee_status_type_id || null,
        booking_enabled_override: fromOverrideVal(form.booking_override),
        leave_enabled_override: fromOverrideVal(form.leave_override),
        late_fine_enabled_override: fromOverrideVal(form.late_fine_override),
        absent_fine_enabled_override: fromOverrideVal(form.absent_fine_override),
        offsite_checkin_enabled: form.offsite_checkin_enabled,
        gps_checkin_enabled: form.gps_checkin_enabled,
        checkin_exempt: form.checkin_exempt,
        extra_branch_ids: form.extra_branch_ids,
        // ── ข้อมูลส่วนตัวเพิ่มเติม (feedback 2026-09-23) — เดิมฟอร์มแก้ไขไม่ส่ง
        // ฟิลด์พวกนี้เลย ทำให้แก้ไขพนักงานแล้วข้อมูลส่วนตัวหายหมด ──
        prefix: form.prefix || undefined,
        email: form.email || undefined,
        id_card: form.id_card || undefined,
        birthdate: form.birthdate || undefined,
        blood_type: form.blood_type || undefined,
        phone_alt: form.phone_alt || undefined,
        emergency_contacts: form.emergency_contacts.filter(c => c.name.trim()).length ? form.emergency_contacts.filter(c => c.name.trim()) : undefined,
        address_id: hasAddr(form.addr_id) ? form.addr_id : undefined,
        address_current: !form.addr_cur_same && hasAddr(form.addr_cur) ? form.addr_cur : undefined,
        educations: form.educations.filter(e => e.institution.trim() || e.level.trim()).length ? form.educations.filter(e => e.institution.trim() || e.level.trim()) : undefined,
        skills: form.skills.filter(s => s.name.trim()).length ? form.skills.filter(s => s.name.trim()) : undefined,
        emp_type: form.emp_type || undefined,
        salary: form.salary ? Number(form.salary) : undefined,
        notes: form.notes || undefined,
      }})
    }
  }


  // ESC to close modal
  React.useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') setModal(null) }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  async function handleDelete() {
    if (!deleteTarget) return
    deleteMutation.mutate(deleteTarget.id)
  }

  const filterInput: React.CSSProperties = {
    ...input, padding: '8px 12px', fontSize: '13px',
  }
  const sheetOverlay: React.CSSProperties = {
    position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)',
    display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center', zIndex: 200,
  }
  const sheetBox: React.CSSProperties = {
    background: '#fff', borderRadius: isMobile ? '20px 20px 0 0' : 16,
    width: isMobile ? '100%' : 720, maxWidth: '96vw',
    maxHeight: isMobile ? '92vh' : 'min(88vh, 780px)',
    display: 'flex', flexDirection: 'column',
    boxShadow: '0 20px 60px rgba(0,0,0,0.18)',
  }

  const tabBar = (
    <TabBar
      value={activeTab}
      onChange={setActiveTab}
      tabs={[
        { key: 'employee', label: 'พนักงาน', icon: <Users size={15}/> },
        { key: 'policy', label: 'สิทธิ์วันหยุด/การลา', icon: <CalendarDays size={15}/> },
        ...(groupsOn ? [
          { key: 'groups' as const, label: 'กลุ่ม (บริษัท)', icon: <Landmark size={15}/> },
          { key: 'org' as const, label: 'ผังองค์กร', icon: <Network size={15}/> },
        ] : []),
        { key: 'status', label: 'สถานะพนักงาน', icon: <IdCard size={15}/> },
      ]}
    />
  )

  // แท็บกลุ่ม/ผังองค์กร/สถานะพนักงาน — คนละหน้าจอเลย ไม่ต้องยุ่งกับ tree ของแท็บพนักงานด้านล่าง
  // (เดิมทั้ง 3 แท็บนี้ซ้อนอยู่ในแท็บ "ผังองค์กร" อันเดียว ยกขึ้นมาเป็น top-level แล้ว)
  if (activeTab === 'org' || activeTab === 'groups' || activeTab === 'status') {
    return (
      <div>
        {tabBar}
        <OrgStructurePage view={activeTab === 'org' ? 'tree' : activeTab} onViewTree={() => setActiveTab('org')} />
      </div>
    )
  }
  if (activeTab === 'policy') {
    return (
      <div>
        {tabBar}
        <PolicyOverview />
      </div>
    )
  }

  return (
    <div>
      {tabBar}
      {/* Header - Title removed */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 20, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <PlanMeter kind="employees" compact />
          <InfoTooltip size="md" title="รายชื่อพนักงาน" width={310} content={
            <ul style={{ margin: 0, paddingLeft: 16 }}>
              <li>ภาพรวมพนักงานทั้งหมด ค้นหา/กรองตามกลุ่ม-สาขา-แผนก-ตำแหน่ง แล้วจัดการข้อมูลแต่ละคนได้จากหน้านี้</li>
              <li><b>ป้ายสถานะ</b> (วงกลมสี): <b style={{ color: '#16a34a' }}>เขียว</b> = ใช้งาน, <b style={{ color: '#64748b' }}>เทา</b> = ไม่ใช้งาน, <b style={{ color: '#244B83' }}>น้ำเงิน</b> = ลาออก, <b style={{ color: '#dc2626' }}>แดง</b> = เลิกจ้าง — กดที่ป้ายเพื่อเปลี่ยนสถานะได้ทันที</li>
              <li><b>ผูก Line แล้ว / ยังไม่ผูก</b> = เชื่อมบัญชี LINE สำหรับเช็คอินผ่าน LIFF หรือยัง</li>
            </ul>
          } />
        </div>
        {!isReadOnly && (
          <Button variant="primary" size="lg" icon={<Plus size={16} />} onClick={openAdd} style={{ marginLeft: 'auto' }}>
            เพิ่มพนักงาน
          </Button>
        )}
      </div>

      {/* KPI mini row */}
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(3,1fr)' : 'repeat(3,1fr)', gap: isMobile ? 8 : 10, marginBottom: 20 }}>
        {[
          { active: () => !statusFilter && !lineFilter, apply: () => { setStatusFilter(''); setLineFilter('') }, label: 'ทั้งหมด',    value: employees.length,                                icon: <Users size={15}/>,        color: '#6366f1', bg: '#eef2ff',  border: '#c7d2fe' },
          { active: () => statusFilter === 'ACTIVE' && !lineFilter, apply: () => { setStatusFilter('ACTIVE'); setLineFilter('') }, label: 'ใช้งาน',     value: employees.filter(e => e.is_active).length,       icon: <CheckCircle2 size={15}/>, color: '#16a34a', bg: '#f0fdf4',  border: '#bbf7d0' },
          { active: () => lineFilter === 'linked', apply: () => { setStatusFilter(''); setLineFilter('linked') }, label: 'ผูก Line แล้ว', value: employees.filter(e => e.line_user_id).length, icon: <Smartphone size={15}/>,   color: '#0891b2', bg: '#ecfeff',  border: '#a5f3fc' },
        ].map(k => (
          <div key={k.label} role="button" tabIndex={0} title={`กดเพื่อกรอง "${k.label}"`}
            onClick={k.apply}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); k.apply() } }}
            style={{ background: k.bg, border: `1.5px solid ${k.active() ? k.color : k.border}`, boxShadow: k.active() ? `0 0 0 3px color-mix(in srgb, ${k.color} 25%, transparent)` : '0 2px 6px rgba(0,0,0,0.05)', borderRadius: 14, padding: '14px 12px', cursor: 'pointer', transition: 'box-shadow .15s, border-color .15s' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 4 }}>
              <span style={{ width: 24, height: 24, borderRadius: 7, background: `linear-gradient(135deg, color-mix(in srgb, ${k.color} 55%, white), ${k.color})`, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{k.icon}</span>
              <span style={{ fontSize: '1.8rem', fontWeight: 800, color: k.color, lineHeight: 1 }}>{k.value}</span>
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 600 }}>{k.label}</div>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div style={{ marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {/* กลุ่ม/สาขา/แผนก/ตำแหน่ง filter — desktop only (mobile ใช้ filter sheet) */}
        {!isMobile && (
          <div>
            <OrgFilterBar value={orgFilter} onChange={setOrgFilter} />
          </div>
        )}

        {/* Search row */}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <div style={{ position: 'relative', flex: 1 }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="ค้นหาชื่อ / ชื่อเล่น / รหัส..."
              style={{ ...filterInput, width: '100%', paddingLeft: 32, borderRadius: 10 }} />
          </div>

          {/* Desktop inline filters */}
          {!isMobile && (<>
            <select value={statusFilter} onChange={e => setStatusFilter(e.target.value as any)}
              style={{ ...filterInput, width: 'auto', borderRadius: 10, cursor: 'pointer' }}>
              <option value="">ทุกสถานะ</option>
              {Object.entries(STATUS_CFG).map(([v, cfg]) => <option key={v} value={v}>{cfg.label}</option>)}
            </select>
            <select value={lineFilter} onChange={e => setLineFilter(e.target.value as any)}
              style={{ ...filterInput, width: 'auto', borderRadius: 10, cursor: 'pointer' }}>
              <option value="">Line ทั้งหมด</option>
              <option value="linked">✓ ผูกแล้ว</option>
              <option value="unlinked">ยังไม่ผูก</option>
            </select>
            <div style={{ display: 'flex', background: '#f3f4f6', borderRadius: 9, padding: 2, flexShrink: 0 }}>
              {([['card', 'การ์ด', LayoutGrid], ['table', 'ตาราง', Table2]] as const).map(([v, label, Icon]) => (
                <button key={v} onClick={() => setListView(v)}
                  title={label}
                  style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '7px 10px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: '0.78rem', fontWeight: listView === v ? 700 : 500, background: listView === v ? '#fff' : 'transparent', color: listView === v ? '#244B83' : 'var(--text-muted)', boxShadow: listView === v ? '0 1px 3px rgba(0,0,0,.08)' : 'none' }}>
                  <Icon size={13} /> {label}
                </button>
              ))}
            </div>
            <button onClick={exportCsv} disabled={filtered.length === 0} title="Export รายชื่อพนักงาน (ตามตัวกรองปัจจุบัน) เป็น CSV"
              style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '7px 12px', borderRadius: 10, border: '1px solid #d1d5db', background: '#fff', color: '#374151', fontWeight: 600, fontSize: '0.78rem', cursor: filtered.length === 0 ? 'not-allowed' : 'pointer', opacity: filtered.length === 0 ? 0.6 : 1, flexShrink: 0, fontFamily: 'inherit' }}>
              <Download size={13} /> Export CSV
            </button>
            <button onClick={printList} disabled={filtered.length === 0} title="พิมพ์ / บันทึกเป็น PDF (ตามตัวกรองปัจจุบัน ทุกหน้า)"
              style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '7px 12px', borderRadius: 10, border: '1px solid #d1d5db', background: '#fff', color: '#374151', fontWeight: 600, fontSize: '0.78rem', cursor: filtered.length === 0 ? 'not-allowed' : 'pointer', opacity: filtered.length === 0 ? 0.6 : 1, flexShrink: 0, fontFamily: 'inherit' }}>
              <Printer size={13} /> พิมพ์ / PDF
            </button>
            {!isReadOnly && (
              <button onClick={openFullExport} disabled={employees.length === 0} title="Export ข้อมูลพนักงานทุกฟิลด์ (รวมเลขบัตร เงินเดือน ที่อยู่) — เลือกตามตัวกรองหรือทุกคนได้"
                style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '7px 12px', borderRadius: 10, border: '1px solid #fdba74', background: '#fff7ed', color: '#9a3412', fontWeight: 600, fontSize: '0.78rem', cursor: employees.length === 0 ? 'not-allowed' : 'pointer', opacity: employees.length === 0 ? 0.6 : 1, flexShrink: 0, fontFamily: 'inherit' }}>
                <Download size={13} /> Export ทั้งหมด
              </button>
            )}
          </>)}

          {/* Mobile filter button */}
          {isMobile && (() => {
            const activeCount = [orgFilter.groupId, orgFilter.branchId, orgFilter.departmentId, orgFilter.positionId, statusFilter, lineFilter].filter(Boolean).length
            return (
              <>
              <button onClick={() => setFilterSheetOpen(true)}
                style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 10, border: `1.5px solid ${activeCount > 0 ? '#244B83' : '#e5e7eb'}`, background: activeCount > 0 ? '#F4F6F9' : '#fff', color: activeCount > 0 ? '#244B83' : '#374151', fontSize: '13px', fontWeight: 600, cursor: 'pointer', flexShrink: 0, fontFamily: 'inherit' }}>
                กรอง
                {activeCount > 0 && (
                  <span style={{ background: '#244B83', color: '#fff', borderRadius: 99, width: 18, height: 18, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', fontWeight: 700 }}>{activeCount}</span>
                )}
              </button>
              <button onClick={exportCsv} disabled={filtered.length === 0} title="Export CSV" aria-label="Export รายชื่อพนักงานเป็น CSV"
                style={{ display: 'flex', alignItems: 'center', padding: '8px 10px', borderRadius: 10, border: '1.5px solid #e5e7eb', background: '#fff', color: '#374151', cursor: filtered.length === 0 ? 'not-allowed' : 'pointer', opacity: filtered.length === 0 ? 0.6 : 1, flexShrink: 0 }}>
                <Download size={15} />
              </button>
              <button onClick={printList} disabled={filtered.length === 0} title="พิมพ์ / PDF" aria-label="พิมพ์รายชื่อพนักงานเป็น PDF"
                style={{ display: 'flex', alignItems: 'center', padding: '8px 10px', borderRadius: 10, border: '1.5px solid #e5e7eb', background: '#fff', color: '#374151', cursor: filtered.length === 0 ? 'not-allowed' : 'pointer', opacity: filtered.length === 0 ? 0.6 : 1, flexShrink: 0 }}>
                <Printer size={15} />
              </button>
              {!isReadOnly && (
                <button onClick={openFullExport} disabled={employees.length === 0} title="Export ข้อมูลทั้งหมด" aria-label="Export ข้อมูลพนักงานทั้งหมด"
                  style={{ display: 'flex', alignItems: 'center', padding: '8px 10px', borderRadius: 10, border: '1.5px solid #fdba74', background: '#fff7ed', color: '#9a3412', cursor: 'pointer', flexShrink: 0 }}>
                  <Download size={15} />
                </button>
              )}
              </>
            )
          })()}
        </div>
      </div>

      {/* Mobile filter sheet */}
      {isMobile && filterSheetOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 300, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }} onClick={() => setFilterSheetOpen(false)}>
          <div style={{ background: '#fff', borderRadius: '20px 20px 0 0', width: '100%', padding: '20px 20px 32px', boxShadow: '0 -8px 32px rgba(0,0,0,0.12)' }} onClick={ev => ev.stopPropagation()}>
            <div style={{ width: 36, height: 4, borderRadius: 99, background: '#e5e7eb', margin: '0 auto 16px' }} />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }}>
              <p style={{ fontWeight: 700, fontSize: '15px', color: '#111827', margin: 0 }}>กรองพนักงาน</p>
              {(orgFilter.groupId || orgFilter.branchId || orgFilter.departmentId || orgFilter.positionId || statusFilter || lineFilter) && (
                <button onClick={() => { setOrgFilter(EMPTY_ORG_FILTER); setStatusFilter(''); setLineFilter('') }}
                  style={{ fontSize: '12px', color: '#244B83', fontWeight: 600, background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontFamily: 'inherit' }}>
                  ล้างทั้งหมด
                </button>
              )}
            </div>

            <p style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-muted)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.05em' }}>กลุ่ม / สาขา / แผนก / ตำแหน่ง</p>
            <div style={{ marginBottom: 16 }}>
              <OrgFilterBar value={orgFilter} onChange={setOrgFilter} />
            </div>

            <p style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-muted)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.05em' }}>สถานะ</p>
            <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
              {[['', 'ทั้งหมด'], ...Object.entries(STATUS_CFG).map(([v, cfg]) => [v, cfg.label])].map(([v, lb]) => (
                <button key={v} onClick={() => setStatusFilter(v as any)}
                  style={{ padding: '6px 16px', borderRadius: 99, border: 'none', fontFamily: 'inherit', fontSize: '13px', fontWeight: 600, cursor: 'pointer', background: statusFilter === v ? '#244B83' : '#E6ECF4', color: statusFilter === v ? '#fff' : '#64748b' }}>
                  {lb}
                </button>
              ))}
            </div>

            <p style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-muted)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Line</p>
            <div style={{ display: 'flex', gap: 8, marginBottom: 20 }}>
              {[['', 'ทั้งหมด', false], ['linked', 'ผูกแล้ว', true], ['unlinked', 'ยังไม่ผูก', false]].map(([v, lb, icon]) => (
                <button key={v as string} onClick={() => setLineFilter(v as any)}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 16px', borderRadius: 99, border: 'none', fontFamily: 'inherit', fontSize: '13px', fontWeight: 600, cursor: 'pointer', background: lineFilter === v ? '#244B83' : '#E6ECF4', color: lineFilter === v ? '#fff' : '#64748b' }}>
                  {icon && <CheckCircle2 size={13} />} {lb}
                </button>
              ))}
            </div>

            <button onClick={() => setFilterSheetOpen(false)}
              style={{ width: '100%', padding: '12px', borderRadius: 12, border: 'none', background: 'linear-gradient(135deg,#244B83,#244B83)', color: '#fff', fontWeight: 700, fontSize: '14px', cursor: 'pointer', fontFamily: 'inherit' }}>
              ดูผลลัพธ์ ({filtered.length} คน)
            </button>
          </div>
        </div>
      )}

      {loading && <p style={{ color: 'var(--text-muted)', textAlign: 'center', padding: '40px 0', fontSize: '13px' }}>กำลังโหลด...</p>}

      {/* Desktop table */}
      {!loading && !isMobile && listView === 'table' && (
        <div style={{ background: '#fff', borderRadius: 16, border: '1px solid #E6ECF4', overflow: 'hidden', boxShadow: '0 2px 12px rgba(0,0,0,0.04)' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
            <thead>
              <tr style={{ background: '#F4F6F9' }}>
                {['รหัส', 'ชื่อ-นามสกุล', 'แผนก', 'สาขา', 'เบอร์โทร', 'อายุงาน', 'Line', 'สถานะ', 'จัดการ'].map(h => (
                  <th key={h} style={{ padding: '11px 14px', textAlign: 'left', fontWeight: 600, color: '#131C45', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                    {h === 'สถานะ' ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {h}
                        <InfoTooltip content="กดที่ป้ายสถานะของพนักงานแต่ละคนเพื่อเปลี่ยนสถานะได้ทันที" />
                      </span>
                    ) : h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 && (
                <tr><td colSpan={9} style={{ padding: 0 }}>
                  {employees.length === 0 ? (
                    <EmptyState icon={<Users size={22} />} title="ยังไม่มีพนักงาน"
                      hint="เพิ่มพนักงานทีละคน หรือนำเข้าหลายคนพร้อมกันจากไฟล์ Excel"
                      action={isReadOnly ? undefined : { label: 'เพิ่มพนักงานคนแรก', onClick: openAdd }} />
                  ) : (
                    <EmptyState icon={<Search size={22} />} title="ไม่พบพนักงานที่ตรงกับเงื่อนไข" hint="ลองปรับตัวกรองหรือคำค้นหา" compact />
                  )}
                </td></tr>
              )}
              {paginated.map((e, i) => (
                <tr key={e.id} style={{ borderBottom: '1px solid #f3f4f6', background: i % 2 === 0 ? '#fff' : '#fafafa', transition: 'background 0.15s' }}
                onMouseEnter={ev => (ev.currentTarget.style.background = '#F4F6F9')}
                onMouseLeave={ev => (ev.currentTarget.style.background = i % 2 === 0 ? '#fff' : '#fafafa')}>
                  <td style={{ padding: '11px 14px', fontFamily: 'monospace', fontSize: '0.8rem', color: 'var(--text-muted)' }}>{e.employee_code}</td>
                  <td style={{ padding: '11px 14px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <MiniAvatar url={e.photo_url} name={e.first_name} />
                      <span>
                        <button onClick={() => navigate(`/employee/${e.id}`)}
                          style={{ background: 'none', border: 'none', cursor: 'pointer', fontWeight: 700, color: '#244B83', fontSize: '0.875rem', padding: 0, textDecoration: 'underline', textUnderlineOffset: 2 }}>
                          {e.first_name} {e.last_name}
                        </button>
                        {e.nickname && <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginLeft: 5 }}>({e.nickname})</span>}
                      </span>
                    </div>
                  </td>
                  <td style={{ padding: '11px 14px', color: 'var(--text-muted)', fontSize: '0.82rem' }}>{deptName(e.department)}</td>
                  <td style={{ padding: '11px 14px', color: 'var(--text-muted)', fontSize: '0.82rem' }}>{e.branch.name}</td>
                  <td style={{ padding: '11px 14px', color: '#374151', fontSize: '0.82rem' }}>{e.phone ?? '—'}</td>
                  <td style={{ padding: '11px 14px', color: '#374151', fontSize: '0.82rem', whiteSpace: 'nowrap' }}
                    title={e.hired_at ? `เริ่มงาน ${fmtThaiDate(e.hired_at)}${e.status !== 'ACTIVE' && e.status_effective_date ? ` · ถึง ${fmtThaiDate(e.status_effective_date)}` : ''}` : 'ยังไม่ได้ระบุวันเริ่มงาน'}>
                    {tenureText(e.hired_at, e.status !== 'ACTIVE' ? e.status_effective_date : null)}
                  </td>
                  <td style={{ padding: '11px 14px' }}>
                    {e.line_user_id
                      ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: '#dcfce7', color: '#16a34a', borderRadius: 99, padding: '2px 8px', fontSize: '0.75rem', fontWeight: 700 }}><CheckCircle2 size={11} /> ผูกแล้ว</span>
                      : <span style={{ background: '#f3f4f6', color: 'var(--text-muted)', borderRadius: 99, padding: '2px 8px', fontSize: '0.75rem' }}>— ยังไม่ผูก</span>}
                  </td>
                  <td style={{ padding: '11px 14px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                      <button
                        onClick={() => setStatusModalTarget(e)}
                        title="คลิกเพื่อเปลี่ยนสถานะ"
                        style={{ background: STATUS_CFG[e.status].bg, color: STATUS_CFG[e.status].color, borderRadius: 99, padding: '3px 10px', fontSize: '0.75rem', fontWeight: 600, border: `1px solid ${STATUS_CFG[e.status].border}`, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                        ● {STATUS_CFG[e.status].label}
                      </button>
                      {leftOnText(e) && <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginTop: 3 }}>{e.status === 'INACTIVE' ? 'ตั้งแต่' : 'วันสุดท้าย'} {leftOnText(e)}</div>}
                    </div>
                  </td>
                  <td style={{ padding: '11px 14px' }}>
                    <div style={{ display: 'flex', gap: 5 }}>
                      {!isReadOnly && <>
                      <Button variant="secondary" size="sm" onClick={() => openEdit(e)} aria-label={`แก้ไข ${e.first_name} ${e.last_name}`} icon={<Pencil size={13}/>} />
                      <Button variant="danger-soft" size="sm" onClick={() => setDeleteTarget(e)} aria-label={`ลบ ${e.first_name} ${e.last_name}`} icon={<Trash2 size={13}/>} />
                      </>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          
          {/* Pagination Controls */}
          {totalPages > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderTop: '1px solid #E6ECF4', background: '#fff' }}>
              <span style={{ fontSize: '13px', color: 'var(--text-muted)' }}>
                แสดง {(page - 1) * pageSize + 1} ถึง {Math.min(page * pageSize, filtered.length)} จาก {filtered.length} รายการ
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button 
                  onClick={() => setPage(p => Math.max(1, p - 1))} aria-label="หน้าก่อนหน้า" 
                  disabled={page === 1}
                  style={{ padding: '6px 12px', border: '1px solid #e5e7eb', background: page === 1 ? '#f9fafb' : '#fff', color: page === 1 ? 'var(--text-muted)' : '#374151', borderRadius: 6, cursor: page === 1 ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center' }}
                >
                  <ChevronLeft size={16} />
                </button>
                <button 
                  onClick={() => setPage(p => Math.min(totalPages, p + 1))} aria-label="หน้าถัดไป" 
                  disabled={page === totalPages}
                  style={{ padding: '6px 12px', border: '1px solid #e5e7eb', background: page === totalPages ? '#f9fafb' : '#fff', color: page === totalPages ? 'var(--text-muted)' : '#374151', borderRadius: 6, cursor: page === totalPages ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center' }}
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Cards (มือถือบังคับเสมอ / desktop เลือกเองได้) */}
      {!loading && (isMobile || listView === 'card') && (
        <div {...swipeHandlers} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {filtered.length === 0 && (
            <p style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '40px 0', fontSize: '13px' }}>ไม่พบพนักงาน</p>
          )}
          {paginated.map(e => (
            <div key={e.id} style={{ background: '#fff', borderRadius: 16, border: '1px solid #E6ECF4', padding: '14px 16px', boxShadow: '0 2px 8px rgba(0,0,0,0.04)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 }}>
                <div style={{ display: 'flex', gap: 10 }}>
                  <MiniAvatar url={e.photo_url} name={e.first_name} />
                  <div>
                  <button onClick={() => navigate(`/employee/${e.id}`)} style={{ fontWeight: 700, color: '#244B83', fontSize: '14px', background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', textDecoration: 'underline', textUnderlineOffset: 2, fontFamily: 'inherit' }}>
                    {e.first_name} {e.last_name}
                    {e.nickname && <span style={{ fontSize: '12px', color: 'var(--text-muted)', fontWeight: 400, marginLeft: 4 }}>({e.nickname})</span>}
                  </button>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: 2 }}>{e.employee_code} · {e.branch.name}{e.department ? ` · ${deptName(e.department)}` : ''}</div>
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-end' }}>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      onClick={() => setStatusModalTarget(e)}
                      style={{ background: STATUS_CFG[e.status].bg, color: STATUS_CFG[e.status].color, borderRadius: 99, padding: '2px 10px', fontSize: '0.7rem', fontWeight: 600, border: `1px solid ${STATUS_CFG[e.status].border}`, cursor: 'pointer' }}>
                      ● {STATUS_CFG[e.status].label}{leftOnText(e) ? ` · ${leftOnText(e)}` : ''}
                    </button>
                    {e.line_user_id
                      ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: '#dcfce7', color: '#16a34a', borderRadius: 99, padding: '2px 8px', fontSize: '0.7rem', fontWeight: 700 }}>Line <CheckCircle2 size={11} /></span>
                      : <span style={{ background: '#f3f4f6', color: 'var(--text-muted)', borderRadius: 99, padding: '2px 8px', fontSize: '0.7rem' }}>ยังไม่ผูก</span>}
                  </div>
                </div>
              </div>
              {e.phone && <p style={{ fontSize: '12px', color: 'var(--text-muted)', margin: '0 0 10px', display: 'flex', alignItems: 'center', gap: 4 }}><Phone size={11}/>{e.phone}</p>}
              {!isReadOnly && (
                <div style={{ display: 'flex', gap: 8 }}>
                  <Button variant="secondary" size="sm" block icon={<Pencil size={13}/>} onClick={() => openEdit(e)}>แก้ไข</Button>
                  <Button variant="danger-soft" size="sm" onClick={() => setDeleteTarget(e)}>ลบ</Button>
                </div>
              )}
            </div>
          ))}
          
          {/* Mobile Pagination Controls */}
          {totalPages > 1 && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: '12px 0' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <button
                  onClick={() => setPage(p => Math.max(1, p - 1))} aria-label="หน้าก่อนหน้า"
                  disabled={page === 1}
                  style={{ padding: '8px 16px', border: '1px solid #e5e7eb', background: page === 1 ? '#f9fafb' : '#fff', color: page === 1 ? 'var(--text-muted)' : '#374151', borderRadius: 8, cursor: page === 1 ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center' }}
                >
                  <ChevronLeft size={18} />
                </button>
                <div style={{ display: 'flex', gap: 5 }}>
                  {Array.from({ length: totalPages }, (_, i) => (
                    <div key={i} onClick={() => setPage(i + 1)} style={{ width: page === i + 1 ? 20 : 8, height: 8, borderRadius: 99, cursor: 'pointer', background: page === i + 1 ? '#244B83' : '#e5e7eb', transition: 'all 0.2s' }} />
                  ))}
                </div>
                <button
                  onClick={() => setPage(p => Math.min(totalPages, p + 1))} aria-label="หน้าถัดไป"
                  disabled={page === totalPages}
                  style={{ padding: '8px 16px', border: '1px solid #e5e7eb', background: page === totalPages ? '#f9fafb' : '#fff', color: page === totalPages ? 'var(--text-muted)' : '#374151', borderRadius: 8, cursor: page === totalPages ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center' }}
                >
                  <ChevronRight size={18} />
                </button>
              </div>
              <span style={{ fontSize: '0.68rem', color: '#d1d5db' }}>← ปัดซ้ายขวาเพื่อเปลี่ยนหน้า →</span>
            </div>
          )}
        </div>
      )}

      {/* ── Add Modal — 5-step stepper ── */}
      {modal === 'add' && (() => {
        const STEPS = [
          { n: 1, label: 'ข้อมูลส่วนตัว' },
          { n: 2, label: 'ที่อยู่' },
          { n: 3, label: 'การศึกษา & ทักษะ' },
          { n: 4, label: 'การจ้างงาน' },
          { n: 5, label: 'สิทธิ์การใช้งาน' },
        ]
        const inp: React.CSSProperties = { ...input, padding: '9px 12px', fontSize: '13px' }
        const lbl: React.CSSProperties = { ...label, fontSize: '12px', marginBottom: 4 }
        const sec: React.CSSProperties = { fontSize: '13px', fontWeight: 700, color: '#374151', marginBottom: 10 }
        const addAddr = (which: 'addr_id' | 'addr_cur') => (k: string, v: string) =>
          setAddForm(f => ({ ...f, [which]: { ...(f[which] as Record<string,string>), [k]: v } }))

        return (
          <div style={sheetOverlay} onClick={() => setModal(null)}>
            <div style={{ ...sheetBox, width: isMobile ? '100%' : 'clamp(480px, 58vw, 720px)', maxWidth: '96vw', maxHeight: isMobile ? '92vh' : 'min(88vh, 780px)' }} onClick={ev => ev.stopPropagation()}>

              {/* Header */}
              <div style={{ padding: '14px 20px 12px', borderBottom: '1px solid #E6ECF4', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexShrink: 0 }}>
                <div>
                  <p style={{ fontWeight: 700, fontSize: '16px', color: '#111827', margin: '0 0 2px' }}>เพิ่มพนักงานใหม่</p>
                  <p style={{ fontSize: '11px', color: 'var(--text-muted)', margin: 0 }}>กรอกข้อมูลพนักงานให้ครบถ้วน</p>
                </div>
                <button onClick={() => setModal(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 4, marginTop: -2 }} aria-label="ปิด"><X size={18}/></button>
              </div>

              {/* Step indicator */}
              <div style={{ padding: '12px 20px 0', flexShrink: 0 }}>
                {isMobile ? (
                  <div style={{ display: 'flex', gap: 4 }}>
                    {STEPS.map(s => (
                      <div key={s.n} style={{ flex: 1, height: 6, borderRadius: 99, background: addStep > s.n ? '#16a34a' : addStep === s.n ? '#244B83' : '#e5e7eb', transition: 'background 0.25s' }} />
                    ))}
                  </div>
                ) : (
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  {STEPS.map((s, i) => (
                    <React.Fragment key={s.n}>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                        <div style={{ width: 28, height: 28, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px', fontWeight: 700, flexShrink: 0, background: addStep > s.n ? '#16a34a' : addStep === s.n ? '#244B83' : '#e5e7eb', color: addStep >= s.n ? '#fff' : 'var(--text-muted)', boxShadow: addStep === s.n ? '0 0 0 3px rgba(36,75,131,0.18)' : 'none', transition: 'all 0.2s' }}>
                          {addStep > s.n ? <Check size={13} strokeWidth={3}/> : s.n}
                        </div>
                        <span style={{ fontSize: '10px', fontWeight: 600, color: addStep > s.n ? '#16a34a' : addStep === s.n ? '#244B83' : 'var(--text-muted)', whiteSpace: 'nowrap' }}>{s.label}</span>
                      </div>
                      {i < STEPS.length - 1 && (
                        <div style={{ flex: 1, height: 2, background: addStep > s.n ? '#16a34a' : '#e5e7eb', marginBottom: 16, transition: 'background 0.3s' }} />
                      )}
                    </React.Fragment>
                  ))}
                </div>
                )}
              </div>

              {/* Step content */}
              <div style={{ padding: '14px 20px', flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>

                {/* Step 1 — ข้อมูลส่วนตัว */}
                {addStep === 1 && (<>
                  {/* รหัสพนักงาน */}
                  <div>
                    <label style={lbl}>รหัสพนักงาน</label>
                    <input value="EMP001" readOnly style={{ ...inp, background: '#f9fafb', color: 'var(--text-muted)', cursor: 'not-allowed' }} />
                  </div>

                  {/* คำนำหน้า + ชื่อ* + นามสกุล* */}
                  <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '130px 1fr 1fr', gap: 10 }}>
                    <div>
                      <label style={lbl}>คำนำหน้า</label>
                      <select value={af.prefix} onChange={e => setAf({ prefix: e.target.value })} style={inp}>
                        <option value="">เลือกคำนำหน้า</option>
                        <option>นาย</option><option>นาง</option><option>นางสาว</option>
                      </select>
                    </div>
                    <div>
                      <label style={lbl}>ชื่อ <span style={required}>*</span></label>
                      <input autoFocus value={af.first_name} onChange={e => { setAf({ first_name: e.target.value }); if (e.target.value.trim()) setAddErrors(er => ({ ...er, first_name: undefined })) }} placeholder="ชื่อจริง" style={{ ...inp, ...(addErrors.first_name ? { border: '1.5px solid #ef4444', background: '#fff5f5' } : {}) }} />
                      {addErrors.first_name && <p style={{ fontSize: '11px', color: '#ef4444', margin: '3px 0 0' }}>{addErrors.first_name}</p>}
                    </div>
                    <div>
                      <label style={lbl}>นามสกุล <span style={required}>*</span></label>
                      <input value={af.last_name} onChange={e => { setAf({ last_name: e.target.value }); if (e.target.value.trim()) setAddErrors(er => ({ ...er, last_name: undefined })) }} placeholder="นามสกุล" style={{ ...inp, ...(addErrors.last_name ? { border: '1.5px solid #ef4444', background: '#fff5f5' } : {}) }} />
                      {addErrors.last_name && <p style={{ fontSize: '11px', color: '#ef4444', margin: '3px 0 0' }}>{addErrors.last_name}</p>}
                    </div>
                  </div>

                  {/* ชื่อเล่น */}
                  <div>
                    <label style={lbl}>ชื่อเล่น <span style={required}>*</span></label>
                    <input value={af.nickname} onChange={e => { setAf({ nickname: e.target.value }); if (e.target.value.trim()) setAddErrors(er => ({ ...er, nickname: undefined })) }} placeholder="เช่น บาส, ฟ้า" style={{ ...inp, ...(addErrors.nickname ? { border: '1.5px solid #ef4444', background: '#fff5f5' } : {}) }} />
                    {addErrors.nickname && <p style={{ fontSize: '11px', color: '#ef4444', margin: '3px 0 0' }}>{addErrors.nickname}</p>}
                  </div>

                  {/* อีเมล + เบอร์ */}
                  <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 10 }}>
                    <div>
                      <label style={lbl}>อีเมล</label>
                      <input type="email" value={af.email} onChange={e => setAf({ email: e.target.value })} placeholder="example@email.com" style={inp} />
                    </div>
                    <div>
                      <label style={lbl}>เบอร์โทรศัพท์</label>
                      <input value={af.phone} onChange={e => setAf({ phone: e.target.value })} placeholder="08XXXXXXXX" style={inp} inputMode="tel" />
                    </div>
                  </div>

                  {/* Optional fields toggle */}
                  <button type="button" onClick={() => setShowOptionalFields(v => !v)}
                    style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: '1px solid #e5e7eb', borderRadius: 8, padding: '7px 12px', fontSize: '12px', color: 'var(--text-muted)', cursor: 'pointer', width: '100%', justifyContent: 'center' }}>
                    {showOptionalFields ? '▲ ซ่อนข้อมูลเพิ่มเติม' : '▼ ข้อมูลเพิ่มเติม (เลขบัตร, วันเกิด, ผู้ติดต่อฉุกเฉิน)'}
                  </button>

                  {showOptionalFields && (<>
                    {/* เลขบัตร + เลข SSN */}
                    <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 10 }}>
                      <div>
                        <label style={lbl}>เลขบัตรประชาชน</label>
                        <input value={af.id_card} onChange={e => setAf({ id_card: e.target.value })} placeholder="X-XXXX-XXXXX-XX-X" style={inp} maxLength={17} />
                      </div>
                      <div>
                        <label style={lbl}>เลขประกันสังคม</label>
                        <input value={''} readOnly placeholder="X-XXXX-XXXXX-XX-X" style={{ ...inp, color: 'var(--text-muted)' }} />
                      </div>
                    </div>

                    {/* วันเกิด + หมู่เลือด */}
                    <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 10 }}>
                      <div>
                        <label style={lbl}>วันเกิด</label>
                        <input type="date" value={af.birthdate} onChange={e => setAf({ birthdate: e.target.value })} style={inp} />
                        <span style={{ display: 'block', fontSize: '0.68rem', color: '#94a3b8', marginTop: 3 }}>{fmtThaiDate(af.birthdate)}</span>
                      </div>
                      <div>
                        <label style={lbl}>หมู่เลือด</label>
                        <select value={af.blood_type} onChange={e => setAf({ blood_type: e.target.value })} style={inp}>
                          <option value="">เลือกหมู่เลือด</option>
                          {['A','B','AB','O'].map(b => <option key={b}>{b}</option>)}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label style={lbl}>เบอร์ติดต่อสำรอง</label>
                      <input value={af.phone_alt} onChange={e => setAf({ phone_alt: e.target.value })} placeholder="08XXXXXXXX" style={inp} inputMode="tel" />
                    </div>

                    {/* ผู้ติดต่อฉุกเฉิน */}
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                        <p style={sec}>ผู้ติดต่อฉุกเฉิน</p>
                        <button type="button" onClick={() => setAf({ emergency_contacts: [...af.emergency_contacts, { name: '', relation: '', phone: '' }] })}
                          style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '5px 12px', borderRadius: 7, border: '1px solid #d1d5db', background: '#fff', fontSize: '12px', color: '#374151', cursor: 'pointer' }}>
                          <Plus size={12} strokeWidth={2.5}/>
                          เพิ่มผู้ติดต่อฉุกเฉิน
                        </button>
                      </div>
                      {af.emergency_contacts.length === 0 ? (
                        <p style={{ fontSize: '12px', color: 'var(--text-muted)', textAlign: 'center', padding: '12px 0' }}>ยังไม่มีผู้ติดต่อฉุกเฉิน</p>
                      ) : (
                        af.emergency_contacts.map((ec, i) => (
                          <div key={i} style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : '1fr 100px 1fr auto', gap: 8, marginBottom: 8, alignItems: 'flex-end' }}>
                            <div><label style={lbl}>ชื่อ</label><input value={ec.name} onChange={e => { const c = [...af.emergency_contacts]; c[i].name = e.target.value; setAf({ emergency_contacts: c }) }} style={inp} /></div>
                            <div><label style={lbl}>ความสัมพันธ์</label><input value={ec.relation} onChange={e => { const c = [...af.emergency_contacts]; c[i].relation = e.target.value; setAf({ emergency_contacts: c }) }} style={inp} /></div>
                            <div><label style={lbl}>เบอร์โทร</label><input value={ec.phone} onChange={e => { const c = [...af.emergency_contacts]; c[i].phone = e.target.value; setAf({ emergency_contacts: c }) }} style={inp} /></div>
                            <button type="button" onClick={() => setAf({ emergency_contacts: af.emergency_contacts.filter((_, j) => j !== i) })} style={{ padding: '8px', borderRadius: 7, border: '1px solid #fecaca', background: '#fef2f2', color: '#ef4444', cursor: 'pointer', marginBottom: 1 }} aria-label="ลบ"><X size={13}/></button>
                          </div>
                        ))
                      )}
                    </div>
                  </>)}
                </>)}

                {/* Step 2 — ที่อยู่ */}
                {addStep === 2 && (<>
                  <p style={sec}>ที่อยู่ตามบัตรประชาชน</p>
                  <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 10 }}>
                    {[['บ้านเลขที่','house'],['ถนน','road'],['ซอย','soi'],['หมู่บ้าน','moo'],['ตำบล/แขวง','sub'],['อำเภอ/เขต','district'],['จังหวัด','province'],['รหัสไปรษณีย์','zip']].map(([lb, k]) => (
                      <div key={k}>
                        <label style={lbl}>{lb}</label>
                        <input value={(af.addr_id as Record<string,string>)[k]} onChange={e => addAddr('addr_id')(k, e.target.value)} style={inp} />
                      </div>
                    ))}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
                    <p style={sec}>ที่อยู่ปัจจุบัน</p>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '12px', color: 'var(--text-muted)', cursor: 'pointer' }}>
                      <input type="checkbox" checked={af.addr_cur_same} onChange={e => setAf({ addr_cur_same: e.target.checked })} />
                      ที่อยู่เดียวกันในบัตรประชาชน
                    </label>
                  </div>
                  {!af.addr_cur_same && (
                    <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 10 }}>
                      {[['บ้านเลขที่','house'],['ถนน','road'],['ซอย','soi'],['หมู่บ้าน','moo'],['ตำบล/แขวง','sub'],['อำเภอ/เขต','district'],['จังหวัด','province'],['รหัสไปรษณีย์','zip']].map(([lb, k]) => (
                        <div key={k}>
                          <label style={lbl}>{lb}</label>
                          <input value={(af.addr_cur as Record<string,string>)[k]} onChange={e => addAddr('addr_cur')(k, e.target.value)} style={inp} />
                        </div>
                      ))}
                    </div>
                  )}
                </>)}

                {/* Step 3 — การศึกษา & ทักษะ */}
                {addStep === 3 && (<>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                      <p style={sec}>ประวัติการศึกษา</p>
                      <button type="button" onClick={() => setAf({ educations: [...af.educations, { level: '', institution: '', field: '', year: '' }] })}
                        style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '5px 12px', borderRadius: 7, border: '1px solid #d1d5db', background: '#fff', fontSize: '12px', color: '#374151', cursor: 'pointer' }}>
                        <Plus size={12} strokeWidth={2.5}/>
                        เพิ่มข้อมูลการศึกษา
                      </button>
                    </div>
                    {af.educations.length === 0 ? (
                      <p style={{ fontSize: '12px', color: 'var(--text-muted)', textAlign: 'center', padding: '16px 0' }}>ยังไม่มีข้อมูลการศึกษา คลิกปุ่มด้านบนเพื่อเพิ่มข้อมูล</p>
                    ) : (
                      af.educations.map((ed, i) => (
                        <div key={i} style={{ padding: '12px', background: '#f9fafb', borderRadius: 8, marginBottom: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 8 }}>
                            <div><label style={lbl}>ระดับการศึกษา</label><select value={ed.level} onChange={e => { const c = [...af.educations]; c[i].level = e.target.value; setAf({ educations: c }) }} style={inp}><option value="">เลือก</option>{['ประถมศึกษา','มัธยมศึกษา','ปวช.','ปวส.','ปริญญาตรี','ปริญญาโท','ปริญญาเอก'].map(l => <option key={l}>{l}</option>)}</select></div>
                            <div><label style={lbl}>ปีที่จบ</label><input value={ed.year} onChange={e => { const c = [...af.educations]; c[i].year = e.target.value; setAf({ educations: c }) }} placeholder="2565" style={inp} /></div>
                            <div><label style={lbl}>สถาบัน</label><input value={ed.institution} onChange={e => { const c = [...af.educations]; c[i].institution = e.target.value; setAf({ educations: c }) }} style={inp} /></div>
                            <div><label style={lbl}>สาขา/วิชาเอก</label><input value={ed.field} onChange={e => { const c = [...af.educations]; c[i].field = e.target.value; setAf({ educations: c }) }} style={inp} /></div>
                          </div>
                          <button type="button" onClick={() => setAf({ educations: af.educations.filter((_, j) => j !== i) })} style={{ alignSelf: 'flex-end', padding: '4px 10px', borderRadius: 6, border: '1px solid #fecaca', background: '#fef2f2', color: '#ef4444', fontSize: '11px', cursor: 'pointer' }}>ลบ</button>
                        </div>
                      ))
                    )}
                  </div>

                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                      <p style={sec}>ทักษะ</p>
                      <button type="button" onClick={() => setAf({ skills: [...af.skills, { name: '', level: 'ปานกลาง' }] })}
                        style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '5px 12px', borderRadius: 7, border: '1px solid #d1d5db', background: '#fff', fontSize: '12px', color: '#374151', cursor: 'pointer' }}>
                        <Plus size={12} strokeWidth={2.5}/>
                        เพิ่มทักษะ
                      </button>
                    </div>
                    {af.skills.length === 0 ? (
                      <p style={{ fontSize: '12px', color: 'var(--text-muted)', textAlign: 'center', padding: '16px 0' }}>ยังไม่มีข้อมูลทักษะ คลิกปุ่มด้านบนเพื่อเพิ่มข้อมูล</p>
                    ) : (
                      af.skills.map((sk, i) => (
                        <div key={i} style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr auto' : '1fr 140px auto', gap: 8, marginBottom: 8, alignItems: 'flex-end' }}>
                          <div><label style={lbl}>ชื่อทักษะ</label><input value={sk.name} onChange={e => { const c = [...af.skills]; c[i].name = e.target.value; setAf({ skills: c }) }} style={inp} /></div>
                          <div><label style={lbl}>ระดับ</label><select value={sk.level} onChange={e => { const c = [...af.skills]; c[i].level = e.target.value; setAf({ skills: c }) }} style={inp}>{['เบื้องต้น','ปานกลาง','ชำนาญ','เชี่ยวชาญ'].map(l => <option key={l}>{l}</option>)}</select></div>
                          <button type="button" onClick={() => setAf({ skills: af.skills.filter((_, j) => j !== i) })} style={{ padding: '8px', borderRadius: 7, border: '1px solid #fecaca', background: '#fef2f2', color: '#ef4444', cursor: 'pointer', marginBottom: 1 }} aria-label="ลบ"><X size={13}/></button>
                        </div>
                      ))
                    )}
                  </div>
                </>)}

                {/* Step 4 — การจ้างงาน */}
                {addStep === 4 && (<>
                  <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 12 }}>
                    <div>
                      <label style={lbl}>ประเภทพนักงาน</label>
                      <select value={af.emp_type} onChange={e => setAf({ emp_type: e.target.value })} style={inp}>
                        {['ประจำ','พาร์ทไทม์','สัญญาจ้าง','ฝึกงาน'].map(t => <option key={t}>{t}</option>)}
                      </select>
                    </div>
                    <div>
                      <label style={lbl}>สถานะ</label>
                      <input value={af.status} readOnly style={{ ...inp, background: '#f9fafb', color: '#374151' }} />
                    </div>
                    <div>
                      <label style={lbl}>วันที่เข้าทำงาน</label>
                      <input type="date" value={af.hired_at} onChange={e => setAf({ hired_at: e.target.value })} style={inp} />
                      <span style={{ display: 'block', fontSize: '0.68rem', color: '#94a3b8', marginTop: 3 }}>{fmtThaiDate(af.hired_at)}</span>
                    </div>
                    <div>
                      <label style={lbl}>เงินเดือน (บาท)</label>
                      <input type="number" value={af.salary} onChange={e => setAf({ salary: e.target.value })} placeholder="18000" style={inp} min="0" />
                    </div>
                    {groupsOn && <div>
                      <label style={lbl}>กลุ่ม (บริษัท)</label>
                      <select value={af.group_id}
                        onChange={e => setAf({ group_id: e.target.value, position_id: '' })}
                        style={inp}>
                        <option value="">— เลือกกลุ่ม —</option>
                        {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                      </select>
                    </div>}
                    <div>
                      <label style={lbl}>แผนก <span style={required}>*</span></label>
                      <select value={af.department}
                        onChange={e => {
                          const val = e.target.value
                          // เปลี่ยนแผนก → ถ้าตำแหน่งที่เลือกไว้ไม่อยู่ในแผนกใหม่แล้ว เคลียร์ทิ้ง กันข้อมูลขัดกัน
                          const stillValid = af.position_id && filterPositionsByDept(positions, val).some(p => p.id === af.position_id)
                          setAf({ department: val, ...(stillValid ? {} : { position_id: '' }) })
                          if (val) setAddErrors(er => ({ ...er, department: undefined }))
                        }}
                        style={{ ...inp, ...(addErrors.department ? { border: '1.5px solid #ef4444', background: '#fff5f5' } : {}) }}>
                        <option value="">เลือกแผนก</option>
                        {DEPARTMENTS.map(d => <option key={d} value={d}>{deptName(d)}</option>)}
                      </select>
                      {addErrors.department && <p style={{ fontSize: '11px', color: '#ef4444', margin: '3px 0 0' }}>{addErrors.department}</p>}
                    </div>
                    <div>
                      <label style={lbl}>ตำแหน่ง (ผังองค์กร)</label>
                      <select value={af.position_id}
                        onChange={e => {
                          const pos = positions.find(p => p.id === e.target.value)
                          // เลือกตำแหน่งก่อน → auto-fill ช่องแผนกด้านบนถ้าหาแผนกที่ตรงกันเจอ
                          const matched = pos ? matchLegacyDept(positionDivisionName(pos)) : undefined
                          setAf({ position_id: e.target.value, ...(matched ? { department: matched } : {}) })
                        }}
                        style={inp}>
                        <option value="">— ไม่ระบุ —</option>
                        {filterPositionsByDept(positions, af.department)
                          .filter(p => !af.group_id || p.department?.division?.group_id === af.group_id)
                          .map(p => <option key={p.id} value={p.id}>{positionLabel(p)}</option>)}
                      </select>
                    </div>
                    <div>
                      <label style={lbl}>สถานะพนักงาน (โควต้าวันหยุด)</label>
                      <select value={af.employee_status_type_id} onChange={e => setAf({ employee_status_type_id: e.target.value })} style={inp}>
                        <option value="">— ไม่ระบุ —</option>
                        {statusTypes.map(t => <option key={t.id} value={t.id}>{t.name} ({t.monthly_off_quota} วัน/เดือน)</option>)}
                      </select>
                    </div>
                    <div>
                      <label style={lbl}>สถานะบัญชี</label>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <input value={af.account_status} readOnly style={{ ...inp, flex: 1, background: '#f9fafb', color: '#374151' }} />
                        <button type="button" style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid #d1d5db', background: '#fff', fontSize: '11px', color: 'var(--text-muted)', cursor: 'pointer', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 5 }}>
                          <Clock size={12}/>
                          ดูประวัติ
                        </button>
                      </div>
                    </div>
                  </div>
                  <div>
                    <label style={lbl}>หมายเหตุ</label>
                    <textarea value={af.notes} onChange={e => setAf({ notes: e.target.value })} rows={4} placeholder="ระบุหมายเหตุเพิ่มเติม" style={{ ...inp, resize: 'vertical' }} />
                  </div>
                </>)}

                {/* Step 5 — สิทธิ์การใช้งาน */}
                {addStep === 5 && (<>
                  {/* รูปโปรไฟล์ */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '12px 14px', background: '#f9fafb', borderRadius: 10, border: '1px dashed #d1d5db' }}>
                    <div style={{ width: 48, height: 48, borderRadius: '50%', background: '#e5e7eb', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                      <User size={22} stroke="#9ca3af" strokeWidth={1.5}/>
                    </div>
                    <div>
                      <p style={{ fontSize: '12px', fontWeight: 600, color: '#374151', margin: '0 0 5px' }}>รูปโปรไฟล์ <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(ไม่บังคับ)</span></p>
                      <button type="button" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '5px 12px', borderRadius: 7, border: '1px solid #d1d5db', background: '#fff', fontSize: '12px', color: '#374151', cursor: 'pointer' }}>
                        <Upload size={12}/>อัปโหลดรูป
                      </button>
                      <span style={{ fontSize: '11px', color: 'var(--text-muted)', display: 'block', marginTop: 3 }}>JPG, PNG ≤ 5MB</span>
                    </div>
                  </div>

                  <p style={sec}>สิทธิ์การเข้าถึงตามสาขา</p>
                  <div style={{ border: '1px solid #e5e7eb', borderRadius: 10, padding: '14px' }}>
                    <p style={{ fontSize: '13px', fontWeight: 600, color: '#374151', margin: '0 0 10px' }}>เพิ่มสาขาใหม่</p>
                    <div>
                      <label style={lbl}>เลือกสาขา</label>
                      <select defaultValue=""
                        onChange={e => {
                          if (!e.target.value) return
                          const br = branches.find(b => b.id === e.target.value)
                          if (!br) return
                          if (af.branch_accesses.some(a => a.branch_id === br.id)) return
                          setAf({ branch_accesses: [...af.branch_accesses, { branch_id: br.id, branch_name: br.name }] })
                          e.target.value = ''
                        }}
                        style={inp}>
                        <option value="">เลือกสาขา...</option>
                        {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                      </select>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 8, padding: '10px 12px', fontSize: '12px', color: '#15803d', lineHeight: 1.55 }}>
                    <Smartphone size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                    <span><strong>ขั้นตอนถัดไป</strong> — หลังบันทึก ระบบจะส่งลิงก์ยืนยัน Line ให้พนักงาน พนักงานต้องกดลิงก์ก่อนจึงจะเช็คอินได้</span>
                  </div>

                  {af.branch_accesses.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '24px 0', color: 'var(--text-muted)' }}>
                      <Building2 size={36} stroke="#d1d5db" strokeWidth={1.5} style={{ display: 'block', margin: '0 auto 8px' }}/>
                      <p style={{ fontSize: '13px', margin: 0 }}>ยังไม่มีสาขาที่เข้าถึงได้</p>
                      <p style={{ fontSize: '11px', margin: '4px 0 0' }}>เลือกสาขาด้านบนเพื่อเริ่มต้น</p>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {af.branch_accesses.map((a, i) => (
                        <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', background: '#f9fafb', borderRadius: 8, border: '1px solid #e5e7eb' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <div style={{ width: 8, height: 8, borderRadius: '50%', background: '#16a34a' }} />
                            <span style={{ fontSize: '13px', color: '#374151', fontWeight: 500 }}>{a.branch_name}</span>
                          </div>
                          <button type="button" onClick={() => setAf({ branch_accesses: af.branch_accesses.filter((_, j) => j !== i) })} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 4 }} aria-label="ลบ"><X size={14}/></button>
                        </div>
                      ))}
                    </div>
                  )}
                </>)}
              </div>

              {/* Footer */}
              <div style={{ padding: '12px 20px', borderTop: '1px solid #E6ECF4', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
                <button onClick={addStep === 1 ? () => setModal(null) : () => setAddStep(s => s - 1)}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '9px 16px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', color: '#374151', fontSize: '13px', cursor: 'pointer' }}>
                  {addStep === 1 ? 'ยกเลิก' : (<><ChevronLeft size={13}/> ย้อนกลับ</>)}
                </button>

                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  {addStep > 1 && (
                    <button onClick={() => setModal(null)} style={{ padding: '9px 16px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', color: '#374151', fontSize: '13px', cursor: 'pointer' }}>ยกเลิก</button>
                  )}
                  {addStep < 5 ? (
                    <button onClick={() => {
                      if (addStep === 1) {
                        const errs: { first_name?: string; last_name?: string; nickname?: string } = {}
                        if (!af.first_name.trim()) errs.first_name = 'กรุณากรอกชื่อจริง'
                        if (!af.last_name.trim()) errs.last_name = 'กรุณากรอกนามสกุล'
                        if (!af.nickname.trim()) errs.nickname = 'กรุณากรอกชื่อเล่น'
                        if (Object.keys(errs).length) { setAddErrors(er => ({ ...er, ...errs })); return }
                        setAddErrors(er => ({ ...er, first_name: undefined, last_name: undefined, nickname: undefined }))
                      }
                      if (addStep === 4) {
                        if (!af.department) { setAddErrors(er => ({ ...er, department: 'กรุณาเลือกแผนก' })); return }
                        setAddErrors(er => ({ ...er, department: undefined }))
                      }
                      setAddStep(s => s + 1)
                    }}
                      style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '9px 20px', borderRadius: 8, border: 'none', background: '#244B83', color: '#fff', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}>
                      ถัดไป <ChevronRight size={13}/>
                    </button>
                  ) : (
                    <button onClick={handleAddSave} disabled={saving}
                      style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '9px 20px', borderRadius: 8, border: 'none', background: '#244B83', color: '#fff', fontSize: '13px', fontWeight: 600, cursor: saving ? 'not-allowed' : 'pointer', opacity: saving ? 0.7 : 1 }}>
                      {saving ? 'กำลังบันทึก...' : (<><Check size={13} strokeWidth={2.5}/> บันทึก</>)}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ── Edit Modal ── */}
      {modal === 'edit' && (
        <div style={sheetOverlay} onClick={() => setModal(null)}>
          <div style={sheetBox} onClick={ev => ev.stopPropagation()}>
            <div style={{ padding: '14px 20px 12px', borderBottom: '1px solid #E6ECF4', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <p style={{ fontWeight: 700, fontSize: '16px', color: '#111827', margin: 0 }}>
                แก้ไข: {editTarget?.first_name} {editTarget?.last_name}
              </p>
              <button onClick={() => setModal(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', lineHeight: 1 }} aria-label="ปิด"><X size={18}/></button>
            </div>
            <div style={{ padding: '16px 20px 20px', display: 'flex', flexDirection: 'column', gap: 14, overflowY: 'auto', flex: 1 }}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSave() } }}>
              <div style={{ background: '#f8fafc', border: '1px dashed #cbd5e1', borderRadius: 8, padding: '9px 14px', display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: '12px', color: '#64748b', fontWeight: 600 }}>รหัสพนักงาน</span>
                <span style={{ fontSize: '13px', fontFamily: 'monospace', color: '#1e293b', fontWeight: 700 }}>{editTarget?.employee_code}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '3fr 2fr', gap: 12 }}>
                <div><label style={label}>ชื่อ - สกุล</label><input autoFocus value={form.full_name} onChange={e => setForm(f => ({ ...f, full_name: e.target.value }))} placeholder="เช่น สมชาย ใจดี" style={input} /></div>
                <div><label style={label}>ชื่อเล่น</label><input value={form.nickname} onChange={e => setForm(f => ({ ...f, nickname: e.target.value }))} placeholder="เช่น บาส, ฟ้า" style={input} /></div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div><label style={label}>แผนก</label><select value={form.department} onChange={e => {
                  const val = e.target.value
                  const stillValid = form.position_id && filterPositionsByDept(positions, val).some(p => p.id === form.position_id)
                  setForm(f => ({ ...f, department: val, ...(stillValid ? {} : { position_id: '' }) }))
                }} style={input}><option value="">เลือกแผนก</option>{DEPARTMENTS.map(d => <option key={d} value={d}>{deptName(d)}</option>)}</select></div>
                <div><label style={label}>เบอร์โทร</label><input value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} placeholder="0XXXXXXXXX" style={input} inputMode="tel" /></div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div><label style={label}>สาขา</label><select value={form.branch_id} onChange={e => setForm(f => ({ ...f, branch_id: e.target.value, extra_branch_ids: f.extra_branch_ids.filter(id => id !== e.target.value) }))} style={input}><option value="">เลือกสาขา</option>{branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
                <div><label style={label}>วันที่เข้าทำงาน</label><input type="date" value={form.hired_at} onChange={e => setForm(f => ({ ...f, hired_at: e.target.value }))} style={input} /><span style={{ display: 'block', fontSize: '0.68rem', color: '#94a3b8', marginTop: 3 }}>{fmtThaiDate(form.hired_at)}</span></div>
              </div>
              {branches.length > 1 && (
                <div>
                  <label style={label}>สาขาเสริม <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(เช็คอิน/ขึ้นในรายงานของสาขาที่เลือกได้ด้วย นอกเหนือจากสาขาหลัก)</span></label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {branches.filter(b => b.id !== form.branch_id).map(b => {
                      const checked = form.extra_branch_ids.includes(b.id)
                      return (
                        <label key={b.id} style={{
                          display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: 8,
                          border: `1px solid ${checked ? '#244B83' : '#e5e7eb'}`, background: checked ? '#F4F6F9' : '#fff',
                          fontSize: 13, color: checked ? '#131C45' : '#374151', cursor: 'pointer', fontWeight: checked ? 700 : 500,
                        }}>
                          <input type="checkbox" checked={checked} onChange={e => setForm(f => ({
                            ...f,
                            extra_branch_ids: e.target.checked ? [...f.extra_branch_ids, b.id] : f.extra_branch_ids.filter(id => id !== b.id),
                          }))} style={{ margin: 0 }} />
                          {b.name}
                        </label>
                      )
                    })}
                  </div>
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  <label style={label}>ตำแหน่ง (ผังองค์กร)</label>
                  <select value={form.position_id} onChange={e => {
                    const pos = positions.find(p => p.id === e.target.value)
                    const matched = pos ? matchLegacyDept(positionDivisionName(pos)) : undefined
                    setForm(f => ({ ...f, position_id: e.target.value, ...(matched ? { department: matched } : {}) }))
                  }} style={input}>
                    <option value="">— ไม่ระบุ —</option>
                    {filterPositionsByDept(positions, form.department).map(p => <option key={p.id} value={p.id}>{positionLabel(p)}</option>)}
                  </select>
                </div>
                <div>
                  <label style={label}>สถานะพนักงาน (โควต้าวันหยุด)</label>
                  <select value={form.employee_status_type_id} onChange={e => setForm(f => ({ ...f, employee_status_type_id: e.target.value }))} style={input}>
                    <option value="">— ไม่ระบุ —</option>
                    {statusTypes.map(t => <option key={t.id} value={t.id}>{t.name} ({t.monthly_off_quota} วัน/เดือน)</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label style={label}>โหมดจองวันหยุด</label>
                <select value={form.weekly_off_mode} onChange={e => setForm(f => ({ ...f, weekly_off_mode: e.target.value as any }))} style={input}>
                  <option value="WEEKLY">{WEEKLY_OFF_MODE_LABEL.WEEKLY}</option>
                  <option value="MONTHLY_BATCH">{WEEKLY_OFF_MODE_LABEL.MONTHLY_BATCH}</option>
                </select>
              </div>
              {editTarget && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label style={label}>สิทธิ์จองวันหยุด (รายคน)</label>
                    <select value={form.booking_override} onChange={e => setForm(f => ({ ...f, booking_override: e.target.value as OverrideVal }))} style={input}>
                      <option value="">ใช้ค่าจากผังองค์กร</option>
                      <option value="on">เปิด — จองได้</option>
                      <option value="off">ปิด — จองไม่ได้</option>
                    </select>
                  </div>
                  <div>
                    <label style={label}>สิทธิ์การลา (รายคน)</label>
                    <select value={form.leave_override} onChange={e => setForm(f => ({ ...f, leave_override: e.target.value as OverrideVal }))} style={input}>
                      <option value="">ใช้ค่าจากผังองค์กร</option>
                      <option value="on">เปิด — ลาได้</option>
                      <option value="off">ปิด — ลาไม่ได้</option>
                    </select>
                  </div>
                  <div>
                    <label style={label}>ปรับเงินเมื่อเช็คอินสาย (รายคน)</label>
                    <select value={form.late_fine_override} onChange={e => setForm(f => ({ ...f, late_fine_override: e.target.value as OverrideVal }))} style={input}>
                      <option value="">ใช้ค่าจากผังองค์กร/สาขา</option>
                      <option value="on">ปรับเงิน</option>
                      <option value="off">ไม่ปรับเงิน</option>
                    </select>
                  </div>
                  <div>
                    <label style={label}>ปรับเงินเมื่อขาดงาน (รายคน)</label>
                    <select value={form.absent_fine_override} onChange={e => setForm(f => ({ ...f, absent_fine_override: e.target.value as OverrideVal }))} style={input}>
                      <option value="">ใช้ค่าจากผังองค์กร/สาขา</option>
                      <option value="on">ปรับเงิน</option>
                      <option value="off">ไม่ปรับเงิน</option>
                    </select>
                  </div>
                </div>
              )}
              <div>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: '14px', color: '#374151', cursor: 'pointer' }}>
                  <input type="checkbox" checked={form.checkin_exempt}
                    onChange={e => setForm(f => ({ ...f, checkin_exempt: e.target.checked }))}
                    style={{ width: 16, height: 16, cursor: 'pointer', marginTop: 2 }} />
                  <span>ไม่ต้องเช็คอิน (เช่น ผู้บริหาร) — ไม่นับเป็น "ยังไม่เช็ค / ขาด / สาย" ใน Dashboard เช็คอิน และรายงาน · ถ้ามาเช็คอินเองยังบันทึกได้ตามปกติ</span>
                </label>
              </div>
              {editTarget && (
                <div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '14px', color: '#374151', cursor: 'pointer' }}>
                    <input type="checkbox" checked={form.offsite_checkin_enabled}
                      onChange={e => setForm(f => ({ ...f, offsite_checkin_enabled: e.target.checked }))}
                      style={{ width: 16, height: 16, cursor: 'pointer' }} />
                    สิทธิ์เช็คอินนอกสถานที่ (GPS) — ปิดเป็นค่าเริ่มต้น ต้องเปิดให้ทีละคน
                  </label>
                </div>
              )}
              {editTarget && (
                <div>
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: '14px', color: '#374151', cursor: 'pointer' }}>
                    <input type="checkbox" checked={form.gps_checkin_enabled}
                      onChange={e => setForm(f => ({ ...f, gps_checkin_enabled: e.target.checked }))}
                      style={{ width: 16, height: 16, cursor: 'pointer', marginTop: 2 }} />
                    <span>สิทธิ์เช็คอิน/เช็คเอาต์ด้วยพิกัดแทนสแกน QR (กรณีสแกนไม่ได้) — ปิดเป็นค่าเริ่มต้น · ต้องตั้งพิกัดสาขาไว้ก่อน และพนักงานต้องอยู่ในรัศมีสาขาจริง</span>
                  </label>
                </div>
              )}
              {editTarget && (
                <div style={{ background: editTarget.line_user_id ? '#f0fdf4' : '#fef9f0', borderRadius: 8, padding: '10px 14px', fontSize: '0.82rem', color: editTarget.line_user_id ? '#15803d' : '#92400e' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Smartphone size={14}/>Line: {editTarget.line_user_id ? `ผูกแล้ว (${editTarget.line_user_id.slice(0, 12)}...)` : 'ยังไม่ผูก — พนักงานต้องยืนยันตัวตนผ่าน LIFF'}</span>
                </div>
              )}

              {/* ── ข้อมูลส่วนตัวเพิ่มเติม (feedback 2026-09-23) — เดิมมอดัลแก้ไขไม่มีช่อง
                  พวกนี้เลย ทำให้แก้ไขพนักงานแล้วข้อมูลส่วนตัวหายหมด (ต่างจากตอนเพิ่มที่มีครบ) ── */}
              <button type="button" onClick={() => setShowEditOptional(v => !v)}
                style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: '1px solid #e5e7eb', borderRadius: 8, padding: '7px 12px', fontSize: '12px', color: 'var(--text-muted)', cursor: 'pointer', width: '100%', justifyContent: 'center' }}>
                {showEditOptional ? '▲ ซ่อนข้อมูลส่วนตัวเพิ่มเติม' : '▼ ข้อมูลส่วนตัวเพิ่มเติม (บัตร, ที่อยู่, การศึกษา, ทักษะ, เงินเดือน...)'}
              </button>

              {showEditOptional && (() => {
                const inp: React.CSSProperties = { ...input, padding: '9px 12px', fontSize: '13px' }
                const lbl: React.CSSProperties = { ...label, fontSize: '12px', marginBottom: 4 }
                const sec: React.CSSProperties = { fontSize: '13px', fontWeight: 700, color: '#374151', marginBottom: 10 }
                const setAddr = (which: 'addr_id' | 'addr_cur') => (k: string, v: string) =>
                  setForm(f => ({ ...f, [which]: { ...(f[which] as Record<string,string>), [k]: v } }))

                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingTop: 4, borderTop: '1px dashed #e5e7eb' }}>
                    {/* คำนำหน้า / อีเมล / เลขบัตร / วันเกิด / หมู่เลือด / เบอร์สำรอง */}
                    <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '130px 1fr', gap: 10 }}>
                      <div>
                        <label style={lbl}>คำนำหน้า</label>
                        <select value={form.prefix} onChange={e => setForm(f => ({ ...f, prefix: e.target.value }))} style={inp}>
                          <option value="">เลือกคำนำหน้า</option>
                          <option>นาย</option><option>นาง</option><option>นางสาว</option>
                        </select>
                      </div>
                      <div>
                        <label style={lbl}>อีเมล</label>
                        <input type="email" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} placeholder="example@email.com" style={inp} />
                      </div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 10 }}>
                      <div>
                        <label style={lbl}>เลขบัตรประชาชน</label>
                        <input value={form.id_card} onChange={e => setForm(f => ({ ...f, id_card: e.target.value }))} placeholder="X-XXXX-XXXXX-XX-X" style={inp} maxLength={17} />
                      </div>
                      <div>
                        <label style={lbl}>เบอร์ติดต่อสำรอง</label>
                        <input value={form.phone_alt} onChange={e => setForm(f => ({ ...f, phone_alt: e.target.value }))} placeholder="08XXXXXXXX" style={inp} inputMode="tel" />
                      </div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 10 }}>
                      <div>
                        <label style={lbl}>วันเกิด</label>
                        <input type="date" value={form.birthdate} onChange={e => setForm(f => ({ ...f, birthdate: e.target.value }))} style={inp} />
                        <span style={{ display: 'block', fontSize: '0.68rem', color: '#94a3b8', marginTop: 3 }}>{fmtThaiDate(form.birthdate)}</span>
                      </div>
                      <div>
                        <label style={lbl}>หมู่เลือด</label>
                        <select value={form.blood_type} onChange={e => setForm(f => ({ ...f, blood_type: e.target.value }))} style={inp}>
                          <option value="">เลือกหมู่เลือด</option>
                          {['A','B','AB','O'].map(b => <option key={b}>{b}</option>)}
                        </select>
                      </div>
                    </div>

                    {/* ผู้ติดต่อฉุกเฉิน */}
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                        <p style={sec}>ผู้ติดต่อฉุกเฉิน</p>
                        <button type="button" onClick={() => setForm(f => ({ ...f, emergency_contacts: [...f.emergency_contacts, { name: '', relation: '', phone: '' }] }))}
                          style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '5px 12px', borderRadius: 7, border: '1px solid #d1d5db', background: '#fff', fontSize: '12px', color: '#374151', cursor: 'pointer' }}>
                          <Plus size={12} strokeWidth={2.5}/>
                          เพิ่มผู้ติดต่อฉุกเฉิน
                        </button>
                      </div>
                      {form.emergency_contacts.length === 0 ? (
                        <p style={{ fontSize: '12px', color: 'var(--text-muted)', textAlign: 'center', padding: '12px 0' }}>ยังไม่มีผู้ติดต่อฉุกเฉิน</p>
                      ) : (
                        form.emergency_contacts.map((ec, i) => (
                          <div key={i} style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : '1fr 100px 1fr auto', gap: 8, marginBottom: 8, alignItems: 'flex-end' }}>
                            <div><label style={lbl}>ชื่อ</label><input value={ec.name} onChange={e => { const c = [...form.emergency_contacts]; c[i] = { ...c[i], name: e.target.value }; setForm(f => ({ ...f, emergency_contacts: c })) }} style={inp} /></div>
                            <div><label style={lbl}>ความสัมพันธ์</label><input value={ec.relation} onChange={e => { const c = [...form.emergency_contacts]; c[i] = { ...c[i], relation: e.target.value }; setForm(f => ({ ...f, emergency_contacts: c })) }} style={inp} /></div>
                            <div><label style={lbl}>เบอร์โทร</label><input value={ec.phone} onChange={e => { const c = [...form.emergency_contacts]; c[i] = { ...c[i], phone: e.target.value }; setForm(f => ({ ...f, emergency_contacts: c })) }} style={inp} /></div>
                            <button type="button" onClick={() => setForm(f => ({ ...f, emergency_contacts: f.emergency_contacts.filter((_, j) => j !== i) }))} style={{ padding: '8px', borderRadius: 7, border: '1px solid #fecaca', background: '#fef2f2', color: '#ef4444', cursor: 'pointer', marginBottom: 1 }} aria-label="ลบ"><X size={13}/></button>
                          </div>
                        ))
                      )}
                    </div>

                    {/* ที่อยู่ */}
                    <div>
                      <p style={sec}>ที่อยู่ตามบัตรประชาชน</p>
                      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 10 }}>
                        {[['บ้านเลขที่','house'],['ถนน','road'],['ซอย','soi'],['หมู่บ้าน','moo'],['ตำบล/แขวง','sub'],['อำเภอ/เขต','district'],['จังหวัด','province'],['รหัสไปรษณีย์','zip']].map(([lb, k]) => (
                          <div key={k}>
                            <label style={lbl}>{lb}</label>
                            <input value={(form.addr_id as Record<string,string>)[k]} onChange={e => setAddr('addr_id')(k, e.target.value)} style={inp} />
                          </div>
                        ))}
                      </div>
                    </div>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                        <p style={sec}>ที่อยู่ปัจจุบัน</p>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '12px', color: 'var(--text-muted)', cursor: 'pointer' }}>
                          <input type="checkbox" checked={form.addr_cur_same} onChange={e => setForm(f => ({ ...f, addr_cur_same: e.target.checked }))} />
                          ที่อยู่เดียวกันในบัตรประชาชน
                        </label>
                      </div>
                      {!form.addr_cur_same && (
                        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 10 }}>
                          {[['บ้านเลขที่','house'],['ถนน','road'],['ซอย','soi'],['หมู่บ้าน','moo'],['ตำบล/แขวง','sub'],['อำเภอ/เขต','district'],['จังหวัด','province'],['รหัสไปรษณีย์','zip']].map(([lb, k]) => (
                            <div key={k}>
                              <label style={lbl}>{lb}</label>
                              <input value={(form.addr_cur as Record<string,string>)[k]} onChange={e => setAddr('addr_cur')(k, e.target.value)} style={inp} />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* การศึกษา */}
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                        <p style={sec}>ประวัติการศึกษา</p>
                        <button type="button" onClick={() => setForm(f => ({ ...f, educations: [...f.educations, { level: '', institution: '', field: '', year: '' }] }))}
                          style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '5px 12px', borderRadius: 7, border: '1px solid #d1d5db', background: '#fff', fontSize: '12px', color: '#374151', cursor: 'pointer' }}>
                          <Plus size={12} strokeWidth={2.5}/>
                          เพิ่มข้อมูลการศึกษา
                        </button>
                      </div>
                      {form.educations.length === 0 ? (
                        <p style={{ fontSize: '12px', color: 'var(--text-muted)', textAlign: 'center', padding: '16px 0' }}>ยังไม่มีข้อมูลการศึกษา คลิกปุ่มด้านบนเพื่อเพิ่มข้อมูล</p>
                      ) : (
                        form.educations.map((ed, i) => (
                          <div key={i} style={{ padding: '12px', background: '#f9fafb', borderRadius: 8, marginBottom: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
                            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 8 }}>
                              <div><label style={lbl}>ระดับการศึกษา</label><select value={ed.level} onChange={e => { const c = [...form.educations]; c[i] = { ...c[i], level: e.target.value }; setForm(f => ({ ...f, educations: c })) }} style={inp}><option value="">เลือก</option>{['ประถมศึกษา','มัธยมศึกษา','ปวช.','ปวส.','ปริญญาตรี','ปริญญาโท','ปริญญาเอก'].map(l => <option key={l}>{l}</option>)}</select></div>
                              <div><label style={lbl}>ปีที่จบ</label><input value={ed.year} onChange={e => { const c = [...form.educations]; c[i] = { ...c[i], year: e.target.value }; setForm(f => ({ ...f, educations: c })) }} placeholder="2565" style={inp} /></div>
                              <div><label style={lbl}>สถาบัน</label><input value={ed.institution} onChange={e => { const c = [...form.educations]; c[i] = { ...c[i], institution: e.target.value }; setForm(f => ({ ...f, educations: c })) }} style={inp} /></div>
                              <div><label style={lbl}>สาขา/วิชาเอก</label><input value={ed.field} onChange={e => { const c = [...form.educations]; c[i] = { ...c[i], field: e.target.value }; setForm(f => ({ ...f, educations: c })) }} style={inp} /></div>
                            </div>
                            <button type="button" onClick={() => setForm(f => ({ ...f, educations: f.educations.filter((_, j) => j !== i) }))} style={{ alignSelf: 'flex-end', padding: '4px 10px', borderRadius: 6, border: '1px solid #fecaca', background: '#fef2f2', color: '#ef4444', fontSize: '11px', cursor: 'pointer' }}>ลบ</button>
                          </div>
                        ))
                      )}
                    </div>

                    {/* ทักษะ */}
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                        <p style={sec}>ทักษะ</p>
                        <button type="button" onClick={() => setForm(f => ({ ...f, skills: [...f.skills, { name: '', level: 'ปานกลาง' }] }))}
                          style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '5px 12px', borderRadius: 7, border: '1px solid #d1d5db', background: '#fff', fontSize: '12px', color: '#374151', cursor: 'pointer' }}>
                          <Plus size={12} strokeWidth={2.5}/>
                          เพิ่มทักษะ
                        </button>
                      </div>
                      {form.skills.length === 0 ? (
                        <p style={{ fontSize: '12px', color: 'var(--text-muted)', textAlign: 'center', padding: '16px 0' }}>ยังไม่มีข้อมูลทักษะ คลิกปุ่มด้านบนเพื่อเพิ่มข้อมูล</p>
                      ) : (
                        form.skills.map((sk, i) => (
                          <div key={i} style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr auto' : '1fr 140px auto', gap: 8, marginBottom: 8, alignItems: 'flex-end' }}>
                            <div><label style={lbl}>ชื่อทักษะ</label><input value={sk.name} onChange={e => { const c = [...form.skills]; c[i] = { ...c[i], name: e.target.value }; setForm(f => ({ ...f, skills: c })) }} style={inp} /></div>
                            <div><label style={lbl}>ระดับ</label><select value={sk.level} onChange={e => { const c = [...form.skills]; c[i] = { ...c[i], level: e.target.value }; setForm(f => ({ ...f, skills: c })) }} style={inp}>{['เบื้องต้น','ปานกลาง','ชำนาญ','เชี่ยวชาญ'].map(l => <option key={l}>{l}</option>)}</select></div>
                            <button type="button" onClick={() => setForm(f => ({ ...f, skills: f.skills.filter((_, j) => j !== i) }))} style={{ padding: '8px', borderRadius: 7, border: '1px solid #fecaca', background: '#fef2f2', color: '#ef4444', cursor: 'pointer', marginBottom: 1 }} aria-label="ลบ"><X size={13}/></button>
                          </div>
                        ))
                      )}
                    </div>

                    {/* ประเภทการจ้าง / เงินเดือน */}
                    <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 12 }}>
                      <div>
                        <label style={lbl}>ประเภทการจ้าง</label>
                        <select value={form.emp_type} onChange={e => setForm(f => ({ ...f, emp_type: e.target.value }))} style={inp}>
                          <option value="">— ไม่ระบุ —</option>
                          {['ประจำ', 'ชั่วคราว', 'พาร์ทไทม์', 'สัญญาจ้าง', 'ทดลองงาน'].map(t => <option key={t}>{t}</option>)}
                        </select>
                      </div>
                      <div>
                        <label style={lbl}>เงินเดือน (บาท)</label>
                        <input type="number" value={form.salary} onChange={e => setForm(f => ({ ...f, salary: e.target.value }))} placeholder="18000" style={inp} min="0" />
                      </div>
                    </div>

                    <div>
                      <label style={lbl}>หมายเหตุ</label>
                      <textarea value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} rows={4} placeholder="ระบุหมายเหตุเพิ่มเติม" style={{ ...inp, resize: 'vertical' }} />
                    </div>
                  </div>
                )
              })()}
            </div>
            <div style={{ padding: '12px 20px', borderTop: '1px solid #E6ECF4', display: 'flex', gap: 10, justifyContent: 'flex-end', flexShrink: 0 }}>
              <button onClick={() => setModal(null)} style={{ padding: '10px 22px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', fontSize: '14px', cursor: 'pointer', color: '#374151' }}>ยกเลิก</button>
              <button onClick={handleSave} disabled={saving} style={{ padding: '10px 28px', borderRadius: 8, border: 'none', background: '#244B83', color: '#fff', fontSize: '14px', fontWeight: 700, cursor: 'pointer', opacity: saving ? 0.7 : 1 }}>
                {saving ? 'กำลังบันทึก...' : 'บันทึก'}
              </button>
            </div>
          </div>
        </div>
      )}

      {fullExportOpen && (
        <ConfirmDialog
          title="Export ข้อมูลพนักงาน"
          message={
            <span style={{ display: 'block', textAlign: 'left' }}>
              <span style={{ display: 'block', marginBottom: 8 }}>เลือกว่าจะส่งออกใคร (ตัวกรองตั้งได้ที่แถบกรองบนหน้ารายชื่อ — สาขา แผนก สถานะ ฯลฯ):</span>
              {([
                ['filtered', `ตามตัวกรองที่เลือกอยู่ — ${filtered.length} คน`, activeFilterLabels.length ? activeFilterLabels.join(' · ') : 'ยังไม่ได้ตั้งตัวกรอง (เท่ากับทุกคน)'],
                ['all', `ทุกคน ไม่สนตัวกรอง — ${employees.length} คน`, 'รวมคนที่ลาออก/ไม่ใช้งาน'],
              ] as const).map(([v, label, sub]) => (
                <label key={v} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '7px 9px', marginBottom: 6, borderRadius: 9, border: `1.5px solid ${fullExportScope === v ? '#244B83' : '#e2e8f0'}`, background: fullExportScope === v ? '#F4F6F9' : '#fff', cursor: 'pointer' }}>
                  <input type="radio" name="full-export-scope" checked={fullExportScope === v} onChange={() => setFullExportScope(v)} style={{ marginTop: 3 }} />
                  <span><b style={{ color: '#1e293b' }}>{label}</b><span style={{ display: 'block', fontSize: '12px', color: '#64748b' }}>{sub}</span></span>
                </label>
              ))}
              <span style={{ display: 'block', marginTop: 8 }}>ไฟล์มีข้อมูลส่วนบุคคลครบทุกช่อง เช่น เลขบัตรประชาชน เงินเดือน ที่อยู่ และผู้ติดต่อฉุกเฉิน — เก็บไว้ในที่ปลอดภัยและอย่าส่งต่อโดยไม่จำเป็น (PDPA)</span>
            </span>
          }
          confirmLabel="ดาวน์โหลดไฟล์"
          variant="warning"
          onConfirm={exportFullCsv}
          onCancel={() => setFullExportOpen(false)}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="ลบพนักงาน?"
          message={`"${deleteTarget.first_name} ${deleteTarget.last_name}" (${deleteTarget.employee_code}) จะถูกลบออกจากระบบ`}
          confirmLabel="ลบพนักงาน"
          variant="danger"
          onConfirm={handleDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}

      {statusModalTarget && (
        <ChangeStatusModal
          employee={statusModalTarget}
          onClose={() => setStatusModalTarget(null)}
          onSaved={() => qc.invalidateQueries({ queryKey: ['employees'] })}
        />
      )}
    </div>
  )
}

// ─── Change Status Modal ────────────────────────────────────────────────────
function ChangeStatusModal({ employee, onClose, onSaved }: {
  employee: ApiEmployee; onClose: () => void; onSaved: () => void
}) {
  const { showToast } = useToast()
  const isMobile = useIsMobile()
  const qc = useQueryClient()
  const [newStatus, setNewStatus] = useState<EmployeeStatusValue>(employee.status)
  const [reason, setReason] = useState('')
  const todayYmd = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)   // วันนี้ตามปฏิทินไทย
  const [effectiveDate, setEffectiveDate] = useState(todayYmd)
  const [showHistory, setShowHistory] = useState(false)

  const historyQ = useQuery<StatusLogEntry[]>({
    queryKey: ['employee', employee.id, 'status-history'],
    queryFn: () => api.get(`/api/v1/admin/employees/${employee.id}/status-history`).then(r => r.data.data),
    enabled: showHistory,
  })

  const saveMutation = useMutation({
    mutationFn: () => api.patch(`/api/v1/admin/employees/${employee.id}/status`, { status: newStatus, reason: reason.trim(), ...(newStatus !== 'ACTIVE' ? { effective_date: effectiveDate } : {}) }),
    onSuccess: () => {
      showToast('success', `เปลี่ยนสถานะ "${employee.first_name} ${employee.last_name}" เป็น "${STATUS_CFG[newStatus].label}" แล้ว`)
      onSaved(); onClose()
    },
    onError: (e: any) => showToast('error', e?.response?.data?.error?.message ?? 'เปลี่ยนสถานะไม่สำเร็จ'),
  })

  function handleSubmit() {
    if (!reason.trim()) { showToast('error', 'กรุณาระบุหมายเหตุ'); return }
    if (newStatus !== 'ACTIVE' && (!effectiveDate || effectiveDate > todayYmd)) { showToast('error', 'เลือกวันที่มีผลไม่เกินวันนี้'); return }
    saveMutation.mutate()
  }

  const overlay: React.CSSProperties = {
    position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 300,
    display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center',
  }
  const box: React.CSSProperties = {
    background: '#fff', borderRadius: isMobile ? '20px 20px 0 0' : 16,
    width: isMobile ? '100%' : 480, maxWidth: '96vw',
    maxHeight: isMobile ? '92vh' : 'min(88vh, 700px)', overflowY: 'auto',
    boxShadow: '0 20px 60px rgba(0,0,0,0.18)',
  }
  const fieldLabel: React.CSSProperties = { display: 'block', fontSize: '13px', fontWeight: 600, color: '#374151', marginBottom: 6 }

  return (
    <div style={overlay} onClick={onClose}>
      <div style={box} onClick={ev => ev.stopPropagation()}>
        <div style={{ padding: '18px 20px 14px', borderBottom: '1px solid #E6ECF4', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <p style={{ fontWeight: 700, fontSize: '16px', color: '#111827', margin: '0 0 2px' }}>เปลี่ยนสถานะบัญชีพนักงาน</p>
            <p style={{ fontSize: '12px', color: 'var(--text-muted)', margin: 0 }}>เปลี่ยนสถานะบัญชีพนักงาน โดยต้องระบุหมายเหตุทุกครั้ง</p>
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', lineHeight: 1 }} aria-label="ปิด"><X size={18}/></button>
        </div>

        <div style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Employee info card */}
          <div style={{ background: '#f8fafc', border: '1px solid #E6ECF4', borderRadius: 10, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '13px', fontWeight: 600, color: '#374151' }}>
              <User size={14} color="var(--text-muted)" />
              {employee.employee_code} — {employee.first_name} {employee.last_name}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '12px', color: 'var(--text-muted)' }}>
              สถานะปัจจุบัน:
              <span style={{ background: STATUS_CFG[employee.status].bg, color: STATUS_CFG[employee.status].color, borderRadius: 99, padding: '2px 10px', fontWeight: 700, fontSize: '12px' }}>
                {STATUS_CFG[employee.status].label}
              </span>
              {leftOnText(employee) && <span>{employee.status === 'INACTIVE' ? 'มีผลตั้งแต่' : 'วันทำงานสุดท้าย'} <b style={{ color: '#374151' }}>{leftOnText(employee)}</b></span>}
            </div>
          </div>

          {/* New status select */}
          <div>
            <label style={fieldLabel}>สถานะใหม่ <span style={required}>*</span></label>
            <select value={newStatus} onChange={e => setNewStatus(e.target.value as EmployeeStatusValue)} style={input}>
              {Object.entries(STATUS_CFG).map(([v, cfg]) => (
                <option key={v} value={v}>● {cfg.label}</option>
              ))}
            </select>
          </div>

          {/* วันที่มีผล — สถานะที่ไม่ใช่ "ใช้งาน" (ลาออก/เลิกจ้าง/ไม่ใช้งาน) เลือกย้อนหลังได้ */}
          {newStatus !== 'ACTIVE' && (
            <div>
              <label style={fieldLabel}>{newStatus === 'INACTIVE' ? 'มีผลตั้งแต่วันที่' : 'วันทำงานสุดท้าย'} <span style={required}>*</span></label>
              <input type="date" value={effectiveDate} max={todayYmd} onChange={e => setEffectiveDate(e.target.value)} style={input} />
              <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', marginTop: 4, lineHeight: 1.5 }}>
                ย้อนหลังได้ — รายงานเข้างานจะถือว่าพ้นสภาพหลังวันนี้ ไม่นับ "ขาด/ไม่มีข้อมูล" ของวันถัดไป (ข้อมูลเช็คอินเดิมไม่ถูกลบ)
              </div>
            </div>
          )}

          {/* Reason */}
          <div>
            <label style={fieldLabel}>หมายเหตุ <span style={required}>*</span></label>
            <textarea value={reason} onChange={e => setReason(e.target.value)} rows={3}
              placeholder="ระบุเหตุผลในการเปลี่ยนสถานะ (บังคับ)"
              style={{ ...input, resize: 'vertical', fontFamily: 'inherit' }} />
          </div>

          {/* History */}
          <div>
            <button onClick={() => setShowHistory(s => !s)}
              style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: '#244B83', fontWeight: 600, fontSize: '12px' }}>
              {showHistory ? '▲ ซ่อนประวัติการเปลี่ยนสถานะ' : '▼ ดูประวัติการเปลี่ยนสถานะ'}
            </button>
            {showHistory && (
              <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 180, overflowY: 'auto' }}>
                {historyQ.isLoading && <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>กำลังโหลด...</div>}
                {historyQ.data?.length === 0 && <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>ยังไม่มีประวัติการเปลี่ยนสถานะ</div>}
                {historyQ.data?.map(log => (
                  <div key={log.id} style={{ fontSize: '12px', background: '#f9fafb', borderRadius: 8, padding: '8px 10px' }}>
                    <div style={{ fontWeight: 600, color: '#374151' }}>
                      {log.from_status ? STATUS_CFG[log.from_status].label : '—'} → {STATUS_CFG[log.to_status].label}
                    </div>
                    <div style={{ color: 'var(--text-muted)', marginTop: 2 }}>{log.reason}</div>
                    {log.effective_date && <div style={{ color: '#244B83', marginTop: 2, fontWeight: 600 }}>มีผลวันที่ {new Date(String(log.effective_date).slice(0, 10) + 'T00:00:00').toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' })}</div>}
                    <div style={{ color: 'var(--text-muted)', marginTop: 2, fontSize: '11px' }}>
                      {new Date(log.created_at).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div style={{ padding: '12px 20px', borderTop: '1px solid #E6ECF4', display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button onClick={onClose} style={{ padding: '10px 22px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', fontSize: '14px', cursor: 'pointer', color: '#374151' }}>ยกเลิก</button>
          <button onClick={handleSubmit} disabled={saveMutation.isPending}
            style={{ padding: '10px 28px', borderRadius: 8, border: 'none', background: '#244B83', color: '#fff', fontSize: '14px', fontWeight: 700, cursor: 'pointer', opacity: saveMutation.isPending ? 0.7 : 1 }}>
            {saveMutation.isPending ? 'กำลังบันทึก...' : 'บันทึก'}
          </button>
        </div>
      </div>
    </div>
  )
}
