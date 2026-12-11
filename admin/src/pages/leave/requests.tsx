// admin/src/pages/leave/requests.tsx
import { showResult } from '../../components/ui/ResultDialog'
import { useState, useMemo, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Pencil, Trash2, Check, X, CalendarDays, Search, AlertTriangle, Table2, LayoutGrid, Printer } from 'lucide-react'
import { useToast } from '../../components/ui/Toast'
import { useIsMobile } from '../../hooks/useIsMobile'
import { useIsReadOnly } from '../../stores/authStore'
import ConfirmDialog from '../../components/ui/ConfirmDialog'
import Modal from '../../components/ui/Modal'
import EmptyState from '../../components/ui/EmptyState'
import { SkeletonRows } from '../../components/ui/Skeleton'
import Pagination from '../../components/ui/Pagination'
import { useFocusHighlight } from '../../hooks/useFocusHighlight'
import Button from '../../components/ui/Button'
import { api } from '../../lib/axios'
import { OrgFilterBar, EMPTY_ORG_FILTER, buildEmployeeOrgMap, matchesOrgFilter } from '../../components/shared/OrgFilterBar'
import type { OrgFilterValue } from '../../components/shared/OrgFilterBar'
import SearchSelect from '../../components/shared/SearchSelect'
import InfoTooltip from '../../components/ui/InfoTooltip'
import RequestNo from '../../components/ui/RequestNo'
import LeaveTypesManager from '../../components/shared/LeaveTypesManager'
import { downloadCsv } from '../../lib/exportCsv'
import { printTable } from '../../lib/printTable'

// ─── Types ────────────────────────────────────────────────────────────────────
type LeaveType   = 'SICK' | 'PERSONAL' | 'VACATION' | 'MATERNITY' | 'COMPENSATE' | 'OTHER'
type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED'

interface ApiEmployee { id: string; first_name: string; last_name: string; nickname: string | null; employee_code: string; branch_id: string; branch: { id: string; name: string } }
interface ApiBranch   { id: string; name: string }

interface ApiLeaveRequest {
  id: string
  request_no?: string | null
  employee_id: string
  leave_type: LeaveType
  start_date: string
  end_date: string
  days: number
  leave_period?: LeavePeriod
  start_time?: string | null
  end_time?: string | null
  reason: string | null
  status: LeaveStatus
  reviewed_by: string | null
  reviewed_at: string | null
  reject_note: string | null
  created_at: string
  over_limit_note?: string | null   // พนักงานยื่นพักร้อนเกินเพดานรวม หยุด+พักร้อน/เดือน — ส่งได้ ให้แอดมินตัดสินใจ
  over_quota?: boolean            // วันที่ขอมากกว่ายอดคงเหลือ — ลาได้ แต่ถ้าอนุมัติยอดจะติดลบ (เฉพาะคำขอที่รออนุมัติ)
  quota_remaining?: number | null // ยอดคงเหลือของประเภทนี้ตอนนี้ (ก่อนอนุมัติ)
  has_conflict?: boolean   // มีพนักงานตำแหน่งเดียวกันลาวันที่ทับซ้อนกันไว้แล้ว — ให้แอดมินตัดสินใจ
  conflict_fee?: number    // ยอดหักเป็นเงิน (บาท) จากการลาทับวันหยุด/วันลาคนตำแหน่งเดียวกัน (0 = ไม่หัก)
  employee: { id: string; first_name: string; last_name: string; nickname: string | null; employee_code: string; branch: { id: string; name: string } }
}


// ─── Config ───────────────────────────────────────────────────────────────────
const TYPE_CFG: Record<LeaveType, { label: string; color: string; bg: string }> = {
  SICK:      { label: 'ลาป่วย',    color: '#16a34a', bg: '#dcfce7' },
  PERSONAL:  { label: 'ลากิจ',     color: '#2563eb', bg: '#dbeafe' },
  VACATION:  { label: 'พักร้อน',   color: '#d97706', bg: '#fef3c7' },
  MATERNITY: { label: 'ลาคลอด',   color: '#7c3aed', bg: '#ede9fe' },
  COMPENSATE: { label: 'ชดเชย',   color: '#0891b2', bg: '#ecfeff' },
  OTHER:     { label: 'อื่นๆ',    color: '#64748b', bg: '#E6ECF4' },
}
const STATUS_CFG: Record<LeaveStatus, { label: string; color: string; bg: string }> = {
  PENDING:  { label: 'รอพิจารณา', color: '#d97706', bg: '#fef3c7' },
  APPROVED: { label: 'อนุมัติ',   color: '#16a34a', bg: '#dcfce7' },
  REJECTED: { label: 'ไม่อนุมัติ', color: '#dc2626', bg: '#fee2e2' },
}
const LEAVE_TYPES: LeaveType[] = ['SICK', 'PERSONAL', 'VACATION', 'MATERNITY', 'COMPENSATE']

type LeavePeriod = 'FULL' | 'MORNING' | 'AFTERNOON' | 'CUSTOM'
const PERIOD_OPTS: { v: LeavePeriod; label: string }[] = [
  { v: 'FULL', label: 'เต็มวัน' },
  { v: 'MORNING', label: 'ครึ่งเช้า' },
  { v: 'AFTERNOON', label: 'ครึ่งบ่าย' },
  { v: 'CUSTOM', label: 'ระบุเวลา' },
]
// label สั้นสำหรับตาราง/การ์ด — FULL คืน '' (ไม่ต้องโชว์)
function periodBadge(r: { leave_period?: LeavePeriod; start_time?: string | null; end_time?: string | null }): string {
  switch (r.leave_period) {
    case 'MORNING':   return 'ครึ่งเช้า'
    case 'AFTERNOON': return 'ครึ่งบ่าย'
    case 'CUSTOM':    return r.start_time && r.end_time ? `${r.start_time}–${r.end_time}` : 'ระบุเวลา'
    default:          return ''
  }
}

const HOLIDAY_LABELS = new Set(['หยุด', 'หยุดนักขัตฤกษ์', 'ชดเชย'])

function getTypeCfg(leave_type: LeaveType, reason?: string | null, customType?: { name: string; color: string } | null) {
  const bracket = reason?.match(/^\[(.+?)\]/)?.[1]
  if (leave_type === 'OTHER' && customType) {
    return { label: customType.name, color: customType.color, bg: customType.color + '18', displayLabel: bracket ?? customType.name }
  }
  const base = TYPE_CFG[leave_type]
  if (!bracket) return { ...base, displayLabel: base.label }
  if (HOLIDAY_LABELS.has(bracket)) return { color: '#dc2626', bg: '#fee2e2', displayLabel: bracket }
  return { ...base, displayLabel: bracket }
}

function cleanReason(reason?: string | null) {
  if (!reason) return '—'
  return reason.replace(/^\[.+?\]\s*/, '')
}

const inp: React.CSSProperties = {
  width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #d1d5db',
  fontSize: '0.875rem', boxSizing: 'border-box', fontFamily: 'inherit',
}

const MONTHS_SHORT = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.']
const MONTHS_FULL  = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม']

