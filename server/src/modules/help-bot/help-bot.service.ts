// บอท "ถามวิธีใช้" (เว็บแอดมิน) — ตอบจากคู่มือเท่านั้น ไม่อ่านข้อมูลพนักงาน/บริษัทใดๆ และไม่เก็บคำถาม
// เลือกผู้ให้บริการด้วย env: HELP_BOT_PROVIDER=gemini (ค่าเริ่มต้น) | claude · HELP_BOT_MODEL · HELP_BOT_DAILY_LIMIT
import Anthropic from '@anthropic-ai/sdk'
import { KNOWLEDGE, TOPICS } from './knowledge.generated'

export interface ChatTurn { role: 'user' | 'assistant'; text: string }
export interface HelpAnswer { answer: string; topics: { id: string; title: string }[] }

export const MAX_QUESTION_CHARS = 500
const MAX_HISTORY = 6

const SYSTEM_PROMPT = `คุณคือผู้ช่วยตอบวิธีใช้งานเว็บแอดมินของระบบ HR ชื่อ YooNai
กติกา:
- ตอบจาก "คู่มือ" ด้านล่างเท่านั้น ห้ามเดาชื่อเมนู ปุ่ม หรือพฤติกรรมที่คู่มือไม่ได้บอก
- ถ้าคู่มือไม่มีคำตอบ ให้บอกตรงๆ ว่าไม่พบในคู่มือ และแนะนำให้ติดต่อผู้ดูแลระบบ
- ตอบภาษาไทย สั้น ตรงคำถาม ถ้าเป็นขั้นตอนให้เรียงเลขข้อ ชื่อปุ่ม/เมนูให้ครอบด้วย **ตัวหนา**
- คุณมองไม่เห็นข้อมูลจริงของบริษัท ถ้าถูกถามข้อมูลรายคน (เช่น วันลาคงเหลือของใคร) ให้บอกว่าตอบไม่ได้ แล้วบอกว่าดูได้ที่หน้าไหน
- ไม่ตอบเรื่องที่ไม่เกี่ยวกับการใช้ระบบนี้
- ห้ามเขียนรหัสหัวข้อ (ในวงเล็บเหลี่ยม) ในเนื้อคำตอบ และไม่ต้องเติมหมายเหตุเรื่องที่ผู้ใช้ไม่ได้ถาม
- บรรทัดสุดท้ายของคำตอบเขียนว่า TOPICS: ตามด้วยรหัสหัวข้อที่ใช้ตอบ (ในวงเล็บเหลี่ยมของคู่มือ) ไม่เกิน 3 รหัส คั่นด้วยจุลภาค ถ้าไม่มีให้เขียน TOPICS: -

===== คู่มือ =====
${KNOWLEDGE}`

// ── ฟังก์ชันล้วน (ทดสอบได้) ─────────────────────────────────────────────
export function parseAnswer(raw: string): HelpAnswer {
  const m = raw.match(/\n?\s*\**TOPICS\**\s*:\s*([^\n]*)\s*$/i)
  // บางครั้งโมเดลเขียนรหัสหัวข้อ เช่น [ot] ในเนื้อคำตอบ → แทนด้วยชื่อหัวข้อ
  const answer = (m ? raw.slice(0, m.index) : raw)
    .replace(/\[([a-z0-9-]+)\]/g, (all, id) => TOPICS.find(t => t.id === id)?.title ?? all)
    .trim()
  const ids = m ? m[1].split(',').map(s => s.replace(/[[\]\s*]/g, '')) : []
  const topics = [...new Set(ids)].flatMap(id => TOPICS.find(t => t.id === id) ?? []).slice(0, 3)
  return { answer, topics }
}

// ประวัติสั้นๆ ให้ถามต่อได้ — ต้องเริ่มด้วยฝั่ง user และตัดความยาวกันค่าใช้จ่ายบาน
export function trimHistory(history: ChatTurn[]): ChatTurn[] {
  const recent = history.slice(-MAX_HISTORY).map(h => ({ role: h.role, text: h.text.slice(0, 2000) }))
  while (recent.length && recent[0].role !== 'user') recent.shift()
  return recent
}

