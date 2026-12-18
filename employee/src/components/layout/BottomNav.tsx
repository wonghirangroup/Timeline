// employee/src/components/layout/BottomNav.tsx — Docked Bottom Navigation Bar (สไลด์ซ้าย-ขวาได้)
// เมนูมากกว่าที่จอจะโชว์ได้พร้อมกัน → เลื่อนแนวนอน (scroll-snap) · ขอบซ้าย/ขวาเลือนจางบอกว่ายังมีเมนูต่อ
// · เปลี่ยนหน้าแล้วเลื่อนให้เมนูที่ active มาอยู่กลางเอง
import { useEffect, useRef, useState, useCallback } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { QrCode, BarChart2, Layers, User, Clock, FileText, AlertTriangle, MessageCircle } from 'lucide-react'
import { COLOR } from '../ui/tokens'
import { useAuthStore } from '../../stores/authStore'

interface NavItem {
  path: string
  label: string
  Icon: React.ElementType
  show?: boolean
}

// ลาออก (/resign) และเช็คเอาท์เดิม (/checkout) ไม่อยู่ใน dock — เข้าผ่านหน้า "โปรไฟล์" ซึ่ง tab โปรไฟล์จะ active ค้างไว้
const PROFILE_SUBPAGES = ['/checkout', '/resign']
const NO_NAV = ['/verify']

export default function BottomNav() {
  const { pathname } = useLocation()
  const employee = useAuthStore(s => s.employee)
  const innerRef = useRef<HTMLDivElement>(null)
  const [fade, setFade] = useState({ left: false, right: false })

  // เมนูที่ฟีเจอร์ปิดอยู่ (tenant ปิด) ไม่โชว์ — เงื่อนไขเดียวกับเมนูในหน้าโปรไฟล์
  const items: NavItem[] = [
    { path: '/checkin',   label: 'เช็คอิน',   Icon: QrCode },
    { path: '/history',   label: 'ประวัติ',   Icon: BarChart2 },
    { path: '/leave',     label: 'วันลา',     Icon: Layers },
    { path: '/ot',        label: 'OT',        Icon: Clock },
    { path: '/documents', label: 'เอกสาร HR', Icon: FileText, show: !!employee && employee.feat_document_request !== false },
    { path: '/notices',   label: 'ใบเตือน',   Icon: AlertTriangle, show: !!employee && employee.feat_disciplinary !== false },
    { path: '/feedback',  label: 'ความเห็น',  Icon: MessageCircle },
    { path: '/profile',   label: 'โปรไฟล์',   Icon: User },
  ].filter(i => i.show !== false)

  const isActive = (path: string) =>
    pathname === path || (pathname === '/' && path === '/checkin') || (path === '/profile' && PROFILE_SUBPAGES.includes(pathname))

  const updateFade = useCallback(() => {
    const el = innerRef.current
    if (!el) return
    setFade({ left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 })
  }, [])

  // เปลี่ยนหน้า → เลื่อนเมนูที่ active มากลาง dock (เลื่อนเฉพาะใน dock ไม่ดึงทั้งหน้า)
  useEffect(() => {
    const el = innerRef.current
    const active = el?.querySelector<HTMLElement>('[data-active="true"]')
    if (el && active) el.scrollTo({ left: active.offsetLeft - (el.clientWidth - active.offsetWidth) / 2, behavior: 'smooth' })
    updateFade()
  }, [pathname, items.length, updateFade])

  if (NO_NAV.includes(pathname)) return null

  const mask = `linear-gradient(to right, ${fade.left ? 'transparent 0, #000 22px' : '#000 0'}, ${fade.right ? '#000 calc(100% - 22px), transparent 100%' : '#000 100%'})`

  return (
    <nav aria-label="เมนูหลัก" style={{
      position: 'fixed', left: '50%', transform: 'translateX(-50%)',
      bottom: 'calc(10px + env(safe-area-inset-bottom, 0px))',
      width: 'min(406px, calc(100% - 24px))',
      background: COLOR.navBg,
      borderRadius: 28,
      boxShadow: '0 10px 32px rgba(36,75,131,0.20), 0 0 0 1px rgba(36,75,131,0.06)',
      padding: 6,
      zIndex: 50,
    }}>
      <div id="mobileDockInner" ref={innerRef} onScroll={updateFade} className="dock-scroll"
        style={{ display: 'flex', overflowX: 'auto', scrollSnapType: 'x proximity', WebkitMaskImage: mask, maskImage: mask, overscrollBehaviorX: 'contain' }}>
        {items.map(({ path, label, Icon }) => {
          const active = isActive(path)
          return (
            <NavLink key={path} to={path} data-active={active} aria-current={active ? 'page' : undefined}
              style={{
                flex: '0 0 19.5%', minWidth: 62, scrollSnapAlign: 'center',
                display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 3,
                padding: '8px 0 7px', borderRadius: 18, textDecoration: 'none',
                background: active ? 'rgba(36,75,131,0.12)' : 'transparent',
                transition: 'background 0.2s',
              }}>
              <Icon size={22} strokeWidth={active ? 2.4 : 1.8} color={active ? COLOR.primary : COLOR.textMuted} />
              <span style={{ fontSize: '10px', lineHeight: 1.2, fontWeight: active ? 700 : 500, color: active ? COLOR.primary : COLOR.textMuted, whiteSpace: 'nowrap' }}>{label}</span>
            </NavLink>
          )
        })}
      </div>
    </nav>
  )
}