function MonthYearPicker({ value, onChange, requests }: {
  value: string; onChange: (v: string) => void; requests: ApiLeaveRequest[]
}) {
  const now = new Date()
  const [year, setYear] = useState(value ? Number(value.slice(0, 4)) : now.getFullYear())
  const [open, setOpen] = useState(false)

  const [selY, selM] = value ? value.split('-').map(Number) : [0, 0]
  const label = value ? `${MONTHS_FULL[selM - 1]} ${selY + 543}` : 'เลือกเดือน'

  const pendingByMonth = (ym: string) =>
    requests.filter(r => r.start_date.slice(0, 7) === ym && r.status === 'PENDING').length

  return (
    <div style={{ position: 'relative' }}>
      <button onClick={() => setOpen(o => !o)} style={{
        display: 'flex', alignItems: 'center', gap: 8,
        padding: '7px 14px', borderRadius: 10,
        border: `2px solid ${value ? '#244B83' : '#e5e7eb'}`,
        background: value ? '#F4F6F9' : '#fff',
        color: value ? '#244B83' : 'var(--text-muted)',
        fontWeight: 700, fontSize: '0.85rem', cursor: 'pointer',
      }}>
        <CalendarDays size={15} /> {label}
      </button>

      {open && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 50,
          background: '#fff', border: '1px solid #e5e7eb', borderRadius: 14,
          boxShadow: '0 8px 30px rgba(0,0,0,0.12)', padding: 16, minWidth: 280,
        }}>
          {/* Year nav */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <button onClick={() => setYear(y => y - 1)} style={{ background: '#f3f4f6', border: 'none', borderRadius: 8, padding: '4px 10px', cursor: 'pointer', fontWeight: 700 }}>‹</button>
            <span style={{ fontWeight: 800, fontSize: '0.95rem', color: '#111827' }}>{year + 543}</span>
            <button onClick={() => setYear(y => y + 1)} style={{ background: '#f3f4f6', border: 'none', borderRadius: 8, padding: '4px 10px', cursor: 'pointer', fontWeight: 700 }}>›</button>
          </div>

          {/* Month grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 6 }}>
            {MONTHS_FULL.map((m, i) => {
              const ym = `${year}-${String(i + 1).padStart(2, '0')}`
              const isSelected = ym === value
              const pending = pendingByMonth(ym)
              return (
                <button key={ym} onClick={() => { onChange(ym); setOpen(false) }} style={{
                  position: 'relative', padding: '8px 4px', borderRadius: 10, cursor: 'pointer',
                  border: `2px solid ${isSelected ? '#244B83' : '#f3f4f6'}`,
                  background: isSelected ? '#F4F6F9' : '#fafafa',
                  color: isSelected ? '#244B83' : '#374151',
                  fontWeight: isSelected ? 700 : 500, fontSize: '0.78rem',
                }}>
                  {MONTHS_SHORT[i]}
                  {pending > 0 && (
                    <span style={{
                      position: 'absolute', top: 2, right: 4,
                      background: '#244B83', color: '#fff', borderRadius: 99,
                      fontSize: '0.58rem', fontWeight: 700, padding: '0 4px', lineHeight: '14px',
                    }}>{pending}</span>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

function fmtDate(iso: string) {
  const d = new Date(iso)
  const year = d.getFullYear()
  // ถ้าปี > 2500 แสดงว่า browser ส่ง พ.ศ. มาเป็น CE → ใช้ตรงๆ ไม่บวก 543 อีก
  const beYYYY = year > 2500 ? year : year + 543
  return `${d.getDate()} ${MONTHS_FULL[d.getMonth()]} ${beYYYY}`
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function LeaveRequestsTab() {
  const { showToast } = useToast()
  const isMobile = useIsMobile()
  const isReadOnly = useIsReadOnly()
  const { focusId, autoApprove, focusRef, rowHighlight } = useFocusHighlight()
  const qc = useQueryClient()

  const [tab, setTab]             = useState<'requests'>('requests')
  // ฟอร์มสร้างวันลาเปิดเป็น modal (feedback 2026-10-06) — ไม่ใช่แท็บเต็มหน้าแล้ว
  const [addOpen, setAddOpen]       = useState(false)
  const [typesOpen, setTypesOpen]     = useState(false)
  const [statusFilter, setStatus] = useState<'' | LeaveStatus>('')
  const [orgFilter, setOrgFilter] = useState<OrgFilterValue>(EMPTY_ORG_FILTER)
  const [search, setSearch]       = useState('')
  const [listView, setListView]   = useState<'card' | 'table'>('table')
  const [monthFilter, setMonth]   = useState(() => new Date().toISOString().slice(0, 7))

  const [rejectTarget, setRejectTarget]   = useState<ApiLeaveRequest | null>(null)
  const [rejectNote, setRejectNote]       = useState('')
  const [approveTarget, setApproveTarget] = useState<ApiLeaveRequest | null>(null)
  // เลือกว่าจะหักโควต้าไหนตอนอนุมัติคำขอที่ has_conflict=true (feedback 2026-09-15 ข้อ 1)
  const [deductType, setDeductType]       = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget]   = useState<ApiLeaveRequest | null>(null)
  const [editTarget, setEditTarget]       = useState<ApiLeaveRequest | null>(null)
  const [editForm, setEditForm]           = useState({ leave_type: 'SICK' as LeaveType, start_date: '', end_date: '', days: 1, reason: '', leave_period: 'FULL' as LeavePeriod, start_time: '', end_time: '' })
  const [addForm, setAddForm]             = useState({ employee_id: '', leave_type: 'SICK' as LeaveType, custom_type_id: '', start_date: '', end_date: '', days: 1, reason: '', leave_period: 'FULL' as LeavePeriod, start_time: '', end_time: '' })
  const [forcePrompt, setForcePrompt]     = useState<any>(null)  // body รอ retry ด้วย force=true เมื่อ cascade ปิดสิทธิ์การลา หรือเกินโควต้า 10 วัน/เดือน
  const [forcePromptReason, setForcePromptReason] = useState<'LEAVE_DISABLED' | 'MONTHLY_CAP_EXCEEDED'>('LEAVE_DISABLED')
  const [page, setPage]                   = useState(1)
  const [selectedIds, setSelectedIds]     = useState<Set<string>>(new Set())
  const [bulkConfirm, setBulkConfirm]     = useState<null | 'approve' | 'reject' | 'delete'>(null)
  const [bulkNote, setBulkNote]           = useState('')
  const PAGE_SIZE = 10

  const toggleSel = (id: string) => setSelectedIds(prev => {
    const next = new Set(prev)
    next.has(id) ? next.delete(id) : next.add(id)
    return next
  })
  const clearSel = () => setSelectedIds(new Set())

  const { data: requests = [], isLoading } = useQuery<ApiLeaveRequest[]>({
    queryKey: ['admin', 'leave-requests'],
    queryFn: () => api.get('/api/v1/admin/leave-requests').then(r => r.data.data),
  })

  const { data: employees = [] } = useQuery<ApiEmployee[]>({
    queryKey: ['admin', 'employees'],
    queryFn: () => api.get('/api/v1/admin/employees').then(r => r.data.data),
  })

  const { data: positions = [] } = useQuery<{ id: string; department?: { id: string; division?: { group_id?: string | null } | null } | null }[]>({
    queryKey: ['positions'],
    queryFn: () => api.get('/api/v1/admin/positions').then(r => r.data.data),
  })
  const employeeOrgMap = useMemo(() => buildEmployeeOrgMap(employees, positions), [employees, positions])

  const { data: customLeaveTypes = [] } = useQuery<{ id: string; name: string; color: string }[]>({
    queryKey: ['leave-types'],
    queryFn: () => api.get('/api/v1/admin/leave-types').then(r => r.data.data).catch(() => []),
  })

  const invalidate = () => qc.invalidateQueries({ queryKey: ['admin', 'leave-requests'] })

  const approveMutation = useMutation({
    mutationFn: ({ id, deductType }: { id: string; deductType?: string | null }) =>
      api.post(`/api/v1/admin/leave-requests/${id}/approve`, { conflict_deduct_type: deductType || undefined }).then(r => r.data),
    onSuccess: () => { invalidate(); showToast('success', `อนุมัติวันลา ${approveTarget?.employee.first_name} สำเร็จ`); setApproveTarget(null); setDeductType(null) },
    onError: () => showToast('error', 'อนุมัติไม่สำเร็จ'),
  })

  const rejectMutation = useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) =>
      api.post(`/api/v1/admin/leave-requests/${id}/reject`, { reject_note: note || undefined }).then(r => r.data),
    onSuccess: () => { invalidate(); showToast('success', `ปฏิเสธวันลา ${rejectTarget?.employee.first_name} แล้ว`); setRejectTarget(null); setRejectNote('') },
    onError: () => showToast('error', 'ปฏิเสธไม่สำเร็จ'),
  })

  const editMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: object }) =>
      api.patch(`/api/v1/admin/leave-requests/${id}`, body).then(r => r.data),
    onSuccess: () => { invalidate(); showToast('success', 'แก้ไขคำขอวันลาสำเร็จ'); setEditTarget(null) },
    onError: (err: any) => {
      if (err.response?.data?.error?.code === 'LEAVE_OVERLAP') showToast('error', 'มีวันลาที่ทับซ้อนกัน')
      else showToast('error', 'แก้ไขไม่สำเร็จ')
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/api/v1/admin/leave-requests/${id}`).then(r => r.data),
    onSuccess: () => { invalidate(); showToast('success', `ลบคำขอวันลาของ ${deleteTarget?.employee.first_name} แล้ว`); setDeleteTarget(null) },
    onError: () => showToast('error', 'ลบไม่สำเร็จ'),
  })

  const bulkMutation = useMutation({
    mutationFn: ({ action, ids, note }: { action: 'approve' | 'reject'; ids: string[]; note?: string }) =>
      api.post(`/api/v1/admin/leave-requests/bulk-${action}`, { ids, reject_note: note || undefined }).then(r => r.data),
    onSuccess: (res: any) => {
      invalidate()
      showToast('success', res?.message ?? 'ดำเนินการสำเร็จ')
      clearSel(); setBulkConfirm(null); setBulkNote('')
    },
    onError: () => showToast('error', 'ดำเนินการไม่สำเร็จ'),
  })

  const addMutation = useMutation({
    mutationFn: (body: object) => api.post('/api/v1/admin/leave-requests', body).then(r => r.data),
    onSuccess: (_d, body: any) => {
      invalidate()
      showToast('success', 'สร้างและอนุมัติวันลาสำเร็จ')
      showResult({ type: 'success', title: 'สร้างวันลาสำเร็จ', subtitle: 'อนุมัติให้เรียบร้อยแล้ว',
        details: [
          { label: 'ประเภทลา', value: String(body.leave_type ?? '-') },
          { label: 'ช่วงวันที่', value: body.start_date === body.end_date ? String(body.start_date) : `${body.start_date} – ${body.end_date}` },
          { label: 'จำนวน', value: `${body.days ?? 1} วัน` },
          ...(body.reason ? [{ label: 'เหตุผล', value: body.reason }] : []),
        ] })
      setAddForm({ employee_id: '', leave_type: 'SICK', custom_type_id: '', start_date: '', end_date: '', days: 1, reason: '', leave_period: 'FULL', start_time: '', end_time: '' })
      setAddOpen(false)
    },
    onError: (err: any, body: any) => {
      const code = err.response?.data?.error?.code
      if (code === 'LEAVE_DISABLED' || code === 'MONTHLY_CAP_EXCEEDED') {
        setForcePromptReason(code); setForcePrompt({ ...body, force: true })
      }
      else if (code === 'LEAVE_OVERLAP') showToast('error', 'มีวันลาที่ทับซ้อนกัน')
      else if (code === 'INSUFFICIENT_BALANCE') showToast('error', 'วันลาคงเหลือไม่เพียงพอ')
      else showToast('error', 'สร้างไม่สำเร็จ')
    },
  })

  const saving = approveMutation.isPending || rejectMutation.isPending || editMutation.isPending || deleteMutation.isPending
  const addSaving = addMutation.isPending
  const loading = isLoading

  // รายการเดือนที่มีข้อมูล (สำหรับ tab)
  const availableMonths = useMemo(() => {
    const months = new Set<string>()
    requests.forEach(r => months.add(r.start_date.slice(0, 7)))
    return [...months].sort().reverse()
  }, [requests])

  // ── Filter + sort ──────────────────────────────────────────────────────────
  const STATUS_ORDER: Record<LeaveStatus, number> = { PENDING: 0, APPROVED: 1, REJECTED: 2 }
  const filtered = useMemo(() => {
    const list = requests.filter(r => {
      if (monthFilter && r.start_date.slice(0, 7) !== monthFilter) return false
      if (statusFilter && r.status !== statusFilter) return false
      if (!matchesOrgFilter(employeeOrgMap[r.employee_id], orgFilter)) return false
      if (search) {
        const q = search.toLowerCase()
        if (!`${r.employee.first_name} ${r.employee.last_name} ${r.employee.nickname ?? ''} ${r.employee.employee_code} ${r.request_no ?? ''}`.toLowerCase().includes(q)) return false
      }
      return true
    })
    // PENDING ก่อน → วันที่ล่าสุด
    return list.sort((a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
      b.start_date.localeCompare(a.start_date)
    )
  }, [requests, monthFilter, statusFilter, orgFilter, employeeOrgMap, search])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
  useEffect(() => { setPage(1) }, [monthFilter, statusFilter, orgFilter, search])
  useEffect(() => { if (page > totalPages) setPage(totalPages) }, [totalPages]) // eslint-disable-line react-hooks/exhaustive-deps

  // การ์ดสรุปนับตามเดือนที่เลือก (และตัวกรององค์กร) — ไม่นับรวมทุกเดือน; ไม่ผูกกับตัวกรองสถานะ/ค้นหา เพื่อให้การ์ดยังบอกภาพรวมครบทั้ง 3 สถานะ
  const summary = useMemo(() => {
    const scoped = requests.filter(r =>
      (!monthFilter || r.start_date.slice(0, 7) === monthFilter) &&
      matchesOrgFilter(employeeOrgMap[r.employee_id], orgFilter))
    return {
      pending:  scoped.filter(r => r.status === 'PENDING').length,
      approved: scoped.filter(r => r.status === 'APPROVED').length,
      rejected: scoped.filter(r => r.status === 'REJECTED').length,
    }
  }, [requests, monthFilter, orgFilter, employeeOrgMap])

  // คำขอ PENDING ที่มองเห็นตอนนี้ (ตามฟิลเตอร์) — ฐานของการเลือกหลายรายการ
  // เลือกได้ทุกสถานะ (ลบ/Export ที่เลือกได้ทุกใบ) — อนุมัติ/ปฏิเสธจะทำเฉพาะใบที่ยัง "รอพิจารณา" ในชุดที่เลือก
  const pendingVisible = useMemo(() => filtered.filter(r => r.status === 'PENDING'), [filtered])
  const pendingVisibleIds = useMemo(() => pendingVisible.map(r => r.id), [pendingVisible])
  const filteredIds = useMemo(() => filtered.map(r => r.id), [filtered])
  // ตัด id ที่หลุดจากรายการ (อนุมัติไปแล้ว/ฟิลเตอร์เปลี่ยน) ออกจาก selection อัตโนมัติ
  useEffect(() => {
    setSelectedIds(prev => {
      const valid = new Set(filteredIds)
      const next = new Set([...prev].filter(id => valid.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [filteredIds])
  const allVisibleSelected = pendingVisibleIds.length > 0 && pendingVisibleIds.every(id => selectedIds.has(id))
  const allPageSelected = paginated.length > 0 && paginated.every(r => selectedIds.has(r.id))
  const selectedRows = filtered.filter(r => selectedIds.has(r.id))
  const selectedPending = selectedRows.filter(r => r.status === 'PENDING')
  const selectedPendingIds = selectedPending.map(r => r.id)
  const selectedConflicts = selectedPending.filter(r => r.has_conflict).length

  const bulkDeleteMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      const results = await Promise.allSettled(ids.map(id => api.delete(`/api/v1/admin/leave-requests/${id}`)))
      return { ok: results.filter(r => r.status === 'fulfilled').length, failed: results.filter(r => r.status === 'rejected').length }
    },
    onSuccess: ({ ok, failed }) => {
      invalidate()
      showToast(failed ? 'error' : 'success', failed ? `ลบสำเร็จ ${ok} รายการ ลบไม่สำเร็จ ${failed} รายการ` : `ลบ ${ok} รายการแล้ว`)
      clearSel(); setBulkConfirm(null)
    },
    onError: () => showToast('error', 'ลบไม่สำเร็จ'),
  })

  function exportSelected() {
    const header = ['เลขที่คำขอ', 'รหัสพนักงาน', 'ชื่อ-สกุล', 'สาขา', 'ประเภท', 'วันที่เริ่ม', 'วันที่สิ้นสุด', 'จำนวนวัน', 'เหตุผล', 'สถานะ', 'ยื่นเมื่อ']
    const body = selectedRows.map(r => [
      r.request_no ?? '', r.employee.employee_code, `${r.employee.first_name} ${r.employee.last_name}`, r.employee.branch.name,
      getTypeCfg(r.leave_type, r.reason, (r as any).custom_type).displayLabel, r.start_date.slice(0, 10), r.end_date.slice(0, 10),
      String(r.days), cleanReason(r.reason) === '—' ? '' : cleanReason(r.reason), STATUS_CFG[r.status].label, r.created_at.slice(0, 10),
    ])
    downloadCsv([header, ...body], `คำขอวันลา_${new Date().toISOString().slice(0, 10)}.csv`)
  }

  // พิมพ์ / PDF คำขอลาตามตัวกรองปัจจุบัน (ทุกหน้า ไม่ใช่เฉพาะที่เลือก)
  function printList() {
    const statusLabel = statusFilter ? STATUS_CFG[statusFilter as keyof typeof STATUS_CFG]?.label : ''
    const ok = printTable({
      title: 'รายการคำขอลา',
      subtitle: [statusLabel && `สถานะ: ${statusLabel}`, search && `ค้นหา: "${search}"`].filter(Boolean).join(' · ') || 'ทุกสถานะ',
      headers: ['เลขที่คำขอ', 'พนักงาน', 'สาขา', 'ประเภท', 'วันที่ลา', 'วัน', 'เหตุผล', 'สถานะ'],
      rightCols: [5],
      rows: filtered.map(r => [
        r.request_no ?? '', `${r.employee.first_name} ${r.employee.last_name} (${r.employee.employee_code})`, r.employee.branch.name,
        getTypeCfg(r.leave_type, r.reason, (r as any).custom_type).displayLabel,
        r.start_date.slice(0, 10) === r.end_date.slice(0, 10) ? r.start_date.slice(0, 10) : `${r.start_date.slice(0, 10)} – ${r.end_date.slice(0, 10)}`,
        r.days, cleanReason(r.reason) === '—' ? '' : cleanReason(r.reason), STATUS_CFG[r.status].label,
      ]),
    })
    if (!ok) showToast('error', 'เบราว์เซอร์บล็อกหน้าต่างป๊อปอัป — อนุญาตป๊อปอัปแล้วลองใหม่')
  }

  // คีย์ลัด: a = อนุมัติที่เลือก · r = ปฏิเสธที่เลือก · Esc = ล้างการเลือก
  useEffect(() => {
    if (selectedIds.size === 0 || isReadOnly) return
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.key === 'Escape') clearSel()
      else if (e.key === 'a' && selectedPendingIds.length > 0) { e.preventDefault(); setBulkConfirm('approve') }
      else if (e.key === 'r' && selectedPendingIds.length > 0) { e.preventDefault(); setBulkConfirm('reject') }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedIds.size, selectedPendingIds.length, isReadOnly])

  function openEdit(r: ApiLeaveRequest) {
    setEditForm({
      leave_type: r.leave_type,
      start_date: r.start_date.slice(0, 10),
      end_date:   r.end_date.slice(0, 10),
      days:       r.days,
      reason:     r.reason ?? '',
      leave_period: r.leave_period ?? 'FULL',
      start_time: r.start_time ?? '',
      end_time:   r.end_time ?? '',
    })
    setEditTarget(r)
  }

  function openApprove(r: ApiLeaveRequest) { setDeductType(null); setApproveTarget(r) }

  // กระดิ่งแจ้งเตือนส่ง ?approve=<id> มา → เปิด popup อนุมัติให้เลย (ถ้ายัง PENDING)
  useEffect(() => {
    if (!autoApprove || !focusId || isReadOnly) return
    const row = requests.find(r => r.id === focusId && r.status === 'PENDING')
    if (row) openApprove(row)
  }, [autoApprove, focusId, requests, isReadOnly])

  function handleApprove()  { if (approveTarget) approveMutation.mutate({ id: approveTarget.id, deductType }) }
  function handleReject()   { if (rejectTarget)  rejectMutation.mutate({ id: rejectTarget.id, note: rejectNote }) }
  function handleDelete()   { if (deleteTarget)  deleteMutation.mutate(deleteTarget.id) }

  // ปิดครึ่งวัน/ระบุเวลา = ลาวันเดียว → end_date = start_date เสมอ
  function periodBody(f: { leave_period: LeavePeriod; start_time: string; end_time: string }) {
    return f.leave_period === 'CUSTOM'
      ? { leave_period: f.leave_period, start_time: f.start_time, end_time: f.end_time }
      : { leave_period: f.leave_period }
  }

  function handleEdit() {
    if (!editTarget || !editForm.start_date || !editForm.end_date) { showToast('error', 'กรุณากรอกข้อมูลให้ครบ'); return }
    const end = editForm.leave_period === 'FULL' ? editForm.end_date : editForm.start_date
    if (end < editForm.start_date) { showToast('error', 'วันสิ้นสุดต้องไม่น้อยกว่าวันเริ่มต้น'); return }
    if (editForm.leave_period === 'CUSTOM' && (!editForm.start_time || !editForm.end_time)) { showToast('error', 'กรุณาระบุช่วงเวลา'); return }
    editMutation.mutate({ id: editTarget.id, body: { leave_type: editForm.leave_type, start_date: editForm.start_date, end_date: end, days: Number(editForm.days), reason: editForm.reason || undefined, ...periodBody(editForm) } })
  }

  function handleAddLeave() {
    if (!addForm.employee_id || !addForm.start_date || !addForm.end_date) { showToast('error', 'กรุณากรอกข้อมูลให้ครบ'); return }
    const end = addForm.leave_period === 'FULL' ? addForm.end_date : addForm.start_date
    if (end < addForm.start_date) { showToast('error', 'วันสิ้นสุดต้องไม่น้อยกว่าวันเริ่มต้น'); return }
    if (addForm.leave_period === 'CUSTOM' && (!addForm.start_time || !addForm.end_time)) { showToast('error', 'กรุณาระบุช่วงเวลา'); return }
    if (addForm.leave_type === 'OTHER' && !addForm.custom_type_id) { showToast('error', 'กรุณาเลือกประเภทการลา'); return }
    addMutation.mutate({ employee_id: addForm.employee_id, leave_type: addForm.leave_type, custom_type_id: addForm.leave_type === 'OTHER' ? addForm.custom_type_id : undefined, start_date: addForm.start_date, end_date: end, days: Number(addForm.days), reason: addForm.reason || undefined, ...periodBody(addForm) })
  }

  // ── Auto-calc days ────────────────────────────────────────────────────────
  // FULL = นับช่วงวัน, MORNING/AFTERNOON = 0.5, CUSTOM = ชั่วโมง/8 ปัด 0.5 (โชว์ให้ดูเฉยๆ — server คำนวณจริงอีกที)
  function calcDays(start: string, end: string, period: LeavePeriod = 'FULL', st = '', et = '') {
    if (period === 'MORNING' || period === 'AFTERNOON') return 0.5
    if (period === 'CUSTOM') {
      const m = (t: string) => { const x = /^(\d{1,2}):(\d{2})$/.exec(t); return x ? +x[1] * 60 + +x[2] : NaN }
      const mins = m(et) - m(st)
      return Number.isFinite(mins) && mins > 0 ? Math.max(0.5, Math.round(mins / 60 / 8 * 2) / 2) : 0.5
    }
    if (!start || !end) return 1
    const diff = (new Date(end).getTime() - new Date(start).getTime()) / 86400000
    return Math.max(1, Math.round(diff) + 1)
  }

  // ─── Render ───────────────────────────────────────────────────────────────
  return (
    <div>
      {/* Header / Action */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-muted)' }}>
          ภาพรวมคำขอวันลา
          <InfoTooltip title="คำขอวันลา" width={320} content={
            <ul style={{ margin: 0, paddingLeft: 16 }}>
              <li>อนุมัติ/ปฏิเสธคำขอวันลาของพนักงาน กรองตามเดือน สถานะ หรือสาขา/แผนกได้ที่แถบด้านล่าง</li>
              <li><b>ชนตำแหน่ง</b> = มีพนักงานตำแหน่งเดียวกันลาทับวันเดียวกันไว้แล้ว — ตอนอนุมัติจะให้เลือกว่าจะหักวันลาออกจากโควต้าไหน</li>
              <li>ติ๊กเลือกได้หลายรายการ แล้วใช้คีย์ลัด <b>A</b> = อนุมัติที่เลือก, <b>R</b> = ปฏิเสธที่เลือก, <b>Esc</b> = ยกเลิกการเลือก</li>
            </ul>
          } />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={() => setTypesOpen(true)}
            style={{ padding: '9px 16px', borderRadius: 8, border: '1px solid #e5e7eb', cursor: 'pointer', background: '#fff', color: '#244B83', fontWeight: 700, fontSize: '0.875rem' }}>
            ประเภทการลา
          </button>
          <button onClick={() => setAddOpen(true)}
            style={{ padding: '9px 18px', borderRadius: 8, border: 'none', cursor: 'pointer', background: '#244B83', color: '#fff', fontWeight: 700, fontSize: '0.875rem' }}>
            + สร้างวันลา
          </button>
        </div>
      </div>

      {/* KPI */}
      {<div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
        {[
          { label: 'รอพิจารณา', value: summary.pending,  color: '#d97706', bg: '#fef3c7', filter: 'PENDING'  as LeaveStatus },
          { label: 'อนุมัติ',   value: summary.approved, color: '#16a34a', bg: '#dcfce7', filter: 'APPROVED' as LeaveStatus },
          { label: 'ไม่อนุมัติ',value: summary.rejected, color: '#dc2626', bg: '#fee2e2', filter: 'REJECTED' as LeaveStatus },
        ].map(k => (
          <button key={k.label} onClick={() => setStatus(statusFilter === k.filter ? '' : k.filter)}
            style={{ flex: 1, background: statusFilter === k.filter ? k.bg : '#fff', border: `2px solid ${statusFilter === k.filter ? k.color : '#e5e7eb'}`, borderRadius: 10, padding: '10px 8px', cursor: 'pointer', transition: 'all .15s' }}>
            <div style={{ fontSize: '1.4rem', fontWeight: 800, color: k.color }}>{k.value}</div>
            <div style={{ fontSize: '0.72rem', color: k.color, fontWeight: 600 }}>{k.label}</div>
          </button>
        ))}
      </div>}

      {/* ── Month / Year Picker ── */}
      {tab === 'requests' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14, paddingBottom: 10, borderBottom: '1px solid #f3f4f6', flexWrap: 'wrap' }}>
          <MonthYearPicker value={monthFilter} onChange={setMonth} requests={requests} />
          {monthFilter && (
            <button onClick={() => setMonth('')}
              style={{ fontSize: '0.75rem', color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline' }}>
              ดูทั้งหมด
            </button>
          )}
          {monthFilter && (() => {
            const cnt = requests.filter(r => r.start_date.slice(0, 7) === monthFilter && r.status === 'PENDING').length
            return cnt > 0 ? (
              <span style={{ background: '#F4F6F9', color: '#244B83', border: '1px solid #B2C0D4', borderRadius: 99, fontSize: '0.72rem', fontWeight: 700, padding: '2px 10px' }}>
                รอพิจารณา {cnt} รายการ
              </span>
            ) : null
          })()}
          {/* ชี้ทางไปเดือนที่มีใบลารอพิจารณา — เลขบนแท็บ "วันลา" นับทุกเดือน แต่เดือนที่เปิดอยู่อาจว่าง (feedback 2026-10-27) */}
          {(() => {
            const byMonth = new Map<string, number>()
            for (const r of requests) if (r.status === 'PENDING') { const m = r.start_date.slice(0, 7); byMonth.set(m, (byMonth.get(m) ?? 0) + 1) }
            const others = [...byMonth.entries()].filter(([m]) => m !== monthFilter).sort(([a], [b]) => a.localeCompare(b))
            if (others.length === 0) return null
            const thMonth = (ym: string) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS_FULL[m - 1]} ${y + 543}` }
            return (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 12, padding: '6px 12px', fontSize: '0.8rem', color: '#92400e' }}>
                <span>{monthFilter && !requests.some(r => r.start_date.slice(0, 7) === monthFilter && r.status === 'PENDING') ? 'เดือนนี้ไม่มีใบลารอพิจารณา — แต่ยังมีรออยู่เดือนอื่น:' : 'ยังมีใบลารอพิจารณาเดือนอื่น:'}</span>
                {others.map(([m, n]) => (
                  <button key={m} onClick={() => { setMonth(m); setStatus('PENDING') }}
                    style={{ border: '1px solid #f59e0b', background: '#fff', color: '#b45309', borderRadius: 99, padding: '3px 12px', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
                    {thMonth(m)} · {n} รายการ →
                  </button>
                ))}
              </div>
            )
          })()}
        </div>
      )}

      {/* ── Tab: Add Leave ── */}
      {addOpen && (
        <Modal onClose={() => setAddOpen(false)} width={600}>
        <div style={{ padding: '24px' }}>
          <h3 style={{ margin: '0 0 6px', fontWeight: 700, fontSize: '15px' }}>+ สร้างคำขอวันลา</h3>
          <p style={{ margin: '0 0 20px', fontSize: '12px', color: '#16a34a', fontWeight: 600 }}>✓ ระบบจะอนุมัติให้ทันทีที่บันทึก (ไม่ต้องกดอนุมัติซ้ำ)</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>พนักงาน *</label>
              <SearchSelect
                value={addForm.employee_id}
                onChange={v => setAddForm(f => ({ ...f, employee_id: v }))}
                options={employees.map(e => ({ value: e.id, label: `${e.first_name} ${e.last_name} (${e.employee_code}) · ${e.branch.name}`, keywords: e.nickname ?? '' }))}
                style={inp}
              />
            </div>
            <div>
              <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>ประเภทการลา *</label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {LEAVE_TYPES.map(t => (
                  <button key={t} onClick={() => setAddForm(f => ({ ...f, leave_type: t, custom_type_id: '' }))}
                    style={{ padding: '6px 14px', borderRadius: 20, border: `2px solid ${addForm.leave_type === t ? TYPE_CFG[t].color : '#e5e7eb'}`, background: addForm.leave_type === t ? TYPE_CFG[t].bg : '#fff', color: addForm.leave_type === t ? TYPE_CFG[t].color : 'var(--text-muted)', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}>
                    {TYPE_CFG[t].label}
                  </button>
                ))}
                {customLeaveTypes.map(ct => {
                  const active = addForm.leave_type === 'OTHER' && addForm.custom_type_id === ct.id
                  return (
                    <button key={ct.id} onClick={() => setAddForm(f => ({ ...f, leave_type: 'OTHER', custom_type_id: ct.id }))}
                      style={{ padding: '6px 14px', borderRadius: 20, border: `2px solid ${active ? ct.color : '#e5e7eb'}`, background: active ? ct.color + '18' : '#fff', color: active ? ct.color : 'var(--text-muted)', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}>
                      {ct.name}
                    </button>
                  )
                })}
              </div>
            </div>
            <div>
              <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>ช่วงการลา</label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {PERIOD_OPTS.map(o => (
                  <button key={o.v} onClick={() => setAddForm(f => {
                    const p = o.v; const end = p === 'FULL' ? f.end_date : f.start_date
                    return { ...f, leave_period: p, end_date: end, days: calcDays(f.start_date, end, p, f.start_time, f.end_time) }
                  })}
                    style={{ padding: '6px 14px', borderRadius: 20, border: `2px solid ${addForm.leave_period === o.v ? '#0369a1' : '#e5e7eb'}`, background: addForm.leave_period === o.v ? '#e0f2fe' : '#fff', color: addForm.leave_period === o.v ? '#0369a1' : 'var(--text-muted)', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}>
                    {o.label}
                  </button>
                ))}
              </div>
            </div>
            {addForm.leave_period === 'CUSTOM' && (
              <div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>ลาตั้งแต่เวลา *</label>
                    <input type="time" value={addForm.start_time} onChange={e => setAddForm(f => ({ ...f, start_time: e.target.value, days: calcDays(f.start_date, f.start_date, 'CUSTOM', e.target.value, f.end_time) }))} style={inp} />
                  </div>
                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>ถึงเวลา *</label>
                    <input type="time" value={addForm.end_time} onChange={e => setAddForm(f => ({ ...f, end_time: e.target.value, days: calcDays(f.start_date, f.start_date, 'CUSTOM', f.start_time, e.target.value) }))} style={inp} />
                  </div>
                </div>
                <p style={{ fontSize: '11px', color: 'var(--text-muted)', margin: '5px 0 0' }}>ระบบคิดจำนวนวันลาจากช่วงเวลาที่เลือกเทียบกับชั่วโมงทำงานของกะพนักงาน (ปัดเป็นครึ่งวัน)</p>
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: addForm.leave_period === 'FULL' ? '1fr 1fr auto' : '1fr auto', gap: 10, alignItems: 'end' }}>
              <div>
                <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>{addForm.leave_period === 'FULL' ? 'วันเริ่มต้น *' : 'วันที่ลา *'}</label>
                <input type="date" value={addForm.start_date}
                  onChange={e => {
                    const s = e.target.value
                    const end = addForm.leave_period === 'FULL' ? (addForm.end_date && addForm.end_date >= s ? addForm.end_date : s) : s
                    setAddForm(f => ({ ...f, start_date: s, end_date: end, days: calcDays(s, end, f.leave_period, f.start_time, f.end_time) }))
                  }} style={inp} />
                {addForm.start_date && <span style={{ display: 'block', fontSize: '11px', color: 'var(--text-muted)', marginTop: 3 }}>{fmtDate(addForm.start_date)}</span>}
              </div>
              {addForm.leave_period === 'FULL' && (
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>วันสิ้นสุด *</label>
                  <input type="date" value={addForm.end_date}
                    min={addForm.start_date || undefined}
                    onChange={e => {
                      const end = e.target.value
                      setAddForm(f => ({ ...f, end_date: end, days: calcDays(f.start_date, end) }))
                    }} style={inp} />
                  {addForm.end_date && <span style={{ display: 'block', fontSize: '11px', color: 'var(--text-muted)', marginTop: 3 }}>{fmtDate(addForm.end_date)}</span>}
                </div>
              )}
              <div style={{ textAlign: 'center', padding: '9px 14px', background: '#f0f9ff', borderRadius: 8, border: '1px solid #bae6fd', fontSize: '13px', fontWeight: 700, color: '#0369a1', whiteSpace: 'nowrap' }}>
                {addForm.days} วัน
              </div>
            </div>
            <div>
              <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>เหตุผล</label>
              <input value={addForm.reason} onChange={e => setAddForm(f => ({ ...f, reason: e.target.value }))}
                placeholder="ระบุเหตุผล (ไม่บังคับ)" style={inp} />
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 4 }}>
              <button onClick={() => setAddOpen(false)} style={{ padding: '9px 20px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', cursor: 'pointer', fontSize: '13px' }}>ยกเลิก</button>
              <button onClick={handleAddLeave} disabled={addSaving}
                style={{ padding: '9px 24px', borderRadius: 8, border: 'none', background: '#244B83', color: '#fff', fontWeight: 700, fontSize: '13px', cursor: 'pointer', opacity: addSaving ? 0.7 : 1 }}>
                {addSaving ? 'กำลังบันทึก...' : 'บันทึก'}
              </button>
            </div>
          </div>
        </div>
        </Modal>
      )}

      {/* ── Tab: ประเภทการลา (ย้ายมาจาก ตั้งค่า → ประเภทการลา — feedback 2026-10-01) ── */}
      {typesOpen && (
        <Modal onClose={() => setTypesOpen(false)} width={760}>
          <div style={{ padding: 24 }}>
            <LeaveTypesManager />
          </div>
        </Modal>
      )}

      {/* ── Tab: Requests List ── */}
      {tab === 'requests' && (
        <>
          {/* Filters */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
            <div style={{ position: 'relative', flex: 1, minWidth: 160 }}>
              <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8', pointerEvents: 'none' }} />
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder="ค้นหาชื่อ / รหัส / เลขที่คำขอ"
                style={{ ...inp, width: '100%', paddingLeft: 30, boxSizing: 'border-box' }} />
            </div>
            <OrgFilterBar value={orgFilter} onChange={setOrgFilter} />
            <select value={statusFilter} onChange={e => setStatus(e.target.value as any)} style={{ ...inp, width: 'auto' }}>
              <option value="">ทุกสถานะ</option>
              <option value="PENDING">รอพิจารณา</option>
              <option value="APPROVED">อนุมัติ</option>
              <option value="REJECTED">ไม่อนุมัติ</option>
            </select>
            <button onClick={printList} disabled={filtered.length === 0} title="พิมพ์ / บันทึกเป็น PDF (ตามตัวกรองปัจจุบัน ทุกหน้า)"
              style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '7px 12px', borderRadius: 9, border: '1px solid #d1d5db', background: '#fff', color: '#374151', fontWeight: 600, fontSize: '0.78rem', cursor: filtered.length === 0 ? 'not-allowed' : 'pointer', opacity: filtered.length === 0 ? 0.6 : 1, flexShrink: 0, fontFamily: 'inherit' }}>
              <Printer size={13} /> พิมพ์ / PDF
            </button>
            {!isMobile && (
              <div style={{ display: 'flex', background: '#f3f4f6', borderRadius: 9, padding: 2, flexShrink: 0 }}>
                {([['card', 'การ์ด', LayoutGrid], ['table', 'ตาราง', Table2]] as const).map(([v, label, Icon]) => (
                  <button key={v} onClick={() => setListView(v)}
                    title={label}
                    style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '7px 10px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: '0.78rem', fontWeight: listView === v ? 700 : 500, background: listView === v ? '#fff' : 'transparent', color: listView === v ? '#244B83' : 'var(--text-muted)', boxShadow: listView === v ? '0 1px 3px rgba(0,0,0,.08)' : 'none' }}>
                    <Icon size={13} /> {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {!isReadOnly && pendingVisible.length > 0 && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, fontSize: '0.8rem', color: 'var(--text-body)', cursor: 'pointer', userSelect: 'none' }}>
              <input type="checkbox" checked={allVisibleSelected}
                onChange={e => setSelectedIds(e.target.checked ? new Set(pendingVisibleIds) : new Set())}
                style={{ width: 15, height: 15, accentColor: '#16a34a', cursor: 'pointer' }} />
              เลือกทั้งหมดที่รอพิจารณา ({pendingVisible.length})
              {selectedIds.size > 0 && <span style={{ color: 'var(--text-muted)' }}>· เลือกแล้ว {selectedIds.size}</span>}
            </label>
          )}

          {loading && <div style={{ background: '#fff', borderRadius: 12, border: '1px solid #e5e7eb', overflow: 'hidden' }}><SkeletonRows rows={8} /></div>}

          {!loading && (
            <div style={{ background: '#fff', borderRadius: 12, border: '1px solid #e5e7eb', overflow: 'hidden', marginBottom: selectedIds.size > 0 ? 76 : 0 }}>
              {(isMobile || listView === 'card') ? (
                <div>
                  {filtered.length === 0 && (
                    requests.length === 0
                      ? <EmptyState icon={<CalendarDays size={22} />} title="ยังไม่มีคำขอวันลา"
                          hint="พนักงานยื่นผ่าน LINE แล้วจะมาโผล่ที่นี่ให้อนุมัติ — หรือกด 'สร้างวันลา' ลงให้เอง"
                          action={isReadOnly ? undefined : { label: 'สร้างวันลา', onClick: () => setAddOpen(true) }} />
                      : <EmptyState icon={<Search size={22} />} title="ไม่พบรายการที่ตรงกับเงื่อนไข" hint="ลองปรับเดือน สถานะ หรือตัวกรอง" compact />
                  )}
                  {paginated.map(r => {
                    const tc = getTypeCfg(r.leave_type, r.reason, (r as any).custom_type)
                    const sc = STATUS_CFG[r.status]
                    return (
                      <div key={r.id} ref={r.id === focusId ? (focusRef as any) : undefined} style={{ padding: '14px 16px', borderBottom: '1px solid #f3f4f6', background: selectedIds.has(r.id) ? '#f0fdf4' : undefined, ...rowHighlight(r.id) }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                          <div style={{ display: 'flex', gap: 10 }}>
                            {!isReadOnly && (
                              <input type="checkbox" checked={selectedIds.has(r.id)} onChange={() => toggleSel(r.id)} aria-label="เลือกคำขอนี้"
                                style={{ width: 15, height: 15, accentColor: '#16a34a', cursor: 'pointer', marginTop: 3, flexShrink: 0 }} />
                            )}
                            <div>
                            <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 5 }}>
                              {r.employee.first_name} {r.employee.last_name}
                              {r.employee.nickname && <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>({r.employee.nickname})</span>}
                              {r.over_quota && (
                                <span title={`ยอดคงเหลือ ${r.quota_remaining ?? 0} วัน แต่ขอ ${r.days} วัน — ถ้าอนุมัติยอดจะติดลบ`} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '1px 7px', borderRadius: 99, background: '#fee2e2', color: '#b91c1c', fontSize: '0.68rem', fontWeight: 700 }}>
                                  <AlertTriangle size={10} /> เกินโควต้า (เหลือ {r.quota_remaining ?? 0})
                                </span>
                              )}
                              {r.over_limit_note && (
                                <span title={r.over_limit_note} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '1px 7px', borderRadius: 99, background: '#ffedd5', color: '#c2410c', fontSize: '0.68rem', fontWeight: 700 }}>
                                  <AlertTriangle size={10} /> เกินเพดานพักร้อน
                                </span>
                              )}
                              {r.has_conflict && (
                                <span title="มีพนักงานตำแหน่งเดียวกันลาทับวันนี้ไว้แล้ว" style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: '#fef2f2', color: '#dc2626', borderRadius: 5, padding: '1px 6px', fontSize: '0.65rem', fontWeight: 700 }}>
                                  <AlertTriangle size={10} /> ชนตำแหน่ง{(r.conflict_fee ?? 0) > 0 ? ` · หัก ${r.conflict_fee!.toLocaleString()} บ.` : ''}
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>{r.employee.employee_code} · {r.employee.branch.name}<RequestNo no={r.request_no} /></div>
                            </div>
                          </div>
                          <span style={{ background: sc.bg, color: sc.color, borderRadius: 99, padding: '3px 10px', fontSize: '0.72rem', fontWeight: 600, alignSelf: 'flex-start' }}>{sc.label}</span>
                        </div>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: r.status === 'PENDING' ? 10 : 0 }}>
                          <span style={{ background: tc.bg, color: tc.color, borderRadius: 99, padding: '2px 8px', fontSize: '0.72rem', fontWeight: 600, whiteSpace: 'nowrap' }}>{tc.displayLabel}</span>
                          <span style={{ fontSize: '0.78rem', color: '#374151' }}>{fmtDate(r.start_date)}{r.end_date !== r.start_date ? ` – ${fmtDate(r.end_date)}` : ''}</span>
                          {periodBadge(r) && <span style={{ fontSize: '0.7rem', color: '#0369a1', background: '#e0f2fe', borderRadius: 99, padding: '2px 8px', fontWeight: 700 }}>{periodBadge(r)}</span>}
                          <span style={{ fontSize: '0.78rem', color: '#6366f1', fontWeight: 700 }}>{r.days} วัน</span>
                        </div>
                        {r.reason && <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: '0 0 10px' }}>{cleanReason(r.reason)}</p>}
                        {!isReadOnly && (
                        <div style={{ display: 'flex', gap: 8 }}>
                          {r.status === 'PENDING' && <>
                            <Button variant="success-soft" size="sm" block icon={<Check size={13}/>} onClick={() => openApprove(r)}>อนุมัติ</Button>
                            <Button variant="danger-soft" size="sm" block icon={<X size={13}/>} onClick={() => { setRejectTarget(r); setRejectNote('') }}>ปฏิเสธ</Button>
                          </>}
                          <Button variant="secondary" size="sm" icon={<Pencil size={13}/>} onClick={() => openEdit(r)} aria-label="แก้ไข" />
                          <Button variant="secondary" size="sm" icon={<Trash2 size={13}/>} onClick={() => setDeleteTarget(r)} aria-label="ลบ" />
                        </div>
                        )}
                        {r.status === 'REJECTED' && r.reject_note && (
                          <p style={{ fontSize: '0.75rem', color: '#dc2626', margin: '6px 0 0', background: '#fef2f2', padding: '6px 10px', borderRadius: 6 }}>หมายเหตุ: {r.reject_note}</p>
                        )}
                      </div>
                    )
                  })}
                </div>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
                  <thead>
                    <tr style={{ background: '#F4F6F9' }}>
                      {!isReadOnly && (
                        <th style={{ padding: '11px 8px 11px 14px', width: 34 }}>
                          <input type="checkbox" checked={allPageSelected} disabled={paginated.length === 0}
                            onChange={e => setSelectedIds(prev => { const next = new Set(prev); paginated.forEach(r => e.target.checked ? next.add(r.id) : next.delete(r.id)); return next })}
                            aria-label="เลือกทั้งหมดในหน้านี้" title="เลือกทั้งหมดในหน้านี้"
                            style={{ width: 15, height: 15, accentColor: '#16a34a', cursor: paginated.length ? 'pointer' : 'default' }} />
                        </th>
                      )}
                      {['เลขที่คำขอ', 'พนักงาน', 'สาขา', 'ประเภท', 'ช่วงวันลา', 'จำนวน', 'เหตุผล', 'สถานะ', 'จัดการ'].map(h => (
                        <th key={h} style={{ padding: '11px 14px', textAlign: 'left', fontWeight: 600, color: '#131C45', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.length === 0 && (
                      <tr><td colSpan={isReadOnly ? 9 : 10} style={{ padding: 0 }}>
                        {requests.length === 0
                          ? <EmptyState icon={<CalendarDays size={22} />} title="ยังไม่มีคำขอวันลา"
                              hint="พนักงานยื่นผ่าน LINE แล้วจะมาโผล่ที่นี่ให้อนุมัติ — หรือกด 'สร้างวันลา' ลงให้เอง"
                              action={isReadOnly ? undefined : { label: 'สร้างวันลา', onClick: () => setAddOpen(true) }} />
                          : <EmptyState icon={<Search size={22} />} title="ไม่พบรายการที่ตรงกับเงื่อนไข" hint="ลองปรับเดือน สถานะ หรือตัวกรอง" compact />}
                      </td></tr>
                    )}
                    {paginated.map((r, i) => {
                      const tc = getTypeCfg(r.leave_type, r.reason, (r as any).custom_type)
                      const sc = STATUS_CFG[r.status]
                      const sel = selectedIds.has(r.id)
                      return (
                        <tr key={r.id} ref={r.id === focusId ? (focusRef as any) : undefined} style={{ borderBottom: '1px solid #f3f4f6', background: sel ? '#f0fdf4' : i % 2 === 0 ? '#fff' : '#fafafa', ...rowHighlight(r.id) }}>
                          {!isReadOnly && (
                            <td style={{ padding: '11px 8px 11px 14px' }}>
                              {(
                                <input type="checkbox" checked={sel} onChange={() => toggleSel(r.id)} aria-label={`เลือกคำขอของ ${r.employee.first_name}`}
                                  style={{ width: 15, height: 15, accentColor: '#16a34a', cursor: 'pointer' }} />
                              )}
                            </td>
                          )}
                          <td style={{ padding: '11px 14px', whiteSpace: 'nowrap' }}>{r.request_no ? <RequestNo no={r.request_no} /> : <span style={{ color: '#cbd5e1' }}>—</span>}</td>
                          <td style={{ padding: '11px 14px' }}>
                            <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5 }}>
                              {r.employee.first_name} {r.employee.last_name}
                              {r.employee.nickname && <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>({r.employee.nickname})</span>}
                              {r.over_quota && (
                                <span title={`ยอดคงเหลือ ${r.quota_remaining ?? 0} วัน แต่ขอ ${r.days} วัน — ถ้าอนุมัติยอดจะติดลบ`} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '1px 7px', borderRadius: 99, background: '#fee2e2', color: '#b91c1c', fontSize: '0.68rem', fontWeight: 700 }}>
                                  <AlertTriangle size={10} /> เกินโควต้า (เหลือ {r.quota_remaining ?? 0})
                                </span>
                              )}
                              {r.over_limit_note && (
                                <span title={r.over_limit_note} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '1px 7px', borderRadius: 99, background: '#ffedd5', color: '#c2410c', fontSize: '0.68rem', fontWeight: 700 }}>
                                  <AlertTriangle size={10} /> เกินเพดานพักร้อน
                                </span>
                              )}
                              {r.has_conflict && (
                                <span title="มีพนักงานตำแหน่งเดียวกันลาทับวันนี้ไว้แล้ว" style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: '#fef2f2', color: '#dc2626', borderRadius: 5, padding: '1px 6px', fontSize: '0.65rem', fontWeight: 700 }}>
                                  <AlertTriangle size={10} /> ชนตำแหน่ง{(r.conflict_fee ?? 0) > 0 ? ` · หัก ${r.conflict_fee!.toLocaleString()} บ.` : ''}
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{r.employee.employee_code}</div>
                          </td>
                          <td style={{ padding: '11px 14px', color: 'var(--text-muted)', fontSize: '0.82rem' }}>{r.employee.branch.name}</td>
                          <td style={{ padding: '11px 14px' }}>
                            <span style={{ background: tc.bg, color: tc.color, borderRadius: 99, padding: '2px 8px', fontSize: '0.75rem', fontWeight: 600, whiteSpace: 'nowrap' }}>{tc.displayLabel}</span>
                          </td>
                          <td style={{ padding: '11px 14px', fontSize: '0.82rem', color: '#374151', whiteSpace: 'nowrap' }}>
                            {fmtDate(r.start_date)}{r.end_date !== r.start_date ? ` – ${fmtDate(r.end_date)}` : ''}
                            {periodBadge(r) && <span style={{ marginLeft: 6, fontSize: '0.68rem', color: '#0369a1', background: '#e0f2fe', borderRadius: 99, padding: '1px 7px', fontWeight: 700 }}>{periodBadge(r)}</span>}
                          </td>
                          <td style={{ padding: '11px 14px', fontWeight: 700, color: '#6366f1', textAlign: 'center' }}>{r.days}</td>
                          <td style={{ padding: '11px 14px', fontSize: '0.78rem', color: 'var(--text-muted)', maxWidth: 160 }}>
                            <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cleanReason(r.reason)}</div>
                          </td>
                          <td style={{ padding: '11px 14px' }}>
                            <span style={{ background: sc.bg, color: sc.color, borderRadius: 99, padding: '3px 10px', fontSize: '0.75rem', fontWeight: 600 }}>{sc.label}</span>
                            {r.status === 'REJECTED' && r.reject_note && (
                              <div style={{ fontSize: '0.7rem', color: '#dc2626', marginTop: 3 }}>{r.reject_note}</div>
                            )}
                          </td>
                          <td style={{ padding: '11px 14px' }}>
                            {!isReadOnly && (
                            <div style={{ display: 'flex', gap: 5 }}>
                              {r.status === 'PENDING' && <>
                                <Button variant="success-soft" size="sm" icon={<Check size={13}/>} onClick={() => openApprove(r)} aria-label="อนุมัติ" />
                                <Button variant="danger-soft" size="sm" icon={<X size={13}/>} onClick={() => { setRejectTarget(r); setRejectNote('') }} aria-label="ปฏิเสธ" />
                              </>}
                              <Button variant="secondary" size="sm" icon={<Pencil size={13}/>} onClick={() => openEdit(r)} aria-label="แก้ไข" />
                              <Button variant="secondary" size="sm" icon={<Trash2 size={13}/>} onClick={() => setDeleteTarget(r)} aria-label="ลบ" />
                            </div>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {!loading && <Pagination page={page} totalPages={totalPages} onChange={setPage} totalItems={filtered.length} itemLabel="รายการ" />}

          {/* Bulk action bar — โผล่เมื่อเลือกคำขอไว้ */}
          {selectedIds.size > 0 && !isReadOnly && (
            <div style={{
              position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 300,
              background: '#fff', borderTop: '1px solid #e5e7eb', boxShadow: '0 -4px 16px rgba(0,0,0,0.08)',
              padding: isMobile ? '10px 14px' : '12px 24px',
              display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
            }}>
              <span style={{ fontWeight: 700, fontSize: '0.85rem', color: 'var(--text-dark)' }}>เลือก {selectedIds.size} รายการ</span>
              <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>(รอพิจารณา {selectedPendingIds.length})</span>
              {selectedConflicts > 0 && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.72rem', color: '#dc2626', fontWeight: 700 }}>
                  <AlertTriangle size={12} /> {selectedConflicts} รายการชนตำแหน่ง
                </span>
              )}
              <span style={{ flex: 1 }} />
              <button onClick={clearSel} style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', fontSize: '0.8rem', cursor: 'pointer' }}>ยกเลิก</button>
              <button onClick={exportSelected}
                style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', color: '#374151', fontWeight: 600, fontSize: '0.8rem', cursor: 'pointer' }}>Export ที่เลือก</button>
              <button onClick={() => setBulkConfirm('delete')} disabled={bulkDeleteMutation.isPending}
                style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #fecaca', background: '#fff', color: '#dc2626', fontWeight: 600, fontSize: '0.8rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5 }}><Trash2 size={13} /> ลบที่เลือก</button>
              <button onClick={() => { setBulkNote(''); setBulkConfirm('reject') }} disabled={bulkMutation.isPending || selectedPendingIds.length === 0}
                title={selectedPendingIds.length === 0 ? 'ไม่มีใบที่รอพิจารณาในรายการที่เลือก' : undefined}
                style={{ padding: '8px 16px', borderRadius: 8, border: '1px solid #fca5a5', background: '#fef2f2', color: '#dc2626', fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5 }}>
                <X size={14} /> ปฏิเสธที่เลือก
              </button>
              <button onClick={() => setBulkConfirm('approve')} disabled={bulkMutation.isPending || selectedPendingIds.length === 0}
                title={selectedPendingIds.length === 0 ? 'ไม่มีใบที่รอพิจารณาในรายการที่เลือก' : undefined}
                style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: '#16a34a', color: '#fff', fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5 }}>
                <Check size={14} /> อนุมัติที่เลือก
              </button>
            </div>
          )}
        </>
      )}

      {bulkConfirm === 'approve' && (
        <ConfirmDialog
          variant="default"
          title={`อนุมัติ ${selectedPendingIds.length} คำขอ?`}
          message={selectedConflicts > 0
            ? `มี ${selectedConflicts} รายการที่ชนวันลากับคนตำแหน่งเดียวกัน — อนุมัติทั้งหมดอยู่ดีหรือไม่?`
            : `คำขอวันลาที่เลือกไว้ทั้งหมดจะถูกอนุมัติ`}
          confirmLabel="อนุมัติทั้งหมด"
          onConfirm={() => bulkMutation.mutate({ action: 'approve', ids: selectedPendingIds })}
          onCancel={() => setBulkConfirm(null)}
        />
      )}
      {bulkConfirm === 'delete' && (
        <ConfirmDialog
          title={`ลบ ${selectedIds.size} คำขอ?`}
          message={selectedRows.some(r => r.status === 'APPROVED')
            ? `รวมใบลาที่อนุมัติแล้ว ${selectedRows.filter(r => r.status === 'APPROVED').length} ใบ — การลบจะคืนวันลาที่หักไปแล้วกลับเข้าโควต้าพนักงาน และลบกลับไม่ได้`
            : 'คำขอที่เลือกไว้ทั้งหมดจะถูกลบถาวร ลบกลับไม่ได้'}
          confirmLabel="ลบทั้งหมด"
          onConfirm={() => bulkDeleteMutation.mutate([...selectedIds])}
          onCancel={() => setBulkConfirm(null)}
        />
      )}
      {bulkConfirm === 'reject' && (
        <Modal onClose={() => setBulkConfirm(null)} width={380}>
          <div style={{ padding: 24 }}>
            <p style={{ fontWeight: 700, fontSize: '15px', color: '#111827', margin: '0 0 6px' }}>ปฏิเสธ {selectedPendingIds.length} คำขอ?</p>
            <p style={{ fontSize: '13px', color: 'var(--text-gray)', margin: '0 0 14px' }}>ใส่หมายเหตุร่วม (ไม่บังคับ) — จะแนบไปกับทุกคำขอที่เลือก</p>
            <textarea value={bulkNote} onChange={e => setBulkNote(e.target.value)} rows={3} placeholder="เหตุผลที่ปฏิเสธ"
              style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid #d1d5db', fontSize: '13px', fontFamily: 'inherit', boxSizing: 'border-box', resize: 'none' }} />
            <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
              <button onClick={() => setBulkConfirm(null)} style={{ flex: 1, padding: '10px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', fontSize: '13px', cursor: 'pointer' }}>ยกเลิก</button>
              <button onClick={() => bulkMutation.mutate({ action: 'reject', ids: selectedPendingIds, note: bulkNote })} disabled={bulkMutation.isPending}
                style={{ flex: 1, padding: '10px', borderRadius: 8, border: 'none', background: '#dc2626', color: '#fff', fontWeight: 600, fontSize: '13px', cursor: 'pointer' }}>
                {bulkMutation.isPending ? 'กำลังปฏิเสธ...' : 'ปฏิเสธทั้งหมด'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Edit modal */}
      {editTarget && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center', zIndex: 200 }}
          onClick={() => setEditTarget(null)}>
          <div style={{ background: '#fff', borderRadius: isMobile ? '16px 16px 0 0' : 14, padding: 24, width: isMobile ? '100%' : 480, boxShadow: '0 20px 50px rgba(0,0,0,0.15)' }}
            onClick={e => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 4px', fontWeight: 700 }}>แก้ไขคำขอวันลา</h3>
            <p style={{ margin: '0 0 18px', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              {editTarget.employee.first_name} {editTarget.employee.last_name} · {editTarget.employee.employee_code}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>ประเภทการลา</label>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {LEAVE_TYPES.map(t => (
                    <button key={t} onClick={() => setEditForm(f => ({ ...f, leave_type: t }))}
                      style={{ padding: '5px 12px', borderRadius: 20, border: `2px solid ${editForm.leave_type === t ? TYPE_CFG[t].color : '#e5e7eb'}`, background: editForm.leave_type === t ? TYPE_CFG[t].bg : '#fff', color: editForm.leave_type === t ? TYPE_CFG[t].color : 'var(--text-muted)', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}>
                      {TYPE_CFG[t].label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>ช่วงการลา</label>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {PERIOD_OPTS.map(o => (
                    <button key={o.v} onClick={() => setEditForm(f => {
                      const p = o.v; const end = p === 'FULL' ? f.end_date : f.start_date
                      return { ...f, leave_period: p, end_date: end, days: calcDays(f.start_date, end, p, f.start_time, f.end_time) }
                    })}
                      style={{ padding: '5px 12px', borderRadius: 20, border: `2px solid ${editForm.leave_period === o.v ? '#0369a1' : '#e5e7eb'}`, background: editForm.leave_period === o.v ? '#e0f2fe' : '#fff', color: editForm.leave_period === o.v ? '#0369a1' : 'var(--text-muted)', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}>
                      {o.label}
                    </button>
                  ))}
                </div>
              </div>
              {editForm.leave_period === 'CUSTOM' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>ลาตั้งแต่เวลา *</label>
                    <input type="time" value={editForm.start_time} onChange={e => setEditForm(f => ({ ...f, start_time: e.target.value, days: calcDays(f.start_date, f.start_date, 'CUSTOM', e.target.value, f.end_time) }))} style={inp} />
                  </div>
                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>ถึงเวลา *</label>
                    <input type="time" value={editForm.end_time} onChange={e => setEditForm(f => ({ ...f, end_time: e.target.value, days: calcDays(f.start_date, f.start_date, 'CUSTOM', f.start_time, e.target.value) }))} style={inp} />
                  </div>
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: editForm.leave_period === 'FULL' ? '1fr 1fr auto' : '1fr auto', gap: 10, alignItems: 'end' }}>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>{editForm.leave_period === 'FULL' ? 'วันเริ่มต้น' : 'วันที่ลา'}</label>
                  <input type="date" value={editForm.start_date}
                    onChange={e => {
                      const s = e.target.value
                      const end = editForm.leave_period === 'FULL' ? (editForm.end_date >= s ? editForm.end_date : s) : s
                      setEditForm(f => ({ ...f, start_date: s, end_date: end, days: calcDays(s, end, f.leave_period, f.start_time, f.end_time) }))
                    }} style={inp} />
                  {editForm.start_date && <span style={{ display: 'block', fontSize: '11px', color: 'var(--text-muted)', marginTop: 3 }}>{fmtDate(editForm.start_date)}</span>}
                </div>
                {editForm.leave_period === 'FULL' && (
                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>วันสิ้นสุด</label>
                    <input type="date" value={editForm.end_date} min={editForm.start_date || undefined}
                      onChange={e => { const end = e.target.value; setEditForm(f => ({ ...f, end_date: end, days: calcDays(f.start_date, end) })) }}
                      style={inp} />
                    {editForm.end_date && <span style={{ display: 'block', fontSize: '11px', color: 'var(--text-muted)', marginTop: 3 }}>{fmtDate(editForm.end_date)}</span>}
                  </div>
                )}
                <div style={{ textAlign: 'center', padding: '9px 14px', background: '#f0f9ff', borderRadius: 8, border: '1px solid #bae6fd', fontSize: '13px', fontWeight: 700, color: '#0369a1', whiteSpace: 'nowrap' }}>
                  {editForm.days} วัน
                </div>
              </div>
              <div>
                <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>เหตุผล</label>
                <input value={editForm.reason} onChange={e => setEditForm(f => ({ ...f, reason: e.target.value }))}
                  placeholder="ระบุเหตุผล" style={inp}
                  onKeyDown={e => { if (e.key === 'Enter') handleEdit() }} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20 }}>
              <button onClick={() => setEditTarget(null)} style={{ padding: '9px 20px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', cursor: 'pointer' }}>ยกเลิก</button>
              <button onClick={handleEdit} disabled={saving}
                style={{ padding: '9px 24px', borderRadius: 8, border: 'none', background: '#244B83', color: '#fff', fontWeight: 700, cursor: 'pointer', opacity: saving ? 0.7 : 1 }}>
                {saving ? 'กำลังบันทึก...' : 'บันทึก'}
              </button>
            </div>
          </div>
        </div>
      )}

      {forcePrompt && (
        <ConfirmDialog
          title={forcePromptReason === 'MONTHLY_CAP_EXCEEDED' ? 'เกินเพดานรวมหยุด+พักร้อน/เดือน' : 'สาขา/กลุ่มปิดการลาประเภทนี้'}
          message={forcePromptReason === 'MONTHLY_CAP_EXCEEDED'
            ? 'รวมวันหยุดที่จอง + วันลาพักร้อนของพนักงานคนนี้เดือนนี้เกินเพดานรวมที่ตั้งไว้แล้ว ยืนยันบันทึกให้อยู่ดีหรือไม่? (ระบบจะบันทึกว่าคุณเป็นผู้ยืนยัน)'
            : 'พนักงานคนนี้อยู่ในสาขา/กลุ่มที่ปิดการลาประเภทนี้ (ลาป่วย/ลาคลอดยังยื่นได้) ยืนยันบันทึกให้อยู่ดีหรือไม่? (ระบบจะบันทึกว่าคุณเป็นผู้ยืนยัน)'}
          confirmLabel="ยืนยันเพิ่มให้"
          variant="warning"
          onConfirm={() => { const b = forcePrompt; setForcePrompt(null); addMutation.mutate(b) }}
          onCancel={() => setForcePrompt(null)}
        />
      )}

      {/* Delete confirm */}
      {deleteTarget && (
        <ConfirmDialog
          title="ลบคำขอวันลา?"
          message={<>
            {deleteTarget.employee.first_name} {deleteTarget.employee.last_name} — {TYPE_CFG[deleteTarget.leave_type].label} {deleteTarget.days} วัน
            {deleteTarget.status === 'APPROVED' && <><br /><span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><AlertTriangle size={12} /> วันลาที่หักไปจะถูกคืนกลับ</span></>}
          </>}
          confirmLabel="ลบ"
          variant="danger"
          onConfirm={handleDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}

      {/* Approve confirm — เดิมใช้ ConfirmDialog ทั่วไป (มีแค่ ยกเลิก/อนุมัติ) เปิดจาก
          กระดิ่งแจ้งเตือนแล้วเจอว่าไม่มีทางปฏิเสธจากตรงนี้เลย ต้องปิด popup แล้วไปหาแถว
          เอง — เขียน dialog เองแยกต่างหาก เพิ่มปุ่ม "ปฏิเสธ" ตรงกลาง (feedback 2026-09-14) */}
      {approveTarget && (
        <Modal onClose={() => setApproveTarget(null)} width={360} labelledBy="approve-title" describedBy="approve-msg">
          <div style={{ padding: '28px 28px 24px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 12, marginBottom: 24 }}>
              <div style={{ width: 52, height: 52, borderRadius: '50%', background: 'var(--accent-light)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <AlertTriangle size={22} color="var(--action-primary)" />
              </div>
              <div>
                <p id="approve-title" style={{ fontWeight: 700, fontSize: '15px', color: '#111827', margin: 0 }}>อนุมัติวันลา?</p>
                <p id="approve-msg" style={{ fontSize: '13px', color: 'var(--text-gray)', margin: '6px 0 0', lineHeight: 1.5 }}>
                  {approveTarget.employee.first_name} {approveTarget.employee.last_name} — {TYPE_CFG[approveTarget.leave_type].label} {approveTarget.days} วัน ({fmtDate(approveTarget.start_date)} – {fmtDate(approveTarget.end_date)})
                </p>
              </div>
            </div>
            {(approveTarget.conflict_fee ?? 0) > 0 && (
              <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 10, padding: '10px 12px', marginBottom: 16, fontSize: '12.5px', color: '#b91c1c', lineHeight: 1.6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}><AlertTriangle size={13} /> ลาทับวันหยุด/วันลาของคนตำแหน่งเดียวกัน — หักเงิน {approveTarget.conflict_fee!.toLocaleString()} บาท</div>
                ยอดนี้คำนวณตอนพนักงานยื่น (จันทร์–ศุกร์/เสาร์–อาทิตย์ตามอัตราในนโยบายการลา) และบันทึกไว้ที่คำขอแล้ว
              </div>
            )}
            {approveTarget.over_quota && (
              <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 10, padding: '10px 12px', marginBottom: 16, fontSize: '12.5px', color: '#b91c1c', display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                <AlertTriangle size={13} /> เกินโควต้า — ยอดคงเหลือ {approveTarget.quota_remaining ?? 0} วัน แต่ขอ {approveTarget.days} วัน ถ้าอนุมัติยอดจะติดลบ
              </div>
            )}
            {approveTarget.has_conflict && !((approveTarget.conflict_fee ?? 0) > 0) && (
              <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 10, padding: '10px 12px', marginBottom: 16 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '12.5px', fontWeight: 700, color: '#b45309', marginBottom: 8 }}>
                  <AlertTriangle size={13} /> ชนตำแหน่งเดียวกัน — เลือกว่าจะหัก 1 วันจากโควต้าไหน
                </div>
                <select value={deductType ?? ''} onChange={e => setDeductType(e.target.value || null)}
                  style={{ width: '100%', padding: '7px 9px', borderRadius: 7, border: '1px solid #fde68a', fontSize: '12.5px', fontFamily: 'inherit', background: '#fff', boxSizing: 'border-box' }}>
                  <option value="">ไม่หัก (ค่าเริ่มต้น)</option>
                  {approveTarget.leave_type !== 'VACATION' && <option value="VACATION">พักร้อน</option>}
                  {approveTarget.leave_type !== 'PERSONAL' && <option value="PERSONAL">ลากิจ</option>}
                  {approveTarget.leave_type !== 'COMPENSATE' && <option value="COMPENSATE">วันหยุดชดเชย</option>}
                </select>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => setApproveTarget(null)}
                style={{ flex: 1, padding: '10px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', color: '#374151', fontWeight: 500, fontSize: '13px', cursor: 'pointer' }}>
                ยกเลิก
              </button>
              <button onClick={() => { const t = approveTarget; setApproveTarget(null); setRejectTarget(t); setRejectNote('') }}
                style={{ flex: 1, padding: '10px', borderRadius: 8, border: '1px solid #fca5a5', background: '#fef2f2', color: '#dc2626', fontWeight: 600, fontSize: '13px', cursor: 'pointer' }}>
                ปฏิเสธ
              </button>
              <button onClick={handleApprove}
                style={{ flex: 1, padding: '10px', borderRadius: 8, border: 'none', background: 'var(--action-primary)', color: '#fff', fontWeight: 600, fontSize: '13px', cursor: 'pointer' }}>
                อนุมัติ
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Reject modal */}
      {rejectTarget && (
        <Modal onClose={() => setRejectTarget(null)} width={420}>
          <div style={{ padding: 24 }}>
            <h3 style={{ margin: '0 0 4px', fontWeight: 700 }}>ปฏิเสธวันลา</h3>
            <p style={{ margin: '0 0 16px', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              {rejectTarget.employee.first_name} {rejectTarget.employee.last_name} — {TYPE_CFG[rejectTarget.leave_type].label} {rejectTarget.days} วัน
            </p>
            <div>
              <label style={{ fontSize: '12px', fontWeight: 600, display: 'block', marginBottom: 5 }}>เหตุผลที่ปฏิเสธ (ไม่บังคับ)</label>
              <input value={rejectNote} onChange={e => setRejectNote(e.target.value)}
                placeholder="เช่น พนักงานไม่เพียงพอในวันนั้น"
                style={inp}
                onKeyDown={e => { if (e.key === 'Enter') handleReject() }} />
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20 }}>
              <button onClick={() => setRejectTarget(null)} style={{ padding: '9px 20px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', cursor: 'pointer' }}>ยกเลิก</button>
              <button onClick={handleReject} disabled={saving}
                style={{ padding: '9px 24px', borderRadius: 8, border: 'none', background: '#dc2626', color: '#fff', fontWeight: 700, cursor: 'pointer', opacity: saving ? 0.7 : 1 }}>
                {saving ? 'กำลังบันทึก...' : 'ปฏิเสธ'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
