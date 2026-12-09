import { describe, it, expect, vi, afterEach } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { askHelpBot, parseAnswer, trimHistory, createDailyLimiter, providerConfig } from './help-bot.service'
import { SOURCE_HASH, TOPICS } from './knowledge.generated'

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('ความรู้ของบอท', () => {
  it('ตรงกับคู่มือล่าสุด (ถ้าพัง: node scripts/build-help-knowledge.mjs)', () => {
    const manual = resolve(__dirname, '../../../../admin/src/pages/manual/content.ts')
    if (!existsSync(manual)) return
    const hash = createHash('sha256').update(readFileSync(manual, 'utf8').replace(/\r\n/g, '\n')).digest('hex')
    expect(SOURCE_HASH).toBe(hash)
  })
})

describe('parseAnswer', () => {
  const id = TOPICS[0].id
  it('แยกบรรทัด TOPICS และกรองรหัสที่ไม่มีจริง', () => {
    expect(parseAnswer(`กดปุ่มนี้\nTOPICS: ${id}, ไม่มีจริง`)).toEqual({ answer: 'กดปุ่มนี้', topics: [TOPICS[0]] })
  })
  it('รหัสหัวข้อที่หลุดในคำตอบ → แทนด้วยชื่อหัวข้อ ส่วนวงเล็บอื่นคงเดิม', () => {
    expect(parseAnswer(`ดูที่ [${id}] และ [abc-xyz]`).answer).toBe(`ดูที่ ${TOPICS[0].title} และ [abc-xyz]`)
  })
  it('ไม่มีบรรทัด TOPICS → ใช้ข้อความทั้งหมด', () => {
    expect(parseAnswer('ไม่พบในคู่มือ')).toEqual({ answer: 'ไม่พบในคู่มือ', topics: [] })
  })
})

describe('trimHistory / limiter / config', () => {
  it('เก็บ 6 ข้อความล่าสุด และเริ่มด้วย user', () => {
    const h = Array.from({ length: 9 }, (_, i) => ({ role: i % 2 ? 'assistant' as const : 'user' as const, text: String(i) }))
    expect(trimHistory(h).map(x => x.text)).toEqual(['4', '5', '6', '7', '8'])
  })
  it('ครบโควต้าแล้วปฏิเสธ และนับใหม่เมื่อข้ามวัน', () => {
    let day = '2026-12-04'
    const l = createDailyLimiter(2, () => day)
    expect([l.take('a'), l.take('a'), l.take('a'), l.take('b')]).toEqual([true, true, false, true])
    day = '2026-12-05'
    expect(l.take('a')).toBe(true)
  })
  it('ไม่มี key = ปิด · ค่าเริ่มต้นเป็น gemini', () => {
    expect(providerConfig({})).toMatchObject({ provider: 'gemini', enabled: false })
    expect(providerConfig({ HELP_BOT_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'x' })).toMatchObject({ model: 'claude-opus-5-5', enabled: true })
  })
})

describe('askHelpBot (gemini จำลอง)', () => {
  it('ส่ง key ทาง header และแปลงประวัติเป็น role model', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key')
    vi.stubEnv('HELP_BOT_PROVIDER', 'gemini')
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ตอบ\nTOPICS: -' }] } }] }) })
    vi.stubGlobal('fetch', fetchMock)
    const r = await askHelpBot('ถาม', [{ role: 'user', text: 'ก' }, { role: 'assistant', text: 'ข' }])
    expect(r).toEqual({ answer: 'ตอบ', topics: [] })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).not.toContain('test-key')
    expect(init.headers['x-goog-api-key']).toBe('test-key')
    expect(JSON.parse(init.body).contents.map((c: any) => c.role)).toEqual(['user', 'model', 'user'])
  })
  it('สะดุดชั่วคราว (503) → ลองใหม่แล้วได้คำตอบ', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key')
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 503, statusText: 'Busy', json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ได้แล้ว' }] } }] }) })
    vi.stubGlobal('fetch', fetchMock)
    expect((await askHelpBot('ถาม')).answer).toBe('ได้แล้ว')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
  it('key ผิด (400) → ไม่ลองซ้ำ', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key')
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 400, statusText: 'Bad', json: async () => ({}) })
    vi.stubGlobal('fetch', fetchMock)
    await expect(askHelpBot('ถาม')).rejects.toThrow('GEMINI_400')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('ผู้ให้บริการตอบ error → โยน error', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429, statusText: 'Too Many', json: async () => ({}) }))
    await expect(askHelpBot('ถาม')).rejects.toThrow('GEMINI_429')
  })
})
