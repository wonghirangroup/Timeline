// ปุ่มลอย "ถามวิธีใช้" — ถามเป็นภาษาคน ตอบจากคู่มือ (ซ่อนถ้า server ยังไม่ได้ตั้ง API key)
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { MessageCircleQuestion, Send, X, BookOpen } from 'lucide-react'
import { api } from '../../lib/axios'

interface Msg { role: 'user' | 'assistant'; text: string; topics?: { id: string; title: string }[]; error?: boolean }

const NAVY = '#244B83'
const EXAMPLES = ['เพิ่มพนักงานใหม่ต้องทำยังไง', 'อนุมัติใบลาที่ไหน', 'ตั้งวันหยุดบริษัทยังไง']

// **ตัวหนา** แบบง่าย ที่เหลือเป็นข้อความธรรมดา (ไม่ตีความ HTML)
function rich(text: string) {
  return text.split(/\*\*(.+?)\*\*/g).map((s, i) => (i % 2 ? <strong key={i}>{s}</strong> : s))
}

export default function HelpBot() {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const endRef = useRef<HTMLDivElement>(null)

  const { data } = useQuery({
    queryKey: ['admin', 'help-bot', 'status'],
    queryFn: () => api.get('/api/v1/admin/help-bot/status').then(r => r.data.data),
    staleTime: 10 * 60_000,
    retry: false,
  })

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }) }, [msgs, busy, open])

  if (!data?.enabled) return null

  async function ask(question: string) {
    const q = question.trim()
    if (!q || busy) return
    const history = msgs.filter(m => !m.error).map(m => ({ role: m.role, text: m.text }))
    setMsgs(m => [...m, { role: 'user', text: q }])
    setInput(''); setBusy(true)
    try {
      const r = await api.post('/api/v1/admin/help-bot/ask', { question: q, history }, { timeout: 45_000 })
      setMsgs(m => [...m, { role: 'assistant', text: r.data.data.answer, topics: r.data.data.topics }])
    } catch (e: any) {
      // ตอบไม่ได้ → ไม่เก็บคู่คำถามนี้เป็นประวัติ
      setMsgs(m => [...m.map((x, i) => (i === m.length - 1 ? { ...x, error: true } : x)),
        { role: 'assistant', error: true, text: e?.response?.data?.error?.message ?? 'เชื่อมต่อไม่สำเร็จ ลองใหม่อีกครั้ง' }])
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button className="no-print" onClick={() => setOpen(true)} aria-label="ถามวิธีใช้"
        style={{ position: 'fixed', right: 20, bottom: 20, zIndex: 90, display: 'flex', alignItems: 'center', gap: 8, padding: '12px 18px', borderRadius: 999, border: 'none', background: NAVY, color: '#fff', fontWeight: 700, fontSize: '0.88rem', fontFamily: 'inherit', cursor: 'pointer', boxShadow: '0 8px 24px rgba(36,75,131,0.35)' }}>
        <MessageCircleQuestion size={19} /> ถามวิธีใช้
      </button>
    )
  }

  return (
    <div className="no-print" role="dialog" aria-label="ถามวิธีใช้" onKeyDown={e => { if (e.key === 'Escape') setOpen(false) }}
      style={{ position: 'fixed', right: 16, bottom: 16, zIndex: 90, width: 'min(390px, calc(100vw - 32px))', height: 'min(560px, calc(100vh - 100px))', display: 'flex', flexDirection: 'column', background: '#fff', borderRadius: 18, border: '1px solid #E5E7EB', boxShadow: '0 24px 60px rgba(15,23,42,0.25)', overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', background: NAVY, color: '#fff' }}>
        <MessageCircleQuestion size={19} />
        <div style={{ flex: 1, fontWeight: 800, fontSize: '0.95rem' }}>ถามวิธีใช้</div>
        <button onClick={() => setOpen(false)} aria-label="ปิด" style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', display: 'flex' }}><X size={18} /></button>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 10, background: '#F8FAFC' }}>
        {msgs.length === 0 && (
          <div style={{ fontSize: '0.85rem', color: '#475569', lineHeight: 1.6 }}>
            ถามได้ว่าจะทำอะไรต้องไปที่ไหน บอทตอบจากคู่มือการใช้งาน และมองไม่เห็นข้อมูลของบริษัท
            <div style={{ display: 'grid', gap: 6, marginTop: 10 }}>
              {EXAMPLES.map(x => (
                <button key={x} onClick={() => ask(x)} style={{ textAlign: 'left', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#fff', cursor: 'pointer', fontFamily: 'inherit', fontSize: '0.83rem', color: '#1e293b' }}>{x}</button>
              ))}
            </div>
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} style={{ alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: '88%' }}>
            <div style={{ padding: '9px 13px', borderRadius: 14, fontSize: '0.86rem', lineHeight: 1.6, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
              background: m.role === 'user' ? NAVY : m.error ? '#FEF2F2' : '#fff', color: m.role === 'user' ? '#fff' : m.error ? '#B91C1C' : '#1e293b',
              border: m.role === 'user' ? 'none' : `1px solid ${m.error ? '#FECACA' : '#E5E7EB'}` }}>
              {m.role === 'assistant' ? rich(m.text) : m.text}
            </div>
            {!!m.topics?.length && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                {m.topics.map(t => (
                  <button key={t.id} onClick={() => { setOpen(false); navigate(`/manual?topic=${t.id}`) }}
                    style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '5px 10px', borderRadius: 99, border: '1px solid #CBD5E1', background: '#fff', cursor: 'pointer', fontFamily: 'inherit', fontSize: '0.75rem', color: NAVY, fontWeight: 700 }}>
                    <BookOpen size={12} /> {t.title}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
        {busy && <div style={{ fontSize: '0.82rem', color: '#64748B' }}>กำลังค้นคู่มือ…</div>}
        <div ref={endRef} />
      </div>

      <form onSubmit={e => { e.preventDefault(); ask(input) }} style={{ padding: 10, borderTop: '1px solid #E5E7EB' }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <input value={input} onChange={e => setInput(e.target.value)} maxLength={500} autoFocus placeholder="พิมพ์คำถาม…" aria-label="คำถาม"
            style={{ flex: 1, minWidth: 0, padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: '0.88rem', fontFamily: 'inherit' }} />
          <button type="submit" disabled={busy || !input.trim()} aria-label="ส่งคำถาม"
            style={{ width: 42, borderRadius: 10, border: 'none', background: NAVY, color: '#fff', cursor: busy || !input.trim() ? 'default' : 'pointer', opacity: busy || !input.trim() ? 0.5 : 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Send size={16} />
          </button>
        </div>
        <div style={{ fontSize: '0.7rem', color: '#64748B', marginTop: 6 }}>คำถามถูกส่งให้บริการ AI ภายนอกประมวลผล อย่าพิมพ์ชื่อหรือข้อมูลส่วนตัว · คำตอบอาจผิดได้</div>
      </form>
    </div>
  )
}
