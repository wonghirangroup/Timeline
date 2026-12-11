// server/src/modules/annual-report/annual-report.service.ts
// รายงานประจำปีต่อพนักงาน — เช็คอิน / มาสาย / ขาด / ลาแต่ละประเภท / ค่าปรับ / OT
// ใช้เป็นข้อมูลดิบให้ HR คิด KPI (ระบบไม่คำนวณคะแนนให้)
// รวมที่ DB (groupBy) เพื่อไม่ต้องดึง record ทั้งปีมาประมวลผลฝั่ง client
import { prisma } from '../../common/utils/prisma'
import { holidayAppliesTo } from '../tenant/holiday.service'

export const LEAVE_BUCKETS = ['SICK', 'PERSONAL', 'VACATION', 'MATERNITY', 'COMPENSATE', 'OTHER'] as const
export type LeaveBucket = typeof LEAVE_BUCKETS[number]
export type LeaveByType = Record<LeaveBucket, number>

export function emptyLeaveByType(): LeaveByType {
  return { SICK: 0, PERSONAL: 0, VACATION: 0, MATERNITY: 0, COMPENSATE: 0, OTHER: 0 }
}

/**
 * ใบลาที่จริงๆ คือ "วันหยุดประจำสัปดาห์" — ตอนนำเข้าจากระบบเก่า (Firebase) รายการ "หยุด" ถูกบันทึกเป็นลากิจ
 * โดยมีเหตุผลขึ้นต้นด้วย [หยุด] — รายงานนี้แยกออกจากลากิจ ไม่นับเป็นวันลา
 */
export function isWeeklyOffLeave(l: { leave_type: string; reason?: string | null }): boolean {
  return l.leave_type === 'PERSONAL' && (l.reason ?? '').trimStart().startsWith('[หยุด]')
}

/** วันที่ (YYYY-MM-DD) ของวันหยุดประจำสัปดาห์ที่จอง — week_start = วันจันทร์, day_of_week 0=อา..6=ส */
export function weeklyOffDateKey(weekStart: Date, dayOfWeek: number): string {
  const d = new Date(weekStart.getTime() + ((dayOfWeek + 6) % 7) * 86400000)
  return d.toISOString().slice(0, 10)
}

/** รวมวันลาที่อนุมัติแล้วแยกตามประเภท (ประเภทที่ไม่รู้จักนับเป็น OTHER) */
export function sumLeaveByType(leaves: { leave_type: string; days: number }[]): LeaveByType {
  const out = emptyLeaveByType()
  for (const l of leaves) {
    const key = (LEAVE_BUCKETS as readonly string[]).includes(l.leave_type) ? (l.leave_type as LeaveBucket) : 'OTHER'
    out[key] += l.days
  }
  return out
}

/** ขอบเขตวันที่ของปี (UTC midnight ตรงกับคอลัมน์ @db.Date) */
export function yearRange(year: number): { start: Date; end: Date } {
  return { start: new Date(`${year}-01-01T00:00:00.000Z`), end: new Date(`${year}-12-31T00:00:00.000Z`) }
}

/**
 * จำนวนวันหยุดนักขัตฤกษ์ที่พนักงานคนนี้ได้หยุดจริง:
 * วันหยุดบริษัทที่ apply กับเขา (สาขา/แผนก/include/exclude) ในปีนั้น
 * — นับถึงวันนี้เท่านั้น (ยังไม่ถึงวันไม่นับ), ไม่นับก่อนวันเริ่มงาน,
 * และไม่นับวันที่เขามาทำงานทั้งที่ควรหยุด (workedDates)
 */
export function countHolidayDaysOff(
  holidays: { date: Date; target_branches: unknown; target_departments: unknown; employee_includes: unknown; employee_excludes: unknown }[],
  employee: { id: string; branch_id: string; department: string | null; hired_at: Date | null },
  workedDates: Set<string>,
  todayKey: string,
): number {
  const hiredKey = employee.hired_at ? employee.hired_at.toISOString().slice(0, 10) : null
  const seen = new Set<string>()
  for (const h of holidays) {
    const key = h.date.toISOString().slice(0, 10)
    if (key > todayKey || (hiredKey && key < hiredKey) || workedDates.has(key)) continue
    if (holidayAppliesTo(h, employee)) seen.add(key)
  }
  return seen.size
}

const yearKey = (d: Date) => d.toISOString().slice(0, 10)

export interface AnnualReportRow {
  employee_id: string
  employee_code: string
  first_name: string
  last_name: string
  nickname: string | null
  branch_name: string
  checkin_days: number
  late_count: number
  late_minutes: number
  absent_count: number
  holiday_days: number
  weekly_off_days: number
  fine_total: number
  leave_total: number
  leave_by_type: LeaveByType
  ot_hours: number
}

