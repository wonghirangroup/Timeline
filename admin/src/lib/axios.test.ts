// ทดสอบ interceptor ต่ออายุล็อกอินอัตโนมัติ (401 → /auth/refresh → ยิงคำขอเดิมซ้ำ)
import { describe, it, expect, beforeEach, vi } from 'vitest'
import axios from 'axios'

function mockStorage() {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => { m.set(k, v) },
    removeItem: (k: string) => { m.delete(k) },
    clear: () => m.clear(),
  }
}

let api: typeof import('./axios').api
let ls: ReturnType<typeof mockStorage>
let loc: { href: string }
let refreshCalls: number
let refreshImpl: () => Promise<any>

beforeEach(async () => {
  vi.resetModules()
  ls = mockStorage(); loc = { href: '/dashboard' }
  vi.stubGlobal('localStorage', ls)
  vi.stubGlobal('window', { location: loc })
  ls.setItem('access_token', 'old'); ls.setItem('refresh_token', 'r1')
  refreshCalls = 0
  refreshImpl = async () => ({ data: { data: { accessToken: 'new', refreshToken: 'r2' } } })
  // /auth/refresh ใช้ axios เปล่า (axios.post) — จำลองตรงนี้
  vi.spyOn(axios, 'post').mockImplementation((async () => { refreshCalls++; return refreshImpl() }) as any)
  api = (await import('./axios')).api
})

// adapter จำลองเซิร์ฟเวอร์: token 'new' เท่านั้นที่ผ่าน
function useServer(ok: (t: string) => boolean = t => t === 'Bearer new') {
  api.defaults.adapter = async (config: any) => {
    const auth = config.headers?.Authorization as string | undefined
    if (ok(auth ?? '')) return { data: { ok: true }, status: 200, statusText: 'OK', headers: {}, config }
    const err: any = new Error('401'); err.config = config; err.isAxiosError = true
    err.response = { status: 401, data: {}, config }
    throw err
  }
}

describe('auto refresh interceptor', () => {
  it('401 → ต่ออายุสำเร็จ → ยิงคำขอเดิมซ้ำสำเร็จ และเก็บ token ใหม่ทั้งคู่', async () => {
    useServer()
    const res = await api.get('/x')
    expect(res.data.ok).toBe(true)
    expect(ls.getItem('access_token')).toBe('new')
    expect(ls.getItem('refresh_token')).toBe('r2')
    expect(loc.href).toBe('/dashboard')
  })

  it('หลายคำขอ 401 พร้อมกัน → ยิง /auth/refresh ครั้งเดียว', async () => {
    useServer()
    await Promise.all([api.get('/a'), api.get('/b'), api.get('/c')])
    expect(refreshCalls).toBe(1)
  })

  it('refresh token ใช้ไม่ได้ (401) → ล้าง session แล้วไปหน้า login', async () => {
    useServer()
    refreshImpl = async () => { const e: any = new Error('x'); e.response = { status: 401 }; throw e }
    await expect(api.get('/x')).rejects.toBeTruthy()
    expect(loc.href).toBe('/login')
    expect(ls.getItem('access_token')).toBeNull()
  })

  it('ไม่มี refresh token → ไปหน้า login เหมือนเดิม (ไม่เรียก refresh)', async () => {
    useServer()
    ls.removeItem('refresh_token')
    await expect(api.get('/x')).rejects.toBeTruthy()
    expect(refreshCalls).toBe(0)
    expect(loc.href).toBe('/login')
  })

  it('เน็ต/เซิร์ฟเวอร์ล่มตอนต่ออายุ → ไม่เตะออกจากระบบ', async () => {
    useServer()
    refreshImpl = async () => { const e: any = new Error('Network Error'); throw e }
    await expect(api.get('/x')).rejects.toBeTruthy()
    expect(loc.href).toBe('/dashboard')
    expect(ls.getItem('access_token')).toBe('old')
    expect(ls.getItem('refresh_token')).toBe('r1')
  })

  it('ต่ออายุแล้วคำขอซ้ำยังโดน 401 → ออกจากระบบ ไม่วนลูป', async () => {
    useServer(() => false)
    await expect(api.get('/x')).rejects.toBeTruthy()
    expect(refreshCalls).toBe(1)
    expect(loc.href).toBe('/login')
  })
})
