// server/src/modules/annual-report/annual-report.service.ts
// รายงานประจำปีต่อพนักงาน — เช็คอิน / มาสาย / ขาด / ลาแต่ละประเภท / ค่าปรับ / OT
// ใช้เป็นข้อมูลดิบให้ HR คิด KPI (ระบบไม่คำนวณคะแนนให้)
// รวมที่ DB (groupBy) เพื่อไม่ต้องดึง record ทั้งปีมาประมวลผลฝั่ง client
import { prisma } from '../../common/utils/prisma'

export const LEAVE_BUCKETS = ['SICK', 'PERSONAL', 'VACATION', 'MATERNITY', 'COMPENSATE', 'OTHER'] as const
export type LeaveBucket = typeof LEAVE_BUCKETS[number]
export type LeaveByType = Record<LeaveBucket, number>

export function emptyLeaveByType(): LeaveByType {
  return { SICK: 0, PERSONAL: 0, VACATION: 0, MATERNITY: 0, COMPENSATE: 0, OTHER: 0 }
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

export interface AnnualReportRow {
  employee_id: string
  employee_code: string
  first_name: string
  last_name: string
  nickname: string | null
  branch_name: string
  status: string
  checkin_days: number
  late_count: number
  late_minutes: number
  absent_count: number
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
      ...(opts.branchId ? { branch_id: opts.branchId } : {}),
      ...(opts.scopedEmployeeIds ? { id: { in: opts.scopedEmployeeIds } } : {}),
    },
    select: {
      id: true, employee_code: true, first_name: true, last_name: true, nickname: true, status: true,
      branch: { select: { name: true } },
    },
    orderBy: { employee_code: 'asc' },
  })
  const ids = employees.map(e => e.id)
  if (ids.length === 0) return []

  const range = { gte: start, lte: end }
  const base = { tenant_id: tenantId, employee_id: { in: ids }, date: range }

  const [all, late, absent, leaves, ots] = await Promise.all([
    prisma.attendanceRecord.groupBy({ by: ['employee_id'], where: base, _count: { _all: true }, _sum: { fine: true, carried_fine: true } }),
    prisma.attendanceRecord.groupBy({ by: ['employee_id'], where: { ...base, is_late: true }, _count: { _all: true }, _sum: { late_minutes: true } }),
    prisma.attendanceRecord.groupBy({ by: ['employee_id'], where: { ...base, is_absent: true }, _count: { _all: true } }),
    prisma.leaveRequest.findMany({
      where: { tenant_id: tenantId, employee_id: { in: ids }, status: 'APPROVED', start_date: range },
      select: { employee_id: true, leave_type: true, days: true },
    }),
    prisma.otRequest.groupBy({
      by: ['employee_id'],
      where: { tenant_id: tenantId, employee_id: { in: ids }, status: 'APPROVED', date: range },
      _sum: { hours: true },
    }),
  ])

  const allMap = new Map(all.map(r => [r.employee_id, r]))
  const lateMap = new Map(late.map(r => [r.employee_id, r]))
  const absentMap = new Map(absent.map(r => [r.employee_id, r]))
  const otMap = new Map(ots.map(r => [r.employee_id, Number(r._sum.hours ?? 0)]))
  const leaveMap = new Map<string, { leave_type: string; days: number }[]>()
  for (const l of leaves) {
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
      status: e.status,
      checkin_days: a?._count._all ?? 0,
      late_count: lateMap.get(e.id)?._count._all ?? 0,
      late_minutes: lateMap.get(e.id)?._sum.late_minutes ?? 0,
      absent_count: absentMap.get(e.id)?._count._all ?? 0,
      fine_total: Number(a?._sum.fine ?? 0) + Number(a?._sum.carried_fine ?? 0),
      leave_total: LEAVE_BUCKETS.reduce((s, k) => s + byType[k], 0),
      leave_by_type: byType,
      ot_hours: otMap.get(e.id) ?? 0,
    }
  })
}
