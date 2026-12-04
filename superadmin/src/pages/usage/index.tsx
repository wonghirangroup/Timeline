// superadmin/src/pages/usage/index.tsx
// การใช้งานระบบ: ลิมิตรวมของเครื่อง · การใช้ข้อมูลตาม วัน/เดือน/ปี · จุดพีค · แยกรายบริษัท
// ขนาดข้อมูลต่อบริษัทเป็นค่าประมาณ (แบ่งขนาดตารางตามสัดส่วนแถว)
import { useEffect, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { HardDrive, Cpu, MemoryStick, Database } from 'lucide-react'
import { api } from '../../lib/axios'
import { useToast } from '../../components/ui/Toast'

interface Overview {
  system: { mem_total_mb: number; mem_used_mb: number; cpus: number; load_pct: number; disk_total_mb: number; disk_used_mb: number }
  db: { used_bytes: number; capacity_gb: number | null; growth_30d_bytes: number; months_to_full: number | null }
  tenants: { id: string; name: string; plan: string; active_employees: number; db_bytes: number; growth_30d_bytes: number }[]
}
type TypeDef = { key: string; label: string }
interface Activity { series: Array<Record<string, number | string>>; types: TypeDef[] }
interface Peaks {
  days: Array<Record<string, number | string>>
  hours: { hour: string; requests: number; errors: number; avg_ms: number }[]
  system: { date: string; mem_used_mb: number; mem_total_mb: number; load_pct: number }[]
  metering_since: string | null
  types: TypeDef[]
}
type Granularity = 'day' | 'month' | 'year'

const TYPE_COLORS = ['#244B83', '#f59e0b', '#10b981', '#8b5cf6', '#06b6d4']
const MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']

const card: React.CSSProperties = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: '16px 18px', boxShadow: '0 1px 4px rgba(0,0,0,0.05)', minWidth: 0 }
const h2: React.CSSProperties = { fontSize: '0.95rem', fontWeight: 800, margin: '0 0 10px', color: 'var(--text-main)' }
const th: React.CSSProperties = { textAlign: 'left', padding: '8px 10px', fontSize: '0.74rem', color: '#64748b', borderBottom: '1px solid #e2e8f0', whiteSpace: 'nowrap' }
const td: React.CSSProperties = { padding: '7px 10px', fontSize: '0.82rem', borderBottom: '1px solid #f1f5f9', whiteSpace: 'nowrap' }
const tdNum: React.CSSProperties = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }
const muted: React.CSSProperties = { fontSize: '0.76rem', color: '#64748b' }

function fmtBytes(b: number) {
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(2)} GB`
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`
  return `${Math.round(b / 1024)} KB`
}
const fmtGb = (mb: number) => `${(mb / 1024).toFixed(1)} GB`
function periodLabel(p: string, g: Granularity) {
  if (g === 'year') return String(Number(p) + 543)
  if (g === 'month') return `${MONTHS[Number(p.slice(5, 7)) - 1]} ${String((Number(p.slice(0, 4)) + 543) % 100)}`
  return `${Number(p.slice(8, 10))} ${MONTHS[Number(p.slice(5, 7)) - 1]}`
}
// เขียว < 70% · เหลือง 70–85% · แดง ≥ 85%
const levelColor = (pct: number) => (pct >= 85 ? '#dc2626' : pct >= 70 ? '#d97706' : '#16a34a')
const levelText = (pct: number) => (pct >= 85 ? 'ใกล้เต็ม' : pct >= 70 ? 'ควรเฝ้าดู' : 'ปกติ')

