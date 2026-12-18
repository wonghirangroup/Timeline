// พื้นที่รับผิดชอบ — ผังล็อก/โซนของโกดัง + กำหนดว่าพนักงานคนไหนดูแลพื้นที่ไหน
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { MapPinned, Plus, Pencil, Trash2, UserPlus, Star, X, Search, AlertTriangle, LayoutGrid, List, Move } from 'lucide-react'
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
  layout_x: number | null; layout_y: number | null; layout_w: number | null; layout_h: number | null; layout_color: string | null
  assignments: { id: string; is_primary: boolean; employee: Emp }[]
}
interface Branch { id: string; name: string }

const empName = (e: Emp) => e.nickname ? `${e.nickname} (${e.first_name})` : `${e.first_name} ${e.last_name}`
const lbl: React.CSSProperties = { display: 'block', fontSize: '12px', fontWeight: 600, color: '#374151', marginBottom: 5 }
const inp: React.CSSProperties = { width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #e5e7eb', fontSize: '13px', boxSizing: 'border-box' }
// ผังภาพ: ผังกว้าง 120 × สูง 160 เซลล์ (สัดส่วน 3:4) — ตำแหน่งเก็บเป็นเซลล์ ผังย่อ/ขยายตามความกว้างหน้าจอ
const COLS = 120, ROWS = 160
type Rect = { x: number; y: number; w: number; h: number }
const rectOf = (a: Area): Rect | null => a.layout_x == null || a.layout_y == null || a.layout_w == null || a.layout_h == null ? null : { x: a.layout_x, y: a.layout_y, w: a.layout_w, h: a.layout_h }
// สีกล่องในผัง (ตามผังที่วาด) — เก็บเป็นคีย์ใน work_areas.layout_color
const PALETTE: Record<string, { label: string; bg: string; bd: string }> = {
  gray:   { label: 'เทา',          bg: '#c9ccd3', bd: '#9aa0ab' },
  tan:    { label: 'น้ำตาลอ่อน',   bg: '#f0cfa0', bd: '#d4a96a' },
  yellow: { label: 'เหลือง',       bg: '#fff176', bd: '#e0c800' },
  blue:   { label: 'ฟ้า',          bg: '#b6d4f5', bd: '#7aaee6' },
  green:  { label: 'เขียว',        bg: '#a8dc5e', bd: '#7fb832' },
  orange: { label: 'ส้ม',          bg: '#f4a261', bd: '#d9792f' },
}
const NEUTRAL = { bg: '#e2e8f0', bd: '#94a3b8' }
const clampN = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const nameOf = (e: Emp) => e.nickname || e.first_name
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

  // ── ผังภาพ ──
  const placedCount = areas.filter(a => rectOf(a)).length
  const [viewPref, setViewPref] = useState<'map' | 'list' | null>(null)
  const view = viewPref ?? (placedCount > 0 ? 'map' : 'list')
  const [layoutEdit, setLayoutEdit] = useState(false)
  const canvasRef = useRef<HTMLDivElement>(null)
  const [override, setOverride] = useState<Record<string, Rect>>({})
  const [drag, setDrag] = useState<{ id: string; mode: 'move' | 'resize'; sx: number; sy: number; start: Rect } | null>(null)
  const saveLayout = useMutation({
    mutationFn: ({ id, r }: { id: string; r: Rect | null }) => api.patch(`/api/v1/admin/work-areas/${id}`, r
      ? { layout_x: r.x, layout_y: r.y, layout_w: r.w, layout_h: r.h } : { layout_x: null, layout_y: null, layout_w: null, layout_h: null }),
    onSuccess: () => { invalidate(); setOverride({}) },
    onError: () => { setOverride({}); showToast('error', 'บันทึกตำแหน่งไม่สำเร็จ') },
  })
  const clamp = (r: Rect): Rect => {
    const w = Math.max(2, Math.min(COLS, r.w)), h = Math.max(2, Math.min(ROWS, r.h))
    return { x: Math.max(0, Math.min(COLS - w, r.x)), y: Math.max(0, Math.min(ROWS - h, r.y)), w, h }
  }
  function onDragMove(e: React.PointerEvent) {
    if (!drag || !canvasRef.current) return
    const cell = canvasRef.current.getBoundingClientRect().width / region.w
    const dx = Math.round((e.clientX - drag.sx) / cell), dy = Math.round((e.clientY - drag.sy) / cell)
    const b = drag.start
    setOverride(o => ({ ...o, [drag.id]: clamp(drag.mode === 'move' ? { ...b, x: b.x + dx, y: b.y + dy } : { ...b, w: b.w + dx, h: b.h + dy }) }))
  }
  function onDragEnd() {
    if (!drag) return
    const r = override[drag.id]
    setDrag(null)
    if (r && (r.x !== drag.start.x || r.y !== drag.start.y || r.w !== drag.start.w || r.h !== drag.start.h)) saveLayout.mutate({ id: drag.id, r })
    else setOverride(o => { const n = { ...o }; delete n[drag.id]; return n })
  }
  const unplaced = areas.filter(a => !rectOf(a))

  // พื้นที่ที่ผังแสดง: โหมดดู = ครอบเฉพาะส่วนที่มีกล่อง (ผังเต็มจอ) · โหมดแก้ไข = ผังเต็ม 120×160 เพื่อให้ลากไปไหนก็ได้
  const region = useMemo(() => {
    const rs = areas.map(rectOf).filter((r): r is Rect => !!r)
    if (layoutEdit || rs.length === 0) return { x: 0, y: 0, w: COLS, h: ROWS }
    const x0 = clampN(Math.min(...rs.map(r => r.x)) - 2, 0, COLS), y0 = clampN(Math.min(...rs.map(r => r.y)) - 2, 0, ROWS)
    const x1 = clampN(Math.max(...rs.map(r => r.x + r.w)) + 2, 0, COLS), y1 = clampN(Math.max(...rs.map(r => r.y + r.h)) + 2, 0, ROWS)
    return { x: x0, y: y0, w: Math.max(10, x1 - x0), h: Math.max(10, y1 - y0) }
  }, [areas, layoutEdit])
  const [cw, setCw] = useState(900) // ความกว้างผัง (px) — ใช้คำนวณขนาดตัวอักษรให้เต็มกล่อง
  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setCw(el.getBoundingClientRect().width))
    ro.observe(el); setCw(el.getBoundingClientRect().width)
    return () => ro.disconnect()
  }, [view, isLoading, areas.length, layoutEdit])

  // ── เพิ่ม/แก้ไขพื้นที่ ──
  const [editing, setEditing] = useState<{ id?: string; code: string; name: string; zone_name: string; layout_color: string } | null>(null)
  const saveArea = useMutation({
    mutationFn: () => {
      const e = editing!
      return e.id
        ? api.patch(`/api/v1/admin/work-areas/${e.id}`, { code: e.code, name: e.name, zone_name: e.zone_name.trim() || null, layout_color: e.layout_color || null })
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
        <div style={{ display: 'inline-flex', border: '1px solid #e5e7eb', borderRadius: 8, overflow: 'hidden' }}>
          {([['map', 'ผัง', <LayoutGrid size={14} key="m" />], ['list', 'รายการ', <List size={14} key="l" />]] as const).map(([k, t, ic]) => (
            <button key={k} onClick={() => { setViewPref(k); if (k === 'list') setLayoutEdit(false) }} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '7px 14px', fontSize: '13px', fontWeight: 700, border: 'none', cursor: 'pointer', background: view === k ? '#244B83' : '#fff', color: view === k ? '#fff' : '#64748b' }}>{ic}{t}</button>
          ))}
        </div>
        {!readOnly && view === 'map' && <Button variant={layoutEdit ? 'success' : 'secondary'} icon={<Move size={15} />} onClick={() => setLayoutEdit(v => !v)}>{layoutEdit ? 'เสร็จสิ้นการแก้ผัง' : 'แก้ไขผัง'}</Button>}
        {!readOnly && <Button variant="primary" icon={<Plus size={15} />} disabled={!activeBranchId} onClick={() => setEditing({ code: '', name: '', layout_color: '', zone_name: zones[0]?.[0] && zones[0][0] !== 'ไม่ระบุกลุ่ม' ? zones[0][0] : '' })}>เพิ่มพื้นที่</Button>}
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

      {view === 'map' && !isLoading && areas.length > 0 && (
        <div className="premium-card" style={{ padding: 14 }}>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: '12px', color: '#64748b', marginBottom: 10, alignItems: 'center' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><i style={{ width: 14, height: 12, borderRadius: 3, background: '#e2e8f0', border: '2px dashed #dc2626', display: 'inline-block' }} /> ยังไม่มีผู้ดูแล</span>
            <span>สีกล่อง = ประเภทพื้นที่ตามผัง</span>
            <span>{layoutEdit ? 'ลากกล่องเพื่อย้าย · ลากมุมขวาล่างเพื่อปรับขนาด · บันทึกอัตโนมัติ' : 'กดที่กล่องเพื่อกำหนด/ดูผู้ดูแล'}</span>
          </div>
          {placedCount === 0 && (
            <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 10, padding: '10px 14px', marginBottom: 10, fontSize: '13px', color: '#92400e' }}>
              ยังไม่มีพื้นที่ไหนถูกวางตำแหน่งในผัง (ตอนนี้ผังจึงว่าง) — {readOnly ? 'ให้แอดมินวางตำแหน่งก่อน หรือดูในมุมมอง "รายการ"' : 'กด "แก้ไขผัง" แล้วกดเลือกพื้นที่จากรายการ "ยังไม่ได้วางในผัง" เพื่อวาง'}
            </div>
          )}
          <div ref={canvasRef} onPointerMove={onDragMove} onPointerUp={onDragEnd} onPointerCancel={onDragEnd}
            style={{ position: 'relative', width: `min(100%, calc((100dvh - 290px) * ${region.w / region.h}))`, minWidth: 320, margin: '0 auto', aspectRatio: `${region.w} / ${region.h}`, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, touchAction: layoutEdit ? 'none' : undefined }}>
            {areas.map(a => {
              const r = override[a.id] ?? rectOf(a)
              if (!r) return null
              const has = a.assignments.length > 0
              const pal = (a.layout_color && PALETTE[a.layout_color]) || NEUTRAL
              const dim = !!empFilter && !a.assignments.some(x => x.employee.id === empFilter)
              const people = a.assignments.map(x => nameOf(x.employee)).join(', ')
              const cell = cw / region.w
              const wpx = r.w * cell, hpx = r.h * cell
              const mode: 'row' | 'col' | 'block' = hpx < 36 || wpx > hpx * 3 ? 'row' : hpx > wpx * 1.8 ? 'col' : 'block'
              // ขนาดตัวอักษรคำนวณจากขนาดกล่องจริง (px) ให้เต็มช่อง — ภาษาไทยกว้างเฉลี่ย ~0.6 ของขนาดฟอนต์
              let content: React.ReactNode
              if (mode === 'row') {
                const len = a.code.length + a.name.length + (people ? people.length + 3 : 0) + 2
                const fs = clampN(Math.min(hpx * 0.52, (wpx - 10) / (len * 0.6)), 8, 22)
                content = <div style={{ fontSize: fs, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}><b>{a.code}</b> {a.name}{people && <b style={{ color: '#0f3d91' }}> › {people}</b>}</div>
              } else if (mode === 'col') {
                const fc = clampN((wpx - 4) / (a.code.length * 0.62 + 0.3), 8, 19)
                const avail = hpx - fc * 1.6 - 8
                const cols = people ? 2 : 1
                const fn = clampN(Math.min((wpx - 6) / (cols * 1.3), avail / (Math.max(a.name.length, people.length, 1) * 0.66)), 8, 19)
                content = (
                  <>
                    <b style={{ fontSize: fc, fontFamily: 'monospace', lineHeight: 1.1 }}>{a.code}</b>
                    <div style={{ display: 'flex', flexDirection: 'row-reverse', gap: 2, flex: 1, minHeight: 0, justifyContent: 'center' }}>
                      <span style={{ writingMode: 'vertical-rl', fontSize: fn, lineHeight: 1.15, overflow: 'hidden' }}>{a.name}</span>
                      {people && <b style={{ writingMode: 'vertical-rl', fontSize: fn, lineHeight: 1.15, color: '#0f3d91', overflow: 'hidden' }}>{people}</b>}
                    </div>
                  </>
                )
              } else {
                const longest = Math.max(a.code.length * 0.8, Math.min(a.name.length, 9), Math.min(people.length, 9), 4)
                const fs = clampN((wpx - 6) / (longest * 0.6), 8, 16)
                content = (
                  <div style={{ fontSize: fs, lineHeight: 1.15, textAlign: 'center', wordBreak: 'break-word', overflow: 'hidden', maxHeight: '100%' }}>
                    <b style={{ display: 'block', fontFamily: 'monospace' }}>{a.code}</b>
                    <div>{a.name}</div>
                    {people && <b style={{ display: 'block', color: '#0f3d91' }}>{people}</b>}
                  </div>
                )
              }
              return (
                <div key={a.id} title={`${a.code} · ${a.name}\n${has ? 'ผู้ดูแล: ' + a.assignments.map(x => empName(x.employee)).join(', ') : 'ยังไม่มีผู้ดูแล'}`}
                  onClick={() => { if (!layoutEdit && !readOnly) openAssign(a) }}
                  onPointerDown={e => { if (!layoutEdit) return; e.preventDefault(); canvasRef.current?.setPointerCapture?.(e.pointerId); setDrag({ id: a.id, mode: 'move', sx: e.clientX, sy: e.clientY, start: r }) }}
                  style={{ position: 'absolute', left: `${(r.x - region.x) / region.w * 100}%`, top: `${(r.y - region.y) / region.h * 100}%`, width: `${r.w / region.w * 100}%`, height: `${r.h / region.h * 100}%`, boxSizing: 'border-box', overflow: 'hidden',
                    background: pal.bg, border: has ? `1px solid ${pal.bd}` : '2px dashed #dc2626', borderRadius: 4, opacity: dim ? 0.25 : 1,
                    cursor: layoutEdit ? 'move' : readOnly ? 'default' : 'pointer', display: 'flex', flexDirection: mode === 'col' ? 'column' : 'row', alignItems: 'center', justifyContent: 'center', gap: 2, padding: 2, color: '#111827', userSelect: 'none' }}>
                  {content}
                  {layoutEdit && (
                    <span onPointerDown={e => { e.stopPropagation(); e.preventDefault(); canvasRef.current?.setPointerCapture?.(e.pointerId); setDrag({ id: a.id, mode: 'resize', sx: e.clientX, sy: e.clientY, start: r }) }}
                      style={{ position: 'absolute', right: 0, bottom: 0, width: 12, height: 12, background: '#244B83', cursor: 'nwse-resize', borderTopLeftRadius: 4 }} />
                  )}
                </div>
              )
            })}
          </div>
          {layoutEdit && unplaced.length > 0 && (
            <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid #e5e7eb' }}>
              <div style={{ fontSize: '12px', fontWeight: 700, color: '#374151', marginBottom: 6 }}>ยังไม่ได้วางในผัง ({unplaced.length}) — กดเพื่อวางที่มุมซ้ายบน แล้วลากไปที่ตำแหน่งที่ต้องการ</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {unplaced.map(a => <button key={a.id} onClick={() => saveLayout.mutate({ id: a.id, r: { x: 2, y: 2, w: 10, h: 8 } })} style={{ fontSize: '12px', fontWeight: 600, padding: '4px 10px', borderRadius: 99, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}>{a.code} · {a.name}</button>)}
              </div>
            </div>
          )}
          {!layoutEdit && unplaced.length > 0 && <div style={{ marginTop: 10, fontSize: '12px', color: '#b45309' }}>มี {unplaced.length} พื้นที่ที่ยังไม่ได้วางในผัง — กด "แก้ไขผัง" เพื่อวาง หรือดูในมุมมอง "รายการ"</div>}
        </div>
      )}

      {view === 'list' && (isLoading ? <div style={{ color: '#64748b' }}>กำลังโหลด…</div>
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
                          <Button size="sm" variant="secondary" icon={<Pencil size={13} />} onClick={() => setEditing({ id: a.id, code: a.code, name: a.name, zone_name: a.zone_name ?? '', layout_color: a.layout_color ?? '' })}>แก้ไข</Button>{' '}
                          <Button size="sm" variant="danger-soft" icon={<Trash2 size={13} />} onClick={() => setDelTarget(a)} aria-label="ลบ" />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )))}

      {view === 'map' && !isLoading && areas.length === 0 && <EmptyState icon={<MapPinned size={28} />} title="ยังไม่มีพื้นที่ในสาขานี้" hint={readOnly ? undefined : 'กด "เพิ่มพื้นที่" เพื่อเริ่มสร้างผังล็อก'} />}

      {editing && (
        <Modal onClose={() => setEditing(null)} width={420}>
          <div style={{ padding: 24 }}>
          <p style={{ fontWeight: 700, fontSize: '15px', margin: '0 0 14px' }}>{editing.id ? 'แก้ไขพื้นที่' : 'เพิ่มพื้นที่'}</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div><label style={lbl}>รหัสพื้นที่ * (เช่น A06, A10-1)</label><input style={inp} value={editing.code} onChange={e => setEditing(v => v && ({ ...v, code: e.target.value }))} autoFocus /></div>
            <div><label style={lbl}>ชื่อ/ประเภทสินค้า *</label><input style={inp} value={editing.name} onChange={e => setEditing(v => v && ({ ...v, name: e.target.value }))} placeholder="เช่น ปลั๊กไฟ" /></div>
            <div><label style={lbl}>กลุ่ม/คลัง</label><input style={inp} value={editing.zone_name} onChange={e => setEditing(v => v && ({ ...v, zone_name: e.target.value }))} placeholder="เช่น คลัง A" /></div>
            {editing.id && (
              <div><label style={lbl}>สีกล่องในผัง</label>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {[['', 'ไม่ระบุ', NEUTRAL], ...Object.entries(PALETTE).map(([k, v]) => [k, v.label, v] as const)].map(([k, label, c]: any) => (
                    <button key={k} type="button" onClick={() => setEditing(v => v && ({ ...v, layout_color: k }))} title={label}
                      style={{ width: 34, height: 28, borderRadius: 7, background: c.bg, border: editing.layout_color === k ? '2.5px solid #244B83' : `1px solid ${c.bd}`, cursor: 'pointer' }} />
                  ))}
                </div>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <Button variant="ghost" onClick={() => setEditing(null)}>ยกเลิก</Button>
              <Button variant="primary" loading={saveArea.isPending} disabled={!editing.code.trim() || !editing.name.trim()} onClick={() => saveArea.mutate()}>บันทึก</Button>
            </div>
          </div>
          </div>
        </Modal>
      )}

      {assignFor && (
        <Modal onClose={() => setAssignFor(null)} width={460}>
          <div style={{ padding: 24 }}>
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
