import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Gift } from 'lucide-react'
import { useAuthStore } from '../../stores/authStore'
import { Z } from '../ui/z'

// วันที่ 1 ม.ค. (เวลาไทย) — แอดมินที่เปิดระบบวันนั้นจะเห็นหน้าต่างให้ไปตรวจโควต้าพักร้อนปีใหม่
// ระบบตั้งโควต้าตามอายุงานให้อัตโนมัติ 1 ม.ค. 04:00 น. แต่ต้องมีคนตรวจว่าตรงเงื่อนไขจริง
// กดปิดหรือกดไปตรวจแล้วจะไม่ขึ้นซ้ำอีกในปีนั้น (จำต่อบัญชีต่อเบราว์เซอร์)
const ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER']

function bangkokYmd(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' })
}

export default function NewYearVacationPrompt() {
  const navigate = useNavigate()
  const role = useAuthStore(s => s.role)
  const name = useAuthStore(s => s.name)
  const permissions = useAuthStore(s => s.permissions)
  const enabledFeatures = useAuthStore(s => s.enabledFeatures)

  const today = bangkokYmd()
  const year = Number(today.slice(0, 4))
  const key = `yn_newyear_vacation_${year}_${name ?? ''}`

  const [open, setOpen] = useState(() => {
    if (today.slice(5) !== '01-01') return false
    try { return !localStorage.getItem(key) } catch { return true }
  })

  const canSee = !!role && ROLES.includes(role)
    && permissions?.leave?.view !== false
    && enabledFeatures?.leave_management !== false
  if (!open || !canSee) return null

  function close(go: boolean) {
    try { localStorage.setItem(key, '1') } catch { /* private mode */ }
    setOpen(false)
    if (go) navigate('/leave?tab=balance')
  }

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="ny-vac-title" onClick={() => close(false)}
      style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.45)', zIndex: Z.modal, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div onClick={e => e.stopPropagation()}
        style={{ width: 'min(440px, 100%)', background: '#fff', borderRadius: 18, padding: '26px 24px 20px', boxShadow: '0 24px 70px rgba(0,0,0,.25)' }}>
        <div style={{ width: 56, height: 56, borderRadius: 16, background: '#FFEDD5', color: '#C2410C', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 14 }}>
          <Gift size={28} />
        </div>
        <h2 id="ny-vac-title" style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: 'var(--text-main)' }}>
          สวัสดีปีใหม่ {year + 543} — ตรวจโควต้าพักร้อนประจำปี
        </h2>
        <p style={{ margin: '10px 0 0', fontSize: '0.86rem', lineHeight: 1.65, color: 'var(--text-muted)' }}>
          วันนี้ระบบตั้งโควต้าพักร้อนปีใหม่ให้พนักงานตามอายุงานแล้ว ขอให้เปิดดูว่าตรงกับเงื่อนไขของแต่ละคนไหม:
        </p>
        <ul style={{ margin: '8px 0 0', paddingLeft: 20, fontSize: '0.84rem', lineHeight: 1.7, color: 'var(--text-main)' }}>
          <li>เป็นพนักงานประจำ และผ่านโปรแล้ว</li>
          <li>อายุงานครบ 1 ปีขึ้นไป</li>
          <li>ตำแหน่งตั้งสูตรพักร้อนไว้แล้ว</li>
        </ul>
        <div style={{ display: 'flex', gap: 8, marginTop: 20 }}>
          <button onClick={() => close(false)}
            style={{ flex: 1, padding: '11px', borderRadius: 10, border: '1px solid #e5e7eb', background: '#fff', fontSize: '0.88rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-main)' }}>
            ไว้ทีหลัง
          </button>
          <button onClick={() => close(true)} autoFocus
            style={{ flex: 1.4, padding: '11px', borderRadius: 10, border: 'none', background: 'var(--action-primary)', color: '#fff', fontSize: '0.88rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
            ไปตรวจโควต้าพักร้อน
          </button>
        </div>
      </div>
    </div>
  )
}
