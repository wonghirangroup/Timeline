// employee/src/lib/axios.ts
import axios, { type AxiosError, type InternalAxiosRequestConfig } from 'axios'

const BASE = import.meta.env.VITE_API_URL as string

export const api = axios.create({
  baseURL: BASE,
  timeout: 15000,
  headers: { 'ngrok-skip-browser-warning': 'true' },
})

// JWT เก็บใน memory (ไม่ใส่ localStorage เพราะ LIFF มีอายุสั้น)
let _jwt: string | null = null

export function setJwt(token: string) { _jwt = token || null }
export function getJwt() { return _jwt }

// Attach JWT ทุก request
api.interceptors.request.use(config => {
  if (_jwt) config.headers.set('Authorization', `Bearer ${_jwt}`)
  return config
})

// ── JWT หมดอายุ (12 ชม.) ระหว่างเปิดแอปค้างไว้ → 401 ──────────────────────────────
// ตัวตนพนักงานมาจาก LINE (ไม่มีรหัสผ่านให้จำ) จึง "ต่ออายุ" = แลก LIFF ID token ที่สดกว่าเป็น JWT ใหม่เงียบๆ
// แล้วยิงคำขอเดิมซ้ำ · ถ้าแลกไม่ได้ (ID token ของ LINE หมดอายุ) → โหลดหน้าใหม่ให้บูตตามปกติ
// (App.tsx จะจัดการ INVALID_TOKEN/forceRelogin เอง) · กันวนลูปด้วยเวลาโหลดซ้ำล่าสุดใน sessionStorage
const RELOAD_GUARD_KEY = 'tl_jwt_reload_at'
const RELOAD_GUARD_MS = 2 * 60 * 1000

let renewing: Promise<boolean> | null = null
function renewJwt(): Promise<boolean> {
  if (renewing) return renewing
  renewing = (async () => {
    const { getLiffProfile, getChannelId } = await import('./liff')
    const { lineUserId, idToken } = await getLiffProfile()
    await liffLogin({ liff_token: idToken, line_user_id: lineUserId, line_channel_id: getChannelId() })
    return true
  })()
    .catch(() => false)
    .finally(() => { renewing = null })
  return renewing
}

function reloadOnce(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) ?? 0)
    if (Date.now() - last < RELOAD_GUARD_MS) return false
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()))
  } catch { /* storage ถูกปิด — ไม่โหลดซ้ำ กันวนลูป */ return false }
  window.location.reload()
  return true
}

type RetriableConfig = InternalAxiosRequestConfig & { _retried?: boolean }

api.interceptors.response.use(
  res => res,
  async (err: AxiosError) => {
    const original = err.config as RetriableConfig | undefined
    // DEV ใช้ admin JWT ตรงๆ ไม่มี LIFF ให้ต่ออายุ
    if (import.meta.env.DEV || err.response?.status !== 401 || !original || original._retried || !_jwt) return Promise.reject(err)
    original._retried = true
    if (await renewJwt()) {
      original.headers.set('Authorization', `Bearer ${_jwt}`)
      return api(original)
    }
    reloadOnce()
    return Promise.reject(err)
  },
)

// Exchange LIFF idToken → JWT (ใช้ใน production LIFF)
export async function liffLogin(params: {
  liff_token: string
  line_user_id: string
  line_channel_id: string
}): Promise<{ token: string; employee: { id: string; first_name: string; last_name: string; employee_code: string; branch: { id: string; name: string }; weekly_off_mode?: 'WEEKLY' | 'MONTHLY_BATCH' } }> {
  const res = await axios.post(
    `${BASE}/employee/auth/liff`,
    params,
    { headers: { 'ngrok-skip-browser-warning': 'true' } },
  )
  const { token, employee } = res.data.data
  setJwt(token)
  return { token, employee }
}

// แจ้งปัญหาการใช้งานแอปให้แอดมินทาง LINE — ตั้งใจไม่ผ่าน `api` instance (ไม่ใส่
// JWT เลย เพราะ endpoint ฝั่งเซิร์ฟเวอร์ไม่ต้อง auth) ใช้ได้แม้ boot() ทั้งหมด
// ล้มเหลว (เช่น "Failed to Fetch" วนลูป) — ดู App.tsx ErrorScreen
export async function reportIssue(params: {
  line_channel_id: string
  line_user_id?:   string
  display_name?:   string
  message:         string
  context?:        string
}): Promise<void> {
  await axios.post(`${BASE}/employee/report-issue`, params, {
    headers: { 'ngrok-skip-browser-warning': 'true' },
    timeout: 10000,
  })
}

// ส่ง diagnostic ตอน boot ล้มเหลวแบบเงียบๆ (ไม่รอผู้ใช้กดปุ่ม) — เก็บใน log ของเซิร์ฟเวอร์อย่างเดียว
export function sendBootDiag(params: { line_channel_id?: string; stage: string; detail?: string; context?: string }): void {
  axios.post(`${BASE}/employee/client-diag`, params, { headers: { 'ngrok-skip-browser-warning': 'true' }, timeout: 8000 }).catch(() => {})
}

// Dev mode: ใช้ Admin JWT เพื่อเรียก employee endpoints (tenant_id ตรงกัน)
export async function devLogin(): Promise<{ token: string; tenant_id: string }> {
  const username = import.meta.env.VITE_DEV_EMAIL    ?? 'wonghi_admin'
  const password = import.meta.env.VITE_DEV_PASSWORD ?? 'Password123!'
  const res = await axios.post(
    `${BASE}/auth/login`,
    { username, password },
    { headers: { 'ngrok-skip-browser-warning': 'true' } },
  )
  const { accessToken, user } = res.data.data
  setJwt(accessToken)
  return { token: accessToken, tenant_id: user.tenant_id }
}
