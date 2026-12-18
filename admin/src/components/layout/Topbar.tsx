import { useLocation, useNavigate } from 'react-router-dom'
import { useState, useEffect, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Camera, User, ChevronRight, Key, LogOut, ChevronLeft, EyeOff, Eye, Menu, ChevronDown, CalendarCheck2, Mail } from 'lucide-react'
import { useAuthStore } from '../../stores/authStore'
import { useToast } from '../ui/Toast'
import { api } from '../../lib/axios'
import AvatarUpload from '../ui/AvatarUpload'
import { avatarUrl } from '../../lib/upload'
import NotificationBell from './NotificationBell'
import TodayCheckinsPopup from './TodayCheckinsPopup'

const PAGE_TITLES: Record<string, string> = {
  '/dashboard':    'ภาพรวมระบบ',
  '/employee':     'จัดการพนักงาน',
  '/branch':       'จัดการสาขา',
  '/shift':        'กะ & เวลา',
  '/leave':        'วันลา & ปฏิทิน',
  '/ot':           'จัดการ OT',
  '/work-areas':   'พื้นที่รับผิดชอบ',
  '/offsite':      'เช็คอินนอกสถานที่',
  '/report':       'สรุปผลรายงาน',
  '/announcement': 'ประกาศ & ข้อความ',
  '/settings':     'การตั้งค่า',
}

// หน้าที่มีชื่อหน้าอยู่ในเนื้อหาของตัวเองอยู่แล้ว (รายงาน/OT/ประกาศ/เช็คอินนอกสถานที่) ไม่แสดงชื่อซ้ำในแถบด้านบน —
// และหน้าที่ไม่ได้ตั้งชื่อไว้ก็ไม่ขึ้นข้อความ "YooNai HR" แทนแล้ว (feedback 2026-10-05 "Header Bar ไม่เอาข้อความหัวนี้")
const HIDE_TITLE_ROUTES = ['/ot', '/offsite', '/report', '/announcement']

const MONTHS_FULL = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม']

function useClock() {
  const [now, setNow] = useState(new Date())
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(id) }, [])
  return now
}

function formatDateTime(d: Date) {
  const pad = (n: number) => String(n).padStart(2, '0')
  const bkk = new Date(d.toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }))
  return `${bkk.getDate()} ${MONTHS_FULL[bkk.getMonth()]} ${bkk.getFullYear() + 543} · ${pad(bkk.getHours())}:${pad(bkk.getMinutes())}`
}

interface TopbarProps {
  isMobile: boolean
  sidebarW: number
  onMenuClick: () => void
}

