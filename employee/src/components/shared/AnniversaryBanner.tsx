// แจ้ง "ใกล้ครบ 1 ปี" ในหน้าแรก — ขึ้นล่วงหน้า 10 วัน (server คำนวณ) กดปิดได้ และจะไม่ขึ้นซ้ำสำหรับวันครบรอบเดียวกัน
import { useEffect, useState } from 'react'
import { PartyPopper, X } from 'lucide-react'
import { api } from '../../lib/axios'

interface Anniversary { years: number; date: string; days_left: number }

const dismissKey = (date: string) => `yn_anniv_dismissed_${date}`
const thDate = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('th-TH', { day: 'numeric', month: 'long', year: 'numeric' })

export default function AnniversaryBanner() {
  const [a, setA] = useState<Anniversary | null>(null)

  useEffect(() => {
    let alive = true
    api.get('/employee/anniversary')
      .then(r => {
        const d: Anniversary | null = r.data?.data ?? null
        if (!alive || !d) return
        try { if (localStorage.getItem(dismissKey(d.date))) return } catch { /* private mode */ }
        setA(d)
      })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  if (!a) return null

  function dismiss() {
    if (!a) return
    try { localStorage.setItem(dismissKey(a.date), '1') } catch { /* private mode */ }
    setA(null)
  }

  const headline = a.days_left > 0
    ? `อีก ${a.days_left} วัน คุณจะทำงานครบ ${a.years} ปี`
    : a.days_left === 0
      ? `วันนี้คุณทำงานครบ ${a.years} ปีแล้ว`
      : `คุณทำงานครบ ${a.years} ปีแล้ว`

  return (
    <div role="status" style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 12, padding: '14px 40px 14px 14px', marginBottom: 20, borderRadius: 16, background: '#FFF7ED', border: '1px solid #FDBA74' }}>
      <span style={{ width: 40, height: 40, borderRadius: 12, background: '#FFEDD5', color: '#C2410C', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
        <PartyPopper size={22} />
      </span>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontWeight: 800, fontSize: '0.92rem', color: '#7C2D12', lineHeight: 1.35 }}>{headline}</div>
        <div style={{ fontSize: '0.78rem', color: '#9A3412', marginTop: 2 }}>ครบวันที่ {thDate(a.date)} — ขอบคุณที่ทำงานร่วมกันมา</div>
      </div>
      <button onClick={dismiss} aria-label="ปิดการแจ้งเตือน"
        style={{ position: 'absolute', top: 8, right: 8, width: 28, height: 28, borderRadius: 8, border: 'none', background: 'transparent', color: '#9A3412', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <X size={16} />
      </button>
    </div>
  )
}