function Gauge({ icon, label, pct, main, sub }: { icon: React.ReactNode; label: string; pct: number | null; main: string; sub: string }) {
  return (
    <div style={card}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, ...muted, fontWeight: 700 }}>{icon}{label}</div>
      <div style={{ fontSize: '1.35rem', fontWeight: 800, margin: '6px 0 2px', color: 'var(--text-main)' }}>{main}</div>
      {pct !== null && (
        <>
          <div role="meter" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} style={{ height: 7, borderRadius: 99, background: '#f1f5f9', overflow: 'hidden', margin: '6px 0 4px' }}>
            <div style={{ width: `${Math.min(100, pct)}%`, height: '100%', background: levelColor(pct) }} />
          </div>
          <div style={{ fontSize: '0.74rem', fontWeight: 700, color: levelColor(pct) }}>{pct}% · {levelText(pct)}</div>
        </>
      )}
      <div style={{ ...muted, marginTop: 4 }}>{sub}</div>
    </div>
  )
}

function Bars({ data, parts, label }: { data: Array<Record<string, number | string>>; parts: { key: string; label: string; color: string }[]; label: (p: string) => string }) {
  const totals = data.map(d => parts.reduce((a, p) => a + Number(d[p.key] ?? 0), 0))
  const max = Math.max(1, ...totals)
  return (
    <div style={{ overflowX: 'auto' }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 190, minWidth: data.length * 22 }}>
        {data.map((d, i) => (
          <div key={String(d.period)} title={`${label(String(d.period))}\n${parts.map(p => `${p.label}: ${Number(d[p.key] ?? 0).toLocaleString()}`).join('\n')}\nรวม ${totals[i].toLocaleString()}`}
            style={{ flex: 1, height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
            {parts.map(p => {
              const v = Number(d[p.key] ?? 0)
              return v ? <div key={p.key} style={{ height: `${(v / max) * 100}%`, background: p.color }} /> : null
            })}
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 3, minWidth: data.length * 22, marginTop: 4 }}>
        {data.map((d, i) => (
          <div key={String(d.period)} style={{ flex: 1, textAlign: 'center', fontSize: '0.62rem', color: '#94a3b8', whiteSpace: 'nowrap', overflow: 'visible' }}>
            {data.length <= 12 || i % 5 === 4 || i === 0 ? label(String(d.period)) : ''}
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', marginTop: 8 }}>
        {parts.map(p => <span key={p.key} style={muted}><i style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 2, background: p.color, marginRight: 5 }} />{p.label}</span>)}
        <span style={muted}>สูงสุดในกราฟ: {max.toLocaleString()}</span>
      </div>
    </div>
  )
}

export default function SAUsagePage() {
  const { showToast } = useToast()
  const qc = useQueryClient()
  const [granularity, setGranularity] = useState<Granularity>('day')
  const [tenantId, setTenantId] = useState('')
  const [capacity, setCapacity] = useState('')

  const overview = useQuery<Overview>({
    queryKey: ['sa', 'usage', 'overview'],
    queryFn: () => api.get('/api/v1/super-admin/usage/overview', { timeout: 60000 }).then(r => r.data.data),
    refetchInterval: 60000,
  })
  const activity = useQuery<Activity>({
    queryKey: ['sa', 'usage', 'activity', granularity, tenantId],
    queryFn: () => api.get('/api/v1/super-admin/usage/activity', { params: { granularity, ...(tenantId ? { tenantId } : {}) }, timeout: 60000 }).then(r => r.data.data),
  })
  const peaks = useQuery<Peaks>({
    queryKey: ['sa', 'usage', 'peaks', tenantId],
    queryFn: () => api.get('/api/v1/super-admin/usage/peaks', { params: tenantId ? { tenantId } : {}, timeout: 60000 }).then(r => r.data.data),
  })

  const o = overview.data
  useEffect(() => { setCapacity(o?.db.capacity_gb ? String(o.db.capacity_gb) : '') }, [o?.db.capacity_gb])
  const saveCapacity = useMutation({
    mutationFn: () => api.put('/api/v1/super-admin/usage/db-capacity', { db_capacity_gb: capacity.trim() ? Number(capacity) : null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['sa', 'usage', 'overview'] }); showToast('success', 'บันทึกความจุแล้ว') },
    onError: () => showToast('error', 'บันทึกไม่สำเร็จ — ใส่เป็นจำนวนเต็ม GB'),
  })

  if (overview.isLoading) return <div style={{ padding: 60, textAlign: 'center', color: '#64748b' }}>กำลังคำนวณการใช้งาน...</div>
  if (overview.isError || !o) return <div style={{ padding: 60, textAlign: 'center', color: '#dc2626' }}>โหลดข้อมูลการใช้งานไม่สำเร็จ</div>

  const pctOf = (used: number, total: number) => (total ? Math.round((used / total) * 100) : 0)
  const dbCapBytes = o.db.capacity_gb ? o.db.capacity_gb * 1024 ** 3 : 0
  const totalTenantBytes = o.tenants.reduce((a, t) => a + t.db_bytes, 0)
  const lbl = (p: string) => periodLabel(p, granularity)
  const parts = (activity.data?.types ?? []).map((t, i) => ({ ...t, color: TYPE_COLORS[i % TYPE_COLORS.length] }))
  const series = activity.data?.series ?? []
  const sumOf = (k: string) => series.reduce((a, d) => a + Number(d[k] ?? 0), 0)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div>
        <h1 style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--text-main)', margin: 0 }}>การใช้งานระบบ</h1>
        <p style={{ margin: '4px 0 0', ...muted, fontSize: '0.875rem' }}>ลิมิตของเครื่อง การใช้ข้อมูลตามเวลา จุดพีค และขนาดข้อมูลต่อบริษัท</p>
      </div>

      {/* ── ลิมิตรวมของระบบ ── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
        <Gauge icon={<HardDrive size={15} />} label="ดิสก์ VPS (แอป)" pct={pctOf(o.system.disk_used_mb, o.system.disk_total_mb)}
          main={`${fmtGb(o.system.disk_used_mb)} / ${fmtGb(o.system.disk_total_mb)}`} sub="รวมทุกแอปบนเครื่องเดียวกัน" />
        <Gauge icon={<MemoryStick size={15} />} label="RAM VPS" pct={pctOf(o.system.mem_used_mb, o.system.mem_total_mb)}
          main={`${fmtGb(o.system.mem_used_mb)} / ${fmtGb(o.system.mem_total_mb)}`} sub="ค่าตอนนี้ รวมทุกแอปบนเครื่อง" />
        <Gauge icon={<Cpu size={15} />} label={`โหลด CPU (${o.system.cpus} คอร์)`} pct={o.system.load_pct}
          main={`${o.system.load_pct}%`} sub="ค่าเฉลี่ย 1 นาที (เกิน 100% = งานต่อคิว)" />
        <Gauge icon={<Database size={15} />} label="ฐานข้อมูล TimeLine" pct={dbCapBytes ? Math.round((o.db.used_bytes / dbCapBytes) * 100) : null}
          main={o.db.capacity_gb ? `${fmtBytes(o.db.used_bytes)} / ${o.db.capacity_gb} GB` : fmtBytes(o.db.used_bytes)}
          sub={`โต ~${fmtBytes(o.db.growth_30d_bytes)} ใน 30 วัน${o.db.months_to_full !== null ? ` · เต็มในอีก ~${o.db.months_to_full.toLocaleString()} เดือน` : ''}`} />
      </div>

      <div style={{ ...card, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <label htmlFor="db-cap" style={{ fontSize: '0.84rem', fontWeight: 700 }}>ความจุดิสก์ของเครื่องฐานข้อมูล (GB)</label>
        <input id="db-cap" inputMode="numeric" value={capacity} onChange={e => setCapacity(e.target.value.replace(/\D/g, ''))} placeholder="เช่น 50"
          style={{ width: 100, padding: '7px 10px', borderRadius: 8, border: '1px solid #d1d5db', fontFamily: 'inherit' }} />
        <button onClick={() => saveCapacity.mutate()} disabled={saveCapacity.isPending}
          style={{ padding: '7px 14px', borderRadius: 8, border: 'none', background: 'var(--sa-accent)', color: '#fff', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>บันทึก</button>
        <span style={muted}>เครื่องฐานข้อมูลอยู่คนละเครื่องกับแอป ระบบมองไม่เห็นดิสก์ จึงต้องกรอกเอง (ใส่พื้นที่ที่แบ่งให้ฐานข้อมูลได้จริง)</span>
      </div>

      {/* ── ตัวกรองบริษัท + ช่วงเวลา ── */}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <select aria-label="เลือกบริษัท" value={tenantId} onChange={e => setTenantId(e.target.value)}
          style={{ padding: '8px 10px', borderRadius: 9, border: '1px solid #d1d5db', background: '#fff', fontFamily: 'inherit' }}>
          <option value="">ทุกบริษัท</option>
          {o.tenants.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <div style={{ display: 'flex', background: '#f1f5f9', borderRadius: 10, padding: 3 }}>
          {([['day', 'รายวัน (30 วัน)'], ['month', 'รายเดือน (12 เดือน)'], ['year', 'รายปี (5 ปี)']] as const).map(([v, l]) => (
            <button key={v} onClick={() => setGranularity(v)}
              style={{ padding: '6px 12px', borderRadius: 8, border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: '0.8rem', fontWeight: granularity === v ? 800 : 500, background: granularity === v ? '#fff' : 'transparent' }}>{l}</button>
          ))}
        </div>
      </div>

      <div style={card}>
        <h2 style={h2}>รายการที่เกิดใหม่</h2>
        {activity.isLoading ? <div style={muted}>กำลังโหลด...</div> : activity.isError ? <div style={{ color: '#dc2626' }}>โหลดไม่สำเร็จ</div> : (
          <>
            <div style={{ ...muted, marginBottom: 10 }}>
              รวมช่วงนี้ {parts.reduce((a, p) => a + sumOf(p.key), 0).toLocaleString()} รายการ · ขนาดเพิ่มประมาณ {fmtBytes(sumOf('est_bytes'))} — นับตามวันที่บันทึกเข้าระบบ (ข้อมูลที่นำเข้าย้อนหลังจะขึ้นในวันที่นำเข้า)
            </div>
            <Bars data={series} parts={parts} label={lbl} />
          </>
        )}
      </div>

      <div style={card}>
        <h2 style={h2}>โหลดของระบบ (จำนวนคำขอ)</h2>
        <div style={{ ...muted, marginBottom: 10 }}>
          {peaks.data?.metering_since
            ? `เริ่มเก็บตั้งแต่ ${new Date(peaks.data.metering_since).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short' })} — ช่วงก่อนหน้านั้นไม่มีข้อมูล`
            : 'เพิ่งเริ่มเก็บ ข้อมูลจะปรากฏภายในไม่กี่นาที (ย้อนหลังไม่ได้)'}
          {' · '}รวมช่วงนี้ {sumOf('requests').toLocaleString()} คำขอ · error ฝั่งระบบ {sumOf('errors').toLocaleString()}
        </div>
        <Bars data={series} parts={[{ key: 'requests', label: 'คำขอ', color: '#244B83' }]} label={lbl} />
      </div>

      {/* ── จุดพีค ── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 12 }}>
        <div style={card}>
          <h2 style={h2}>วันพีค — รายการเกิดใหม่มากสุด (90 วัน)</h2>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={th}>วันที่</th>{peaks.data?.types.map(t => <th key={t.key} style={{ ...th, textAlign: 'right' }}>{t.label}</th>)}<th style={{ ...th, textAlign: 'right' }}>รวม</th></tr></thead>
              <tbody>
                {peaks.data?.days.map(d => (
                  <tr key={String(d.date)}>
                    <td style={td}>{new Date(`${d.date}T00:00:00`).toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short', year: '2-digit' })}</td>
                    {peaks.data!.types.map(t => <td key={t.key} style={tdNum}>{Number(d[t.key]).toLocaleString()}</td>)}
                    <td style={{ ...tdNum, fontWeight: 800 }}>{Number(d.total).toLocaleString()}</td>
                  </tr>
                ))}
                {peaks.data && peaks.data.days.length === 0 && <tr><td style={td} colSpan={7}>ยังไม่มีข้อมูล</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
        <div style={card}>
          <h2 style={h2}>ชั่วโมงพีค — คำขอมากสุด</h2>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={th}>ชั่วโมง (เวลาไทย)</th><th style={{ ...th, textAlign: 'right' }}>คำขอ</th><th style={{ ...th, textAlign: 'right' }}>ตอบเฉลี่ย</th><th style={{ ...th, textAlign: 'right' }}>error</th></tr></thead>
              <tbody>
                {peaks.data?.hours.map(h => (
                  <tr key={h.hour}>
                    <td style={td}>{h.hour}</td><td style={{ ...tdNum, fontWeight: 800 }}>{h.requests.toLocaleString()}</td>
                    <td style={tdNum}>{h.avg_ms.toLocaleString()} ms</td><td style={{ ...tdNum, color: h.errors ? '#dc2626' : undefined }}>{h.errors}</td>
                  </tr>
                ))}
                {peaks.data && peaks.data.hours.length === 0 && <tr><td style={td} colSpan={4}>ยังไม่มีข้อมูล</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
        <div style={card}>
          <h2 style={h2}>RAM และ CPU สูงสุดต่อวัน (ทั้งเครื่อง)</h2>
          <div style={{ overflow: 'auto', maxHeight: 320 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={th}>วันที่</th><th style={{ ...th, textAlign: 'right' }}>RAM สูงสุด</th><th style={{ ...th, textAlign: 'right' }}>โหลด CPU สูงสุด</th></tr></thead>
              <tbody>
                {peaks.data?.system.map(s => {
                  const mp = pctOf(s.mem_used_mb, s.mem_total_mb)
                  return (
                    <tr key={s.date}>
                      <td style={td}>{s.date}</td>
                      <td style={{ ...tdNum, color: levelColor(mp), fontWeight: 700 }}>{fmtGb(s.mem_used_mb)} ({mp}%)</td>
                      <td style={{ ...tdNum, color: levelColor(s.load_pct), fontWeight: 700 }}>{s.load_pct}%</td>
                    </tr>
                  )
                })}
                {peaks.data && peaks.data.system.length === 0 && <tr><td style={td} colSpan={3}>ยังไม่มีข้อมูล</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* ── รายบริษัท ── */}
      <div style={card}>
        <h2 style={h2}>ขนาดข้อมูลต่อบริษัท (ประมาณ)</h2>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['บริษัท', 'แพ็กเกจ', 'พนักงานใช้งาน', 'ข้อมูลใน DB', 'สัดส่วน', 'ต่อพนักงาน', 'โต 30 วัน'].map((h, i) => <th key={h} style={{ ...th, textAlign: i >= 2 ? 'right' : 'left' }}>{h}</th>)}</tr></thead>
            <tbody>
              {o.tenants.map(t => (
                <tr key={t.id}>
                  <td style={{ ...td, fontWeight: 700 }}>{t.name}</td><td style={td}>{t.plan}</td>
                  <td style={tdNum}>{t.active_employees}</td><td style={{ ...tdNum, fontWeight: 800 }}>{fmtBytes(t.db_bytes)}</td>
                  <td style={tdNum}>{pctOf(t.db_bytes, totalTenantBytes)}%</td>
                  <td style={tdNum}>{t.active_employees ? fmtBytes(t.db_bytes / t.active_employees) : '—'}</td>
                  <td style={tdNum}>{fmtBytes(t.growth_30d_bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={{ ...muted, marginTop: 8 }}>ประมาณจากสัดส่วนจำนวนแถวในแต่ละตาราง (รวม index) · ไม่รวมรูป/ไฟล์แนบที่เก็บบน Cloudinary และไม่รวม backup/binary log ของเครื่องฐานข้อมูล</div>
      </div>
    </div>
  )
}
