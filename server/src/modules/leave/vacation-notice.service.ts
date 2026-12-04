// server/src/modules/leave/vacation-notice.service.ts
// แจ้งพนักงานในแอปครั้งเดียวเมื่อ "แอดมิน" เพิ่มวันพักร้อนให้ หรือเมื่อตั้งพักร้อนปีใหม่ตามอายุงาน — ค้างไว้จนกว่าจะกดรับทราบ
// การให้อัตโนมัติอื่น (cron โบนัส, มาทำงานวันหยุดบริษัท) ไม่สร้างรายการแจ้ง
import { prisma } from '../../common/utils/prisma'
import { bangkokNow } from '../../common/utils/time'

export interface PendingNotice { id: string; days: number }
export interface NoticeChange { create: number; update: PendingNotice[]; remove: string[] }

const round = (n: number) => Math.round(n * 100) / 100

// delta > 0 = เพิ่มรายการใหม่ · delta < 0 = แอดมินลดคืน (เช่นพิมพ์ผิด) ให้หักจากรายการที่ยังไม่ได้รับทราบ
// โดยเริ่มจากรายการใหม่สุด (pendingNewestFirst) ส่วนที่รับทราบไปแล้วไม่แตะ
export function planNoticeChange(pendingNewestFirst: PendingNotice[], delta: number): NoticeChange {
  const plan: NoticeChange = { create: 0, update: [], remove: [] }
  const d = round(delta)
  if (d > 0) { plan.create = d; return plan }
  let left = -d
  for (const n of pendingNewestFirst) {
    if (left <= 0) break
    if (n.days <= left) { plan.remove.push(n.id); left = round(left - n.days) }
    else { plan.update.push({ id: n.id, days: round(n.days - left) }); left = 0 }
  }
  return plan
}

// เรียกหลังบันทึกโควต้าสำเร็จแล้วเท่านั้น — การแจ้งเตือนพังต้องไม่ทำให้การบันทึกโควต้าของแอดมินล้ม
export async function recordVacationChange(
  tenantId: string, employeeId: string, year: number, delta: number, actorUserId?: string,
) {
  try {
    if (!delta || year < new Date().getFullYear()) return // แก้ข้อมูลปีเก่า ไม่ต้องแจ้ง
    const pending = delta < 0
      ? await prisma.vacationNotice.findMany({
          where: { tenant_id: tenantId, employee_id: employeeId, year, seen_at: null, kind: 'ADD' },
          orderBy: { created_at: 'desc' }, select: { id: true, days: true },
        })
      : []
    const plan = planNoticeChange(pending, delta)
    if (plan.create > 0) {
      await prisma.vacationNotice.create({
        data: { tenant_id: tenantId, employee_id: employeeId, year, days: plan.create, created_by: actorUserId },
      })
    }
    for (const u of plan.update) await prisma.vacationNotice.update({ where: { id: u.id }, data: { days: u.days } })
    if (plan.remove.length) await prisma.vacationNotice.deleteMany({ where: { id: { in: plan.remove } } })
  } catch (e) {
    console.error('[vacation-notice] บันทึกรายการแจ้งไม่สำเร็จ', e)
  }
}

// เรียกหลังตั้งพักร้อนปีใหม่สำเร็จ (cron 1 ม.ค. หรือแอดมินกดรันเอง)
export async function recordAnnualVacationNotice(tenantId: string, employeeId: string, year: number, days: number) {
  try {
    if (days <= 0 || year < bangkokNow().getFullYear()) return
    await prisma.vacationNotice.create({ data: { tenant_id: tenantId, employee_id: employeeId, year, days, kind: 'ANNUAL' } })
  } catch (e) {
    console.error('[vacation-notice] บันทึกรายการแจ้งปีใหม่ไม่สำเร็จ', e)
  }
}

export interface NoticeRow { id: string; year: number; days: number; kind: string }
export interface BalanceRow { year: number; total_days: number; used_days: number }

// รวมเป็นรายปี — ปีที่มีรายการตั้งปีใหม่ แสดง "สิทธิ์ทั้งปีตอนนี้" (รวมที่แอดมินเพิ่มระหว่างยังไม่รับทราบแล้ว)
export function summarizeNotices(rows: NoticeRow[], balances: BalanceRow[]) {
  return [...new Set(rows.map(r => r.year))].sort().map(year => {
    const mine = rows.filter(r => r.year === year)
    const b = balances.find(x => x.year === year)
    const annual = mine.some(r => r.kind === 'ANNUAL')
    return {
      year,
      kind: annual ? 'ANNUAL' as const : 'ADD' as const,
      days: round(annual ? (b?.total_days ?? 0) : mine.reduce((s, r) => s + r.days, 0)),
      remaining: round((b?.total_days ?? 0) - (b?.used_days ?? 0)),
    }
  })
}

export async function listUnseenVacationNotices(tenantId: string, employeeId: string) {
  const rows = await prisma.vacationNotice.findMany({
    // ข้ามปีไปแล้ว รายการค้างของปีก่อนไม่ต้องแจ้งอีก
    where: { tenant_id: tenantId, employee_id: employeeId, seen_at: null, year: { gte: bangkokNow().getFullYear() } },
    orderBy: { created_at: 'asc' }, select: { id: true, year: true, days: true, kind: true },
  })
  if (rows.length === 0) return { ids: [] as string[], items: [] }
  const years = [...new Set(rows.map(r => r.year))].sort()
  const balances = await prisma.leaveBalance.findMany({
    where: { tenant_id: tenantId, employee_id: employeeId, leave_type: 'VACATION', year: { in: years } },
    select: { year: true, total_days: true, used_days: true },
  })
  return { ids: rows.map(r => r.id), items: summarizeNotices(rows, balances) }
}

export async function markVacationNoticesSeen(tenantId: string, employeeId: string, ids: string[]) {
  const r = await prisma.vacationNotice.updateMany({
    where: { id: { in: ids }, tenant_id: tenantId, employee_id: employeeId, seen_at: null },
    data: { seen_at: new Date() },
  })
  return { count: r.count }
}
