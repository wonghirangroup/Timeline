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
  await prisma.$disconnect()
}
main().catch(async e => { console.error(e); await prisma.$disconnect(); process.exit(1) })
