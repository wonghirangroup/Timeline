// นำเข้าพื้นที่รับผิดชอบ "คลัง A" ของสาขาวงษ์หิรัญ ตามผังที่ user ส่งมา (2026-12-18)
// เก็บเฉพาะรหัสล็อก + ชื่อ (ไม่ใส่ชื่อพนักงาน — กำหนดผู้ดูแลในหน้า "พื้นที่รับผิดชอบ" ภายหลัง)
// ไม่รวมออฟฟิศ (ห้ามพนักงานเข้า)
// ปลอดภัย: รันซ้ำได้ (ข้ามรหัสที่มีอยู่แล้ว) · ค่าเริ่มต้น = dry-run ไม่เขียนอะไร · เขียนจริงต้องใส่ --apply
// รัน: node dist/scripts/import-work-areas-wonghiran.js [--apply]
import { prisma } from '../common/utils/prisma'

const TENANT_ID = 'tenant-demo-001'
const BRANCH_NAME_LIKE = 'วงษ์หิรัญ'
const ZONE = 'คลัง A'

const AREAS: [string, string][] = [
  // แถวเทา (ด้านบน)
  ['A01', 'ของเล่น'], ['A02', 'ของเล่นจับราคา'], ['A03', 'ถุง กล่องโฟม ออมสิน'], ['A04', 'สแตนเลส'],
  ['A05', 'เครื่องครัวจับราคา'], ['A06', 'ปลั๊กไฟ'], ['A07', 'เครื่องใช้ไฟฟ้า'], ['A08', 'ถุงฟาง/ร่ม'],
  ['A09', 'กล่องจับราคา'], ['A10', 'ชั้นต่อพลาสติก'], ['A10-1', 'ราวตากผ้า แปรงขัด'],
  // แถวส้ม
  ['A10-2', 'ไม้กวาด'], ['A24-1', 'เซรามิก ถุงขยะ'], ['A24-2', 'แก้ว Lucky'], ['A24-3', 'แก้ว ของชำร่วย'],
  ['A24-4', 'เซรามิกลำปาง'], ['A24-5', 'พรม ดอกไม้ปลอม'],
  // แถวเหลือง (แนวนอน)
  ['A11', 'ไอที เครื่องเขียน'], ['A12', 'เครื่องเขียน ร่างกาย'], ['A13', 'เบ็ดเตล็ด กระเป๋า'], ['A14', 'เครื่องมือช่าง ก๊อฟหนีบผ้า'],
  ['A15', 'เครื่องมือช่าง ผ้า'], ['A16', 'เครื่องครัว ของใช้สัตว์เลี้ยง'], ['A17', 'ฟองน้ำล้างจาน ถุงมือ ขวดซอส'], ['A18', 'ถาดสแตนเลส จานชามเมลามีน'],
  ['A19', 'พลาสติก 20 แก้ว ขวดน้ำ'], ['A20', 'พลาสติก 20 กล่องเวฟ'], ['A21', 'พลาสติก 20'], ['A22', 'พลาสติก 20'],
  ['A22-1', 'พลาสติก 20'], ['A22-2', 'พลาสติก 20'],
  // คอลัมน์ขวา
  ['A01-1', 'ของเล่น'], ['A23-1', 'ไม้แขวนเสื้อ โกยผง'], ['A23-2', 'เชือก'], ['A23-3', 'ถุงเท้า'], ['A23-4', 'ทิชชู่ (ลัง) น้ำยา/เคมีภัณฑ์'],
  // พื้นที่ที่ไม่ใช่ล็อก
  ['DINING', 'โต๊ะกินข้าว'], ['TIKTOK', 'TikTok'], ['CASHIER-1', 'แคชเชียร์ 1'], ['CASHIER-2', 'แคชเชียร์ 2'], ['EVENT', 'ลานกิจกรรม'],
]

// ตำแหน่งบนผังภาพ [x, y, กว้าง, สูง] หน่วยเซลล์ (ผังกว้าง 120 × สูง 160) — ประมาณจากรูปผังที่ user ส่งมา แก้ได้ในหน้า "พื้นที่รับผิดชอบ" (โหมดแก้ไขผัง)
export const LAYOUT: Record<string, [number, number, number, number]> = {
  DINING: [10, 9, 6, 9], TIKTOK: [16, 10, 28, 9], 'CASHIER-1': [49, 11, 5, 8], 'CASHIER-2': [67, 11, 5, 8], EVENT: [9, 21, 72, 4],
  'A10-1': [8, 26, 8, 30], A10: [20, 26, 6, 28], A09: [26, 26, 5, 28], A08: [35, 26, 5, 28], A07: [40, 26, 5, 28], A06: [49, 26, 5, 28],
  A05: [54, 26, 5, 28], A04: [63, 26, 5, 28], A03: [68, 26, 5, 28], A02: [77, 26, 4, 28], A01: [81, 26, 5, 28],
  'A10-2': [6, 57, 7, 24], 'A24-1': [20, 57, 9, 24], 'A24-2': [34, 57, 10, 24], 'A24-3': [49, 57, 10, 24], 'A24-4': [63, 57, 10, 24], 'A24-5': [78, 57, 10, 24],
  A11: [6, 84, 82, 3], A12: [6, 87, 82, 3], A13: [6, 92, 82, 3], A14: [6, 95, 82, 3], A15: [6, 99, 82, 3], A16: [6, 102, 82, 3],
  A17: [6, 107, 82, 3], A18: [6, 110, 82, 3], A19: [6, 115, 82, 3], A20: [6, 118, 82, 3], A21: [6, 123, 82, 3], A22: [6, 126, 82, 3],
  'A22-1': [6, 131, 80, 3], 'A22-2': [6, 136, 80, 3],
  'A01-1': [99, 25, 11, 29], 'A23-1': [99, 55, 10, 26], 'A23-2': [102, 81, 7, 5], 'A23-3': [93, 83, 6, 8], 'A23-4': [105, 87, 10, 50],
}