// โควต้าต่อบริษัทต่อวัน (เก็บในหน่วยความจำ — รีสตาร์ตแล้วนับใหม่)
export function createDailyLimiter(limit: number, today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)) {
  const used = new Map<string, number>()
  let day = today()
  return {
    take(key: string): boolean {
      if (today() !== day) { day = today(); used.clear() }
      const n = used.get(key) ?? 0
      if (n >= limit) return false
      used.set(key, n + 1)
      return true
    },
  }
}

// ── ผู้ให้บริการ ────────────────────────────────────────────────────────
export function providerConfig(env: NodeJS.ProcessEnv = process.env) {
  const provider = env.HELP_BOT_PROVIDER === 'claude' ? 'claude' as const : 'gemini' as const
  const apiKey = (provider === 'claude' ? env.ANTHROPIC_API_KEY : env.GEMINI_API_KEY) || ''
  const model = env.HELP_BOT_MODEL || (provider === 'claude' ? 'claude-opus-5-5' : 'gemini-3.1-flash-lite')
  return { provider, apiKey, model, enabled: !!apiKey }
}

async function askGemini(apiKey: string, model: string, turns: ChatTurn[]): Promise<string> {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: turns.map(t => ({ role: t.role === 'assistant' ? 'model' : 'user', parts: [{ text: t.text }] })),
      generationConfig: { maxOutputTokens: 4096 },
    }),
    signal: AbortSignal.timeout(20_000),
  })
  const body: any = await res.json().catch(() => null)
  if (!res.ok) throw new Error(`GEMINI_${res.status}: ${body?.error?.message ?? res.statusText}`)
  const text = (body?.candidates?.[0]?.content?.parts ?? []).filter((p: any) => !p.thought).map((p: any) => p.text ?? '').join('').trim()
  if (!text) throw new Error(`GEMINI_EMPTY: ${body?.candidates?.[0]?.finishReason ?? body?.promptFeedback?.blockReason ?? 'unknown'}`)
  return text
}

// ผู้ให้บริการสะดุดชั่วคราว (คิวเต็ม/ล่มสั้นๆ/หมดเวลา) → ลองใหม่อีกครั้งเดียว · key ผิดหรือคำขอผิดไม่ลองซ้ำ
export function isTransient(e: any): boolean {
  return /^GEMINI_(429|500|502|503|504)/.test(String(e?.message)) || e?.name === 'TimeoutError' || e?.message === 'fetch failed'
}

async function askGeminiWithRetry(apiKey: string, model: string, turns: ChatTurn[], waitMs = 1500): Promise<string> {
  try {
    return await askGemini(apiKey, model, turns)
  } catch (e: any) {
    if (!isTransient(e)) throw e
    console.warn('[help-bot] ลองใหม่หลังสะดุด:', String(e.message).slice(0, 200))
    await new Promise(r => setTimeout(r, waitMs))
    return askGemini(apiKey, model, turns)
  }
}

async function askClaude(apiKey: string, model: string, turns: ChatTurn[]): Promise<string> {
  const client = new Anthropic({ apiKey, timeout: 30_000, maxRetries: 1 })
  const params = {
    model,
    max_tokens: 4000,
    system: [{ type: 'text' as const, text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' as const } }],
    messages: turns.map(t => ({ role: t.role, content: t.text })),
    output_config: { effort: 'low' as const },
  }
  // รุ่นที่รองรับ server-side fallback: ถ้าถูกปฏิเสธ ให้ API ลองรุ่นสำรองให้เอง
  const res = model === 'claude-opus-5-5'
    ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
    : await client.messages.create(params)
  if (res.stop_reason === 'refusal') throw new Error('CLAUDE_REFUSAL')
  const text = res.content.map(b => (b.type === 'text' ? b.text : '')).join('').trim()
  if (!text) throw new Error(`CLAUDE_EMPTY: ${res.stop_reason}`)
  return text
}

export async function askHelpBot(question: string, history: ChatTurn[] = []): Promise<HelpAnswer> {
  const { provider, apiKey, model, enabled } = providerConfig()
  if (!enabled) throw new Error('NOT_CONFIGURED')
  const turns: ChatTurn[] = [...trimHistory(history), { role: 'user', text: question }]
  const raw = provider === 'claude' ? await askClaude(apiKey, model, turns) : await askGeminiWithRetry(apiKey, model, turns)
  return parseAnswer(raw)
}
