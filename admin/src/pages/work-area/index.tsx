// พื้นที่รับผิดชอบ — ผังล็อก/โซนของโกดัง + กำหนดว่าพนักงานคนไหนดูแลพื้นที่ไหน
import { useMemo, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { MapPinned, Plus, Pencil, Trash2, UserPlus, Star, X, Search, AlertTriangle } from 'lucide-react'
import { api } from '../../lib/axios'
import { useToast } from '../../components/ui/Toast'
import { useIsReadOnly } from '../../stores/authStore'
import Modal from '../../components/ui/Modal'
import Button from '../../components/ui/Button'
import ConfirmDialog from '../../components/ui/ConfirmDialog'
import EmptyState from '../../components/ui/EmptyState'
import SearchSelect from '../../components/shared/SearchSelect'

interface Emp { id: string; first_name: string; last_name: string; nickname?: string | null; employee_code: string; status?: string }
interface Area {
  id: string; branch_id: string; zone_name: string | null; code: string; name: string; sort_order: number; is_active: boolean
  assignments: { id: string; is_primary: boolean; employee: Emp }[]
}
interface Branch { id: string; name: string }

const empName = (e: Emp) => e.nickname ? `${e.nickname} (${e.first_name})` : `${e.first_name} ${e.last_name}`
const lbl: React.CSSProperties = { display: 'block', fontSize: '12px', fontWeight: 600, color: '#374151', marginBottom: 5 }
const inp: React.CSSProperties = { width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #e5e7eb', fontSize: '13px', boxSizing: 'border-box' }
const NATURAL = new Intl.Collator('th', { numeric: true })

export default function WorkAreaPage() {
  const qc = useQueryClient()
  const { showToast } = useToast()
  const readOnly = useIsReadOnly()

  const { data: branches = [] } = useQuery<Branch[]>({ queryKey: ['branches'], queryFn: () => api.get('/api/v1/admin/branches').then(r => r.data.data) })
  const { data: employees = [] } = useQuery<Emp[]>({ queryKey: ['admin', 'employees'], queryFn: () => api.get('/api/v1/admin/employees').then(r => r.data.data) })

  const [branchId, setBranchId] = useState('')
  const activeBranchId = branchId || branches.find(b => b.name.includes('วงษ์หิรัญ'))?.id || branches[0]?.id || ''
  const { data: areas = [], isLoading } = useQuery<Area[]>({
    queryKey: ['work-areas', activeBranchId],
    queryFn: () => api.get('/api/v1/admin/work-areas', { params: { branchId: activeBranchId } }).then(r => r.data.data),
    enabled: !!activeBranchId,
  })
  const invalidate = () => qc.invalidateQueries({ queryKey: ['work-areas'] })

  const [search, setSearch] = useState('')
  const [onlyUnassigned, setOnlyUnassigned] = useState(false)
  const [empFilter, setEmpFilter] = useState('')

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return areas
      .filter(a => !onlyUnassigned || a.assignments.length === 0)
      .filter(a => !empFilter || a.assignments.some(x => x.employee.id === empFilter))
      .filter(a => !q || `${a.code} ${a.name} ${a.assignments.map(x => empName(x.employee)).join(' ')}`.toLowerCase().includes(q))
      .sort((a, b) => (a.zone_name ?? '').localeCompare(b.zone_name ?? '', 'th') || a.sort_order - b.sort_order || NATURAL.compare(a.code, b.code))
  }, [areas, search, onlyUnassigned, empFilter])

  const zones = useMemo(() => {
    const m = new Map<string, Area[]>()
    for (const a of filtered) m.set(a.zone_name ?? 'ไม่ระบุกลุ่ม', [...(m.get(a.zone_name ?? 'ไม่ระบุกลุ่ม') ?? []), a])
    return [...m.entries()]
  }, [filtered])

  const unassigned = areas.filter(a => a.assignments.length === 0).length

  // ── เพิ่ม/แก้ไขพื้นที่ ──
  const [editing, setEditing] = useState<{ id?: string; code: string; name: string; zone_name: string } | null>(null)
  const saveArea = useMutation({
    mutationFn: () => {
      const e = editing!
      return e.id
        ? api.patch(`/api/v1/admin/work-areas/${e.id}`, { code: e.code, name: e.name, zone_name: e.zone_name.trim() || null })
        : api.post('/api/v1/admin/work-areas', { branch_id: activeBranchId, code: e.code, name: e.name, zone_name: e.zone_name.trim() || null, sort_order: areas.length + 1 })
    },
    onSuccess: () => { invalidate(); showToast('success', editing?.id ? 'แก้ไขพื้นที่แล้ว' : 'เพิ่มพื้นที่แล้ว'); setEditing(null) },
    onError: (e: any) => showToast('error', e?.response?.data?.error?.message ?? 'บันทึกไม่สำเร็จ'),
  })

  // ── ลบ ──
  const [delTarget, setDelTarget] = useState<Area | null>(null)
  const delArea = useMutation({
    mutationFn: (id: string) => api.delete(`/api/v1/admin/work-areas/${id}`),
    onSuccess: () => { invalidate(); showToast('success', 'ลบพื้นที่แล้ว'); setDelTarget(null) },
    onError: () => showToast('error', 'ลบไม่สำเร็จ'),
  })

  // ── กำหนดผู้ดูแล ──
  const [assignFor, setAssignFor] = useState<Area | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [primary, setPrimary] = useState<string | null>(null)
  function openAssign(a: Area) {
    setAssignFor(a); setPicked(a.assignments.map(x => x.employee.id)); setPrimary(a.assignments.find(x => x.is_primary)?.employee.id ?? null)
  }
  const saveAssign = useMutation({
    mutationFn: () => api.put(`/api/v1/admin/work-areas/${assignFor!.id}/assignees`, { employee_ids: picked, primary_id: primary && picked.includes(primary) ? primary : null }),
    onSuccess: () => { invalidate(); showToast('success', 'บันทึกผู้ดูแลแล้ว'); setAssignFor(null) },
    onError: (e: any) => showToast('error', e?.response?.data?.error?.message ?? 'บันทึกไม่สำเร็จ'),
  })
  const empById = useMemo(() => new Map(employees.map(e => [e.id, e])), [employees])
  const activeEmployees = employees.filter(e => !e.status || e.status === 'ACTIVE')

  return (
    <div style={{ padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <MapPinned size={22} />
        <h1 style={{ fontSize: '1.35rem', fontWeight: 800, margin: 0 }}>พื้นที่รับผิดชอบ</h1>
        <div style={{ flex: 1 }} />
        {!readOnly && <Button variant="primary" icon={<Plus size={15} />} disabled={!activeBranchId} onClick={() => setEditing({ code: '', name: '', zone_name: zones[0]?.[0] && zones[0][0] !== 'ไม่ระบุกลุ่ม' ? zones[0][0] : '' })}>เพิ่มพื้นที่</Button>}
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <select value={activeBranchId} onChange={e => setBranchId(e.target.value)} style={{ ...inp, width: 'auto', minWidth: 180 }}>
          {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 380 }}>
          <Search size={14} style={{ position: 'absolute', left: 10, top: 12, color: '#94a3b8' }} />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="ค้นหารหัส / ชื่อพื้นที่ / ชื่อผู้ดูแล" style={{ ...inp, paddingLeft: 30 }} />
        </div>
        <div style={{ minWidth: 220 }}>
          <SearchSelect value={empFilter} onChange={setEmpFilter} placeholder="ทุกคน (กรองตามผู้ดูแล)" style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid #e5e7eb', fontSize: '13px' }}
            options={[{ value: '', label: 'ทุกคน' }, ...activeEmployees.map(e => ({ value: e.id, label: empName(e), keywords: e.employee_code }))]} />
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '13px', cursor: 'pointer' }}>
          <input type="checkbox" checked={onlyUnassigned} onChange={e => setOnlyUnassigned(e.target.checked)} /> เฉพาะที่ยังไม่มีผู้ดูแล
        </label>
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: '13px' }}>
        <span className="premium-card" style={{ padding: '8px 14px' }}>ทั้งหมด <b>{areas.length}</b> พื้นที่</span>
        <span className="premium-card" style={{ padding: '8px 14px', color: '#15803d' }}>มีผู้ดูแลแล้ว <b>{areas.length - unassigned}</b></span>
        <button onClick={() => setOnlyUnassigned(v => !v)} className="premium-card" style={{ padding: '8px 14px', color: unassigned ? '#b45309' : '#64748b', background: unassigned ? '#fffbeb' : undefined, cursor: 'pointer', border: 'none' }}>
          ยังไม่มีผู้ดูแล <b>{unassigned}</b>
        </button>
      </div>

      {isLoading ? <div style={{ color: '#64748b' }}>กำลังโหลด…</div>
        : areas.length === 0 ? <EmptyState icon={<MapPinned size={28} />} title="ยังไม่มีพื้นที่ในสาขานี้" hint={readOnly ? undefined : 'กด "เพิ่มพื้นที่" เพื่อเริ่มสร้างผังล็อก'} />
        : zones.length === 0 ? <div style={{ color: '#64748b', padding: 20 }}>ไม่พบพื้นที่ที่ตรงกับตัวกรอง</div>
        : zones.map(([zone, list]) => (
          <div key={zone} className="premium-card" style={{ overflow: 'hidden' }}>
            <div style={{ padding: '10px 16px', background: '#f8fafc', fontWeight: 700, fontSize: '13px', borderBottom: '1px solid rgba(0,0,0,0.05)' }}>{zone} <span style={{ color: '#94a3b8', fontWeight: 600 }}>· {list.length} พื้นที่</span></div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                <tbody>
                  {list.map(a => (
                    <tr key={a.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '10px 16px', width: 100 }}><span style={{ fontFamily: 'monospace', fontWeight: 700, background: '#E6ECF4', padding: '3px 9px', borderRadius: 7 }}>{a.code}</span></td>
                      <td style={{ padding: '10px 8px', minWidth: 180, fontWeight: 600 }}>{a.name}</td>
                      <td style={{ padding: '10px 8px' }}>
                        {a.assignments.length === 0
                          ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '12px', fontWeight: 700, color: '#92400e', background: '#fef3c7', borderRadius: 99, padding: '3px 10px' }}><AlertTriangle size={12} /> ยังไม่มีผู้ดูแล</span>
                          : <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              {a.assignments.map(x => (
                                <span key={x.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '12px', fontWeight: 600, borderRadius: 99, padding: '3px 10px', background: x.is_primary ? '#dcfce7' : '#eef2f7', color: x.is_primary ? '#15803d' : '#374151' }}>
                                  {x.is_primary && <Star size={11} fill="currentColor" />}{empName(x.employee)}
                                </span>
                              ))}
                            </div>}
                      </td>
                      {!readOnly && (
                        <td style={{ padding: '10px 16px', whiteSpace: 'nowrap', textAlign: 'right' }}>
                          <Button size="sm" variant="secondary" icon={<UserPlus size={13} />} onClick={() => openAssign(a)}>ผู้ดูแล</Button>{' '}
                          <Button size="sm" variant="secondary" icon={<Pencil size={13} />} onClick={() => setEditing({ id: a.id, code: a.code, name: a.name, zone_name: a.zone_name ?? '' })}>แก้ไข</Button>{' '}
                          <Button size="sm" variant="danger-soft" icon={<Trash2 size={13} />} onClick={() => setDelTarget(a)} aria-label="ลบ" />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}

      {editing && (
        <Modal onClose={() => setEditing(null)} width={420}>
          <p style={{ fontWeight: 700, fontSize: '15px', margin: '0 0 14px' }}>{editing.id ? 'แก้ไขพื้นที่' : 'เพิ่มพื้นที่'}</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div><label style={lbl}>รหัสพื้นที่ * (เช่น A06, A10-1)</label><input style={inp} value={editing.code} onChange={e => setEditing(v => v && ({ ...v, code: e.target.value }))} autoFocus /></div>
            <div><label style={lbl}>ชื่อ/ประเภทสินค้า *</label><input style={inp} value={editing.name} onChange={e => setEditing(v => v && ({ ...v, name: e.target.value }))} placeholder="เช่น ปลั๊กไฟ" /></div>
            <div><label style={lbl}>กลุ่ม/คลัง</label><input style={inp} value={editing.zone_name} onChange={e => setEditing(v => v && ({ ...v, zone_name: e.target.value }))} placeholder="เช่น คลัง A" /></div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <Button variant="ghost" onClick={() => setEditing(null)}>ยกเลิก</Button>
              <Button variant="primary" loading={saveArea.isPending} disabled={!editing.code.trim() || !editing.name.trim()} onClick={() => saveArea.mutate()}>บันทึก</Button>
            </div>
          </div>
        </Modal>
      )}

      {assignFor && (
        <Modal onClose={() => setAssignFor(null)} width={460}>
          <p style={{ fontWeight: 700, fontSize: '15px', margin: '0 0 4px' }}>ผู้ดูแล {assignFor.code}</p>
          <p style={{ fontSize: '12.5px', color: '#64748b', margin: '0 0 12px' }}>{assignFor.name} · กดดาวเพื่อตั้งเป็นผู้ดูแลหลัก</p>
          <label style={lbl}>เพิ่มผู้ดูแล</label>
          <SearchSelect value="" onChange={v => v && !picked.includes(v) && setPicked(p => [...p, v])} placeholder="-- เลือกพนักงาน --"
            style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid #e5e7eb', fontSize: '13px' }}
            options={activeEmployees.filter(e => !picked.includes(e.id)).map(e => ({ value: e.id, label: empName(e), keywords: e.employee_code }))} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, margin: '12px 0 16px', minHeight: 40 }}>
            {picked.length === 0 && <span style={{ fontSize: '12.5px', color: '#94a3b8' }}>ยังไม่เลือกผู้ดูแล</span>}
            {picked.map(id => {
              const e = empById.get(id)
              return (
                <div key={id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: 8, background: '#f8fafc', border: '1px solid #e5e7eb', fontSize: '13px' }}>
                  <button onClick={() => setPrimary(primary === id ? null : id)} aria-label="ผู้ดูแลหลัก" style={{ background: 'none', border: 'none', cursor: 'pointer', color: primary === id ? '#16a34a' : '#cbd5e1', display: 'flex' }}><Star size={16} fill={primary === id ? 'currentColor' : 'none'} /></button>
                  <span style={{ flex: 1, fontWeight: 600 }}>{e ? empName(e) : id}</span>
                  <button onClick={() => { setPicked(p => p.filter(x => x !== id)); if (primary === id) setPrimary(null) }} aria-label="เอาออก" style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8', display: 'flex' }}><X size={15} /></button>
                </div>
              )
            })}
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={() => setAssignFor(null)}>ยกเลิก</Button>
            <Button variant="primary" loading={saveAssign.isPending} onClick={() => saveAssign.mutate()}>บันทึก</Button>
          </div>
        </Modal>
      )}

      {delTarget && (
        <ConfirmDialog title={`ลบพื้นที่ ${delTarget.code}?`} message={`"${delTarget.name}" จะถูกซ่อนจากรายการ และผู้ดูแลของพื้นที่นี้จะถูกปล่อย`} confirmLabel="ลบพื้นที่"
          onConfirm={() => delArea.mutate(delTarget.id)} onCancel={() => setDelTarget(null)} />
      )}
    </div>
  )
}