export async function getAnnualReport(tenantId: string, opts: {
  year: number
  branchId?: string
  scopedEmployeeIds?: string[]
}): Promise<AnnualReportRow[]> {
  const { start, end } = yearRange(opts.year)

  const employees = await prisma.employee.findMany({
    where: {
      tenant_id: tenantId,
      deleted_at: null,
      status: 'ACTIVE', // รายงานนี้แสดงเฉพาะพนักงานที่ยังทำงานอยู่ (ไม่รวมลาออก/ไม่ใช้งาน)
      ...(opts.branchId ? { branch_id: opts.branchId } : {}),
      ...(opts.scopedEmployeeIds ? { id: { in: opts.scopedEmployeeIds } } : {}),
    },
    select: {
      id: true, employee_code: true, first_name: true, last_name: true, nickname: true, branch_id: true, department: true, hired_at: true,
      branch: { select: { name: true } },
    },
    orderBy: { employee_code: 'asc' },
  })
  const ids = employees.map(e => e.id)
  if (ids.length === 0) return []

  const range = { gte: start, lte: end }
  const base = { tenant_id: tenantId, employee_id: { in: ids }, date: range }

  const [all, late, absent, leaves, ots, holidays, workedOnHoliday, weeklyOffs] = await Promise.all([
    prisma.attendanceRecord.groupBy({ by: ['employee_id'], where: base, _count: { _all: true }, _sum: { fine: true, carried_fine: true } }),
    prisma.attendanceRecord.groupBy({ by: ['employee_id'], where: { ...base, is_late: true }, _count: { _all: true }, _sum: { late_minutes: true } }),
    prisma.attendanceRecord.groupBy({ by: ['employee_id'], where: { ...base, is_absent: true }, _count: { _all: true } }),
    prisma.leaveRequest.findMany({
      where: { tenant_id: tenantId, employee_id: { in: ids }, status: 'APPROVED', start_date: range },
      select: { employee_id: true, leave_type: true, days: true, reason: true, start_date: true },
    }),
    prisma.otRequest.groupBy({
      by: ['employee_id'],
      where: { tenant_id: tenantId, employee_id: { in: ids }, status: 'APPROVED', date: range },
      _sum: { hours: true },
    }),
    prisma.holiday.findMany({
      where: { tenant_id: tenantId, date: range },
      select: { date: true, target_branches: true, target_departments: true, employee_includes: true, employee_excludes: true },
    }),
    prisma.attendanceRecord.findMany({
      where: { ...base, worked_on_holiday: true },
      select: { employee_id: true, date: true },
    }),
    // วันหยุดประจำสัปดาห์ที่จองในระบบ (อนุมัติแล้ว) — ขยายช่วงเผื่อสัปดาห์คาบเกี่ยวต้น/ปลายปี แล้วกรองตามวันจริงทีหลัง
    prisma.weeklyOffRequest.findMany({
      where: {
        tenant_id: tenantId, employee_id: { in: ids }, status: 'APPROVED',
        week_start: { gte: new Date(start.getTime() - 6 * 86400000), lte: end },
      },
      select: { employee_id: true, week_start: true, day_of_week: true },
    }),
  ])
  const todayKey = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10) // วันนี้ตามเวลาไทย
  const workedMap = new Map<string, Set<string>>()
  for (const w of workedOnHoliday) {
    const set = workedMap.get(w.employee_id) ?? new Set<string>()
    set.add(w.date.toISOString().slice(0, 10))
    workedMap.set(w.employee_id, set)
  }

  const allMap = new Map(all.map(r => [r.employee_id, r]))
  const lateMap = new Map(late.map(r => [r.employee_id, r]))
  const absentMap = new Map(absent.map(r => [r.employee_id, r]))
  const otMap = new Map(ots.map(r => [r.employee_id, Number(r._sum.hours ?? 0)]))
  const leaveMap = new Map<string, { leave_type: string; days: number }[]>()
  // วันหยุดประจำสัปดาห์ = ใบลา [หยุด] ที่นำเข้ามา + การจองในระบบ — รวมเป็นชุดวันที่ต่อคน กันนับซ้ำวันเดียวกัน
  const offDays = new Map<string, Set<string>>()
  const addOff = (empId: string, key: string) => {
    if (key < yearKey(start) || key > yearKey(end)) return
    const set = offDays.get(empId) ?? new Set<string>()
    set.add(key)
    offDays.set(empId, set)
  }
  for (const w of weeklyOffs) addOff(w.employee_id, weeklyOffDateKey(w.week_start, w.day_of_week))
  for (const l of leaves) {
    if (isWeeklyOffLeave(l)) { addOff(l.employee_id, l.start_date.toISOString().slice(0, 10)); continue }
    const arr = leaveMap.get(l.employee_id) ?? []
    arr.push({ leave_type: l.leave_type, days: l.days })
    leaveMap.set(l.employee_id, arr)
  }

  return employees.map(e => {
    const a = allMap.get(e.id)
    const byType = sumLeaveByType(leaveMap.get(e.id) ?? [])
    return {
      employee_id: e.id,
      employee_code: e.employee_code,
      first_name: e.first_name,
      last_name: e.last_name,
      nickname: e.nickname,
      branch_name: e.branch?.name ?? '',
      checkin_days: a?._count._all ?? 0,
      late_count: lateMap.get(e.id)?._count._all ?? 0,
      late_minutes: lateMap.get(e.id)?._sum.late_minutes ?? 0,
      absent_count: absentMap.get(e.id)?._count._all ?? 0,
      weekly_off_days: offDays.get(e.id)?.size ?? 0,
      holiday_days: countHolidayDaysOff(holidays, e, workedMap.get(e.id) ?? new Set(), todayKey),
      fine_total: Number(a?._sum.fine ?? 0) + Number(a?._sum.carried_fine ?? 0),
      leave_total: LEAVE_BUCKETS.reduce((s, k) => s + byType[k], 0),
      leave_by_type: byType,
      ot_hours: otMap.get(e.id) ?? 0,
    }
  })
}
