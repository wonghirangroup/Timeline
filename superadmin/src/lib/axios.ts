// superadmin/src/lib/axios.ts
// ถ้า VITE_API_URL ว่าง → ใช้ '' (relative path) → Vite proxy forward ไป backend
import axios, { type AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { useAuthStore } from '../stores/authStore'

const BASE_URL = import.meta.env.VITE_API_URL || ''

export const api = axios.create({
  baseURL: BASE_URL,
  timeout: 10000,
})

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('access_token')
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

function forceLogout() {
  localStorage.clear()
  window.location.href = '/login'
}

// ต่ออายุ access token ด้วย refresh token — ใช้ axios เปล่า (ไม่ผ่าน interceptor นี้) กันวนลูป
// หลายคำขอที่ 401 พร้อมกันใช้ promise เดียวกัน ไม่ยิง /auth/refresh ซ้ำ
// คืน token ใหม่ | null = refresh token ใช้ไม่ได้แล้ว (ต้องล็อกอินใหม่) | throw = เน็ต/เซิร์ฟเวอร์มีปัญหา (ยังไม่ต้องเตะออก)
let refreshing: Promise<string | null> | null = null
function refreshAccessToken(): Promise<string | null> {
  if (refreshing) return refreshing
  const refreshToken = localStorage.getItem('refresh_token')
  if (!refreshToken) return Promise.resolve(null)
  refreshing = axios
    .post(`${BASE_URL}/api/v1/auth/refresh`, { refreshToken }, { timeout: 10000 })
    .then((res) => {
      const { accessToken, refreshToken: nextRefresh } = res.data.data
      localStorage.setItem('access_token', accessToken)
      // server ออก refresh token ใหม่ให้ทุกครั้ง (อายุนับใหม่) — ใช้งานอยู่เรื่อยๆ จึงไม่หลุด
      if (nextRefresh) localStorage.setItem('refresh_token', nextRefresh)
      useAuthStore.setState({ token: accessToken })
      return accessToken as string
    })
    .catch((err: AxiosError) => {
      const s = err.response?.status
      if (s === 400 || s === 401 || s === 403) return null
      throw err
    })
    .finally(() => { refreshing = null })
  return refreshing
}

type RetriableConfig = InternalAxiosRequestConfig & { _retried?: boolean }

api.interceptors.response.use(
  (res) => res,
  async (err: AxiosError) => {
    const original = err.config as RetriableConfig | undefined
    if (err.response?.status !== 401 || !original) return Promise.reject(err)

    // ลองต่ออายุครั้งเดียวต่อคำขอ
    if (!original._retried && localStorage.getItem('refresh_token')) {
      original._retried = true
      try {
        const token = await refreshAccessToken()
        if (token) {
          original.headers.Authorization = `Bearer ${token}`
          return api(original)
        }
      } catch {
        // ต่ออายุไม่ได้เพราะเน็ต/เซิร์ฟเวอร์ — ไม่เตะออกจากระบบ ปล่อยให้คำขอนี้ error ไป ลองใหม่เองได้
        return Promise.reject(err)
      }
    }

    forceLogout()
    return Promise.reject(err)
  }
)