// สีกล่องตามผังที่ user วาด: เทา = แถวบน A01–A10(-1) · น้ำตาลอ่อน = A10-2, A24-x, A23-2 · เหลือง = A11–A22-2, A01-1, A23-4 · ฟ้า = A23-1, A23-3, โต๊ะกินข้าว · เขียว = ลานกิจกรรม · ส้ม = แคชเชียร์
export function colorOf(code: string): string {
  if (code === 'DINING' || code === 'A23-1' || code === 'A23-3') return 'blue'
  if (code === 'TIKTOK' || code === 'A10-2' || code === 'A23-2' || /^A24-/.test(code)) return 'tan'
  if (code === 'EVENT') return 'green'
  if (/^CASHIER/.test(code)) return 'orange'
  if (code === 'A01-1' || code === 'A23-4') return 'yellow'
  const m = /^A(\d+)/.exec(code)
  if (m) { const n = Number(m[1]); if (n >= 1 && n <= 10) return 'gray'; if (n >= 11 && n <= 22) return 'yellow' }
  return 'tan'
}

async function main() {
  const apply = process.argv.includes('--apply')
  const branches = await prisma.branch.findMany({
    where: { tenant_id: TENANT_ID, deleted_at: null, name: { contains: BRANCH_NAME_LIKE } },
    select: { id: true, name: true },
  })
  if (branches.length !== 1) {
    console.error(`พบสาขาที่ชื่อมี "${BRANCH_NAME_LIKE}" จำนวน ${branches.length} แห่ง (ต้องเป็น 1) — หยุด`, branches)
    process.exit(1)
  }
  const branch = branches[0]
  const existing = new Set((await prisma.workArea.findMany({
    where: { tenant_id: TENANT_ID, branch_id: branch.id, deleted_at: null }, select: { code: true },
  })).map(a => a.code))
  const todo = AREAS.filter(([code]) => !existing.has(code))
  console.log(`สาขา: ${branch.name} · ในผัง ${AREAS.length} · มีอยู่แล้ว ${AREAS.length - todo.length} · จะเพิ่ม ${todo.length}${apply ? '' : '  (dry-run — ใส่ --apply เพื่อเขียนจริง)'}`)
  if (apply) {
    for (const [code, name] of todo) {
      const i = AREAS.findIndex(a => a[0] === code)
      await prisma.workArea.create({ data: { tenant_id: TENANT_ID, branch_id: branch.id, zone_name: ZONE, code, name, sort_order: i + 1 } })
    }
    console.log(`เพิ่มแล้ว ${todo.length} พื้นที่`)
  }
  // วางตำแหน่งบนผัง — เติมเฉพาะพื้นที่ที่ยังไม่เคยวาง (layout_x เป็น null) ไม่ทับที่แอดมินจัดเองแล้ว
  const unplaced = await prisma.workArea.findMany({
    where: { tenant_id: TENANT_ID, branch_id: branch.id, deleted_at: null, layout_x: null }, select: { id: true, code: true },
  })
  const toPlace = unplaced.filter(a => LAYOUT[a.code])
  console.log(`วางตำแหน่งบนผัง: จะเติม ${toPlace.length} พื้นที่${apply ? '' : '  (dry-run)'}`)
  const uncolored = await prisma.workArea.findMany({
    where: { tenant_id: TENANT_ID, branch_id: branch.id, deleted_at: null, layout_color: null }, select: { id: true, code: true },
  })
  console.log(`ตั้งสีกล่อง: จะเติม ${uncolored.length} พื้นที่${apply ? '' : '  (dry-run)'}`)
  if (apply) {
    for (const a of uncolored) await prisma.workArea.update({ where: { id: a.id }, data: { layout_color: colorOf(a.code) } })
  }
  if (apply) {
    for (const a of toPlace) {
      const [x, y, w, h] = LAYOUT[a.code]
      await prisma.workArea.update({ where: { id: a.id }, data: { layout_x: x, layout_y: y, layout_w: w, layout_h: h } })
    }
  }
  await prisma.$disconnect()
}
main().catch(async e => { console.error(e); await prisma.$disconnect(); process.exit(1) })
