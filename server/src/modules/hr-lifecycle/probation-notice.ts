// server/src/modules/hr-lifecycle/probation-notice.ts
// คำนวณวันครบทดลองงานจาก "นโยบายบริษัท (ผ่านโปรเมื่อครบกี่เดือน)" + ข้อความนับถอยหลังแบบ "X เดือน Y วัน"
// pure ทั้งหมด (ไม่แตะ DB) — เทสต์ใน probation-notice.test.ts

const DAY = 86400000

// บวกเดือนจากวันที่ (UTC-midnight) — ถ้าวันที่ไม่มีในเดือนปลายทาง ใช้วันสุดท้ายของเดือน (31 ม.ค. + 1 เดือน = 28/29 ก.พ.)
export function addMonthsUTC(d: Date, months: number): Date {
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + months, day = d.getUTCDate()
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
  return new Date(Date.UTC(y, m, Math.min(day, lastDay)))
}

// วันครบทดลองงานตามนโยบาย = วันเริ่มงาน + N เดือน
export function policyProbationEnd(hiredAt: Date, months: number): Date {
  return addMonthsUTC(hiredAt, months)
}

export function daysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / DAY)
}

// ข้อความนับถอยหลังจาก today ถึง end — "1 เดือน 5 วัน" / "9 วัน" / "วันนี้" / "เกินกำหนด 3 วัน"
export function probationRemainingText(today: Date, end: Date): string {
  const total = daysBetween(today, end)
  if (total === 0) return 'วันนี้'
  if (total < 0) return `เกินกำหนด ${-total} วัน`
  let months = 0
  while (addMonthsUTC(today, months + 1).getTime() <= end.getTime()) months++
  const days = daysBetween(addMonthsUTC(today, months), end)
  if (months === 0) return `${days} วัน`
  return days > 0 ? `${months} เดือน ${days} วัน` : `${months} เดือน`
}
