// server/src/modules/hr-lifecycle/anniversary.service.ts
// แจ้งเตือน "พนักงานใกล้ครบ 1 ปี" — ใช้ทั้งกระดิ่งแอดมินและแบนเนอร์ในแอปพนักงาน
// ครบ 1 ปี = วันครบรอบตามปฏิทิน (hired_at + 1 ปี) ขึ้นแจ้งล่วงหน้า 10 วัน และค้างต่ออีก 7 วันหลังครบ กันคนพลาด
import { prisma } from '../../common/utils/prisma'
import { bangkokToday } from '../../common/utils/time'

export const ANNIVERSARY_YEARS = 1
export const ANNIVERSARY_NOTICE_DAYS = 10
export const ANNIVERSARY_GRACE_DAYS = 7

const DAY = 86400000
const ymd = (d: Date) => d.toISOString().slice(0, 10)

// วันครบรอบปีที่ N (UTC-midnight) — 29 ก.พ. ที่ปีถัดไปไม่มี ให้ใช้ 1 มี.ค. (พฤติกรรมของ Date.UTC)
export function anniversaryDate(hiredAt: Date, years: number): Date {
  return new Date(Date.UTC(hiredAt.getUTCFullYear() + years, hiredAt.getUTCMonth(), hiredAt.getUTCDate()))
}

export interface AnniversaryInfo {
  years: number
  date: string        // YYYY-MM-DD วันที่ครบ
  days_left: number   // >0 อีกกี่วัน, 0 = วันนี้, <0 = ครบมาแล้วกี่วัน
}

// pure — อยู่ในช่วงแจ้งเตือนหรือไม่ (null = ไม่ต้องแจ้ง)
export function anniversaryNotice(hiredAt: Date | null | undefined, today: Date = bangkokToday()): AnniversaryInfo | null {
  if (!hiredAt) return null
  const date = anniversaryDate(hiredAt, ANNIVERSARY_YEARS)
  const daysLeft = Math.round((date.getTime() - today.getTime()) / DAY)
  if (daysLeft > ANNIVERSARY_NOTICE_DAYS || daysLeft < -ANNIVERSARY_GRACE_DAYS) return null
  return { years: ANNIVERSARY_YEARS, date: ymd(date), days_left: daysLeft }
}

// สำหรับกระดิ่งแอดมิน — คนที่ยังทำงานอยู่และเข้าช่วงแจ้งเตือน (เรียงใกล้ครบสุดก่อน)
export async function listAnniversaryDue(tenantId: string, scoped?: string[]) {
  const today = bangkokToday()
  // กรองคร่าวๆ ที่ DB: hired_at อยู่ในช่วงวันที่ (วันนี้ − 1 ปี − 7 วัน) .. (วันนี้ − 1 ปี + 10 วัน) แล้วค่อยเช็คจริงด้วย anniversaryNotice
  const from = new Date(Date.UTC(today.getUTCFullYear() - ANNIVERSARY_YEARS, today.getUTCMonth(), today.getUTCDate() - ANNIVERSARY_NOTICE_DAYS - 1))
  const to   = new Date(Date.UTC(today.getUTCFullYear() - ANNIVERSARY_YEARS, today.getUTCMonth(), today.getUTCDate() + ANNIVERSARY_GRACE_DAYS + 1))
  const emps = await prisma.employee.findMany({
    where: {
      tenant_id: tenantId, deleted_at: null, status: 'ACTIVE',
      hired_at: { gte: from, lte: to },
      ...(scoped ? { id: { in: scoped } } : {}),
    },
    select: { id: true, first_name: true, last_name: true, nickname: true, employee_code: true, hired_at: true },
    take: 200,
  })
  return emps
    .map(e => ({ ...e, info: anniversaryNotice(e.hired_at, today) }))
    .filter((e): e is typeof e & { info: AnniversaryInfo } => !!e.info)
    .sort((a, b) => a.info.days_left - b.info.days_left)
}

// สำหรับแอปพนักงาน — ของตัวเอง
export async function getOwnAnniversary(tenantId: string, employeeId: string): Promise<AnniversaryInfo | null> {
  const e = await prisma.employee.findFirst({
    where: { id: employeeId, tenant_id: tenantId, deleted_at: null, status: 'ACTIVE' },
    select: { hired_at: true },
  })
  return anniversaryNotice(e?.hired_at)
}
