// สร้างความรู้ของบอท "ถามวิธีใช้" จากคู่มือแอดมิน — รันทุกครั้งที่แก้ admin/src/pages/manual/content.ts
//   node scripts/build-help-knowledge.mjs
// (server build ด้วย context เฉพาะ server/ จึง import จาก admin ตรงๆ ไม่ได้ ต้อง commit ไฟล์ที่สร้าง)
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = readFileSync(join(root, 'admin/src/pages/manual/content.ts'), 'utf8').replace(/\r\n/g, '\n')
const js = transformSync(source, { loader: 'ts', format: 'esm' }).code
const { MANUAL } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))

const topics = []
const parts = []
for (const cat of MANUAL) {
  parts.push(`# หมวด: ${cat.title}`)
  for (const t of cat.topics) {
    topics.push({ id: t.id, title: t.title })
    const lines = [`## [${t.id}] ${t.title}`, t.intro]
    for (const b of t.blocks) {
      if (b.type === 'p') lines.push(b.text)
      else if (b.type === 'steps') lines.push(...b.items.map((s, i) => `${i + 1}. ${s}`))
      else if (b.type === 'note') lines.push(`หมายเหตุ: ${b.text}`)
      else if (b.type === 'image' && b.callouts.length) lines.push(`บนหน้า "${b.alt}": ` + b.callouts.map(c => c.text).join(' · '))
    }
    parts.push(lines.join('\n'))
  }
}

const hash = createHash('sha256').update(source).digest('hex')
writeFileSync(join(root, 'server/src/modules/help-bot/knowledge.generated.ts'), `// ไฟล์นี้สร้างอัตโนมัติจาก admin/src/pages/manual/content.ts — ห้ามแก้มือ (node scripts/build-help-knowledge.mjs)
export const SOURCE_HASH = '${hash}'
export const TOPICS: { id: string; title: string }[] = ${JSON.stringify(topics)}
export const KNOWLEDGE = ${JSON.stringify(parts.join('\n\n'))}
`)
console.log('topics', topics.length, 'chars', parts.join('\n\n').length)
