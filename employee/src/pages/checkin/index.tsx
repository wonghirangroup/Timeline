// employee/src/pages/checkin/index.tsx
import { useEffect, useState, useCallback, useRef } from 'react'
import {
  X, Image, MapPin, Navigation, QrCode, Flag, CheckCircle2, AlertTriangle,
  AlertOctagon, Ban, Wallet, Clock, Sparkles, ClipboardList, Loader2, Search, Keyboard,
} from 'lucide-react'
import jsQR from 'jsqr'
import { PageLoader, COLOR, BottomSheet, OffsiteMapPicker } from '../../components/ui'
import AnniversaryBanner from '../../components/shared/AnniversaryBanner'
import { api } from '../../lib/axios'
import { useAuthStore } from '../../stores/authStore'
import { isInLiff, liffScanCodeV2 } from '../../lib/liff'

interface QrPayload {
  v: 1; tid: string; bid: string; sig: string
}

interface CheckInResult {
  record:           { check_in_at: string }
  shift:            { name: string; start_time: string; end_time: string }
  branch:           { name: string }
  late_level:       0 | 1 | 2
  late_minutes:     number
  is_absent:        boolean
  fine:             number
  is_outside_area:  boolean
  is_outside_shift: boolean
  gps_lat?:         number
  gps_lng?:         number
}

interface OffsiteCheckin {
  id: string
  check_in_at: string; check_in_lat: string; check_in_lng: string; check_in_address: string | null
  check_out_at: string | null; check_out_lat: string | null; check_out_lng: string | null; check_out_address: string | null
  note: string | null
}

interface CheckOutResult {
  record:      { check_in_at: string; check_out_at: string }
  shift:       { name: string; start_time: string; end_time: string }
  branch:      { name: string }
  workMinutes: number
}

interface TodayRecord {
  id:           string
  check_in_at:  string
  check_out_at: string | null
  shift:        { id: string; name: string; start_time: string; end_time: string }
}

interface ShiftPreview {
  payload:    QrPayload
  branchName: string
  action:     'checkin' | 'checkout'
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function getGreeting() {
  const h = new Date().getHours()
  if (h >= 5  && h < 12) return { th: 'สวัสดีตอนเช้า', en: 'Good Morning' }
  if (h >= 12 && h < 18) return { th: 'สวัสดีตอนบ่าย', en: 'Good Afternoon' }
  return { th: 'สวัสดีตอนเย็น', en: 'Good Evening' }
}
function formatTime(d: Date) {
  return d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}
function formatThaiDate(d: Date) {
  const days   = ['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัสบดี','ศุกร์','เสาร์']
  const months = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม']
  return `${days[d.getDay()]}ที่ ${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear() + 543}`
}
function fmtHHMM(iso: string) {
  return new Date(iso).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false })
}
function fmtWorkTime(mins: number) {
  const h = Math.floor(mins / 60)
  const m = mins % 60
  if (h === 0) return `${m} นาที`
  return `${h} ชม. ${m} นาที`
}

// ─── Check-in Result Sheet ────────────────────────────────────────────────────
function CheckInSheet({ result, onClose }: { result: CheckInResult; onClose: () => void }) {
  const S = result.is_absent
    ? { color: COLOR.error, bg: COLOR.errorBg, border: COLOR.errorBorder, label: 'นับเป็นวันขาด', Icon: Ban }
    : [
        { color: COLOR.success, bg: COLOR.successBg, border: COLOR.successBorder, label: 'มาทำงานปกติ', Icon: CheckCircle2 },
        { color: COLOR.warning, bg: COLOR.warningBg, border: COLOR.warningBorder, label: 'มาสายระดับ 1', Icon: AlertTriangle },
        { color: COLOR.error,   bg: COLOR.errorBg,   border: COLOR.errorBorder,   label: 'มาสายระดับ 2', Icon: AlertOctagon },
      ][result.late_level]

  const mapsUrl = result.gps_lat && result.gps_lng
    ? `https://maps.google.com/?q=${result.gps_lat},${result.gps_lng}`
    : null

  const rows = [
    { label: 'เวลาเช็คอิน', value: fmtHHMM(result.record.check_in_at) + ' น.', bold: true },
    { label: 'กะ',          value: `${result.shift.name} (${result.shift.start_time}–${result.shift.end_time})` },
    ...(result.branch?.name ? [{ label: 'สาขา', value: result.branch.name }] : []),
    ...(result.is_outside_shift ? [{ label: 'สถานะ', value: 'เข้างานนอกช่วงเวลากะ', bold: false, warn: true }] : []),
    ...(result.is_outside_area  ? [{ label: 'พื้นที่', value: 'นอกรัศมีสาขา', bold: false, warn: true }] : []),
  ]

  return (
    <BottomSheet onClose={onClose}>
      <div className="animate-success-pop" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: 28 }}>
        <div style={{ width: 80, height: 80, borderRadius: 24, background: S.bg, border: `1px solid ${S.border}`, display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 16 }}>
          <S.Icon size={38} color={S.color} strokeWidth={1.8} />
        </div>
        <div style={{ fontWeight: 800, fontSize: '1.25rem', color: S.color }}>{S.label}</div>
        {result.late_minutes > 0 && <div style={{ fontSize: '0.85rem', color: COLOR.textMuted, marginTop: 4 }}>สาย {result.late_minutes} นาที</div>}
        {result.is_absent && <div style={{ fontSize: '0.82rem', color: COLOR.error, marginTop: 6, textAlign: 'center' }}>สายเกินกำหนดของกะนี้ — วันนี้จะถูกนับเป็นวันขาด</div>}
      </div>

      <div style={{ borderRadius: 20, background: '#F8F9FA', padding: '8px 16px', marginBottom: 20 }}>
        {rows.map((r, i) => (
          <div key={r.label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 0', borderBottom: i < rows.length - 1 ? '1px solid rgba(0,0,0,0.04)' : 'none' }}>
            <span style={{ fontSize: '0.85rem', color: COLOR.textSecondary, display: 'flex', alignItems: 'center', gap: 6 }}>
              {'warn' in r && r.warn && <AlertTriangle size={13} color={COLOR.warning} />}
              {r.label}
            </span>
            <span style={{ fontSize: '0.9rem', fontWeight: r.bold ? 800 : 600, color: COLOR.textPrimary }}>{r.value}</span>
          </div>
        ))}
      </div>

      {result.fine > 0 && (
        <div style={{ background: COLOR.errorBg, border: `1px solid ${COLOR.errorBorder}`, borderRadius: 16, padding: '16px', marginBottom: 20, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: '0.9rem', color: COLOR.error, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}><Wallet size={16} /> ค่าปรับ</span>
          <span style={{ fontSize: '1.15rem', fontWeight: 800, color: COLOR.error }}>{result.fine.toLocaleString('th-TH')} บาท</span>
        </div>
      )}

      {mapsUrl && (
        <a href={mapsUrl} target="_blank" rel="noreferrer"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, width: '100%', padding: '13px', borderRadius: 16, border: '1.5px solid #d1fae5', background: '#ecfdf5', color: '#065f46', fontWeight: 700, fontSize: '0.9rem', textDecoration: 'none', marginBottom: 12 }}>
          <MapPin size={16} /> ดูพิกัดที่เช็คอินใน Google Maps
        </a>
      )}
      <button onClick={onClose} style={{ width: '100%', padding: '16px', borderRadius: 20, border: 'none', background: COLOR.primary, color: '#fff', fontWeight: 700, fontSize: '1.05rem', cursor: 'pointer' }}>
        รับทราบ
      </button>
    </BottomSheet>
  )
}

