// admin/src/pages/leave-balance/index.tsx
import { useState, useRef, useEffect, useMemo, useCallback, type ReactNode } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Pencil, Trash2, RefreshCw, Thermometer, ClipboardList, Sun, X, Users, AlertCircle, AlertTriangle, CheckCircle2, CalendarDays, Settings, Loader2, Search, AlertOctagon, Sparkles, ExternalLink, Table2 } from 'lucide-react'
import { useToast } from '../../components/ui/Toast'
import { api } from '../../lib/axios'
import Pagination from '../../components/ui/Pagination'
import { printTable } from '../../lib/printTable'
import { downloadCsv } from '../../lib/exportCsv'
import ReportExportBar from '../../components/shared/ReportExportBar'
import InfoTooltip from '../../components/ui/InfoTooltip'
import { OrgFilterBar, EMPTY_ORG_FILTER, buildEmployeeOrgMap, matchesOrgFilter } from '../../components/shared/OrgFilterBar'
import type { OrgFilterValue } from '../../components/shared/OrgFilterBar'
import { useIsMobile } from '../../hooks/useIsMobile'
import { avatarUrl } from '../../lib/upload'

interface ApiEmployeeOrg {
  id: string; branch?: { id: string; group_id?: string | null } | null; position_id?: string | null
}
interface ApiPosition {
  id: string; department?: { id: string; division?: { group_id?: string | null } | null } | null
}

// ── Types ─────────────────────────────────────────────────────────────────────
interface LeaveBalance {
  employee_id: string; employee_code: string
  full_name: string; nickname: string
  photo_url: string | null
  branch_id: string; branch_name: string
  hired_at: string | null
  sick:       { total: number; used: number }
  personal:   { total: number; used: number }
  vacation:   { total: number; used: number }
  maternity:  { total: number; used: number }
  compensate: { total: number; used: number }
}

type LeaveKey = 'sick' | 'personal' | 'vacation' | 'compensate'
interface Quotas { sick: number; personal: number; vacation: number; compensate: number }

// ── Config ────────────────────────────────────────────────────────────────────
const LEAVE_TYPES: { key: LeaveKey; label: string; short: string; icon: ReactNode; color: string; bg: string; border: string }[] = [
  { key: 'sick',        label: 'ลาป่วย',      short: 'ป่วย',    icon: <Thermometer  size={16}/>, color: '#dc2626', bg: '#fee2e2', border: '#fecaca' },
  { key: 'personal',    label: 'ลากิจ',       short: 'กิจ',     icon: <ClipboardList size={16}/>, color: '#d97706', bg: '#fef3c7', border: '#fde68a' },
  { key: 'vacation',    label: 'พักร้อน',      short: 'พักร้อน', icon: <Sun           size={16}/>, color: '#059669', bg: '#d1fae5', border: '#a7f3d0' },
]

const DEFAULT_QUOTAS: Quotas = { sick: 30, personal: 3, vacation: 6, compensate: 0 }

// ── Helpers ───────────────────────────────────────────────────────────────────
function usedOf(b: LeaveBalance, key: LeaveKey): number { return b[key]?.used ?? 0 }
function quotaOf(b: LeaveBalance, key: LeaveKey): number { return b[key]?.total ?? 0 }

function statusColor(used: number, quota: number): string {
  if (quota === 0) return '#94a3b8'
  const pct = used / quota
  if (pct >= 1) return '#dc2626'
  if (pct >= 0.8) return '#d97706'
  return '#059669'
}

// รับค่าโควต้าเป็นทศนิยมครึ่งวัน (เช่น 3.5) — ปัดเป็นทวีคูณของ 0.5 กันพิมพ์ 3.27
const parseQuota = (v: string) => Math.max(0, Math.round((parseFloat(v) || 0) * 2) / 2)

function MiniBar({ used, quota, color }: { used: number; quota: number; color: string }) {
  const pct = quota === 0 ? 0 : Math.min(100, Math.round((used / quota) * 100))
  const barColor = quota === 0 ? '#e2e8f0' : used > quota ? '#dc2626' : used / quota >= 0.8 ? '#f59e0b' : '#10b981'
  return (
    <div style={{ height: 4, borderRadius: 99, background: '#E6ECF4', overflow: 'hidden', marginTop: 4 }}>
      <div style={{ height: '100%', width: '100%', background: barColor, borderRadius: 99, transform: `scaleX(${pct / 100})`, transformOrigin: 'left', transition: 'transform 0.3s' }} />
    </div>
  )
}

// ── Edit Modal ────────────────────────────────────────────────────────────────
interface EditModalProps {
  balance: LeaveBalance
  year: number
  onSave: (id: string, quotas: Quotas) => Promise<void>
  onClose: () => void
}

interface ApiLeaveRequest {
  id: string; leave_type: string; start_date: string; end_date: string; days: number; status: string
}
const LEAVE_KEY_TO_TYPE: Record<LeaveKey, string> = { sick: 'SICK', personal: 'PERSONAL', vacation: 'VACATION', compensate: 'COMPENSATE' }
function fmtShortDate(s: string): string {
  const d = new Date(s.slice(0, 10) + 'T00:00:00')
  return d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' })
}