export default function Topbar({ isMobile, sidebarW, onMenuClick }: TopbarProps) {
  const location = useLocation()
  const navigate = useNavigate()
  const { showToast } = useToast()
  const now = useClock()
  const title = HIDE_TITLE_ROUTES.includes(location.pathname) ? '' : (PAGE_TITLES[location.pathname] ?? '')
  const name = useAuthStore(s => s.name)
  const role = useAuthStore(s => s.role)
  const clear = useAuthStore(s => s.clear)
  const setName = useAuthStore(s => s.setName)
  const token = useAuthStore(s => s.token)
  const qc = useQueryClient()

  // Layout.tsx โพลล์ query key เดียวกันนี้อยู่แล้วทุก 30 วิ (เอาไว้ sync
  // enabled_features) — ใช้ key เดียวกันเพื่อแชร์ cache ได้อีเมล/ชื่อจริงจาก DB
  // มาโชว์ ไม่ต้องยิง request ซ้ำ
  const { data: me } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => api.get('/api/v1/auth/me').then((r: any) => r.data.data),
    enabled: !!token,
    staleTime: 0,
  })

  // เผื่อชื่อถูกเปลี่ยนจากอุปกรณ์/เซสชันอื่น — sync ชื่อใน authStore (เดิมมาจาก
  // login ครั้งเดียวเท่านั้น) ให้ตรงกับ DB จริงทุกครั้งที่ query นี้รีเฟรช
  useEffect(() => {
    if (!me?.first_name) return
    const full = `${me.first_name} ${me.last_name ?? ''}`.trim()
    if (full && full !== name) setName(full)
  }, [me, name, setName])

  // ลำดับขั้น: ผู้ดูแลระบบ > แอดมิน > ผู้บริหาร > ผู้จัดการ > หัวหน้าแผนก > พนักงาน
  // (feedback 2026-10-01) — "ผู้ดูแลระบบ" ไม่ใช่ role แยกในฐานข้อมูล แค่ label
  // พิเศษของบัญชีที่ is_root_admin=true (บัญชีแรกที่ตั้งบริษัท มีสิทธิ์ยกระดับ
  // คนอื่นได้) สิทธิ์จริงเหมือน ADMIN ทุกอย่าง เปลี่ยนแค่ป้ายที่โชว์
  const ROLE_CFG: Record<string, { label: string; bg: string; color: string }> = {
    ADMIN:     { label: 'แอดมิน',                    bg: '#F4F6F9', color: '#131C45' },
    MANAGER:   { label: 'ผู้จัดการ',                bg: '#dcfce7', color: '#15803d' },
    EXECUTIVE: { label: 'ผู้บริหาร (ดูอย่างเดียว)', bg: '#eef2ff', color: '#4338ca' },
    DEPT_HEAD: { label: 'หัวหน้าแผนก',             bg: '#ecfeff', color: '#0e7490' },
  }
  const roleCfg = me?.is_root_admin
    ? { label: 'ผู้ดูแลระบบ', bg: '#FEF3C7', color: '#92400E' }
    : (ROLE_CFG[role ?? ''] ?? { label: 'แอดมิน', bg: '#F4F6F9', color: '#131C45' })
  const roleLabel = roleCfg.label
  const roleColor = roleCfg

  // Popup "เช็คอินวันนี้" — เข้าถึงได้จากทุกหน้า ไม่ต้องไปหน้า Dashboard ก่อน
  // (feedback 2026-09-30: "อยากเปิดเป็น popup รายชื่อคนที่เช็คอินวันนี้...
  // เพื่อให้ HR ไว้ดูตอนเช้า")
  const [checkinsOpen, setCheckinsOpen] = useState(false)

  // Profile panel state
  const [panelOpen, setPanelOpen] = useState(false)
  const [view, setView] = useState<'profile' | 'reset' | 'name' | 'recovery' | 'photo'>('profile')
  const [pwForm, setPwForm] = useState({ current: '', next: '', confirm: '' })
  const [showPw, setShowPw] = useState({ current: false, next: false, confirm: false })
  const [nameInput, setNameInput] = useState('')
  const panelRef = useRef<HTMLDivElement>(null)

  // Close dropdown on outside click (desktop only)
  useEffect(() => {
    if (!panelOpen || isMobile) return
    function handle(e: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setPanelOpen(false)
      }
    }
    document.addEventListener('mousedown', handle)
    return () => document.removeEventListener('mousedown', handle)
  }, [panelOpen, isMobile])

  function openPanel() {
    setView('profile')
    setPwForm({ current: '', next: '', confirm: '' })
    setShowPw({ current: false, next: false, confirm: false })
    setNameInput('')
    setPanelOpen(true)
  }

  // เดิม 2 ฟังก์ชันนี้ไม่เรียก API เลย แค่โชว์ toast "สำเร็จ" เฉยๆ (แก้ชื่อ
  // เปลี่ยนแค่ localStorage ในเครื่อง ไม่ลงฐานข้อมูล — เปลี่ยนรหัสผ่านไม่เรียก
  // ไปที่ /auth/change-password ที่มีอยู่แล้วด้วยซ้ำ) แก้ให้เรียก API จริงแล้ว
  // อีเมลกู้รหัสผ่านของตัวเอง (ไว้รับ OTP ตอนลืมรหัสผ่าน)
  const [recoveryInput, setRecoveryInput] = useState('')
  const saveRecoveryMut = useMutation({
    mutationFn: (email: string) => api.post('/api/v1/auth/update-profile', { first_name: me?.first_name || 'Admin', last_name: me?.last_name ?? '', recovery_email: email }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['auth', 'me'] })
      showToast('success', 'บันทึกอีเมลกู้รหัสผ่านแล้ว')
      setView('profile')
    },
    onError: (e: any) => showToast('error', e?.response?.data?.error?.message ?? 'บันทึกไม่สำเร็จ กรุณาลองใหม่'),
  })

  const photoSrc = (px: number) => (me?.photo_url ? (avatarUrl(me.photo_url, px) ?? me.photo_url) : '/mascot-cat.jpg')
  const savePhotoMut = useMutation({
    mutationFn: (photo_url: string | null) => api.post('/api/v1/auth/update-profile', { first_name: me?.first_name || 'Admin', last_name: me?.last_name ?? '', photo_url }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['auth', 'me'] }); showToast('success', 'บันทึกรูปโปรไฟล์แล้ว') },
    onError: (e: any) => showToast('error', e?.response?.data?.error?.message ?? 'บันทึกรูปไม่สำเร็จ'),
  })

  const saveNameMut = useMutation({
    mutationFn: (fullName: string) => {
      const parts = fullName.split(/\s+/)
      const first_name = parts[0]
      const last_name = parts.slice(1).join(' ')
      return api.post('/api/v1/auth/update-profile', { first_name, last_name })
    },
    onSuccess: (_res, fullName) => {
      setName(fullName)
      qc.invalidateQueries({ queryKey: ['auth', 'me'] })
      showToast('success', `เปลี่ยนชื่อเป็น "${fullName}" เรียบร้อยแล้ว`)
      setView('profile')
    },
    onError: () => showToast('error', 'เปลี่ยนชื่อไม่สำเร็จ กรุณาลองใหม่'),
  })

  function handleSaveName() {
    const trimmed = nameInput.trim()
    if (!trimmed) { showToast('warning', 'กรุณากรอกชื่อที่ต้องการแสดง'); return }
    saveNameMut.mutate(trimmed)
  }

  const resetPwMut = useMutation({
    mutationFn: () => api.post('/api/v1/auth/change-password', { current_password: pwForm.current, new_password: pwForm.next }),
    onSuccess: () => {
      showToast('success', 'เปลี่ยนรหัสผ่านเรียบร้อยแล้ว')
      setPwForm({ current: '', next: '', confirm: '' })
      setPanelOpen(false)
    },
    onError: (err: any) => {
      const code = err?.response?.data?.error?.code
      showToast('error', code === 'WRONG_PASSWORD' ? 'รหัสผ่านปัจจุบันไม่ถูกต้อง' : 'เปลี่ยนรหัสผ่านไม่สำเร็จ กรุณาลองใหม่')
    },
  })

  function handleResetPassword() {
    if (!pwForm.current) { showToast('warning', 'กรุณากรอกรหัสผ่านปัจจุบัน'); return }
    if (pwForm.next.length < 6) { showToast('warning', 'รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร'); return }
    if (pwForm.next !== pwForm.confirm) { showToast('error', 'รหัสผ่านใหม่ไม่ตรงกัน'); return }
    resetPwMut.mutate()
  }

  function handleLogout() {
    clear()
    navigate('/login')
  }

  const inputStyle: React.CSSProperties = {
    width: '100%', padding: '9px 40px 9px 12px', borderRadius: 8,
    border: '1px solid #e5e7eb', fontSize: '13px', boxSizing: 'border-box',
    fontFamily: 'inherit', color: '#111827', background: '#fff',
  }
  const labelStyle: React.CSSProperties = { fontSize: '12px', fontWeight: 600, color: '#374151', marginBottom: 5, display: 'block' }

  // ── Panel content ──────────────────────────────────────────────
  const panelContent = (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {/* Header */}
      <div style={{ padding: '20px 20px 16px', borderBottom: '1px solid #FED7AA', background: 'linear-gradient(135deg, #FFEDD5, #FFD9B0)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{
            width: 48, height: 48, borderRadius: '50%', overflow: 'hidden',
            background: 'linear-gradient(135deg, #244B83, #131C45)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
          }}>
            <img src={photoSrc(96)} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: '14px', color: '#111827', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name || 'Admin'}</div>
            <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: 2 }}>{me?.email ?? '…'}</div>
            <span style={{ fontSize: '10px', fontWeight: 600, padding: '2px 8px', borderRadius: 99, background: roleColor.bg, color: roleColor.color, marginTop: 4, display: 'inline-block' }}>{roleLabel}</span>
          </div>
        </div>
      </div>

      {/* Sub-nav */}
      {view === 'profile' ? (
        <div style={{ padding: '12px 12px 8px' }}>
          <button
            onClick={() => { setNameInput(name || ''); setView('name') }}
            style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 8, border: 'none', background: 'none', cursor: 'pointer', textAlign: 'left', transition: 'background 0.15s' }}
            onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
            onMouseLeave={e => (e.currentTarget.style.background = 'none')}
          >
            <div style={{ width: 32, height: 32, borderRadius: 8, background: 'var(--accent-light)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <User size={15} color="var(--accent-hover)" />
            </div>
            <div>
              <div style={{ fontSize: '13px', fontWeight: 600, color: '#111827' }}>แก้ไขชื่อที่แสดง</div>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Display Name</div>
            </div>
            <ChevronRight size={14} color="var(--text-muted)" style={{ marginLeft: 'auto' }} />
          </button>

          <button
            onClick={() => setView('photo')}
            style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 8, border: 'none', background: 'none', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit' }}
            onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
            onMouseLeave={e => (e.currentTarget.style.background = 'none')}
          >
            <div style={{ width: 32, height: 32, borderRadius: 8, background: '#fff7ed', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <Camera size={15} color="#ea580c" />
            </div>
            <div>
              <div style={{ fontSize: '13px', fontWeight: 600, color: '#111827' }}>เปลี่ยนรูปโปรไฟล์</div>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{me?.own_photo ? 'ใช้รูปที่ตั้งไว้' : me?.photo_url ? 'ใช้รูปจากโปรไฟล์พนักงาน (แอปมือถือ)' : 'Profile Photo'}</div>
            </div>
            <ChevronRight size={14} color="var(--text-muted)" style={{ marginLeft: 'auto' }} />
          </button>

          <button
            onClick={() => { setRecoveryInput(me?.recovery_email ?? ''); setView('recovery') }}
            style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 8, border: 'none', background: 'none', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit' }}
            onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
            onMouseLeave={e => (e.currentTarget.style.background = 'none')}
          >
            <div style={{ width: 32, height: 32, borderRadius: 8, background: '#ecfdf5', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <Mail size={15} color="#059669" />
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: '13px', fontWeight: 600, color: '#111827' }}>อีเมลกู้รหัสผ่าน</div>
              <div style={{ fontSize: '11px', color: me?.recovery_email ? '#15803d' : '#b45309', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{me?.recovery_email ?? 'ยังไม่ได้ตั้ง — ตั้งไว้เพื่อรับ OTP ตอนลืมรหัส'}</div>
            </div>
            <ChevronRight size={14} color="var(--text-muted)" style={{ marginLeft: 'auto' }} />
          </button>

          <button
            onClick={() => setView('reset')}
            style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 8, border: 'none', background: 'none', cursor: 'pointer', textAlign: 'left', transition: 'background 0.15s' }}
            onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
            onMouseLeave={e => (e.currentTarget.style.background = 'none')}
          >
            <div style={{ width: 32, height: 32, borderRadius: 8, background: '#eff6ff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <Key size={15} color="#2563eb" />
            </div>
            <div>
              <div style={{ fontSize: '13px', fontWeight: 600, color: '#111827' }}>เปลี่ยนรหัสผ่าน</div>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Reset Password</div>
            </div>
            <ChevronRight size={14} color="var(--text-muted)" style={{ marginLeft: 'auto' }} />
          </button>

          <div style={{ height: 1, background: '#E6ECF4', margin: '8px 0' }} />

          <button
            onClick={handleLogout}
            style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 8, border: 'none', background: 'none', cursor: 'pointer', textAlign: 'left', transition: 'background 0.15s' }}
            onMouseEnter={e => (e.currentTarget.style.background = '#fef2f2')}
            onMouseLeave={e => (e.currentTarget.style.background = 'none')}
          >
            <div style={{ width: 32, height: 32, borderRadius: 8, background: '#fef2f2', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <LogOut size={15} color="#ef4444" />
            </div>
            <div style={{ fontSize: '13px', fontWeight: 600, color: '#ef4444' }}>ออกจากระบบ</div>
          </button>
        </div>
      ) : view === 'recovery' ? (
        <div style={{ padding: '16px 20px 20px' }}>
          <button onClick={() => setView('profile')} style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: '12px', marginBottom: 12 }}>
            <ChevronLeft size={14} /> กลับ
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '13px', fontWeight: 700, color: '#111827', marginBottom: 14 }}><Mail size={14} /> อีเมลกู้รหัสผ่าน</div>
          <label style={labelStyle}>อีเมลที่ใช้รับรหัส OTP</label>
          <input type="email" value={recoveryInput} onChange={e => setRecoveryInput(e.target.value)} placeholder="name@company.com" maxLength={191} autoFocus
            onKeyDown={e => e.key === 'Enter' && saveRecoveryMut.mutate(recoveryInput.trim())}
            style={{ ...inputStyle, padding: '9px 12px' }} />
          <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: 6, lineHeight: 1.5 }}>ถ้าลืมรหัสผ่าน ระบบจะส่งรหัส OTP ไปที่อีเมลนี้ · เว้นว่างแล้วบันทึกเพื่อลบ</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
            <button onClick={() => setView('profile')} style={{ flex: 1, padding: '9px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', color: '#374151', fontWeight: 600, fontSize: '13px', cursor: 'pointer' }}>ยกเลิก</button>
            <button onClick={() => saveRecoveryMut.mutate(recoveryInput.trim())} disabled={saveRecoveryMut.isPending}
              style={{ flex: 1, padding: '9px', borderRadius: 8, border: 'none', background: '#244B83', color: '#fff', fontWeight: 700, fontSize: '13px', cursor: 'pointer' }}>{saveRecoveryMut.isPending ? 'กำลังบันทึก...' : 'บันทึก'}</button>
          </div>
        </div>
      ) : view === 'reset' ? (
        <div style={{ padding: '16px 20px 20px' }}>
          {/* Back */}
          <button
            onClick={() => setView('profile')}
            style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: '12px', marginBottom: 16, padding: 0 }}
          >
            <ChevronLeft size={14} />
            กลับ
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '13px', fontWeight: 700, color: '#111827', marginBottom: 16 }}><Key size={14} /> เปลี่ยนรหัสผ่าน</div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* Current password */}
            <div>
              <label style={labelStyle}>รหัสผ่านปัจจุบัน</label>
              <div style={{ position: 'relative' }}>
                <input
                  type={showPw.current ? 'text' : 'password'}
                  value={pwForm.current}
                  onChange={e => setPwForm(f => ({ ...f, current: e.target.value }))}
                  placeholder="••••••••"
                  style={inputStyle}
                />
                <button onClick={() => setShowPw(s => ({ ...s, current: !s.current }))}
                  style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 2 }}>
                  {showPw.current ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            {/* New password */}
            <div>
              <label style={labelStyle}>รหัสผ่านใหม่</label>
              <div style={{ position: 'relative' }}>
                <input
                  type={showPw.next ? 'text' : 'password'}
                  value={pwForm.next}
                  onChange={e => setPwForm(f => ({ ...f, next: e.target.value }))}
                  placeholder="อย่างน้อย 6 ตัวอักษร"
                  style={{ ...inputStyle, borderColor: pwForm.next && pwForm.next.length < 6 ? '#fca5a5' : '#e5e7eb' }}
                />
                <button onClick={() => setShowPw(s => ({ ...s, next: !s.next }))}
                  style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 2 }}>
                  {showPw.next ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              {pwForm.next && pwForm.next.length < 6 && (
                <div style={{ fontSize: '11px', color: '#ef4444', marginTop: 3 }}>ต้องมีอย่างน้อย 6 ตัวอักษร</div>
              )}
            </div>

            {/* Confirm password */}
            <div>
              <label style={labelStyle}>ยืนยันรหัสผ่านใหม่</label>
              <div style={{ position: 'relative' }}>
                <input
                  type={showPw.confirm ? 'text' : 'password'}
                  value={pwForm.confirm}
                  onChange={e => setPwForm(f => ({ ...f, confirm: e.target.value }))}
                  placeholder="••••••••"
                  style={{ ...inputStyle, borderColor: pwForm.confirm && pwForm.confirm !== pwForm.next ? '#fca5a5' : '#e5e7eb' }}
                />
                <button onClick={() => setShowPw(s => ({ ...s, confirm: !s.confirm }))}
                  style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 2 }}>
                  {showPw.confirm ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              {pwForm.confirm && pwForm.confirm !== pwForm.next && (
                <div style={{ fontSize: '11px', color: '#ef4444', marginTop: 3 }}>รหัสผ่านไม่ตรงกัน</div>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
            <button onClick={() => setView('profile')} style={{ flex: 1, padding: '9px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', color: '#374151', fontSize: '13px', cursor: 'pointer' }}>
              ยกเลิก
            </button>
            <button onClick={handleResetPassword} disabled={resetPwMut.isPending} style={{ flex: 1, padding: '9px', borderRadius: 8, border: 'none', background: '#244B83', color: '#fff', fontSize: '13px', fontWeight: 600, cursor: resetPwMut.isPending ? 'default' : 'pointer', opacity: resetPwMut.isPending ? 0.7 : 1 }}>
              {resetPwMut.isPending ? 'กำลังบันทึก…' : 'บันทึก'}
            </button>
          </div>
        </div>
      ) : view === 'photo' ? (
        <div style={{ padding: '16px 20px 20px' }}>
          <button onClick={() => setView('profile')} style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: '12px', marginBottom: 16, padding: 0 }}>
            <ChevronLeft size={14} /> กลับ
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '13px', fontWeight: 700, color: '#111827', marginBottom: 16 }}><Camera size={14} /> เปลี่ยนรูปโปรไฟล์</div>
          <AvatarUpload value={me?.photo_url} fallback={(name || 'A').slice(0, 2)} size={88} onChange={url => savePhotoMut.mutate(url)} />
          <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: 14, lineHeight: 1.6 }}>
            ถ้าบัญชีนี้ผูกกับพนักงานและมีรูปในแอปมือถือ ระบบจะใช้รูปนั้นให้อัตโนมัติ — อัปโหลดที่นี่เพื่อใช้รูปอื่นเฉพาะฝั่งแอดมิน
          </div>
          {me?.own_photo && (
            <button onClick={() => savePhotoMut.mutate(null)} disabled={savePhotoMut.isPending}
              style={{ marginTop: 12, width: '100%', padding: '9px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', color: '#374151', fontWeight: 600, fontSize: '13px', cursor: 'pointer' }}>
              ล้างรูปที่ตั้งเอง (กลับไปใช้รูปจากพนักงาน/มาสคอต)
            </button>
          )}
        </div>
      ) : view === 'name' ? (
        <div style={{ padding: '16px 20px 20px' }}>
          {/* Back */}
          <button
            onClick={() => setView('profile')}
            style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: '12px', marginBottom: 16, padding: 0 }}
          >
            <ChevronLeft size={14} />
            กลับ
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '13px', fontWeight: 700, color: '#111827', marginBottom: 16 }}><User size={14} /> แก้ไขชื่อที่แสดง</div>

          <div>
            <label style={labelStyle}>ชื่อที่ต้องการแสดง</label>
            <input
              value={nameInput}
              onChange={e => setNameInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleSaveName()}
              placeholder="กรอกชื่อ..."
              maxLength={40}
              style={{ ...inputStyle, padding: '9px 12px' }}
              autoFocus
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
              <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>ชื่อนี้จะแสดงบน Topbar และรายงาน</span>
              <span style={{ fontSize: '11px', color: nameInput.length > 35 ? '#244B83' : 'var(--text-muted)' }}>{nameInput.length}/40</span>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
            <button onClick={() => setView('profile')} style={{ flex: 1, padding: '9px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', color: '#374151', fontSize: '13px', cursor: 'pointer' }}>
              ยกเลิก
            </button>
            <button
              onClick={handleSaveName}
              disabled={!nameInput.trim() || saveNameMut.isPending}
              style={{ flex: 1, padding: '9px', borderRadius: 8, border: 'none', background: nameInput.trim() ? '#244B83' : '#f3f4f6', color: nameInput.trim() ? '#fff' : 'var(--text-muted)', fontSize: '13px', fontWeight: 600, cursor: (nameInput.trim() && !saveNameMut.isPending) ? 'pointer' : 'not-allowed', opacity: saveNameMut.isPending ? 0.7 : 1 }}
            >
              {saveNameMut.isPending ? 'กำลังบันทึก…' : 'บันทึก'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )

  return (
    <>
      {/* Header bar ขาว+gradient บางๆ (feedback 2026-09-25 "เพิ่ม gradient แบบ
          เดียวกับ Sidebar" — คงพื้นขาวไว้ตามที่ตัดสินใจไปแล้วรอบ v216 แค่
          เพิ่มมิติด้วย gradient ขาว→เทาอ่อนแบรนด์ (#E6ECF4) มุม 135deg
          เดียวกับ Sidebar/icon badge ทั่วแอป ไม่ใช่กลับไปใช้สีส้ม/น้ำเงินเข้ม
          เพราะ header ขาวเป็นการตัดสินใจที่ยืนยันแล้วจากภาพอ้างอิงรอบก่อน) */}
      <header style={{
        position: 'fixed',
        left: sidebarW,
        right: 0,
        top: 0,
        height: isMobile ? 56 : 64,
        background: 'linear-gradient(135deg, #FFFFFF, #E6ECF4)',
        borderBottom: '1px solid #e5e7eb',
        boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: isMobile ? '0 16px' : '0 32px',
        zIndex: 98,
        transition: 'all 0.2s',
      }}>
        {/* minWidth:0 บังคับให้กลุ่มนี้ยุบตัวได้จริง — เดิมไม่มี พอชื่อหน้ายาว
            (เช่น "เช็คอินนอกสถานที่") บนจอแคบ ข้อความไม่ยอมหด ดันกระดิ่ง/รูป
            โปรไฟล์ฝั่งขวาล้นจอไปเลย (feedback 2026-09-16: "icon Bell ยังไม่
            Responsive") — ตัดด้วย ellipsis แทน */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, flex: 1 }}>
          {isMobile && (
            <button
              onClick={onMenuClick}
              style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '6px', borderRadius: 8, color: 'var(--text-main)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
            >
              <Menu size={20} />
            </button>
          )}
          <span style={{ fontSize: isMobile ? '16px' : '18px', fontWeight: 800, color: 'var(--text-main)', letterSpacing: '-0.3px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
            {title}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 8 : 12, flexShrink: 0 }}>
          {!isMobile && (
            <>
              <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{formatDateTime(now)}</span>
              <div style={{ width: '1px', height: 16, background: '#e5e7eb' }} />
            </>
          )}
          {!isMobile && (
            <span style={{ fontSize: '10px', fontWeight: 600, padding: '2px 8px', borderRadius: 99, background: 'var(--accent-primary)', color: '#fff' }}>{roleLabel}</span>
          )}

          <button
            onClick={() => setCheckinsOpen(true)}
            aria-label="เช็คอินวันนี้"
            title="เช็คอินวันนี้"
            style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '6px', borderRadius: 8, color: 'var(--text-main)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
            onMouseEnter={e => !isMobile && (e.currentTarget.style.background = '#E6ECF4')}
            onMouseLeave={e => !isMobile && (e.currentTarget.style.background = 'none')}
          >
            <CalendarCheck2 size={18} />
          </button>

          <NotificationBell isMobile={isMobile} />

          {/* role chip บนมือถือ — ย้ายไปในเมนูโปรไฟล์แทนเพื่อเว้นที่ให้กระดิ่ง */}

          {/* Clickable profile area */}
          <div ref={panelRef} style={{ position: 'relative' }}>
            <button
              onClick={openPanel}
              style={{ display: 'flex', alignItems: 'center', gap: 7, background: 'none', border: 'none', cursor: 'pointer', padding: '4px 6px', borderRadius: 8, transition: 'background 0.15s' }}
              onMouseEnter={e => !isMobile && (e.currentTarget.style.background = '#E6ECF4')}
              onMouseLeave={e => !isMobile && (e.currentTarget.style.background = 'none')}
            >
              <div style={{
                width: 28, height: 28, borderRadius: '50%', overflow: 'hidden',
                background: 'var(--accent-light)', border: '2px solid #e5e7eb',
                display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
              }}>
                <img src={photoSrc(56)} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              </div>
              {!isMobile && (
                <>
                  <span style={{ fontSize: '12.5px', color: 'var(--text-main)', fontWeight: 500 }}>{name || 'Admin'}</span>
                  <ChevronDown size={12} color="var(--text-muted)" />
                </>
              )}
            </button>

            {/* Desktop dropdown */}
            {!isMobile && panelOpen && (
              <div style={{
                position: 'absolute', top: 'calc(100% + 12px)', right: 0,
                width: 320, background: '#fff', borderRadius: 'var(--radius-lg)',
                boxShadow: '0 18px 44px rgba(15,23,42,0.22), 0 2px 6px rgba(15,23,42,0.08)', border: '1px solid #B2C0D4',
                zIndex: 300, overflow: 'hidden',
                animation: 'fade-in-up 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
              }}>
                {panelContent}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Mobile bottom sheet */}
      {isMobile && panelOpen && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.4)', backdropFilter: 'blur(4px)', zIndex: 300, display: 'flex', alignItems: 'flex-end', transition: 'opacity 0.2s' }}
          onClick={() => setPanelOpen(false)}
        >
          <div
            style={{ width: '100%', background: '#fff', borderRadius: '24px 24px 0 0', paddingBottom: 'max(16px, env(safe-area-inset-bottom))', maxHeight: '90vh', overflowY: 'auto', boxShadow: 'var(--shadow-float)' }}
            onClick={e => e.stopPropagation()}
            className="animate-fade-in-up"
          >
            {/* Drag handle */}
            <div style={{ display: 'flex', justifyContent: 'center', padding: '12px 0 8px' }}>
              <div style={{ width: 40, height: 4, borderRadius: 99, background: 'rgba(0,0,0,0.1)' }} />
            </div>
            {panelContent}
          </div>
        </div>
      )}

      {checkinsOpen && <TodayCheckinsPopup onClose={() => setCheckinsOpen(false)} />}
    </>
  )
}