// ─── Check-out Result Sheet ───────────────────────────────────────────────────
function CheckOutSheet({ result, onClose }: { result: CheckOutResult; onClose: () => void }) {
  return (
    <BottomSheet onClose={onClose}>
      <div className="animate-success-pop" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: 28 }}>
        <div style={{ width: 80, height: 80, borderRadius: 24, background: '#eff6ff', border: '1px solid #bfdbfe', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 16 }}>
          <Flag size={38} color="#1d4ed8" strokeWidth={1.8} />
        </div>
        <div style={{ fontWeight: 800, fontSize: '1.25rem', color: '#1d4ed8' }}>เช็คเอาต์สำเร็จ</div>
        <div style={{ fontSize: '0.85rem', color: COLOR.textMuted, marginTop: 4 }}>ทำงาน {fmtWorkTime(result.workMinutes)}</div>
      </div>

      <div style={{ borderRadius: 20, background: '#F8F9FA', padding: '8px 16px', marginBottom: 20 }}>
        {[
          { label: 'เวลาเข้างาน',  value: fmtHHMM(result.record.check_in_at)  + ' น.', bold: false },
          { label: 'เวลาออกงาน',   value: fmtHHMM(result.record.check_out_at) + ' น.', bold: true  },
          { label: 'สาขา',         value: result.branch.name },
          { label: 'กะ',           value: `${result.shift.name} (${result.shift.start_time}–${result.shift.end_time})` },
          { label: 'รวมชั่วโมง',   value: fmtWorkTime(result.workMinutes), bold: true },
        ].map((r, i, arr) => (
          <div key={r.label} style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 0', borderBottom: i < arr.length - 1 ? '1px solid rgba(0,0,0,0.04)' : 'none' }}>
            <span style={{ fontSize: '0.85rem', color: COLOR.textSecondary }}>{r.label}</span>
            <span style={{ fontSize: '0.9rem', fontWeight: r.bold ? 800 : 600, color: COLOR.textPrimary }}>{r.value}</span>
          </div>
        ))}
      </div>

      <button onClick={onClose} style={{ width: '100%', padding: '16px', borderRadius: 20, border: 'none', background: '#2563EB', color: '#fff', fontWeight: 700, fontSize: '1.05rem', cursor: 'pointer' }}>
        รับทราบ
      </button>
    </BottomSheet>
  )
}

// ─── Offsite Check-in/out Result Sheet ─────────────────────────────────────────
function OffsiteResultSheet({ record, mode, onClose }: {
  record: OffsiteCheckin; mode: 'checkin' | 'checkout'; onClose: () => void
}) {
  const isCheckout = mode === 'checkout'
  const color   = isCheckout ? '#2563eb' : '#16a34a'
  const bg      = isCheckout ? '#eff6ff' : '#f0fdf4'
  const border  = isCheckout ? '#bfdbfe' : '#86efac'
  const timeIso = isCheckout ? record.check_out_at! : record.check_in_at
  const lat     = isCheckout ? record.check_out_lat : record.check_in_lat
  const lng     = isCheckout ? record.check_out_lng : record.check_in_lng
  const address = isCheckout ? record.check_out_address : record.check_in_address
  const mapsUrl = (lat != null && lng != null) ? `https://maps.google.com/?q=${lat},${lng}` : null

  return (
    <BottomSheet onClose={onClose}>
      <div className="animate-success-pop" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: 28 }}>
        <div style={{ width: 80, height: 80, borderRadius: 24, background: bg, border: `1px solid ${border}`, display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 16 }}>
          {isCheckout ? <Flag size={38} color={color} strokeWidth={1.8} /> : <CheckCircle2 size={38} color={color} strokeWidth={1.8} />}
        </div>
        <div style={{ fontWeight: 800, fontSize: '1.25rem', color }}>
          {isCheckout ? 'เช็คเอาต์นอกสถานที่สำเร็จ' : 'เช็คอินนอกสถานที่สำเร็จ'}
        </div>
      </div>

      <div style={{ borderRadius: 20, background: '#F8F9FA', padding: '4px 16px 4px', marginBottom: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 0', borderBottom: '1px solid rgba(0,0,0,0.04)' }}>
          <span style={{ fontSize: '0.85rem', color: COLOR.textSecondary }}>{isCheckout ? 'เวลาเช็คเอาต์' : 'เวลาเช็คอิน'}</span>
          <span style={{ fontSize: '0.9rem', fontWeight: 800, color: COLOR.textPrimary }}>{fmtHHMM(timeIso)} น.</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 0', borderBottom: '1px solid rgba(0,0,0,0.04)' }}>
          <span style={{ fontSize: '0.85rem', color: COLOR.textSecondary }}>วันที่</span>
          <span style={{ fontSize: '0.9rem', fontWeight: 600, color: COLOR.textPrimary }}>{formatThaiDate(new Date(timeIso))}</span>
        </div>
        <div style={{ padding: '12px 0', borderBottom: record.note ? '1px solid rgba(0,0,0,0.04)' : 'none' }}>
          <div style={{ fontSize: '0.85rem', color: COLOR.textSecondary, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 5 }}>
            <MapPin size={13} /> สถานที่
          </div>
          <div style={{ fontSize: '0.88rem', fontWeight: 600, color: COLOR.textPrimary, lineHeight: 1.5 }}>
            {address ?? 'ไม่พบชื่อสถานที่ — ดูพิกัดด้านล่าง'}
          </div>
        </div>
        {record.note && (
          <div style={{ padding: '12px 0' }}>
            <div style={{ fontSize: '0.85rem', color: COLOR.textSecondary, marginBottom: 4 }}>หมายเหตุ</div>
            <div style={{ fontSize: '0.88rem', fontWeight: 600, color: COLOR.textPrimary }}>{record.note}</div>
          </div>
        )}
      </div>

      {mapsUrl && (
        <a href={mapsUrl} target="_blank" rel="noreferrer"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, width: '100%', padding: '13px', borderRadius: 16, border: '1.5px solid #d1fae5', background: '#ecfdf5', color: '#065f46', fontWeight: 700, fontSize: '0.9rem', textDecoration: 'none', marginBottom: 12 }}>
          <MapPin size={16} /> ดูพิกัดใน Google Maps
        </a>
      )}
      <button onClick={onClose} style={{ width: '100%', padding: '16px', borderRadius: 20, border: 'none', background: color, color: '#fff', fontWeight: 700, fontSize: '1.05rem', cursor: 'pointer' }}>
        รับทราบ
      </button>
    </BottomSheet>
  )
}