function EditModal({ balance, year, onSave, onClose }: EditModalProps) {
  const [quotas, setQuotas] = useState<Quotas>({
    sick:       balance.sick?.total ?? 0,
    personal:   balance.personal?.total ?? 0,
    vacation:   balance.vacation?.total ?? 0,
    compensate: balance.compensate?.total ?? 0,
  })
  const overlayRef = useRef<HTMLDivElement>(null)
  // วันที่ใช้ไปจริงต่อประเภท — feedback 2026-09-30: "ไม่รู้ว่าพนักงานหยุดวัน
  // ไหนไปบ้าง" เดิมมีแค่ตัวเลขรวม กดดูรายละเอียดวันที่ได้ต่อประเภท
  const [expanded, setExpanded] = useState<Set<LeaveKey>>(new Set())
  const { data: leaveReqs = [] } = useQuery<ApiLeaveRequest[]>({
    queryKey: ['admin', 'leave-requests', 'employee', balance.employee_id, 'APPROVED'],
    queryFn: () => api.get('/api/v1/admin/leave-requests', { params: { employeeId: balance.employee_id, status: 'APPROVED' } }).then(r => r.data.data),
  })
  const datesByType = useMemo(() => {
    const out: Record<LeaveKey, ApiLeaveRequest[]> = { sick: [], personal: [], vacation: [], compensate: [] }
    for (const r of leaveReqs) {
      if (new Date(r.start_date).getFullYear() !== year) continue
      const key = (Object.keys(LEAVE_KEY_TO_TYPE) as LeaveKey[]).find(k => LEAVE_KEY_TO_TYPE[k] === r.leave_type)
      if (key) out[key].push(r)
    }
    for (const k of Object.keys(out) as LeaveKey[]) out[k].sort((a, b) => a.start_date < b.start_date ? -1 : 1)
    return out
  }, [leaveReqs, year])
  // "ใช้ไปแล้ว" คำนวณสดจากรายการวันที่จริง (ไม่ใช่ snapshot ที่ parent ส่งมาตอน
  // เปิด modal) กันตัวเลขค้างเก่าทันทีหลังเพิ่ม/ลบวันย้อนหลังในหน้านี้เอง
  const liveUsedOf = (key: LeaveKey) => datesByType[key].reduce((sum, d) => sum + d.days, 0)

  // เพิ่มวันลาย้อนหลังแทนพนักงาน — feedback 2026-09-30: "สามารถเพิ่มวันย้อนหลัง
  // ได้เลยที่พักวันหยุดต่างๆ" ใช้ endpoint เดิมที่มีอยู่แล้ว (admin สร้างวันลาแทน
  // พนักงาน อนุมัติอัตโนมัติ) force:true เพราะเป็นการบันทึกย้อนหลังของแอดมิน
  // ไม่ใช่คำขอที่ต้องผ่าน cascade สิทธิ์ตอนจอง
  const qc = useQueryClient()
  const { showToast } = useToast()
  const [addFormFor, setAddFormFor] = useState<LeaveKey | null>(null)
  const [addDate, setAddDate] = useState('')
  const [addDays, setAddDays] = useState(1)
  const addMutation = useMutation({
    mutationFn: (key: LeaveKey) => api.post('/api/v1/admin/leave-requests', {
      employee_id: balance.employee_id, leave_type: LEAVE_KEY_TO_TYPE[key],
      start_date: addDate, end_date: addDate, days: addDays, leave_period: 'FULL',
      reason: 'เพิ่มย้อนหลังโดยแอดมิน', force: true,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'leave-requests', 'employee', balance.employee_id] })
      qc.invalidateQueries({ queryKey: ['admin', 'leave-balances'] })
      showToast('success', 'เพิ่มวันลาย้อนหลังแล้ว')
      setAddFormFor(null); setAddDate(''); setAddDays(1)
    },
    onError: (e: any) => showToast('error', e?.response?.data?.error?.message ?? 'เพิ่มไม่สำเร็จ'),
  })

  // แก้ไข/ลบวันลาย้อนหลังที่มีอยู่แล้ว — feedback 2026-09-30: "เพิ่มลบแก้ไขได้"
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDate, setEditDate] = useState('')
  const [editDays, setEditDays] = useState(1)
  const invalidateAfterChange = () => {
    qc.invalidateQueries({ queryKey: ['admin', 'leave-requests', 'employee', balance.employee_id] })
    qc.invalidateQueries({ queryKey: ['admin', 'leave-balances'] })
  }
  const editMutation = useMutation({
    mutationFn: (id: string) => api.patch(`/api/v1/admin/leave-requests/${id}`, { start_date: editDate, end_date: editDate, days: editDays }),
    onSuccess: () => { invalidateAfterChange(); showToast('success', 'แก้ไขวันลาแล้ว'); setEditingId(null) },
    onError: (e: any) => showToast('error', e?.response?.data?.error?.message ?? 'แก้ไขไม่สำเร็จ'),
  })
  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/api/v1/admin/leave-requests/${id}`),
    onSuccess: () => { invalidateAfterChange(); showToast('success', 'ลบวันลาแล้ว') },
    onError: (e: any) => showToast('error', e?.response?.data?.error?.message ?? 'ลบไม่สำเร็จ'),
  })

  useEffect(() => {
    function h(e: MouseEvent) { if (overlayRef.current === e.target) onClose() }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [onClose])

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])

  return (
    <div ref={overlayRef} style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 500, padding: 16,
    }}>
      <div style={{ background: '#fff', borderRadius: 18, width: 460, maxWidth: '100%', maxHeight: '85vh', overflowY: 'auto', overflowX: 'hidden', boxShadow: '0 20px 50px rgba(0,0,0,0.2)' }}>
        {/* Header */}
        <div style={{ padding: '14px 20px', borderBottom: '1px solid #E6ECF4', display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ width: 40, height: 40, borderRadius: 10, background: '#eef2ff', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#4f46e5', flexShrink: 0 }}><CalendarDays size={18} /></div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: '1rem', fontWeight: 800, color: '#0f172a' }}>แก้ไขโควต้าวันลา</div>
            <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginTop: 1 }}>
              {balance.full_name} ({balance.nickname}) — {balance.branch_name}
            </div>
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8' }} aria-label="ปิด"><X size={18}/></button>
        </div>

        {/* Quota inputs */}
        <div style={{ padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {LEAVE_TYPES.map(lt => {
            const used = liveUsedOf(lt.key)
            const q = quotas[lt.key]
            const overUsed = used > q
            const dates = datesByType[lt.key]
            const isOpen = expanded.has(lt.key)
            return (
              <div key={lt.key} style={{ borderRadius: 12, background: lt.bg, border: `1.5px solid ${lt.border}`, overflow: 'hidden' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '12px 14px' }}>
                  <span style={{ fontSize: '1.3rem', flexShrink: 0 }}>{lt.icon}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: '0.875rem', fontWeight: 700, color: lt.color }}>{lt.label}</div>
                    <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: 2, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                      <span>ใช้ไปแล้ว {used} วัน</span>
                      {overUsed && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: '#dc2626', fontWeight: 700 }}><AlertTriangle size={11} /> เกินโควต้า!</span>}
                      {dates.length > 0 && (
                        <button onClick={() => setExpanded(s => { const n = new Set(s); n.has(lt.key) ? n.delete(lt.key) : n.add(lt.key); return n })}
                          style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontSize: '0.72rem', fontWeight: 700, color: lt.color, textDecoration: 'underline' }}>
                          {isOpen ? 'ซ่อนวันที่' : `ดูวันที่ (${dates.length})`}
                        </button>
                      )}
                      <button onClick={() => { setAddFormFor(f => f === lt.key ? null : lt.key); setAddDate(''); setAddDays(1) }}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontSize: '0.72rem', fontWeight: 700, color: lt.color, textDecoration: 'underline' }}>
                        {addFormFor === lt.key ? 'ยกเลิกเพิ่ม' : '+ เพิ่มวันย้อนหลัง'}
                      </button>
                    </div>
                    <MiniBar used={used} quota={q} color={lt.color} />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <button
                      onClick={() => setQuotas(p => ({ ...p, [lt.key]: Math.max(0, p[lt.key] - 1) }))}
                      style={{ width: 28, height: 28, borderRadius: 8, border: '1px solid #e2e8f0', background: '#fff', cursor: 'pointer', fontWeight: 700, color: '#374151', fontSize: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                    >−</button>
                    <input
                      type="number"
                      min={0} step={0.5}
                      value={q}
                      onChange={e => setQuotas(p => ({ ...p, [lt.key]: parseQuota(e.target.value) }))}
                      style={{ width: 52, padding: '5px 6px', borderRadius: 8, border: `1.5px solid ${overUsed ? '#fca5a5' : '#e2e8f0'}`, fontSize: '0.95rem', fontWeight: 700, textAlign: 'center', fontFamily: 'inherit', color: overUsed ? '#dc2626' : '#0f172a' }}
                    />
                    <button
                      onClick={() => setQuotas(p => ({ ...p, [lt.key]: p[lt.key] + 1 }))}
                      style={{ width: 28, height: 28, borderRadius: 8, border: '1px solid #e2e8f0', background: '#fff', cursor: 'pointer', fontWeight: 700, color: '#374151', fontSize: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                    >+</button>
                    <span style={{ fontSize: '0.72rem', color: '#94a3b8', width: 24 }}>วัน</span>
                  </div>
                </div>
                {addFormFor === lt.key && (
                  <div style={{ padding: '0 14px 12px 46px', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <input type="date" value={addDate} onChange={e => setAddDate(e.target.value)}
                      style={{ padding: '6px 8px', borderRadius: 8, border: '1px solid #e2e8f0', fontSize: '0.78rem', fontFamily: 'inherit', background: '#fff' }} />
                    <input type="number" min={0.5} step={0.5} value={addDays} onChange={e => setAddDays(Math.max(0.5, parseFloat(e.target.value) || 1))}
                      style={{ width: 52, padding: '6px 8px', borderRadius: 8, border: '1px solid #e2e8f0', fontSize: '0.78rem', fontFamily: 'inherit', textAlign: 'center', background: '#fff' }} />
                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>วัน</span>
                    <button
                      onClick={() => addMutation.mutate(lt.key)}
                      disabled={!addDate || addMutation.isPending}
                      style={{ padding: '6px 14px', borderRadius: 8, border: 'none', background: !addDate || addMutation.isPending ? '#cbd5e1' : lt.color, color: '#fff', fontSize: '0.75rem', fontWeight: 700, cursor: !addDate || addMutation.isPending ? 'not-allowed' : 'pointer', fontFamily: 'inherit' }}>
                      {addMutation.isPending ? 'กำลังบันทึก…' : 'บันทึก'}
                    </button>
                  </div>
                )}
                {isOpen && dates.length > 0 && (
                  <div style={{ padding: '0 14px 12px 46px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {dates.map(d => (
                      editingId === d.id ? (
                        <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', background: 'rgba(255,255,255,0.8)', borderRadius: 8, padding: '5px 10px' }}>
                          <input type="date" value={editDate} onChange={e => setEditDate(e.target.value)}
                            style={{ padding: '5px 7px', borderRadius: 6, border: '1px solid #e2e8f0', fontSize: '0.72rem', fontFamily: 'inherit', background: '#fff' }} />
                          <input type="number" min={0.5} step={0.5} value={editDays} onChange={e => setEditDays(Math.max(0.5, parseFloat(e.target.value) || 1))}
                            style={{ width: 46, padding: '5px 7px', borderRadius: 6, border: '1px solid #e2e8f0', fontSize: '0.72rem', fontFamily: 'inherit', textAlign: 'center', background: '#fff' }} />
                          <button onClick={() => editMutation.mutate(d.id)} disabled={!editDate || editMutation.isPending}
                            style={{ padding: '4px 10px', borderRadius: 6, border: 'none', background: !editDate || editMutation.isPending ? '#cbd5e1' : lt.color, color: '#fff', fontSize: '0.7rem', fontWeight: 700, cursor: !editDate ? 'not-allowed' : 'pointer', fontFamily: 'inherit' }}>
                            บันทึก
                          </button>
                          <button onClick={() => setEditingId(null)} style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid #e2e8f0', background: '#fff', color: '#64748b', fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
                            ยกเลิก
                          </button>
                        </div>
                      ) : (
                        <div key={d.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.75rem', color: '#475569', background: 'rgba(255,255,255,0.6)', borderRadius: 8, padding: '5px 10px' }}>
                          <span>{d.start_date === d.end_date ? fmtShortDate(d.start_date) : `${fmtShortDate(d.start_date)} – ${fmtShortDate(d.end_date)}`}</span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <span style={{ fontWeight: 700 }}>{d.days} วัน</span>
                            <button onClick={() => { setEditingId(d.id); setEditDate(d.start_date.slice(0, 10)); setEditDays(d.days) }}
                              aria-label="แก้ไข" style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, color: '#64748b', display: 'flex' }}>
                              <Pencil size={12} />
                            </button>
                            <button onClick={() => { if (confirm('ลบวันลานี้?')) deleteMutation.mutate(d.id) }} disabled={deleteMutation.isPending}
                              aria-label="ลบ" style={{ background: 'none', border: 'none', cursor: deleteMutation.isPending ? 'default' : 'pointer', padding: 2, color: '#dc2626', display: 'flex' }}>
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>
                      )
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {/* Footer */}
        <div style={{ padding: '14px 22px', borderTop: '1px solid #E6ECF4', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <button onClick={onClose} style={{ padding: '9px 20px', borderRadius: 9, border: '1px solid #e2e8f0', background: '#fff', fontSize: '0.875rem', cursor: 'pointer', color: '#374151' }}>ยกเลิก</button>
          <button
            onClick={() => onSave(balance.employee_id, quotas)}
            style={{ padding: '9px 22px', borderRadius: 9, border: 'none', background: '#244B83', color: '#fff', fontSize: '0.875rem', fontWeight: 700, cursor: 'pointer' }}
          >บันทึกโควต้า</button>
        </div>
      </div>
    </div>
  )
}

// ── Default Quota Panel ───────────────────────────────────────────────────────
interface DefaultPanelProps {
  defaults: Quotas
  onChange: (q: Quotas) => void
  onApplyAll: () => void
  onApplyNew: () => void
  totalCount: number
}

function DefaultPanel({ defaults, onChange, onApplyAll, onApplyNew, totalCount }: DefaultPanelProps) {
  const [applyConfirm, setApplyConfirm] = useState<'all' | 'new' | null>(null)

  return (
    <div style={{ background: '#fff', border: '2px solid #c7d2fe', borderRadius: 14, padding: '16px 20px', marginBottom: 20, boxShadow: '0 1px 4px rgba(79,70,229,0.08)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
        <div style={{ width: 34, height: 34, borderRadius: 9, background: '#eef2ff', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#4f46e5' }}><Settings size={15} /></div>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: '0.9rem', fontWeight: 800, color: '#0f172a' }}>โควต้าเริ่มต้น (Default)</div>
          <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: 1 }}>กำหนดโควต้าพื้นฐานแล้วนำไปใช้กับพนักงานทั้งหมดหรือเฉพาะรายใหม่</div>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10, marginBottom: 14 }}>
        {LEAVE_TYPES.map(lt => (
          <div key={lt.key} style={{ background: lt.bg, border: `1px solid ${lt.border}`, borderRadius: 10, padding: '10px 12px' }}>
            <div style={{ fontSize: '0.78rem', fontWeight: 700, color: lt.color, marginBottom: 8 }}>{lt.icon} {lt.label}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                onClick={() => onChange({ ...defaults, [lt.key]: Math.max(0, defaults[lt.key] - 1) })}
                style={{ width: 24, height: 24, borderRadius: 6, border: '1px solid rgba(0,0,0,0.1)', background: 'rgba(255,255,255,0.7)', cursor: 'pointer', fontWeight: 700, fontSize: '0.9rem', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
              >−</button>
              <input
                type="number"
                min={0} step={0.5}
                value={defaults[lt.key]}
                onChange={e => onChange({ ...defaults, [lt.key]: parseQuota(e.target.value) })}
                style={{ flex: 1, padding: '4px 4px', borderRadius: 6, border: '1px solid rgba(0,0,0,0.1)', fontSize: '0.95rem', fontWeight: 800, textAlign: 'center', fontFamily: 'inherit', background: 'rgba(255,255,255,0.7)', color: lt.color, minWidth: 0 }}
              />
              <button
                onClick={() => onChange({ ...defaults, [lt.key]: defaults[lt.key] + 1 })}
                style={{ width: 24, height: 24, borderRadius: 6, border: '1px solid rgba(0,0,0,0.1)', background: 'rgba(255,255,255,0.7)', cursor: 'pointer', fontWeight: 700, fontSize: '0.9rem', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
              >+</button>
            </div>
            <div style={{ fontSize: '0.68rem', color: lt.color, opacity: 0.7, textAlign: 'center', marginTop: 4 }}>วัน / ปี</div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 10 }}>
        {applyConfirm === null ? (
          <>
            <button
              onClick={() => setApplyConfirm('new')}
              style={{ padding: '8px 16px', borderRadius: 8, border: '1.5px solid #c7d2fe', background: '#eef2ff', fontSize: '0.82rem', fontWeight: 600, cursor: 'pointer', color: '#4f46e5' }}
            >ใช้กับพนักงานใหม่ที่ยังไม่มีโควต้า</button>
            <button
              onClick={() => setApplyConfirm('all')}
              style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: '#4f46e5', fontSize: '0.82rem', fontWeight: 700, cursor: 'pointer', color: '#fff', display: 'flex', alignItems: 'center', gap: 6 }}
            ><RefreshCw size={14}/> ใช้กับพนักงานทั้งหมด ({totalCount} คน)</button>
          </>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px', borderRadius: 8, background: '#fef3c7', border: '1px solid #fde68a', flex: 1 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: '0.82rem', color: '#92400e', flex: 1 }}>
              <AlertTriangle size={13} style={{ flexShrink: 0 }} />
              {applyConfirm === 'all'
                ? `จะเขียนทับโควต้าของพนักงานทุกคน (${totalCount} คน) — ยืนยัน?`
                : 'จะตั้งโควต้าให้พนักงานที่ยังไม่มี — ยืนยัน?'}
            </span>
            <button
              onClick={() => setApplyConfirm(null)}
              style={{ padding: '5px 12px', borderRadius: 7, border: '1px solid #fde68a', background: '#fff', fontSize: '0.8rem', cursor: 'pointer', color: '#92400e' }}
            >ยกเลิก</button>
            <button
              onClick={() => { applyConfirm === 'all' ? onApplyAll() : onApplyNew(); setApplyConfirm(null) }}
              style={{ padding: '5px 14px', borderRadius: 7, border: 'none', background: '#d97706', color: '#fff', fontSize: '0.8rem', fontWeight: 700, cursor: 'pointer' }}
            >ยืนยัน</button>
          </div>
        )}
      </div>
    </div>
  )
}

// ── Mock Data ─────────────────────────────────────────────────────────────────
// ── Main Page ─────────────────────────────────────────────────────────────────
export default function LeaveBalancePage() {
  const { showToast } = useToast()
  const qc = useQueryClient()
  const isMobile = useIsMobile()

  const [year,         setYear]         = useState(new Date().getFullYear())
  const [defaults,     setDefaults]     = useState<Quotas>(DEFAULT_QUOTAS)
  const [editTarget,   setEditTarget]   = useState<LeaveBalance | null>(null)
  const [search,       setSearch]       = useState('')
  const [orgFilter,    setOrgFilter]    = useState<OrgFilterValue>(EMPTY_ORG_FILTER)
  const [showDefault,  setShowDefault]  = useState(true)
  const [selectedIds,  setSelectedIds]  = useState<Set<string>>(new Set())
  const [bulkEditOpen, setBulkEditOpen] = useState(false)
  const [bulkQuotas,   setBulkQuotas]  = useState<Quotas>(DEFAULT_QUOTAS)
  const [page,         setPage]        = useState(1)
  // กรองจากการ์ดสรุป: เกินโควต้า / ใกล้หมด / ปกติ
  const [quotaState,   setQuotaState]  = useState<'' | 'over' | 'near' | 'ok'>('')
  const PAGE_SIZE = 10

  // ── แก้ไขแบบตาราง (Excel-style) — พิมพ์แก้ตัวเลขทีละช่องได้ตรงๆ ทุกคนพร้อมกัน
  // ไม่ต้องติ๊กเลือกแบบ bulk edit เดิม (feedback 2026-10-01: "อยากให้เป็นหน้าตา
  // แบบกรอกแบบ Excel เลย ... ไม่ต้องติ๊กกดแบบแก้ไขพร้อมกันหลายคน")
  const [gridOpen,  setGridOpen]  = useState(false)
  const [gridDraft, setGridDraft] = useState<Record<string, Quotas>>({})
  const gridCellRefs = useRef<Record<string, HTMLInputElement | null>>({})

  const navigate = useNavigate()

  const { data: balances = [], isLoading: loading, refetch } = useQuery<LeaveBalance[]>({
    queryKey: ['admin', 'leave-balances', year],
    queryFn: () =>
      api.get('/api/v1/admin/leave-balances/employees', { params: { year } })
         .then(r => r.data.data),
  })
  const { data: orgEmployees = [] } = useQuery<ApiEmployeeOrg[]>({
    queryKey: ['admin', 'employees'],
    queryFn: () => api.get('/api/v1/admin/employees').then(r => r.data.data),
  })
  const { data: positions = [] } = useQuery<ApiPosition[]>({
    queryKey: ['positions'],
    queryFn: () => api.get('/api/v1/admin/positions').then(r => r.data.data),
  })
  const employeeOrgMap = useMemo(() => buildEmployeeOrgMap(orgEmployees, positions), [orgEmployees, positions])

  const batchMutation = useMutation({
    mutationFn: (items: { employee_id: string; leave_type: string; total_days: number }[]) =>
      api.post('/api/v1/admin/leave-balances/batch', { year, items }).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'leave-balances'] }),
    onError: () => showToast('error', 'บันทึกไม่สำเร็จ'),
  })

  const saving = batchMutation.isPending

  async function saveBatch(items: { employee_id: string; leave_type: string; total_days: number }[]) {
    if (items.length === 0) return
    await batchMutation.mutateAsync(items)
  }

  // Filters
  const currentYear = new Date().getFullYear()

  const isOverQuota = (b: LeaveBalance) => LEAVE_TYPES.some(lt => usedOf(b, lt.key) > quotaOf(b, lt.key))
  const isNearQuota = (b: LeaveBalance) => LEAVE_TYPES.some(lt => {
    const q = quotaOf(b, lt.key)
    return q !== 0 && usedOf(b, lt.key) / q >= 0.8 && usedOf(b, lt.key) <= q
  })
  const filtered = balances.filter(b => {
    if (!matchesOrgFilter(employeeOrgMap[b.employee_id], orgFilter)) return false
    if (quotaState === 'over' && !isOverQuota(b)) return false
    if (quotaState === 'near' && !isNearQuota(b)) return false
    if (quotaState === 'ok' && (isOverQuota(b) || isNearQuota(b))) return false
    if (search && !b.full_name.toLowerCase().includes(search.toLowerCase()) &&
                  !b.nickname.toLowerCase().includes(search.toLowerCase())) return false
    return true
  })

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  // พักร้อนคงเหลือ = โควต้า − ที่ใช้ไป (ติดลบ = ใช้เกินโควต้า) · ยังไม่ตั้งโควต้า → null (แสดง "—")
  function vacationLeft(b: LeaveBalance): number | null {
    const q = quotaOf(b, 'vacation')
    return q === 0 ? null : Number((q - usedOf(b, 'vacation')).toFixed(2))
  }
  const filterSubtitle = () =>
    [quotaState && `สถานะโควต้า: ${({ over: 'เกินโควต้า', near: 'ใกล้เต็ม', ok: 'ปกติ' } as Record<string, string>)[quotaState] ?? quotaState}`, search && `ค้นหา: "${search}"`].filter(Boolean).join(' · ') || 'ทุกคน'

  // พิมพ์ / PDF ยอดคงเหลือวันลาตามตัวกรอง (ทุกหน้า) — ลาป่วย/ลากิจ/พักร้อน "ใช้ไป / โควต้า" + พักร้อน "คงเหลือ" · A4 แนวตั้ง
  function printList() {
    const ok = printTable({
      title: `ยอดวันลาคงเหลือ ปี ${year + 543}`,
      subtitle: `${filterSubtitle()} · พักร้อนคงเหลือ = โควต้า − ที่ใช้ไป`,
      headers: ['รหัส', 'พนักงาน', 'สาขา', 'ลาป่วย (ใช้/โควต้า)', 'ลากิจ (ใช้/โควต้า)', 'พักร้อน (ใช้/โควต้า)', 'พักร้อนคงเหลือ (วัน)'],
      colWidths: ['10%', '24%', '14%', '13%', '13%', '13%', '13%'],
      rightCols: [3, 4, 5, 6],
      orientation: 'portrait',
      negativeRed: true,
      rows: filtered.map(b => {
        const left = vacationLeft(b)
        return [
          b.employee_code, b.nickname ? `${b.full_name} (${b.nickname})` : b.full_name, b.branch_name,
          `${usedOf(b, 'sick')} / ${quotaOf(b, 'sick')}`,
          `${usedOf(b, 'personal')} / ${quotaOf(b, 'personal')}`,
          `${usedOf(b, 'vacation')} / ${quotaOf(b, 'vacation')}`,
          left === null ? '—' : String(left),
        ]
      }),
    })
    if (!ok) window.alert('เบราว์เซอร์บล็อกหน้าต่างป๊อปอัป — อนุญาตป๊อปอัปแล้วลองใหม่')
  }

  // Export CSV ตามตัวกรอง (ทุกหน้า) — ตัวเลขแยกคอลัมน์ให้ Excel คำนวณต่อได้
  function exportCsv() {
    const rows: string[][] = [[
      'รหัส', 'ชื่อ-สกุล', 'ชื่อเล่น', 'สาขา',
      'ลาป่วยใช้ไป', 'ลาป่วยโควต้า', 'ลากิจใช้ไป', 'ลากิจโควต้า',
      'พักร้อนใช้ไป', 'พักร้อนโควต้า', 'พักร้อนคงเหลือ',
    ]]
    for (const b of filtered) {
      const left = vacationLeft(b)
      rows.push([
        b.employee_code, b.full_name, b.nickname, b.branch_name,
        String(usedOf(b, 'sick')), String(quotaOf(b, 'sick')),
        String(usedOf(b, 'personal')), String(quotaOf(b, 'personal')),
        String(usedOf(b, 'vacation')), String(quotaOf(b, 'vacation')),
        left === null ? '' : String(left),
      ])
    }
    downloadCsv(rows, `leave-balance-${year}.csv`)
  }
  useEffect(() => { setPage(1) }, [search, orgFilter, year, quotaState])
  useEffect(() => { if (page > totalPages) setPage(totalPages) }, [totalPages]) // eslint-disable-line react-hooks/exhaustive-deps

  // Stats
  const totalEmployees = balances.length
  const warnings = balances.filter(b =>
    LEAVE_TYPES.some(lt => usedOf(b, lt.key) > quotaOf(b, lt.key))
  ).length
  const nearLimit = balances.filter(b =>
    LEAVE_TYPES.some(lt => {
      const q = quotaOf(b, lt.key)
      if (q === 0) return false
      return usedOf(b, lt.key) / q >= 0.8 && usedOf(b, lt.key) <= q
    })
  ).length

  async function handleSave(employeeId: string, quotas: Quotas) {
    try {
      await saveBatch([
        { employee_id: employeeId, leave_type: 'SICK',       total_days: quotas.sick },
        { employee_id: employeeId, leave_type: 'PERSONAL',   total_days: quotas.personal },
        { employee_id: employeeId, leave_type: 'VACATION',   total_days: quotas.vacation },
      ])
      setEditTarget(null)
      showToast('success', 'บันทึกโควต้าเรียบร้อยแล้ว')
    } catch { showToast('error', 'บันทึกไม่สำเร็จ') }
  }

  async function handleApplyAll() {
    try {
      const items = balances.flatMap(b => [
        { employee_id: b.employee_id, leave_type: 'SICK',       total_days: defaults.sick },
        { employee_id: b.employee_id, leave_type: 'PERSONAL',   total_days: defaults.personal },
        { employee_id: b.employee_id, leave_type: 'VACATION',   total_days: defaults.vacation },
      ])
      await saveBatch(items)
      showToast('success', `ตั้งโควต้า Default ให้พนักงานทั้งหมด ${totalEmployees} คนแล้ว`)
    } catch { showToast('error', 'บันทึกไม่สำเร็จ') }
  }

  async function handleApplyNew() {
    try {
      const newEmps = balances.filter(b => b.sick.total === 0 && b.personal.total === 0 && b.vacation.total === 0)
      const items = newEmps.flatMap(b => [
        { employee_id: b.employee_id, leave_type: 'SICK',       total_days: defaults.sick },
        { employee_id: b.employee_id, leave_type: 'PERSONAL',   total_days: defaults.personal },
        { employee_id: b.employee_id, leave_type: 'VACATION',   total_days: defaults.vacation },
      ])
      await saveBatch(items)
      showToast('success', `ตั้งโควต้าให้พนักงานใหม่ ${newEmps.length} คนแล้ว`)
    } catch { showToast('error', 'บันทึกไม่สำเร็จ') }
  }

  async function handleBulkSave() {
    try {
      const items = [...selectedIds].flatMap(empId => [
        { employee_id: empId, leave_type: 'SICK',       total_days: bulkQuotas.sick },
        { employee_id: empId, leave_type: 'PERSONAL',   total_days: bulkQuotas.personal },
        { employee_id: empId, leave_type: 'VACATION',   total_days: bulkQuotas.vacation },
      ])
      await saveBatch(items)
      showToast('success', `แก้ไขโควต้าพนักงาน ${selectedIds.size} คนเรียบร้อยแล้ว`)
      setSelectedIds(new Set())
      setBulkEditOpen(false)
    } catch { showToast('error', 'บันทึกไม่สำเร็จ') }
  }

  function toggleSelect(id: string) {
    setSelectedIds(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  }

  function toggleAll() {
    if (selectedIds.size === filtered.length) setSelectedIds(new Set())
    else setSelectedIds(new Set(filtered.map(b => b.employee_id)))
  }

  // เปิดตาราง — เอาค่าปัจจุบัน (ตามตัวกรอง/ค้นหาที่เลือกอยู่บนจอ) มาตั้งเป็นค่าเริ่มต้น
  function openGrid() {
    const draft: Record<string, Quotas> = {}
    for (const b of filtered) {
      draft[b.employee_id] = { sick: b.sick.total, personal: b.personal.total, vacation: b.vacation.total, compensate: b.compensate.total }
    }
    setGridDraft(draft)
    setGridOpen(true)
  }
  function setGridCell(employeeId: string, key: LeaveKey, value: number) {
    setGridDraft(prev => ({ ...prev, [employeeId]: { ...prev[employeeId], [key]: value } }))
  }
  // Enter/ลูกศรขึ้น-ลง ย้ายไปช่องเดียวกันแถวถัดไป/ก่อนหน้า (ซ้าย-ขวาย้ายเฉพาะตอนเคอร์เซอร์
  // ชนขอบตัวเลขแล้ว กันรบกวนการแก้ตัวเลขในช่องปกติ) — เลียนแบบความรู้สึกกรอก Excel
  function handleGridKeyDown(e: React.KeyboardEvent<HTMLInputElement>, rowIdx: number, colIdx: number) {
    const input = e.currentTarget
    let nextRow = rowIdx, nextCol = colIdx
    if (e.key === 'Enter' || e.key === 'ArrowDown') nextRow = Math.min(filtered.length - 1, rowIdx + 1)
    else if (e.key === 'ArrowUp') nextRow = Math.max(0, rowIdx - 1)
    else if (e.key === 'ArrowRight' && input.selectionStart === input.value.length) nextCol = Math.min(LEAVE_TYPES.length - 1, colIdx + 1)
    else if (e.key === 'ArrowLeft' && input.selectionStart === 0) nextCol = Math.max(0, colIdx - 1)
    else return
    if (nextRow === rowIdx && nextCol === colIdx) return
    e.preventDefault()
    const targetEmp = filtered[nextRow]
    const targetKey = LEAVE_TYPES[nextCol].key
    const el = gridCellRefs.current[`${targetEmp.employee_id}_${targetKey}`]
    el?.focus(); el?.select()
  }
  const gridChangedCount = useMemo(() => {
    let n = 0
    for (const b of filtered) {
      const draft = gridDraft[b.employee_id]
      if (!draft) continue
      for (const lt of LEAVE_TYPES) if (draft[lt.key] !== quotaOf(b, lt.key)) n++
    }
    return n
  }, [filtered, gridDraft])
  async function handleGridSave() {
    const items: { employee_id: string; leave_type: string; total_days: number }[] = []
    for (const b of filtered) {
      const draft = gridDraft[b.employee_id]
      if (!draft) continue
      for (const lt of LEAVE_TYPES) {
        if (draft[lt.key] !== quotaOf(b, lt.key)) items.push({ employee_id: b.employee_id, leave_type: LEAVE_KEY_TO_TYPE[lt.key], total_days: draft[lt.key] })
      }
    }
    if (items.length === 0) { setGridOpen(false); return }
    try {
      await saveBatch(items)
      showToast('success', `บันทึก ${items.length} ช่องที่แก้ไขแล้ว`)
      setGridOpen(false)
    } catch { showToast('error', 'บันทึกไม่สำเร็จ') }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
      {loading && <div style={{ textAlign: 'center', padding: '60px 0', color: 'var(--text-muted)' }}>กำลังโหลด...</div>}
      {!loading && saving && <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5, padding: '8px 0', color: '#4f46e5', fontSize: '0.82rem' }}><Loader2 size={13} className="animate-spin" /> กำลังบันทึก...</div>}


      {/* Header */}
      <div style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h1 style={{ fontSize: '1.4rem', fontWeight: 800, color: '#0f172a', margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              โควต้าวันลาพนักงาน
              <InfoTooltip size="md" title="โควต้าวันลาพนักงาน" width={310} content={
                <ul style={{ margin: 0, paddingLeft: 16 }}>
                  <li>ตัวเลขที่เห็นในตาราง = <b>ใช้ไปแล้ว / โควต้ารวม</b> ต่อประเภทการลา ของปีที่เลือก</li>
                  <li>แถบสี: <b style={{ color: '#059669' }}>เขียว</b> = ยังเหลือเยอะ, <b style={{ color: '#d97706' }}>เหลือง</b> = ใกล้หมด (≥80%), <b style={{ color: '#dc2626' }}>แดง</b> = เกินโควต้าแล้ว</li>
                  <li>กดไอคอนดินสอท้ายแถวเพื่อแก้ไขทีละคน ดูวันที่ลาแต่ละประเภท หรือเพิ่ม/ลบวันย้อนหลังได้</li>
                  <li><b>แก้ไขแบบตาราง</b> — เปิดตารางเต็มจอ พิมพ์แก้โควต้าได้ทุกคนพร้อมกันแบบ Excel</li>
                  <li>ติ๊กเลือกหลายคน แล้วกด <b>แก้ไขพร้อมกัน</b> — ตั้งค่าเดียวกันให้ทุกคนที่เลือกรวดเดียว</li>
                </ul>
              } />
            </h1>
            <p style={{ margin: '4px 0 0', fontSize: '0.85rem', color: '#64748b' }}>
              กำหนดจำนวนวันลาต่อปีของพนักงานแต่ละคน — ยื่นลาเกินโควต้าได้ ถ้าอนุมัติยอดจะติดลบ
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <select value={year} onChange={e => setYear(Number(e.target.value))}
              style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid #e2e8f0', fontSize: '0.875rem', background: '#fff', cursor: 'pointer' }}>
              {[currentYear - 1, currentYear, currentYear + 1].map(y => (
                <option key={y} value={y}>ปี {y + 543}</option>
              ))}
            </select>
            <button
              onClick={() => navigate('/leave?tab=vacation-policy')}
              style={{
                padding: '9px 16px', borderRadius: 9,
                border: '1.5px solid #fcd34d', background: '#fef3c7',
                fontSize: '0.84rem', fontWeight: 600, cursor: 'pointer',
                color: '#d97706',
                display: 'flex', alignItems: 'center', gap: 6,
              }}
            ><Sparkles size={14} /> นโยบายพักร้อนตามอายุงาน <ExternalLink size={12} /></button>
            <button
              onClick={() => setShowDefault(s => !s)}
              style={{
                padding: '9px 16px', borderRadius: 9,
                border: `1.5px solid ${showDefault ? '#c7d2fe' : '#e2e8f0'}`,
                background: showDefault ? '#eef2ff' : '#fff',
                fontSize: '0.84rem', fontWeight: 600, cursor: 'pointer',
                color: showDefault ? '#4f46e5' : '#374151',
                display: 'flex', alignItems: 'center', gap: 6,
              }}
            ><Settings size={14} /> โควต้า Default {showDefault ? '▲' : '▼'}</button>
          </div>
        </div>

        {/* Stat cards */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginTop: 16 }}>
          {[
            // "พนักงานทั้งหมด" เดิมใช้ indigo (#4f46e5) ซึ่งเป็นสี Super Admin โดยเฉพาะ
            // (--sa-accent) ขัดกับ DESIGN.md "never mix orange and indigo" — เปลี่ยน
            // เป็นส้มแบรนด์แทน (feedback 2026-09-15 "คุมธีมส้มไปเลย")
            { q: '' as const, label: 'พนักงานทั้งหมด', value: totalEmployees,  icon: <Users size={18}/>,         color: '#244B83', bg: '#F4F6F9', iconColor: '#244B83' },
            { q: 'over' as const, label: 'เกินโควต้า',      value: warnings,        icon: <AlertCircle size={18}/>,   color: '#dc2626', bg: '#fee2e2', iconColor: '#dc2626' },
            { q: 'near' as const, label: 'ใกล้หมดโควต้า',  value: nearLimit,        icon: <AlertTriangle size={18}/>, color: '#d97706', bg: '#fef3c7', iconColor: '#d97706' },
            { q: 'ok' as const, label: 'ปกติ',           value: totalEmployees - warnings - nearLimit, icon: <CheckCircle2 size={18}/>, color: '#059669', bg: '#d1fae5', iconColor: '#059669' },
          ].map(s => (
            <div key={s.label} role="button" tabIndex={0} title={s.q ? `กดเพื่อดูเฉพาะ "${s.label}"` : 'กดเพื่อดูทั้งหมด'}
              onClick={() => setQuotaState(quotaState === s.q ? '' : s.q)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setQuotaState(quotaState === s.q ? '' : s.q) } }}
              style={{ background: '#fff', border: `1px solid ${quotaState === s.q && s.q ? s.color : '#e2e8f0'}`, borderRadius: 12, padding: '14px 16px', boxShadow: quotaState === s.q && s.q ? `0 0 0 3px color-mix(in srgb, ${s.color} 25%, transparent)` : '0 2px 6px rgba(0,0,0,0.05)', display: 'flex', alignItems: 'center', gap: 12, cursor: 'pointer', transition: 'box-shadow .15s, border-color .15s' }}>
              <div style={{ width: 40, height: 40, borderRadius: 10, background: `linear-gradient(135deg, color-mix(in srgb, ${s.iconColor} 55%, white), ${s.iconColor})`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', boxShadow: `0 4px 10px ${s.iconColor}4D`, flexShrink: 0 }}>{s.icon}</div>
              <div>
                <div style={{ fontSize: '1.5rem', fontWeight: 800, color: s.color, lineHeight: 1 }}>{s.value}</div>
                <div style={{ fontSize: '0.75rem', color: '#94a3b8', marginTop: 2 }}>{s.label}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* นโยบายพักร้อนตามอายุงาน (สูตร/โบนัส/reset/รายงาน) ย้ายไปรวมที่แท็บ
          "นโยบายพักร้อน" ของหน้าการลา&วันหยุดแล้ว (feedback 2026-09-15 — เดิม
          กระจาย 3 ที่ทำให้งง) ปุ่มด้านบนพาไปที่นั่น */}

      {/* Default quota panel */}
      {showDefault && (
        <DefaultPanel
          defaults={defaults}
          onChange={setDefaults}
          onApplyAll={handleApplyAll}
          onApplyNew={handleApplyNew}
          totalCount={totalEmployees}
        />
      )}

      {/* Filters + bulk actions */}
      <div style={{ background: '#fff', borderRadius: 12, border: '1px solid #e2e8f0', padding: '12px 16px', marginBottom: 14, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        {/* Search */}
        <div style={{ position: 'relative', flex: 1, minWidth: 180 }}>
          <Search size={13} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="ค้นหาชื่อหรือชื่อเล่น..."
            style={{ width: '100%', padding: '8px 10px 8px 32px', borderRadius: 8, border: '1px solid #e2e8f0', fontSize: '0.875rem', fontFamily: 'inherit', boxSizing: 'border-box' }}
          />
        </div>

        {/* Org filter */}
        <OrgFilterBar value={orgFilter} onChange={setOrgFilter} />

        <div style={{ flex: 1 }} />

        {/* Export CSV + พิมพ์/PDF (ตามตัวกรองปัจจุบัน ทุกหน้า) */}
        <ReportExportBar onExportCsv={exportCsv} onPrint={printList} disabled={filtered.length === 0} />

        <button onClick={openGrid}
          style={{ padding: '7px 14px', borderRadius: 8, border: '1px solid #c7d2fe', background: '#eef2ff', color: '#4f46e5', fontSize: '0.82rem', fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
          <Table2 size={14}/> แก้ไขแบบตาราง
        </button>

        {/* Bulk actions */}
        {selectedIds.size > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: '0.82rem', color: '#4f46e5', fontWeight: 700 }}>เลือก {selectedIds.size} คน</span>
            <button
              onClick={() => { setBulkQuotas(defaults); setBulkEditOpen(true) }}
              style={{ padding: '7px 14px', borderRadius: 8, border: 'none', background: '#4f46e5', color: '#fff', fontSize: '0.82rem', fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
            ><Pencil size={13}/> แก้ไขพร้อมกัน</button>
            <button
              onClick={() => setSelectedIds(new Set())}
              style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #e2e8f0', background: '#fff', fontSize: '0.82rem', cursor: 'pointer', color: '#64748b' }}
            >ยกเลิก</button>
          </div>
        )}
      </div>

      {/* Table (desktop) / Cards (mobile — grid 7 คอลัมน์เดิมแคบเกินไปบนจอเล็ก,
          feedback 2026-09-14: "ปรับหน้าจอ Admin ให้ responsive mobile ได้หมด") */}
      {filtered.length === 0 ? (
        <div style={{ background: '#fff', borderRadius: 14, border: '1px solid #e2e8f0', textAlign: 'center', padding: '50px 0', color: '#94a3b8', fontSize: '0.9rem' }}>ไม่พบพนักงานที่ตรงกับเงื่อนไข</div>
      ) : isMobile ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {paginated.map(b => {
            const isSelected = selectedIds.has(b.employee_id)
            const hasOverQuota = LEAVE_TYPES.some(lt => usedOf(b, lt.key) > quotaOf(b, lt.key))
            const hasNearLimit = !hasOverQuota && LEAVE_TYPES.some(lt => {
              const q = quotaOf(b, lt.key)
              return q > 0 && usedOf(b, lt.key) / q >= 0.8
            })
            return (
              <div key={b.employee_id} style={{
                background: isSelected ? '#fafbff' : hasOverQuota ? '#fff5f5' : '#fff',
                border: `1px solid ${isSelected ? '#c7d2fe' : '#e2e8f0'}`, borderRadius: 14, padding: '12px 14px',
                boxShadow: '0 1px 4px rgba(0,0,0,0.05)',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <input type="checkbox" checked={isSelected} onChange={() => toggleSelect(b.employee_id)}
                    style={{ accentColor: '#4f46e5', width: 16, height: 16, cursor: 'pointer', flexShrink: 0 }} />
                  <button onClick={() => navigate(`/employee/${b.employee_id}`)}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0, background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit' }}>
                    <div style={{
                      width: 30, height: 30, borderRadius: '50%', flexShrink: 0, overflow: 'hidden',
                      background: b.photo_url ? '#e2e8f0' : hasOverQuota ? '#fee2e2' : '#eef2ff',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: '0.72rem', fontWeight: 800, color: hasOverQuota ? '#dc2626' : '#4f46e5',
                    }}>
                      {b.photo_url
                        ? <img src={avatarUrl(b.photo_url, 60) ?? b.photo_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        : b.nickname.slice(0, 2)}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: '0.875rem', fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.full_name}</div>
                      <div style={{ fontSize: '0.72rem', color: '#94a3b8' }}>{b.nickname} · {b.branch_name}</div>
                    </div>
                  </button>
                  <button onClick={() => setEditTarget(b)}
                    style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid #e2e8f0', background: '#fff', color: '#4f46e5', flexShrink: 0 }}>
                    <Pencil size={13}/>
                  </button>
                </div>
                {(hasOverQuota || hasNearLimit) && (
                  <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
                    {hasOverQuota && (
                      <span style={{ fontSize: '0.68rem', fontWeight: 700, color: '#dc2626', background: '#fee2e2', padding: '1px 6px', borderRadius: 99, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        <AlertOctagon size={10} /> เกินโควต้า
                      </span>
                    )}
                    {hasNearLimit && (
                      <span style={{ fontSize: '0.68rem', fontWeight: 700, color: '#d97706', background: '#fef3c7', padding: '1px 6px', borderRadius: 99, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        <AlertTriangle size={10} /> ใกล้หมด
                      </span>
                    )}
                  </div>
                )}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,1fr)', gap: 8, marginTop: 10 }}>
                  {LEAVE_TYPES.map(lt => {
                    const used = usedOf(b, lt.key)
                    const quota = quotaOf(b, lt.key)
                    const sc = statusColor(used, quota)
                    return (
                      <div key={lt.key} style={{ background: '#f8fafc', borderRadius: 8, padding: '6px 8px' }}>
                        <div style={{ fontSize: '0.68rem', color: '#94a3b8', display: 'flex', alignItems: 'center', gap: 3 }}>{lt.icon}{lt.short}</div>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 2 }}>
                          <span style={{ fontSize: '0.92rem', fontWeight: 800, color: sc }}>{used}</span>
                          <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>/{quota === 0 ? '—' : quota}</span>
                        </div>
                        <MiniBar used={used} quota={quota} color={lt.color} />
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
      <div style={{ background: '#fff', borderRadius: 14, border: '1px solid #e2e8f0', boxShadow: '0 1px 4px rgba(0,0,0,0.05)', overflow: 'hidden' }}>
        {/* Table head */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: '36px 1.8fr 1fr repeat(4,1fr) 60px',
          gap: 0,
          background: '#f8fafc', borderBottom: '1px solid #e2e8f0',
        }}>
          <div style={{ padding: '10px 8px 10px 14px', display: 'flex', alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={filtered.length > 0 && selectedIds.size === filtered.length}
              onChange={toggleAll}
              style={{ accentColor: '#4f46e5', width: 15, height: 15, cursor: 'pointer' }}
            />
          </div>
          <div style={{ padding: '10px 12px', fontSize: '0.72rem', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.5px', display: 'flex', alignItems: 'center' }}>พนักงาน</div>
          <div style={{ padding: '10px 12px', fontSize: '0.72rem', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.5px', display: 'flex', alignItems: 'center' }}>สาขา</div>
          {LEAVE_TYPES.map(lt => (
            <div key={lt.key} style={{ padding: '10px 8px', fontSize: '0.72rem', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.5px', display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>{lt.icon}</span>{lt.key === 'vacation' ? 'พักร้อนคงเหลือ' : lt.short}
            </div>
          ))}
          <div />
        </div>

        {/* Rows */}
        {paginated.map((b, idx) => {
          const isSelected = selectedIds.has(b.employee_id)
          const hasOverQuota = LEAVE_TYPES.some(lt => usedOf(b, lt.key) > quotaOf(b, lt.key))
          const hasNearLimit = !hasOverQuota && LEAVE_TYPES.some(lt => {
            const q = quotaOf(b, lt.key)
            return q > 0 && usedOf(b, lt.key) / q >= 0.8
          })

          return (
            <div
              key={b.employee_id}
              style={{
                display: 'grid',
                gridTemplateColumns: '36px 1.8fr 1fr repeat(4,1fr) 60px',
                gap: 0,
                borderBottom: idx < paginated.length - 1 ? '1px solid #f8fafc' : 'none',
                background: isSelected ? '#fafbff' : hasOverQuota ? '#fff5f5' : 'transparent',
                transition: 'background 0.1s',
              }}
              onMouseEnter={e => { if (!isSelected && !hasOverQuota) e.currentTarget.style.background = '#fafbff' }}
              onMouseLeave={e => { if (!isSelected && !hasOverQuota) e.currentTarget.style.background = 'transparent' }}
            >
              {/* Checkbox */}
              <div style={{ padding: '14px 8px 14px 14px', display: 'flex', alignItems: 'center' }}>
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => toggleSelect(b.employee_id)}
                  style={{ accentColor: '#4f46e5', width: 15, height: 15, cursor: 'pointer' }}
                />
              </div>

              {/* Name */}
              <div style={{ padding: '12px 12px', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                <button onClick={() => navigate(`/employee/${b.employee_id}`)}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', minWidth: 0 }}>
                  <div style={{
                    width: 28, height: 28, borderRadius: '50%', flexShrink: 0, overflow: 'hidden',
                    background: b.photo_url ? '#e2e8f0' : hasOverQuota ? '#fee2e2' : '#eef2ff',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: '0.7rem', fontWeight: 800,
                    color: hasOverQuota ? '#dc2626' : '#4f46e5',
                  }}>
                    {b.photo_url
                      ? <img src={avatarUrl(b.photo_url, 56) ?? b.photo_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      : b.nickname.slice(0, 2)}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '0.875rem', fontWeight: 600, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {b.full_name}
                    </div>
                    <div style={{ fontSize: '0.72rem', color: '#94a3b8' }}>{b.nickname}</div>
                  </div>
                </button>
                {hasOverQuota && (
                  <div style={{ marginTop: 4, fontSize: '0.68rem', fontWeight: 700, color: '#dc2626', background: '#fee2e2', padding: '1px 6px', borderRadius: 99, display: 'inline-flex', alignItems: 'center', gap: 3, width: 'fit-content' }}>
                    <AlertOctagon size={10} /> เกินโควต้า
                  </div>
                )}
                {hasNearLimit && (
                  <div style={{ marginTop: 4, fontSize: '0.68rem', fontWeight: 700, color: '#d97706', background: '#fef3c7', padding: '1px 6px', borderRadius: 99, display: 'inline-flex', alignItems: 'center', gap: 3, width: 'fit-content' }}>
                    <AlertTriangle size={10} /> ใกล้หมด
                  </div>
                )}
              </div>

              {/* Branch */}
              <div style={{ padding: '12px', display: 'flex', alignItems: 'center' }}>
                <span style={{ fontSize: '0.8rem', color: '#64748b', lineHeight: 1.4 }}>{b.branch_name}</span>
              </div>

              {/* Leave type columns */}
              {LEAVE_TYPES.map(lt => {
                const used = usedOf(b, lt.key)
                const quota = quotaOf(b, lt.key)
                const sc = statusColor(used, quota)
                const isOver = used > quota

                return (
                  <div key={lt.key} style={{ padding: '12px 8px', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 2 }}>
                      <span style={{ fontSize: '0.95rem', fontWeight: 800, color: sc }}>{used}</span>
                      <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>/{quota === 0 ? '—' : quota}</span>
                      {isOver && <span title="ใช้เกินโควต้า" style={{ fontSize: '0.65rem', color: '#dc2626', fontWeight: 800 }}>เหลือ {quota - used}</span>}
                    </div>
                    <MiniBar used={used} quota={quota} color={lt.color} />
                    {quota === 0 && (
                      <div style={{ fontSize: '0.65rem', color: '#94a3b8', marginTop: 2 }}>ยังไม่กำหนด</div>
                    )}
                    {lt.key === 'vacation' && quota > 0 && (() => {
                      const left = Number((quota - used).toFixed(2))
                      return (
                        <div style={{ fontSize: '0.72rem', fontWeight: 700, marginTop: 3, color: left < 0 ? '#dc2626' : left === 0 ? '#d97706' : '#059669' }}>
                          {left >= 0 ? `เหลือ ${left} วัน` : `เกินมา ${-left} วัน`}
                        </div>
                      )
                    })()}
                  </div>
                )
              })}

              {/* Edit */}
              <div style={{ padding: '12px 10px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <button
                  onClick={() => setEditTarget(b)}
                  style={{
                    padding: '5px 10px', borderRadius: 7, border: '1px solid #e2e8f0',
                    background: '#fff', fontSize: '0.78rem', cursor: 'pointer', color: '#4f46e5', fontWeight: 600,
                  }}
                  onMouseEnter={e => { e.currentTarget.style.background = '#eef2ff'; e.currentTarget.style.borderColor = '#c7d2fe' }}
                  onMouseLeave={e => { e.currentTarget.style.background = '#fff'; e.currentTarget.style.borderColor = '#e2e8f0' }}
                ><Pencil size={13}/></button>
              </div>
            </div>
          )
        })}
      </div>
      )}

      <Pagination page={page} totalPages={totalPages} onChange={setPage} totalItems={filtered.length} itemLabel="คน" />

      {/* Edit single employee modal */}
      {editTarget && (
        <EditModal
          balance={editTarget}
          year={year}
          onSave={handleSave}
          onClose={() => setEditTarget(null)}
        />
      )}

      {/* Bulk edit modal */}
      {bulkEditOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 500, padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 18, width: 460, maxWidth: '100%', maxHeight: '85vh', overflowY: 'auto', overflowX: 'hidden', boxShadow: '0 20px 50px rgba(0,0,0,0.2)' }}>
            <div style={{ padding: '14px 20px', borderBottom: '1px solid #E6ECF4', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <div style={{ fontSize: '1rem', fontWeight: 800, color: '#0f172a' }}>แก้ไขโควต้าพร้อมกัน</div>
                <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginTop: 2 }}>จะนำไปใช้กับพนักงานที่เลือก {selectedIds.size} คน</div>
              </div>
              <button onClick={() => setBulkEditOpen(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8' }} aria-label="ปิด"><X size={18}/></button>
            </div>
            <div style={{ padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              {LEAVE_TYPES.map(lt => (
                <div key={lt.key} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', borderRadius: 10, background: lt.bg, border: `1.5px solid ${lt.border}` }}>
                  <span style={{ fontSize: '1.2rem' }}>{lt.icon}</span>
                  <span style={{ fontSize: '0.875rem', fontWeight: 700, color: lt.color, flex: 1 }}>{lt.label}</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button onClick={() => setBulkQuotas(p => ({ ...p, [lt.key]: Math.max(0, p[lt.key] - 1) }))} style={{ width: 28, height: 28, borderRadius: 8, border: '1px solid #e2e8f0', background: '#fff', cursor: 'pointer', fontWeight: 700, fontSize: '0.9rem', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>−</button>
                    <input type="number" min={0} step={0.5} value={bulkQuotas[lt.key]} onChange={e => setBulkQuotas(p => ({ ...p, [lt.key]: parseQuota(e.target.value) }))} style={{ width: 52, padding: '5px 6px', borderRadius: 8, border: '1.5px solid #e2e8f0', fontSize: '0.95rem', fontWeight: 700, textAlign: 'center', fontFamily: 'inherit' }} />
                    <button onClick={() => setBulkQuotas(p => ({ ...p, [lt.key]: p[lt.key] + 1 }))} style={{ width: 28, height: 28, borderRadius: 8, border: '1px solid #e2e8f0', background: '#fff', cursor: 'pointer', fontWeight: 700, fontSize: '0.9rem', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>+</button>
                    <span style={{ fontSize: '0.72rem', color: '#94a3b8', width: 24 }}>วัน</span>
                  </div>
                </div>
              ))}
            </div>
            <div style={{ padding: '14px 22px', borderTop: '1px solid #E6ECF4', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button onClick={() => setBulkEditOpen(false)} style={{ padding: '9px 20px', borderRadius: 9, border: '1px solid #e2e8f0', background: '#fff', fontSize: '0.875rem', cursor: 'pointer', color: '#374151' }}>ยกเลิก</button>
              <button onClick={handleBulkSave} style={{ padding: '9px 22px', borderRadius: 9, border: 'none', background: '#244B83', color: '#fff', fontSize: '0.875rem', fontWeight: 700, cursor: 'pointer' }}>บันทึก {selectedIds.size} คน</button>
            </div>
          </div>
        </div>
      )}

      {/* แก้ไขแบบตาราง (Excel-style) — เต็มจอ พิมพ์แก้ตัวเลขทุกคนพร้อมกันตรงๆ */}
      {gridOpen && (
        <div style={{ position: 'fixed', inset: 0, background: '#fff', zIndex: 600, display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '14px 20px', borderBottom: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0, flexWrap: 'wrap', gap: 10 }}>
            <div>
              <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#0f172a' }}>แก้ไขโควต้าแบบตาราง</div>
              <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginTop: 2 }}>
                พิมพ์แก้ไขตัวเลขในช่องได้ตรงๆ — กด Enter/ลูกศรขึ้นลงเพื่อย้ายช่อง ({filtered.length} คน)
                {gridChangedCount > 0 && <> · <span style={{ color: '#4f46e5', fontWeight: 700 }}>แก้ไขแล้ว {gridChangedCount} ช่อง</span></>}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => setGridOpen(false)} style={{ padding: '9px 18px', borderRadius: 9, border: '1px solid #e2e8f0', background: '#fff', fontSize: '0.85rem', cursor: 'pointer', color: '#374151' }}>ยกเลิก</button>
              <button onClick={handleGridSave} disabled={saving}
                style={{ padding: '9px 22px', borderRadius: 9, border: 'none', background: '#244B83', color: '#fff', fontSize: '0.875rem', fontWeight: 700, cursor: 'pointer', opacity: saving ? 0.7 : 1 }}>
                {saving ? 'กำลังบันทึก...' : gridChangedCount > 0 ? `บันทึก ${gridChangedCount} ช่อง` : 'ปิด'}
              </button>
            </div>
          </div>

          <div style={{ flex: 1, overflow: 'auto' }}>
            {filtered.length === 0 ? (
              <div style={{ textAlign: 'center', padding: 60, color: '#94a3b8', fontSize: '0.9rem' }}>ไม่พบพนักงานที่ตรงกับเงื่อนไข</div>
            ) : (
              <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 640 }}>
                <thead>
                  <tr>
                    <th style={{ position: 'sticky', top: 0, left: 0, zIndex: 3, background: '#f8fafc', padding: '10px 14px', textAlign: 'left', fontSize: '0.72rem', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.5px', borderBottom: '1px solid #e2e8f0', minWidth: 220 }}>พนักงาน</th>
                    {LEAVE_TYPES.map(lt => (
                      <th key={lt.key} style={{ position: 'sticky', top: 0, zIndex: 2, background: '#f8fafc', padding: '10px 8px', textAlign: 'center', fontSize: '0.78rem', fontWeight: 700, color: lt.color, borderBottom: '1px solid #e2e8f0', minWidth: 90 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>{lt.icon}{lt.short}</div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((b, rowIdx) => {
                    const rowBg = rowIdx % 2 === 0 ? '#fff' : '#fafbff'
                    return (
                      <tr key={b.employee_id}>
                        <td style={{ position: 'sticky', left: 0, zIndex: 1, background: rowBg, padding: '8px 14px', borderBottom: '1px solid #f1f5f9', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <div style={{ width: 26, height: 26, borderRadius: '50%', flexShrink: 0, overflow: 'hidden', background: b.photo_url ? '#e2e8f0' : '#eef2ff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.65rem', fontWeight: 800, color: '#4f46e5' }}>
                              {b.photo_url
                                ? <img src={avatarUrl(b.photo_url, 52) ?? b.photo_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                : b.nickname.slice(0, 2)}
                            </div>
                            <div>
                              <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#0f172a' }}>{b.nickname || b.full_name}</div>
                              <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>{b.branch_name}</div>
                            </div>
                          </div>
                        </td>
                        {LEAVE_TYPES.map((lt, colIdx) => {
                          const draftVal = gridDraft[b.employee_id]?.[lt.key] ?? quotaOf(b, lt.key)
                          const dirty = draftVal !== quotaOf(b, lt.key)
                          return (
                            <td key={lt.key} style={{ padding: '6px 8px', borderBottom: '1px solid #f1f5f9', background: rowBg, textAlign: 'center' }}>
                              <input
                                ref={el => { gridCellRefs.current[`${b.employee_id}_${lt.key}`] = el }}
                                type="number" min={0} step={0.5}
                                value={draftVal}
                                onChange={e => setGridCell(b.employee_id, lt.key, parseQuota(e.target.value))}
                                onKeyDown={e => handleGridKeyDown(e, rowIdx, colIdx)}
                                onFocus={e => e.target.select()}
                                style={{
                                  width: 64, padding: '6px 4px', borderRadius: 7, textAlign: 'center',
                                  border: `1.5px solid ${dirty ? '#818cf8' : '#e2e8f0'}`,
                                  background: dirty ? '#eef2ff' : '#fff',
                                  fontSize: '0.85rem', fontWeight: 700, color: dirty ? '#4338ca' : '#0f172a',
                                  fontFamily: 'inherit',
                                }}
                              />
                            </td>
                          )
                        })}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

