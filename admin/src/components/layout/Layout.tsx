import { type ReactNode, useState, useEffect } from 'react'
import Sidebar from './Sidebar'
import Topbar from './Topbar'
import Footer from './Footer'
import { useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../lib/axios'
import { useAuthStore } from '../../stores/authStore'
import ForcedPasswordChange from './ForcedPasswordChange'
import HelpBot from '../shared/HelpBot'
import NewYearVacationPrompt from './NewYearVacationPrompt'

// ซ่อนปุ่มบอทถามวิธีใช้ไว้ชั่วคราว (user สั่ง 2026-12-11) — เปลี่ยนเป็น true เพื่อเปิดกลับ
// (ฝั่ง server และหัวข้อคู่มือ help-bot ยังอยู่ครบ แค่ไม่ได้แสดงใน UI)
const HELP_BOT_ENABLED = false

// ── Sync enabled_features + permissions แบบเกือบ real-time ──────────────────
// ปกติ enabledFeatures/permissions มาจาก login ครั้งเดียว — ถ้า Super Admin ปิด
// ฟีเจอร์ หรือแอดมินแก้สิทธิ์ละเอียด (v187) ระหว่างที่ล็อกอินค้างอยู่ backend
// บล็อกจริงทันทีอยู่แล้ว (requireFeature/requirePermission) แต่เมนูฝั่งนี้
// (Sidebar) จะไม่อัปเดตจนกว่าจะ login ใหม่ — เลย poll /auth/me เบาๆ ทุก 30 วิ
// + ตอนกลับมาโฟกัสแท็บ ให้เมนูตามทันโดยไม่ต้อง logout/login
function useSyncEnabledFeatures() {
  const token = useAuthStore(s => s.token)
  const setEnabledFeatures = useAuthStore(s => s.setEnabledFeatures)
  const setPermissions = useAuthStore(s => s.setPermissions)
  const setIsRootAdmin = useAuthStore(s => s.setIsRootAdmin)

  const { data } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => api.get('/api/v1/auth/me').then((r: any) => r.data.data),
    enabled: !!token,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    staleTime: 0,
  })

  useEffect(() => {
    if (data) {
      setEnabledFeatures(data.enabled_features ?? null)
      setPermissions(data.permissions ?? null)
      setIsRootAdmin(data.is_root_admin === true)
    }
  }, [data, setEnabledFeatures, setPermissions, setIsRootAdmin])

  return { mustChangePassword: data?.must_change_password === true }
}

const SIDEBAR_W   = 260
const SIDEBAR_COL = 64

export default function Layout({ children }: { children: ReactNode }) {
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('sidebar-collapsed') === '1' } catch { return false }
  })
  const location = useLocation()

  const { mustChangePassword } = useSyncEnabledFeatures()

  useEffect(() => {
    function onResize() {
      const mobile = window.innerWidth < 768
      setIsMobile(mobile)
      if (!mobile) setDrawerOpen(false)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => { setDrawerOpen(false) }, [location.pathname])

  function toggleCollapse() {
    setCollapsed(c => {
      const next = !c
      try { localStorage.setItem('sidebar-collapsed', next ? '1' : '0') } catch {}
      return next
    })
  }

  const sidebarW = isMobile ? 0 : (collapsed ? SIDEBAR_COL : SIDEBAR_W)

  return (
    <div className="admin-print-root" style={{ display: 'flex', height: '100vh', overflow: 'hidden', background: 'var(--bg-page)' }}>
      {isMobile && drawerOpen && (
        <div
          onClick={() => setDrawerOpen(false)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.4)', backdropFilter: 'blur(4px)', zIndex: 99, touchAction: 'none' }}
        />
      )}

      {/* no-print: กด "พิมพ์ / บันทึกเป็น PDF" จากหน้ารายงานแล้วซ่อน chrome รอบนอก
          ให้เหลือแค่เนื้อหารายงานจริง (ดู index.css @media print) */}
      <div className="no-print">
        <Sidebar isMobile={isMobile} drawerOpen={drawerOpen} onClose={() => setDrawerOpen(false)} collapsed={collapsed} onToggleCollapse={toggleCollapse} />
      </div>

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, marginLeft: sidebarW, transition: 'margin-left 0.25s cubic-bezier(0.4,0,0.2,1)' }}>
        <div className="no-print">
          <Topbar isMobile={isMobile} sidebarW={sidebarW} onMenuClick={() => setDrawerOpen(o => !o)} />
        </div>

        <main style={{
          flex: 1,
          minHeight: 0,
          padding: isMobile ? '16px' : '24px 32px',
          marginTop: isMobile ? 56 : 64,
          maxWidth: 1400,
          marginLeft: 'auto',
          marginRight: 'auto',
          width: '100%',
          overflowY: 'auto',
          overflowX: 'hidden', // กันหน้าเลื่อนแนวนอนทั้งแอป — เนื้อหาข้างในต้องยุบ/wrap เอง
          display: 'flex',
          flexDirection: 'column'
        }} className="animate-fade-in-up admin-print-main">
          {children}
        </main>
        {/* ซ่อน Footer บนมือถือ (feedback 2026-09-29) — กินพื้นที่จอแคบเกินไป
            เทียบกับประโยชน์ (แค่โลโก้/ลิขสิทธิ์/ลิงก์ PDPA) */}
        {!isMobile && <div className="no-print"><Footer /></div>}
      </div>

      {mustChangePassword ? <ForcedPasswordChange /> : (HELP_BOT_ENABLED ? <HelpBot /> : null)}
      {!mustChangePassword && <NewYearVacationPrompt />}
    </div>
  )
}