// ─── Confirm Sheet ────────────────────────────────────────────────────────────
// shiftWarning: มีค่าเมื่อเวลาปัจจุบันจะโดน auto-detect เข้ากะอื่นที่ไม่ใช่กะของ
// ตัวเอง และกะนั้นเริ่ม "ช้ากว่า" กะตัวเอง (feedback 2026-10-01) — ให้เลือกเองว่า
// จะเช็คกะตัวเอง (เร็วกว่า) หรือกะที่ระบบตรวจจับได้ตามปกติ
function ConfirmSheet({ preview, shiftWarning, onConfirm, onCancel, loading }: {
  preview: ShiftPreview
  shiftWarning: { detected: { name: string; start_time: string }; own: { id: string; name: string; start_time: string } } | null
  onConfirm: (forceShiftId?: string) => void; onCancel: () => void; loading: boolean
}) {
  const isCheckout = preview.action === 'checkout'
  return (
    <BottomSheet onClose={onCancel}>
      <div style={{ textAlign: 'center', marginBottom: 24 }}>
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 8 }}>
          {isCheckout ? <Flag size={40} color="#2563eb" strokeWidth={1.8} /> : <ClipboardList size={40} color={COLOR.primary} strokeWidth={1.8} />}
        </div>
        <div style={{ fontWeight: 800, fontSize: '1.1rem', color: '#1a2b3c' }}>
          {isCheckout ? 'ยืนยันการเช็คเอาต์' : 'ยืนยันการเช็คอิน'}
        </div>
        <div style={{ fontSize: '0.82rem', color: '#6b7280', marginTop: 4 }}>ข้อมูลจาก QR Code</div>
      </div>

      <div style={{ background: '#f8fafc', borderRadius: 16, padding: '8px 16px', marginBottom: shiftWarning ? 16 : 24 }}>
        {[
          { label: 'สาขา', value: preview.branchName },
          { label: 'กะ',   value: isCheckout ? 'ตรวจจับจาก record วันนี้อัตโนมัติ' : 'ตรวจจับอัตโนมัติจากเวลา', icon: true },
          { label: 'เวลา', value: new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false }) + ' น.' },
        ].map((r, i, arr) => (
          <div key={r.label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 0', borderBottom: i < arr.length - 1 ? '1px solid rgba(0,0,0,0.05)' : 'none' }}>
            <span style={{ fontSize: '0.85rem', color: '#6b7280' }}>{r.label}</span>
            <span style={{ fontSize: '0.9rem', fontWeight: 700, color: '#1a2b3c', display: 'flex', alignItems: 'center', gap: 5 }}>
              {'icon' in r && r.icon && <Sparkles size={14} color={COLOR.primary} />}
              {r.value}
            </span>
          </div>
        ))}
      </div>

      {shiftWarning && !isCheckout && (
        <div style={{ background: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: 16, padding: '14px 16px', marginBottom: 20 }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
            <AlertTriangle size={16} color="#D97706" style={{ flexShrink: 0, marginTop: 1 }} />
            <div style={{ fontSize: '0.82rem', color: '#92400E', lineHeight: 1.5 }}>
              ตอนนี้ตรงกับเวลา<b>{shiftWarning.detected.name}</b> ({shiftWarning.detected.start_time}) แต่กะของคุณคือ <b>{shiftWarning.own.name}</b> ({shiftWarning.own.start_time}) — จะเช็คกะไหน?
            </div>
          </div>
          <button onClick={() => onConfirm(shiftWarning.own.id)} disabled={loading}
            style={{ width: '100%', marginTop: 10, padding: '11px', borderRadius: 12, border: 'none', background: '#D97706', color: '#fff', fontWeight: 700, fontSize: '0.88rem', cursor: loading ? 'not-allowed' : 'pointer', fontFamily: 'inherit' }}>
            เช็คอิน{shiftWarning.own.name}ของฉัน
          </button>
        </div>
      )}

      <div style={{ display: 'flex', gap: 10 }}>
        <button onClick={onCancel} disabled={loading}
          style={{ flex: 1, padding: '14px', borderRadius: 16, border: '1px solid #e5e7eb', background: '#f9fafb', color: '#374151', fontWeight: 700, fontSize: '0.95rem', cursor: 'pointer', fontFamily: 'inherit' }}>
          ยกเลิก
        </button>
        <button onClick={() => onConfirm()} disabled={loading}
          style={{ flex: 2, padding: '14px', borderRadius: 16, border: 'none',
            background: loading ? '#d1d5db' : isCheckout ? '#2563EB' : COLOR.primary,
            color: '#fff', fontWeight: 700, fontSize: '0.95rem', cursor: loading ? 'not-allowed' : 'pointer', fontFamily: 'inherit',
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
          {loading
            ? <><Loader2 size={16} className="animate-spin" /> กำลังบันทึก…</>
            : isCheckout ? <><Flag size={16} /> ยืนยันเช็คเอาต์</>
            : shiftWarning ? <><CheckCircle2 size={16} /> เช็คอิน{shiftWarning.detected.name}ตามปกติ</>
            : <><CheckCircle2 size={16} /> ยืนยันเช็คอิน</>}
        </button>
      </div>
    </BottomSheet>
  )
}

// ─── Live clock ───────────────────────────────────────────────────────────────
function LiveClock() {
  const [now, setNow] = useState(new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(t)
  }, [])
  return (
    <div style={{ textAlign: 'center' }}>
      <div style={{ fontVariantNumeric: 'tabular-nums', fontSize: '3.5rem', fontWeight: 800, color: '#0F2A5C', lineHeight: 1, marginBottom: 8, letterSpacing: '-1px' }}>
        {formatTime(now)}
      </div>
      <div style={{ fontSize: '1.15rem', color: '#374151', fontWeight: 500 }}>
        {formatThaiDate(now)}
      </div>
    </div>
  )
}

