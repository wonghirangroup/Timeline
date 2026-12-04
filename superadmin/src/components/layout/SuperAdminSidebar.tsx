// admin/src/components/layout/SuperAdminSidebar.tsx
import { NavLink, useNavigate } from 'react-router-dom'
import { X, LayoutDashboard, Building2, Package, CreditCard, ClipboardList, Megaphone, LogOut, ExternalLink, Settings, Image, Activity } from 'lucide-react'
import { useAuthStore } from '../../stores/authStore'

const NAV_ITEMS = [
  { path: '/dashboard',    label: 'ภาพรวมระบบ',          Icon: LayoutDashboard },
  { path: '/usage',        label: 'การใช้งานระบบ',        Icon: Activity },
  { path: '/tenants',      label: 'จัดการ Tenant',        Icon: Building2 },
  { path: '/packages',     label: 'Package & Plan',       Icon: Package },
  { path: '/billing',      label: 'Billing & Payment',    Icon: CreditCard },
  { path: '/onboarding',   label: 'Onboarding Checklist', Icon: ClipboardList },
  { path: '/announcement', label: 'System Announcement',  Icon: Megaphone },
  { path: '/login-ads',    label: 'แบนเนอร์หน้า Login',   Icon: Image },
  { path: '/settings',     label: 'ตั้งค่าแพลตฟอร์ม',      Icon: Settings },
]

const ACCENT = 'var(--sa-accent)'

interface SidebarProps {
  isMobile:   boolean
  drawerOpen: boolean
  onClose:    () => void
}

export default function SuperAdminSidebar({ isMobile, drawerOpen, onClose }: SidebarProps) {
  const navigate = useNavigate()
  const clear    = useAuthStore(s => s.clear)

  function handleLogout() {
    clear()
    navigate('/login', { replace: true })
  }

  const sidebarStyle: React.CSSProperties = {
    position:       'fixed',
    left:           0, top: 0, bottom: 0,
    width:          220,
    background:     'var(--sa-sidebar)',
    display:        'flex',
    flexDirection:  'column',
    zIndex:         100,
    ...(isMobile ? {
      transform:  drawerOpen ? 'translateX(0)' : 'translateX(-100%)',
      transition: 'transform 0.25s cubic-bezier(0.4,0,0.2,1)',
      boxShadow:  drawerOpen ? '4px 0 24px rgba(0,0,0,0.3)' : 'none',
    } : {}),
  }

  return (
    <aside style={sidebarStyle} aria-label="เมนูหลัก Super Admin">
      {/* Mobile close button */}
      {isMobile && (
        <button
          onClick={onClose}
          aria-label="ปิดเมนู"
          style={{
            position: 'absolute', top: 12, right: 12,
            background: 'rgba(255,255,255,0.1)', border: 'none', borderRadius: '50%',
            width: 28, height: 28, cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: 'var(--sa-accent-soft)', zIndex: 1,
          }}
        >
          <X size={14} />
        </button>
      )}

      {/* Logo */}
      <div style={{ padding: '18px 16px 14px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{
            width: 38, height: 38, borderRadius: 10, flexShrink: 0,
            background: 'var(--sa-accent)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: '0.85rem', fontWeight: 800, color: '#fff', letterSpacing: '-0.5px',
            boxShadow: '0 4px 12px rgba(45,166,221,0.4)',
          }}>SA</div>
          <div>
            <div style={{ fontSize: '0.9rem', fontWeight: 700, color: '#fff', lineHeight: 1.2 }}>Super Admin</div>
            <div style={{ fontSize: '0.68rem', color: 'var(--sa-accent-soft)' }}>YooNai Platform</div>
          </div>
        </div>
      </div>

      {/* Badge */}
      <div style={{ margin: '12px 16px 0', padding: '6px 10px', background: 'rgba(143,212,255,0.15)', borderRadius: 8, border: '1px solid rgba(143,212,255,0.25)' }}>
        <div style={{ fontSize: '0.7rem', color: 'var(--sa-accent-soft)', fontWeight: 600 }}>สิทธิ์เข้าถึงสูงสุด</div>
        <div style={{ fontSize: '0.68rem', color: 'var(--sa-accent-muted)', marginTop: 1 }}>ทุก Tenant · ทุก Feature</div>
      </div>

      {/* Nav */}
      <nav style={{ flex: 1, padding: '12px 10px', overflowY: 'auto' }}>
        <div style={{ fontSize: '0.65rem', color: 'var(--sa-accent-muted)', fontWeight: 700, letterSpacing: '0.8px', textTransform: 'uppercase', paddingLeft: 12, marginBottom: 6 }}>เมนูหลัก</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {NAV_ITEMS.map(({ path, label, Icon }) => (
            <NavLink
              key={path}
              to={path}
              onClick={isMobile ? onClose : undefined}
              style={({ isActive }) => ({
                display: 'flex', alignItems: 'center', gap: 10,
                padding: '9px 12px', borderRadius: 8, textDecoration: 'none',
                fontSize: '0.875rem', fontWeight: isActive ? 600 : 400,
                color: isActive ? '#fff' : 'var(--sa-accent-soft)',
                background: isActive ? ACCENT : 'transparent',
                transition: 'all 0.15s',
              })}
              onMouseEnter={e => {
                const el = e.currentTarget
                if (el.getAttribute('aria-current') !== 'page') el.style.background = 'rgba(45,166,221,0.2)'
              }}
              onMouseLeave={e => {
                const el = e.currentTarget
                if (el.getAttribute('aria-current') !== 'page') el.style.background = 'transparent'
              }}
            >
              <Icon size={16} aria-hidden="true" style={{ flexShrink: 0 }} />
              <span>{label}</span>
            </NavLink>
          ))}
        </div>

        <div style={{ margin: '20px 12px 8px', borderTop: '1px solid rgba(255,255,255,0.08)' }} />
        <div style={{ fontSize: '0.65rem', color: 'var(--sa-accent-muted)', fontWeight: 700, letterSpacing: '0.8px', textTransform: 'uppercase', paddingLeft: 12, marginBottom: 6 }}>ลิงก์ด่วน</div>
        <a
          href="/dashboard"
          style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', borderRadius: 8, textDecoration: 'none', fontSize: '0.855rem', color: 'var(--sa-accent-soft)' }}
          onMouseEnter={e => { e.currentTarget.style.background = 'rgba(45,166,221,0.2)' }}
          onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
        >
          <ExternalLink size={16} aria-hidden="true" style={{ flexShrink: 0 }} />
          <span>เข้า Admin ตัวอย่าง</span>
        </a>
      </nav>

      {/* Logout */}
      <div style={{ padding: '10px', borderTop: '1px solid rgba(255,255,255,0.08)' }}>
        <button
          onClick={handleLogout}
          style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', borderRadius: 8, border: 'none', cursor: 'pointer', width: '100%', fontSize: '0.855rem', color: '#fca5a5', background: 'transparent', fontWeight: 500 }}
          onMouseEnter={e => { e.currentTarget.style.background = 'rgba(239,68,68,0.15)' }}
          onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
        >
          <LogOut size={16} aria-hidden="true" style={{ flexShrink: 0 }} />
          <span>ออกจากระบบ</span>
        </button>
      </div>
    </aside>
  )
}
