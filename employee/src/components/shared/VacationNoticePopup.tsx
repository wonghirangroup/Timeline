// แจ้ง "ได้พักร้อนเพิ่ม" เมื่อแอดมินเพิ่มวันให้ หรือสิทธิ์พักร้อนปีใหม่ตามอายุงาน — ขึ้นจนกว่าจะกดรับทราบ แล้วไม่ขึ้นอีก (สถานะเก็บบน server)
import { useEffect, useState } from 'react'
import { Gift } from 'lucide-react'
import { api } from '../../lib/axios'

interface Notices {
  ids: string[]
  items: { year: number; kind?: 'ADD' | 'ANNUAL'; days: number; remaining: number }[]
}

export default function VacationNoticePopup() {
  const [data, setData] = useState<Notices | null>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    // บริษัทที่ไม่ได้เปิดฟีเจอร์โควต้าวันลาจะได้ error กลับมา — ไม่ต้องแสดงอะไร
    api.get('/employee/vacation-notices')
      .then(r => { if (alive && r.data?.data?.ids?.length) setData(r.data.data) })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  if (!data) return null

  async function acknowledge() {
    if (!data) return
    setSaving(true); setFailed(false)
    try {
      await api.post('/employee/vacation-notices/ack', { ids: data.ids })
      setData(null)
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  const annual = data.items.find(i => i.kind === 'ANNUAL')
  const rest = data.items.filter(i => i !== annual)
  const title = annual ? `สิทธิ์พักร้อนปี ${annual.year + 543}` : 'คุณได้พักร้อนเพิ่ม'
  const big = annual ? `${annual.days} วัน` : `+${data.items.reduce((s, i) => s + i.days, 0)} วัน`

  return (
    // ต่ำกว่าหน้าแนะนำการใช้งาน (1000) — ถ้าเปิดแอปครั้งแรกจะเห็นคำแนะนำก่อน แล้วค่อยเห็นใบนี้
    <div role="dialog" aria-modal="true" aria-label={title}
      style={{ position: 'fixed', inset: 0, zIndex: 900, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div style={{ width: 'min(360px, 100%)', background: '#fff', borderRadius: 20, padding: '28px 22px 20px', textAlign: 'center', boxShadow: '0 24px 70px rgba(0,0,0,.28)' }}>
        <div style={{ width: 72, height: 72, borderRadius: '50%', margin: '0 auto 14px', background: '#ffedd5', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Gift size={34} color="#c2410c" />
        </div>
        <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#1a2b3c' }}>{title}</div>
        <div style={{ fontSize: '2.4rem', fontWeight: 800, color: '#c2410c', lineHeight: 1.25, marginTop: 6 }}>{big}</div>

        <div style={{ marginTop: 10, display: 'grid', gap: 4 }}>
          {annual && (
            <div style={{ fontSize: '0.86rem', color: '#475569', lineHeight: 1.6 }}>
              ตั้งใหม่ตามอายุงานของคุณ<br />คงเหลือ <strong style={{ color: '#1a2b3c' }}>{annual.remaining} วัน</strong>
            </div>
          )}
          {rest.map(i => (
            <div key={i.year} style={{ fontSize: '0.86rem', color: '#475569' }}>
              พักร้อนปี {i.year + 543}{annual || rest.length > 1 ? ` เพิ่ม ${i.days} วัน ·` : ''} คงเหลือ <strong style={{ color: '#1a2b3c' }}>{i.remaining} วัน</strong>
            </div>
          ))}
        </div>

        {failed && <div style={{ marginTop: 10, fontSize: '0.8rem', color: '#dc2626' }}>บันทึกไม่สำเร็จ ลองกดอีกครั้ง</div>}

        <button onClick={acknowledge} disabled={saving} autoFocus
          style={{ marginTop: 18, width: '100%', minHeight: 48, borderRadius: 14, border: 'none', background: '#244B83', color: '#fff', fontWeight: 700, fontSize: '0.95rem', fontFamily: 'inherit', cursor: saving ? 'default' : 'pointer', opacity: saving ? 0.7 : 1 }}>
          {saving ? 'กำลังบันทึก…' : 'รับทราบ'}
        </button>
      </div>
    </div>
  )
}