// ─── QR Scan Sheet ────────────────────────────────────────────────────────────
function QrScanSheet({ onScan, onClose }: { onScan: (raw: string) => void; onClose: () => void }) {
  const videoRef    = useRef<HTMLVideoElement>(null)
  const canvasRef   = useRef<HTMLCanvasElement>(null)
  const streamRef   = useRef<MediaStream | null>(null)
  const rafRef      = useRef<number>(0)
  const fileRef     = useRef<HTMLInputElement>(null)
  const [tab,       setTab]       = useState<'camera' | 'file' | 'text'>('camera')
  const [camErr,    setCamErr]    = useState<string | null>(null)
  const [scanning,  setScanning]  = useState(false)
  const [devText,   setDevText]   = useState('')
  // 'requesting' = รอผู้ใช้กด "อนุญาต" กล้อง / รอกล้องพร้อม, attempt = ตัวกระตุ้นให้ขอกล้องใหม่ (ปุ่มลองใหม่)
  const [camState,  setCamState]  = useState<'requesting' | 'ready'>('requesting')
  const [attempt,   setAttempt]   = useState(0)
  // onScan ที่ parent ส่งมาเป็น arrow ใหม่ทุกครั้งที่ render — ถ้าเอาเข้า dependency ของ effect กล้อง
  // effect จะรีสตาร์ตทุกครั้งที่หน้าเช็คอินอัปเดตอะไรก็ตาม (เช่น โหลดรายการวันนี้เสร็จ) ระหว่างที่
  // หน้าต่างขออนุญาตกล้องยังเปิดอยู่ → ขอกล้องซ้ำซ้อน สตรีมแรกกลายเป็นของที่ไม่มีใครถือ (กล้องค้าง)
  const onScanRef = useRef(onScan)
  useEffect(() => { onScanRef.current = onScan }, [onScan])
  const camErrRef = useRef<string | null>(null)
  useEffect(() => { camErrRef.current = camErr }, [camErr])

  const tick = useCallback(() => {
    const video  = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas || video.readyState < 2) { rafRef.current = requestAnimationFrame(tick); return }
    canvas.width  = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    ctx.drawImage(video, 0, 0)
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })
    if (code?.data) { stopStream(); onScanRef.current(code.data); return }
    rafRef.current = requestAnimationFrame(tick)
  }, [])

  useEffect(() => {
    if (tab !== 'camera') return
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    setCamErr(null)
    setCamState('requesting')

    function explain(err: any): string {
      const name = err?.name ?? ''
      if (!navigator.mediaDevices?.getUserMedia) return 'อุปกรณ์/เบราว์เซอร์นี้เปิดกล้องไม่ได้ — ใช้แท็บ "เลือกรูป" แทนได้'
      if (name === 'NotAllowedError' || name === 'SecurityError') return 'ยังไม่ได้อนุญาตให้ใช้กล้อง — กด "อนุญาต" ในหน้าต่างที่ขึ้นมา หรือเปิดสิทธิ์กล้องของแอป LINE ในตั้งค่าเครื่อง แล้วกดลองใหม่'
      if (name === 'NotReadableError' || name === 'AbortError') return 'กล้องกำลังถูกใช้งานอยู่ — รอสักครู่แล้วกดลองใหม่'
      return 'ไม่สามารถเปิดกล้องได้ — ตรวจสอบสิทธิ์กล้องแล้วลองใหม่'
    }

    function open(retriesLeft: number) {
      if (!navigator.mediaDevices?.getUserMedia) { setCamErr(explain(null)); return }
      navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } })
        .then(stream => {
          // ผู้ใช้ปิดหน้าต่าง/สลับแท็บ/กดลองใหม่ ระหว่างรอคำขออนุญาต — สตรีมที่เพิ่งได้มาไม่มีเจ้าของแล้ว
          // ต้องปล่อยทันที ไม่งั้นกล้องค้างจนรอบหน้าเปิดไม่ติด
          if (cancelled) { stream.getTracks().forEach(t => t.stop()); return }
          streamRef.current = stream
          const video = videoRef.current
          if (video) {
            video.srcObject = stream
            video.play().catch(() => {})
          }
          setScanning(true)
          setCamState('ready')
          rafRef.current = requestAnimationFrame(tick)
        })
        .catch(err => {
          if (cancelled) return
          // กล้องเพิ่งถูกปล่อยจากรอบก่อน ยังไม่ทันว่าง — ลองซ้ำเงียบๆ สั้นๆ ก่อนโชว์ error
          if ((err?.name === 'NotReadableError' || err?.name === 'AbortError') && retriesLeft > 0) {
            retryTimer = setTimeout(() => open(retriesLeft - 1), 700)
            return
          }
          setCamState('ready')
          setCamErr(explain(err))
        })
    }
    open(2)

    // ผู้ใช้ไปเปิดสิทธิ์กล้องในตั้งค่าเครื่องแล้วกลับเข้ามาที่แอป → ลองใหม่ให้เอง ไม่ต้องกดปุ่ม
    // เฉพาะตอนที่กล้องอยู่ในสถานะ error เท่านั้น — กล่องขออนุญาตของระบบเองก็ทำให้หน้าสลับ hidden/visible ได้
    // ถ้ารีสตาร์ตตอนกำลังรอผู้ใช้กด "อนุญาต" จะกลายเป็นขอกล้องซ้อนอีกรอบ (บั๊กเดิมที่กำลังแก้)
    const onVisible = () => { if (document.visibilityState === 'visible' && camErrRef.current) setAttempt(a => a + 1) }
    let permStatus: PermissionStatus | null = null
    const onPermChange = () => { if (permStatus?.state === 'granted' && camErrRef.current) setAttempt(a => a + 1) }
    try {
      navigator.permissions?.query({ name: 'camera' as PermissionName }).then(p => {
        if (cancelled) return
        permStatus = p
        p.addEventListener('change', onPermChange)
      }).catch(() => {})
    } catch { /* WebView นี้ไม่รองรับ Permissions API — ข้าม */ }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      cancelled = true
      clearTimeout(retryTimer)
      document.removeEventListener('visibilitychange', onVisible)
      permStatus?.removeEventListener('change', onPermChange)
      stopStream()
    }
  }, [tab, attempt, tick])

  function stopStream() {
    cancelAnimationFrame(rafRef.current)
    streamRef.current?.getTracks().forEach(t => t.stop())
    streamRef.current = null
    setScanning(false)
  }

  function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = ev => {
      const img = new window.Image()
      img.onload = () => {
        const canvas = document.createElement('canvas')
        canvas.width = img.width; canvas.height = img.height
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        const data = ctx.getImageData(0, 0, img.width, img.height)
        const code = jsQR(data.data, img.width, img.height)
        if (code?.data) { onScan(code.data) }
        else            { setCamErr('ไม่พบ QR Code ในรูปนี้ — ลองรูปที่ชัดขึ้น') }
      }
      img.src = ev.target?.result as string
    }
    reader.readAsDataURL(file)
    e.target.value = ''
  }

  return (
    <BottomSheet onClose={onClose} zIndex={300}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <p style={{ fontWeight: 800, fontSize: '1rem', color: '#111827', margin: 0 }}>สแกน QR Code</p>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#6B7280', padding: 4 }}><X size={20} /></button>
        </div>

        <div style={{ display: 'flex', gap: 6, marginBottom: 16 }}>
          {([['camera', QrCode, 'กล้อง'], ['file', Image, 'เลือกรูป'], ['text', Keyboard, 'วาง JSON']] as const).map(([t, TabIcon, label]) => (
            <button key={t} onClick={() => { setCamErr(null); setTab(t) }}
              style={{ flex: 1, padding: '7px 4px', borderRadius: 10, border: 'none', fontWeight: 700, fontSize: '0.75rem', cursor: 'pointer', fontFamily: 'inherit',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
                background: tab === t ? COLOR.primary : '#f3f4f6', color: tab === t ? '#fff' : '#374151' }}>
              <TabIcon size={13} /> {label}
            </button>
          ))}
        </div>

        {tab === 'camera' && (
          <div>
            {camErr ? (
              <div style={{ padding: '20px', background: '#fef2f2', borderRadius: 14, color: '#dc2626', fontSize: '0.85rem', textAlign: 'center', lineHeight: 1.6 }}>
                <AlertTriangle size={20} style={{ marginBottom: 4 }} /><br />
                {camErr}
                <br/><button onClick={() => setAttempt(a => a + 1)} style={{ marginTop: 10, padding: '6px 16px', borderRadius: 8, border: 'none', background: COLOR.primary, color: '#fff', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>ลองใหม่</button>
              </div>
            ) : (
              <div style={{ position: 'relative', borderRadius: 16, overflow: 'hidden', background: '#000', aspectRatio: '1', width: '100%' }}>
                <video ref={videoRef} playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                <canvas ref={canvasRef} style={{ display: 'none' }} />
                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
                  <div style={{ width: '60%', aspectRatio: '1', border: '3px solid rgba(255,255,255,0.8)', borderRadius: 12, boxShadow: '0 0 0 2000px rgba(0,0,0,0.35)' }} />
                </div>
                {camState === 'requesting' && (
                  <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, color: '#fff', textAlign: 'center', padding: 20, fontSize: '0.82rem', fontWeight: 600, lineHeight: 1.6 }}>
                    <Loader2 size={22} className="animate-spin" />
                    กำลังเปิดกล้อง…<br />ถ้ามีหน้าต่างขอสิทธิ์ ให้กด "อนุญาต"
                  </div>
                )}
                {scanning && camState === 'ready' && (
                  <div style={{ position: 'absolute', bottom: 12, left: 0, right: 0, textAlign: 'center', fontSize: '0.75rem', color: 'rgba(255,255,255,0.9)', fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}>
                    <Search size={13} /> กำลังค้นหา QR Code…
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'file' && (
          <div>
            <input ref={fileRef} type="file" accept="image/*" onChange={handleFile} style={{ display: 'none' }} />
            {camErr && (
              <div style={{ marginBottom: 12, padding: '10px 14px', background: '#fef2f2', borderRadius: 12, color: '#dc2626', fontSize: '0.82rem', display: 'flex', alignItems: 'center', gap: 6 }}><AlertTriangle size={14} /> {camErr}</div>
            )}
            <button onClick={() => fileRef.current?.click()}
              style={{ width: '100%', padding: '28px', borderRadius: 16, border: '2px dashed #d1d5db', background: '#f9fafb', cursor: 'pointer', fontFamily: 'inherit', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
              <Image size={40} color={COLOR.primary} />
              <span style={{ fontWeight: 700, fontSize: '0.95rem', color: '#374151' }}>เลือกรูปภาพ QR</span>
              <span style={{ fontSize: '0.78rem', color: '#6B7280' }}>รองรับ JPG, PNG, WEBP</span>
            </button>
          </div>
        )}

        {tab === 'text' && (
          <div>
            <div style={{ fontSize: '0.72rem', color: '#6b7280', marginBottom: 8, lineHeight: 1.6 }}>
              Admin panel → สาขา → QR → คัดลอก JSON แล้ววางที่นี่
            </div>
            <textarea
              value={devText}
              onChange={e => setDevText(e.target.value)}
              rows={4}
              placeholder='{"v":1,"tid":"...","bid":"...","sig":"..."}'
              style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1.5px solid #d1d5db', fontSize: '0.78rem', fontFamily: 'monospace', boxSizing: 'border-box', resize: 'none', outline: 'none' }}
            />
            <button
              onClick={() => { if (devText.trim()) { onScan(devText.trim()); setDevText('') } }}
              style={{ marginTop: 10, width: '100%', padding: '11px', borderRadius: 10, border: 'none', background: COLOR.primary, color: '#fff', fontWeight: 700, fontSize: '0.9rem', cursor: 'pointer', fontFamily: 'inherit' }}>
              ยืนยัน
            </button>
          </div>
        )}
    </BottomSheet>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────
export default function CheckinPage() {
  const employee = useAuthStore(s => s.employee)
  // สถานะ "โควต้า = เสาร์-อาทิตย์ของเดือน": เดือนนี้มีวันหยุดจองอนุมัติแล้ว → เสาร์-อาทิตย์ไม่ใช่วันหยุดอัตโนมัติ (ไม่ขึ้นแถบ "วันนี้เป็นวันหยุด")
  const [poolApproved, setPoolApproved] = useState(false)
  useEffect(() => {
    if (employee?.off_quota_mode !== 'WEEKENDS_IN_MONTH') return
    const ym = new Date().toISOString().slice(0, 7)
    api.get('/employee/weekly-off', { params: { employeeId: employee.id } }).then((r: any) => {
      setPoolApproved((r.data.data ?? []).some((w: any) => {
        if (w.status !== 'APPROVED') return false
        const d = new Date(String(w.week_start).slice(0, 10) + 'T00:00:00Z')
        d.setUTCDate(d.getUTCDate() + (w.day_of_week === 0 ? 6 : w.day_of_week - 1))
        return d.toISOString().slice(0, 7) === ym
      }))
    }).catch(() => {})
  }, [employee?.id, employee?.off_quota_mode])
  const [showScanner,       setShowScanner]       = useState(false)
  const [gpsBusy,           setGpsBusy]           = useState(false) // กำลังเช็คอิน/เช็คเอาต์ด้วยพิกัด
  const scanPosRef  = useRef<{ gps_lat: number; gps_lng: number; at: number } | null>(null) // ตำแหน่งที่ได้ตอนกดสแกน (สาขาที่บังคับ)
  const [scanAction,        setScanAction]        = useState<'checkin' | 'checkout'>('checkin')
  const [preview,           setPreview]           = useState<ShiftPreview | null>(null)
  const [shiftWarning,      setShiftWarning]      = useState<{ detected: { name: string; start_time: string }; own: { id: string; name: string; start_time: string } } | null>(null)
  const [confirming,        setConfirming]        = useState(false)
  const [checkinResult,     setCheckinResult]     = useState<CheckInResult | null>(null)
  const [checkoutResult,    setCheckoutResult]    = useState<CheckOutResult | null>(null)
  const [todayRecords,      setTodayRecords]      = useState<TodayRecord[]>([])
  const [error,             setError]             = useState<string | null>(null)
  const [activeOffsite,     setActiveOffsite]     = useState<OffsiteCheckin | null>(null)
  const [offsiteBusy,       setOffsiteBusy]       = useState(false)
  const [showOffsiteMap,    setShowOffsiteMap]    = useState(false)
  const [offsiteResult,     setOffsiteResult]     = useState<{ record: OffsiteCheckin; mode: 'checkin' | 'checkout' } | null>(null)
  const { th, en } = getGreeting()

  // ── โหลด today records ─────────────────────────────────────────────────────
  const loadToday = useCallback(async () => {
    if (!employee) return
    try {
      const res = await api.get('/employee/attendance/today', { params: { employeeId: employee.id } })
      setTodayRecords(res.data.data ?? [])
    } catch { /* non-critical */ }
  }, [employee])

  useEffect(() => { loadToday() }, [loadToday])

  // เช็คว่ามีการเช็คอินนอกสถานที่ที่ยังไม่เช็คเอาต์อยู่ไหม (คงสถานะปุ่มไว้แม้ปิดแอปแล้วเปิดใหม่)
  const loadOffsiteStatus = useCallback(async () => {
    if (!employee) return
    try {
      const res = await api.get('/employee/offsite-checkins', { params: { employeeId: employee.id } })
      const rows: OffsiteCheckin[] = res.data.data ?? []
      setActiveOffsite(rows.find(r => !r.check_out_at) ?? null)
    } catch { /* non-critical */ }
  }, [employee])

  useEffect(() => { loadOffsiteStatus() }, [loadOffsiteStatus])

  // เปิด sheet ปักหมุด — เช็คอินถ้ายังไม่มีรายการเปิดค้าง, เช็คเอาต์ถ้ามี
  const openOffsitePicker = useCallback(() => {
    setError(null)
    setShowOffsiteMap(true)
  }, [])

  // ยืนยันจาก map picker — ยิง API ตามโหมด (เช็คอิน/เช็คเอาต์) แล้วโชว์ผลลัพธ์
  const submitOffsite = useCallback(async (pos: { lat: number; lng: number }, note?: string) => {
    if (!employee || offsiteBusy) return
    setOffsiteBusy(true)
    try {
      if (!activeOffsite) {
        const res = await api.post('/employee/offsite-checkins', {
          employee_id: employee.id, lat: pos.lat, lng: pos.lng, note,
        })
        setActiveOffsite(res.data.data)
        setOffsiteResult({ record: res.data.data, mode: 'checkin' })
      } else {
        const res = await api.patch(`/employee/offsite-checkins/${activeOffsite.id}/check-out`, {
          employee_id: employee.id, lat: pos.lat, lng: pos.lng,
        })
        setActiveOffsite(null)
        setOffsiteResult({ record: res.data.data, mode: 'checkout' })
      }
      setShowOffsiteMap(false)
    } catch (err: any) {
      const code = err?.response?.data?.error?.code
      const msg  = err?.response?.data?.error?.message
      setShowOffsiteMap(false)
      if (code === 'ALREADY_CHECKED_IN') { setError('มีการเช็คอินนอกสถานที่ค้างอยู่'); await loadOffsiteStatus() }
      else if (code === 'NOT_FOUND') { setError('เช็คเอาต์ไปแล้ว หรือไม่พบรายการ'); await loadOffsiteStatus() }
      else setError(msg ?? 'เกิดข้อผิดพลาด')
    } finally {
      setOffsiteBusy(false)
    }
  }, [employee, offsiteBusy, activeOffsite, loadOffsiteStatus])

  // มี record ที่ check-in แล้วยังไม่ check-out
  const hasOpenRecord = todayRecords.some(r => r.check_in_at && !r.check_out_at)
  // เช็คอินแล้วและ check-out ครบทุก record
  const allCheckedOut = todayRecords.length > 0 && todayRecords.every(r => r.check_out_at)

  // ── Parse QR raw ───────────────────────────────────────────────────────────
  // สาขาที่สแกนได้ไม่จำเป็นต้องเป็นสาขาตัวเอง (เช็คเอาต์ทำจากสาขาไหนก็ได้) — ถ้า bid
  // ไม่ตรงกับสาขาตัวเอง ต้องไปดึงชื่อสาขาจริงมาโชว์ ไม่ใช้ employee.branch.name เฉยๆ
  // (เดิม hardcode เป็นสาขาตัวเองเสมอ ทำให้หน้ายืนยันโชว์ชื่อสาขาผิดตอนเช็คเอาต์ต่างสาขา)
  const handleQrRaw = useCallback(async (raw: string, action: 'checkin' | 'checkout') => {
    setError(null)
    try {
      const payload = JSON.parse(raw) as QrPayload
      if (payload.v !== 1 || !payload.bid || !payload.sig) {
        setError('QR Code ไม่ถูกต้อง — กรุณาสแกนใหม่')
        return
      }
      let branchName = employee?.branch.name ?? 'สาขา'
      if (payload.bid !== employee?.branch.id) {
        try {
          const res = await api.get(`/employee/branches/${payload.bid}`)
          branchName = res.data.data.name
        } catch { /* เดี๋ยวรู้ชื่อจริงตอนเช็คเอาต์สำเร็จอยู่ดี ไม่ต้อง block การสแกน */ }
      }
      setPreview({ payload, branchName, action })
      setShiftWarning(null)
      // เช็คอินเท่านั้น (เช็คเอาต์ไม่เกี่ยว ต้องออกจากกะเดิมที่เข้าไว้) — ถามแค่
      // ครั้งเดียวตอนนี้ ไม่ block การเปิดหน้ายืนยัน (feedback 2026-10-01)
      if (action === 'checkin') {
        try {
          const r = await api.post('/employee/attendance/check-in-preview', { employee_id: employee?.id, qr_payload: raw })
          const { detected, own, mismatch } = r.data.data
          if (mismatch && detected && own) setShiftWarning({ detected, own })
        } catch { /* พรีวิวพลาดก็ไม่เป็นไร ไปรู้ตอนเช็คอินจริงอยู่ดี */ }
      }
    } catch {
      setError('QR Code ไม่ถูกต้อง — กรุณาสแกนใหม่')
    }
  }, [employee])

  // ── Open scanner ───────────────────────────────────────────────────────────
  const openScanner = useCallback(async (action: 'checkin' | 'checkout') => {
    if (!employee || preview) return
    setError(null)
    // สาขาที่ตั้ง "ต้องอนุญาตตำแหน่งก่อนสแกน" — ขอตำแหน่งก่อนเปิดกล้อง ไม่ได้ = ไม่เปิด (เฉพาะเช็คอิน)
    if (action === 'checkin' && employee.require_location_for_scan) {
      try {
        const pos = await new Promise<GeolocationPosition>((res, rej) =>
          navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }),
        )
        scanPosRef.current = { gps_lat: pos.coords.latitude, gps_lng: pos.coords.longitude, at: Date.now() }
      } catch (e: any) {
        scanPosRef.current = null
        setError(e?.code === 1
          ? 'สาขาของคุณต้องอนุญาตตำแหน่งก่อนสแกน — เปิด Location ในมือถือ และอนุญาตให้ LINE ใช้ตำแหน่ง แล้วกดสแกนใหม่'
          : 'หาตำแหน่งไม่เจอ — ออกมาที่โล่ง เปิด GPS แล้วกดสแกนใหม่')
        return
      }
    }
    setScanAction(action)
    if (await isInLiff()) {
      try {
        const res = await liffScanCodeV2()
        if (res.value) handleQrRaw(res.value, action)
      } catch (e: any) {
        if (e?.code !== 'CANCEL') setError('ไม่สามารถเปิดกล้องได้ — ลองใหม่อีกครั้ง')
      }
      return
    }
    setShowScanner(true)
  }, [employee, preview, handleQrRaw])

  // ── Submit (check-in or check-out) ────────────────────────────────────────
  // forceShiftId: มีค่าตอนผู้ใช้กดยืนยัน "เช็คกะของฉัน" จากคำเตือนใน ConfirmSheet
  // (feedback 2026-10-01) — undefined = auto-detect ตามปกติ
  const handleConfirm = useCallback(async (forceShiftId?: string) => {
    if (!preview || !employee) return
    setConfirming(true)
    try {
      if (preview.action === 'checkin') {
        let gps: { gps_lat: number; gps_lng: number } | undefined
        try {
          const pos = await new Promise<GeolocationPosition>((res, rej) =>
            navigator.geolocation.getCurrentPosition(res, rej, { timeout: 5000 })
          )
          gps = { gps_lat: pos.coords.latitude, gps_lng: pos.coords.longitude }
        } catch { /* GPS optional */ }
        // ขอใหม่ไม่ได้ แต่ได้ตำแหน่งตอนกดสแกน (ไม่เกิน 5 นาที) → ใช้ตำแหน่งนั้น
        if (!gps && scanPosRef.current && Date.now() - scanPosRef.current.at < 5 * 60_000) gps = { gps_lat: scanPosRef.current.gps_lat, gps_lng: scanPosRef.current.gps_lng }

        const res = await api.post('/employee/attendance/check-in-scan', {
          employee_id: employee.id,
          qr_payload:  JSON.stringify(preview.payload),
          ...(forceShiftId ? { shift_id: forceShiftId } : {}),
          ...gps,
        })
        setCheckinResult(res.data.data)
        await loadToday()
      } else {
        const res = await api.post('/employee/attendance/check-out-scan', {
          employee_id: employee.id,
          qr_payload:  JSON.stringify(preview.payload),
        })
        setCheckoutResult(res.data.data)
        await loadToday()
      }
      setPreview(null)
      setShiftWarning(null)
    } catch (err: any) {
      const code = err.response?.data?.error?.code
      const msg  = err.response?.data?.error?.message
      setPreview(null)
      setShiftWarning(null)
      if (code === 'ALREADY_CHECKED_IN')  setError('เช็คอินในกะนี้ไปแล้ว')
      else if (code === 'ALREADY_CHECKED_OUT') setError('เช็คเอาต์ไปแล้ว')
      else if (code === 'NOT_CHECKED_IN') setError('ยังไม่ได้เช็คอินวันนี้')
      else if (code === 'TOO_EARLY')      setError(msg ?? 'ยังเช็คเอาต์ไม่ได้')
      else if (code === 'NOT_IN_BRANCH')   setError('คุณไม่ได้สังกัดสาขานี้ — ไม่สามารถเช็คอินได้')
      else if (code === 'QR_EXPIRED')     setError('QR หมดอายุ — ขอ QR ใหม่จาก Admin')
      else if (code === 'INVALID_QR_SIG') setError('QR ถูกดัดแปลง — ขอ QR ใหม่จาก Admin')
      else if (code === 'OUTSIDE_GEOFENCE') setError('คุณอยู่นอกพื้นที่สาขา — เช็คอินไม่ได้')
      else setError(msg ?? 'เกิดข้อผิดพลาด')
    } finally {
      setConfirming(false)
    }
  }, [preview, employee, loadToday])

  // ── เช็คอิน/เช็คเอาต์ด้วยพิกัดแทนสแกน QR (เฉพาะคนที่แอดมินเปิดสิทธิ์ให้) ─────────────────
  // ส่งพิกัด + ความคลาดเคลื่อน ให้เซิร์ฟเวอร์ตรวจว่าอยู่ในรัศมีสาขา (บังคับทุกโหมด) ไม่ผ่านหน้ายืนยัน QR
  const handleGps = useCallback(async (action: 'checkin' | 'checkout') => {
    if (!employee || gpsBusy) return
    setError(null); setGpsBusy(true)
    try {
      const pos = await new Promise<GeolocationPosition>((res, rej) =>
        navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }),
      ).catch((e: GeolocationPositionError) => {
        throw Object.assign(new Error('GEO'), { geoCode: e?.code })
      })
      const body = { gps_lat: pos.coords.latitude, gps_lng: pos.coords.longitude, gps_accuracy: pos.coords.accuracy }
      if (action === 'checkin') {
        const res = await api.post('/employee/attendance/check-in-gps', body)
        setCheckinResult(res.data.data)
      } else {
        const res = await api.post('/employee/attendance/check-out-gps', body)
        setCheckoutResult(res.data.data)
      }
      await loadToday()
    } catch (err: any) {
      if (err?.message === 'GEO') {
        setError(err.geoCode === 1
          ? 'ยังไม่ได้อนุญาตให้ใช้ตำแหน่ง — เปิด Location และอนุญาตให้ LINE เข้าถึงตำแหน่งแบบแม่นยำ แล้วลองใหม่'
          : 'หาตำแหน่งไม่เจอ — ออกมาที่โล่ง เปิด GPS แล้วลองใหม่')
      } else {
        setError(err?.response?.data?.error?.message ?? 'เช็คด้วยพิกัดไม่สำเร็จ — ลองใหม่อีกครั้ง')
      }
    } finally {
      setGpsBusy(false)
    }
  }, [employee, gpsBusy, loadToday])

  if (!employee) return <PageLoader />

  const busy = showScanner || !!preview || gpsBusy

  return (
    <div className="page-container ci-page" style={{ maxWidth: 430, margin: '0 auto', position: 'relative', overflow: 'hidden', background: '#EAF4FF url(/checkin/bg.webp) center top / cover no-repeat' }}>
      <style>{`
        @keyframes ci-breathe { 0%, 100% { transform: scale(1) } 50% { transform: scale(1.035) } }
        @keyframes ci-owl { 0%, 100% { transform: translateY(0) } 50% { transform: translateY(-4px) } }
        .ci-btn { transition: transform .15s ease; -webkit-tap-highlight-color: transparent }
        .ci-btn:active:not(:disabled) { transform: scale(.95) }
        @media (prefers-reduced-motion: reduce) { .ci-breathe, .ci-owl { animation: none !important } }
      `}</style>

      {/* ลายนกฮูกจางๆ เป็นลายน้ำมุมล่าง — ตกแต่งเฉยๆ ไม่รับการกด */}
      <img src="/checkin/owl-ghost.webp" alt="" aria-hidden="true" draggable={false}
        style={{ position: 'absolute', right: -70, bottom: 70, width: '82%', opacity: 0.5, pointerEvents: 'none', userSelect: 'none', zIndex: 0 }} />

      <div style={{ position: 'relative', zIndex: 1, padding: '26px 22px 120px' }}>

        {/* ทักทาย + นกฮูกชะโงกเหนือการ์ด */}
        <div style={{ position: 'relative', zIndex: 3, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', minHeight: 170 }}>
          <div style={{ paddingBottom: 34, minWidth: 0 }}>
            <div style={{ fontSize: '1.05rem', color: '#1D4ED8', fontWeight: 500, marginBottom: 2 }}>YooNai HR</div>
            <div style={{ fontWeight: 800, fontSize: '1.75rem', color: '#0F2A5C', lineHeight: 1.15, letterSpacing: '-0.3px', whiteSpace: 'nowrap' }}>{th}</div>
            <div style={{ fontSize: '1.15rem', color: '#4B5563', marginTop: 2 }}>{en}</div>
          </div>
          <img src="/checkin/owl.webp" alt="" aria-hidden="true" draggable={false} className="ci-owl"
            style={{ width: 176, height: 176, flexShrink: 0, marginRight: -2, marginBottom: -34, objectFit: 'contain', pointerEvents: 'none', userSelect: 'none' }} />
        </div>

        {/* การ์ดพนักงาน */}
        <div style={{ position: 'relative', zIndex: 2, display: 'flex', alignItems: 'center', gap: 12, padding: '18px 20px', marginBottom: 22,
          background: '#fff', borderRadius: 24, boxShadow: '0 8px 28px rgba(36,75,131,0.12)' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: '1.2rem', color: '#111827', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{employee.first_name} {employee.last_name}</div>
            <div style={{ fontSize: '0.95rem', color: '#1D4ED8', marginTop: 3, fontWeight: 600 }}>{employee.employee_code} · {employee.branch.name}</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.95rem', fontWeight: 800, flexShrink: 0,
            color: allCheckedOut ? '#6b7280' : hasOpenRecord ? '#1d4ed8' : '#16A34A',
            background: allCheckedOut ? '#f3f4f6' : hasOpenRecord ? '#DBEAFE' : '#DCFCE7',
            padding: '10px 18px', borderRadius: 99 }}>
            {allCheckedOut
              ? <><CheckCircle2 size={18} /> เสร็จแล้ว</>
              : hasOpenRecord
                ? <><Clock size={18} /> กำลังทำงาน</>
                : <><CheckCircle2 size={18} /> พร้อม</>}
          </div>
        </div>

        <AnniversaryBanner />

        {/* วันหยุด/ทำงานนอกสถานที่อัตโนมัติตามสถานะพนักงาน — informational เท่านั้น
            ไม่บล็อคการเช็คอิน (เช็คอินยังทำได้ปกติ แค่แจ้งให้รู้ล่วงหน้า) */}
        {(() => {
          const st = employee.employee_status_type
          if (!st) return null
          const dow = new Date().getDay()
          const rule = poolApproved && (dow === 6 || dow === 0) ? 'WORK' : dow === 6 ? st.saturday_rule : dow === 0 ? st.sunday_rule : undefined
          if (rule === 'OFF') {
            return (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', borderRadius: 14, background: '#F0F9FF', border: '1px solid #BAE6FD', marginBottom: 20 }}>
                <Sparkles size={18} color="#0284C7" style={{ flexShrink: 0 }} />
                <div style={{ fontSize: '0.8rem', color: '#0369A1', fontWeight: 600, lineHeight: 1.5 }}>
                  วันนี้เป็นวันหยุดของคุณ — ถ้ามาทำงานยังเช็คอินได้ แต่ถ้าเกินเวลาเริ่มกะจะนับสาย/ขาดตามปกติ
                </div>
              </div>
            )
          }
          if (rule === 'OFFSITE') {
            return (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', borderRadius: 14, background: '#FAF5FF', border: '1px solid #E9D5FF', marginBottom: 20 }}>
                <MapPin size={18} color="#9333EA" style={{ flexShrink: 0 }} />
                <div style={{ fontSize: '0.8rem', color: '#7E22CE', fontWeight: 600, lineHeight: 1.5 }}>
                  วันนี้กำหนดให้ทำงานนอกสถานที่ — เช็คอินนอกสถานที่ด้านล่างได้เลย
                </div>
              </div>
            )
          }
          return null
        })()}

        {/* Clock */}
        <LiveClock />

        {/* Error */}
        {error && (
          <div style={{ margin: '20px 0 0', padding: '12px 16px', borderRadius: 16, background: COLOR.errorBg, border: `1px solid ${COLOR.errorBorder}`, fontSize: '0.85rem', color: COLOR.error, fontWeight: 600, textAlign: 'center', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
            <AlertTriangle size={15} /> {error}
          </div>
        )}

        {/* ปุ่มหลักปุ่มเดียว — เปลี่ยนตามสถานะ (เช็คอิน / เช็คเอาต์ / เสร็จแล้ว)
            เดิมมี 2 วงกลมโชว์พร้อมกันโดยอันที่ใช้ไม่ได้จะจาง ทำให้ต้องคิดทุกครั้งว่ากดอันไหน */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, margin: '10px 0 4px' }}>
          {(() => {
            const mode: 'checkin' | 'checkout' | 'done' = allCheckedOut ? 'done' : hasOpenRecord ? 'checkout' : 'checkin'
            const disabled = busy || mode === 'done'
            if (mode === 'checkin') {
              return (
                <button type="button" className="ci-btn" onClick={() => openScanner('checkin')} disabled={disabled} aria-label="เช็คอิน — สแกน QR"
                  style={{ border: 'none', background: 'none', padding: 0, cursor: disabled ? 'not-allowed' : 'pointer', opacity: busy ? 0.6 : 1, borderRadius: '50%' }}>
                  <img src="/checkin/btn.webp" alt="" draggable={false} className="ci-breathe"
                    style={{ display: 'block', width: 270, height: 270, animation: 'ci-breathe 3s ease-in-out infinite', userSelect: 'none' }} />
                </button>
              )
            }
            const cfg = mode === 'checkout'
              ? { bg: 'linear-gradient(180deg, #38A0FF, #0B63F6)', Icon: Flag, label: 'เช็คเอาต์', glow: '0 0 0 10px rgba(56,160,255,0.22), 0 0 0 22px rgba(56,160,255,0.12), 0 14px 34px rgba(11,99,246,0.35)' }
              : { bg: 'linear-gradient(180deg, #E5E7EB, #CBD5E1)', Icon: CheckCircle2, label: 'เสร็จแล้ว', glow: '0 0 0 10px rgba(148,163,184,0.18)' }
            return (
              <button type="button" className="ci-btn" onClick={() => openScanner('checkout')} disabled={disabled}
                aria-label={mode === 'done' ? 'เสร็จงานวันนี้แล้ว' : 'เช็คเอาต์ — สแกน QR'}
                style={{ width: 196, height: 196, margin: 37, borderRadius: '50%', border: '4px solid #fff', cursor: disabled ? 'not-allowed' : 'pointer', background: cfg.bg, boxShadow: cfg.glow,
                  display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, opacity: busy ? 0.6 : 1 }}>
                <cfg.Icon size={52} strokeWidth={1.8} color={mode === 'done' ? '#64748B' : '#fff'} />
                <span style={{ fontSize: '1.3rem', fontWeight: 800, color: mode === 'done' ? '#64748B' : '#fff' }}>{cfg.label}</span>
              </button>
            )
          })()}

          {employee.gps_checkin_enabled && !allCheckedOut && (
            <button type="button" onClick={() => handleGps(hasOpenRecord ? 'checkout' : 'checkin')} disabled={busy}
              style={{ marginTop: 4, padding: '10px 18px', borderRadius: 14, border: '1.5px solid #86efac', background: '#F0FDF4', color: '#15803d', fontWeight: 700, fontSize: '0.88rem', fontFamily: 'inherit', cursor: busy ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: 7, opacity: busy ? 0.6 : 1 }}>
              {gpsBusy ? <Loader2 size={16} className="animate-spin" /> : <MapPin size={16} />}
              {gpsBusy ? 'กำลังหาตำแหน่ง…' : `สแกนไม่ได้? ${hasOpenRecord ? 'เช็คเอาต์' : 'เช็คอิน'}ด้วยพิกัด`}
            </button>
          )}

          {!error && (
            <div style={{ fontSize: '1rem', color: '#374151', textAlign: 'center', lineHeight: 1.65, whiteSpace: 'pre-line', fontWeight: 500 }}>
              {hasOpenRecord
                ? 'สแกน QR Code เดิมที่หน้าสาขา เพื่อเช็คเอาต์'
                : allCheckedOut
                  ? 'เสร็จงานวันนี้แล้ว!'
                  : 'สแกน QR Code ที่ติดไว้หน้าสาขา\nระบบตรวจจับกะจากเวลาที่สแกนอัตโนมัติ'}
            </div>
          )}
        </div>

        {/* Today status strip */}
        {todayRecords.length > 0 && (
          <div style={{ margin: '20px 0 0', boxShadow: '0 4px 16px rgba(36,75,131,0.08)', padding: '12px 16px', borderRadius: 16, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#94a3b8', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.5px' }}>วันนี้</div>
            {todayRecords.map(r => (
              <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderBottom: '1px solid #E6ECF4', fontSize: '0.82rem' }}>
                <span style={{ color: '#475569', fontWeight: 600 }}>{r.shift.name}</span>
                <span style={{ color: '#64748b' }}>
                  เข้า {fmtHHMM(r.check_in_at)}
                  {r.check_out_at ? ` → ออก ${fmtHHMM(r.check_out_at)}` : <span style={{ color: '#2563eb', fontWeight: 700 }}> (ยังไม่ออก)</span>}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* เช็คอินนอกสถานที่ — ปักหมุด GPS อิสระจากกะปกติ ใช้ได้ทุกเมื่อ แต่ต้องมี
            สิทธิ์รายบุคคลก่อน (feedback 2026-09-15: "ใช้ได้สำหรับคนที่มีสิทธิเท่านั้น")
            default false — แอดมินต้องเปิดให้ทีละคนที่หน้าแก้ไขพนักงาน */}
        {employee.offsite_checkin_enabled && (
        <div style={{
          margin: '24px 0 0', padding: '20px', borderRadius: 20,
          background: activeOffsite ? '#EFF6FF' : '#F0FDF4',
          border: `1.5px solid ${activeOffsite ? '#93c5fd' : '#86efac'}`,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
            <div style={{ width: 40, height: 40, borderRadius: 12, background: activeOffsite ? '#2563EB' : '#16A34A', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <Navigation size={20} color="#fff" strokeWidth={2} />
            </div>
            <div>
              <div style={{ fontWeight: 800, fontSize: '0.95rem', color: activeOffsite ? '#1e3a8a' : '#14532d' }}>เช็คอินนอกสถานที่</div>
              <div style={{ fontSize: '0.72rem', color: activeOffsite ? '#2563eb' : '#16a34a', marginTop: 1 }}>
                {activeOffsite
                  ? `กำลังนอกสถานที่ตั้งแต่ ${fmtHHMM(activeOffsite.check_in_at)} น. · ${formatThaiDate(new Date(activeOffsite.check_in_at))}`
                  : 'สำหรับไปประชุม / งาน Event — ปักหมุดตำแหน่งบนแผนที่ ไม่กระทบเวลาเข้างานปกติ'}
              </div>
            </div>
          </div>

          {activeOffsite?.check_in_address && (
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, background: 'rgba(255,255,255,0.9)', borderRadius: 10, padding: '8px 10px', marginBottom: 12 }}>
              <MapPin size={13} color="#2563eb" style={{ flexShrink: 0, marginTop: 2 }} />
              <span style={{ fontSize: '0.76rem', color: '#1e3a8a', lineHeight: 1.5 }}>{activeOffsite.check_in_address}</span>
            </div>
          )}

          <button
            onClick={openOffsitePicker}
            disabled={offsiteBusy}
            style={{
              width: '100%', padding: '14px', borderRadius: 16, border: 'none',
              cursor: offsiteBusy ? 'not-allowed' : 'pointer',
              background: offsiteBusy ? '#d1d5db' : activeOffsite ? '#2563EB' : '#16A34A',
              color: '#fff', fontWeight: 700, fontSize: '0.95rem', fontFamily: 'inherit',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
            }}>
            <MapPin size={16} />
            {activeOffsite ? 'ปักหมุดเช็คเอาต์นอกสถานที่' : 'ปักหมุดเช็คอินนอกสถานที่'}
          </button>
        </div>
        )}
      </div>

      {/* Overlays */}
      {showScanner && (
        <QrScanSheet
          onScan={raw => { setShowScanner(false); handleQrRaw(raw, scanAction) }}
          onClose={() => setShowScanner(false)}
        />
      )}
      {preview && (
        <ConfirmSheet
          preview={preview}
          shiftWarning={shiftWarning}
          onConfirm={handleConfirm}
          onCancel={() => { setPreview(null); setShiftWarning(null) }}
          loading={confirming}
        />
      )}
      {checkinResult  && <CheckInSheet  result={checkinResult}  onClose={() => { setCheckinResult(null);  setError(null) }} />}
      {checkoutResult && <CheckOutSheet result={checkoutResult} onClose={() => { setCheckoutResult(null); setError(null) }} />}
      {showOffsiteMap && (
        <OffsiteMapPicker
          mode={activeOffsite ? 'checkout' : 'checkin'}
          onConfirm={submitOffsite}
          onCancel={() => setShowOffsiteMap(false)}
          loading={offsiteBusy}
        />
      )}
      {offsiteResult && (
        <OffsiteResultSheet
          record={offsiteResult.record}
          mode={offsiteResult.mode}
          onClose={() => setOffsiteResult(null)}
        />
      )}
    </div>
  )
}
