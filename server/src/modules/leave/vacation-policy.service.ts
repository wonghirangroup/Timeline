// server/src/modules/leave/vacation-policy.service.ts
// นโยบายวันพักร้อนตามอายุงาน — feedback 2026-09-15 (9 ข้อ) — โมดูลนี้คุมข้อ 2, 5, 6, 8
// (ข้อ 1 หัก conflict อยู่ใน weekly-off.service.ts/leave.service.ts, ข้อ 3 อยู่ใน
// holiday.service.ts, ข้อ 4/7/9 ไม่ต้องแก้โค้ด — ดู brain log v145 สำหรับรายละเอียด)
//
// รูปแบบไฟล์: pure resolver (…FromChain, ไม่แตะ DB — unit test ได้ตรงๆ) + loader (ต่อ DB)
// ตามแบบ group.service.ts เดิม
import { recordVacationChange, recordAnnualVacationNotice } from './vacation-notice.service'
import { MonthlyCapError } from './monthly-cap'
import { prisma } from '../../common/utils/prisma'
import { bangkokToday } from '../../common/utils/time'
import { resolveBookingQuota, usesWeekendPool, resolveHolidayPolicy } from '../group/group.service'

// ── Tenure-based vacation entitlement (ข้อ 6) ──────────────────────────────
// สูตร: base + incDays * floor((years - 1) / incYears) เมื่อ years >= 1
// ตัวอย่าง base=11, incDays=1, incYears=2 → ครบ 1-2ปี=11, ครบ 3-4ปี=12, ครบ 5-6ปี=13
export interface VacationEmployeeShape {
  hired_at?: Date | null
  weekly_off_mode?: 'WEEKLY' | 'MONTHLY_BATCH' | null
  status?: string | null
  probation_end_date?: Date | null
  probation_result?: string | null
  position?: {
    vacation_base_days?: number | null
    vacation_increment_days?: number | null
    vacation_increment_years?: number | null
  } | null
}

const VACATION_EMPLOYEE_SELECT = {
  hired_at: true,
  weekly_off_mode: true,
  status: true,
  probation_end_date: true,
  probation_result: true,
  position: { select: { name: true, vacation_base_days: true, vacation_increment_days: true, vacation_increment_years: true } },
} as const

// ผ่านโปรแล้วหรือยัง — ใช้ predicate เดียวกับ runAccrualForMonth (leave-types.service.ts)
// เพื่อให้ 2 ระบบไม่ขัดกัน: ผ่าน = probation_result==='PASS' หรือไม่มี probation_end_date
// หรือ probation_end_date ผ่านมาแล้ว
function isPastProbation(e: VacationEmployeeShape, asOf: Date): boolean {
  if (e.probation_result === 'PASS') return true
  if (!e.probation_end_date) return true
  return e.probation_end_date <= asOf
}

function yearsOfTenure(hiredAt: Date, asOf: Date): number {
  const ms = asOf.getTime() - hiredAt.getTime()
  return Math.floor(ms / (365.25 * 24 * 60 * 60 * 1000))
}

export interface VacationEligibility { eligible: boolean; reason: string; years: number }

// pure — ตัดสินว่าพนักงานคนนี้ "อยู่ในโปรแกรมพักร้อนตามอายุงาน" ไหม (ไม่ใช่แค่คำนวณจำนวนวัน)
// ต้องครบทุกเงื่อนไข: ยังทำงานอยู่ + โหมดรายเดือน (พนักงานประจำ) + ผ่านโปรแล้ว +
// มีวันเริ่มงาน + อายุงาน >= 1 ปี + ตำแหน่งตั้งค่าโปรแกรมพักร้อนไว้ (vacation_base_days != null)
export function isVacationEligible(e: VacationEmployeeShape | null, asOf: Date = bangkokToday()): VacationEligibility {
  if (!e) return { eligible: false, reason: 'NO_EMPLOYEE', years: 0 }
  if (e.status !== 'ACTIVE') return { eligible: false, reason: 'NOT_ACTIVE', years: 0 }
  if (e.weekly_off_mode !== 'MONTHLY_BATCH') return { eligible: false, reason: 'NOT_MONTHLY_BATCH', years: 0 }
  if (!isPastProbation(e, asOf)) return { eligible: false, reason: 'IN_PROBATION', years: 0 }
  if (!e.hired_at) return { eligible: false, reason: 'NO_HIRED_AT', years: 0 }
  const years = yearsOfTenure(e.hired_at, asOf)
  if (years < 1) return { eligible: false, reason: 'UNDER_1_YEAR', years }
  if (e.position?.vacation_base_days == null) return { eligible: false, reason: 'POSITION_NOT_CONFIGURED', years }
  return { eligible: true, reason: 'OK', years }
}

// pure — คำนวณจำนวนวันพักร้อนที่ควรได้ ณ วันที่ asOf (0 ถ้าไม่มีสิทธิ์)
export function resolveVacationEntitlementFromChain(e: VacationEmployeeShape | null, asOf: Date = bangkokToday()): number {
  const elig = isVacationEligible(e, asOf)
  if (!elig.eligible) return 0
  const pos = e!.position!
  const base = pos.vacation_base_days!
  const incDays  = pos.vacation_increment_days ?? 1
  const incYears = pos.vacation_increment_years && pos.vacation_increment_years > 0 ? pos.vacation_increment_years : 0
  const steps = incYears > 0 ? Math.floor((elig.years - 1) / incYears) : 0
  return base + incDays * steps
}

function loadVacationEmployee(tenantId: string, employeeId: string) {
  return prisma.employee.findFirst({ where: { id: employeeId, tenant_id: tenantId }, select: VACATION_EMPLOYEE_SELECT })
}

export async function resolveVacationEntitlement(tenantId: string, employeeId: string, asOf: Date = bangkokToday()): Promise<number> {
  return resolveVacationEntitlementFromChain(await loadVacationEmployee(tenantId, employeeId), asOf)
}

export async function previewVacationPolicy(tenantId: string, employeeId: string, asOf: Date = bangkokToday()) {
  const e = await loadVacationEmployee(tenantId, employeeId)
  const elig = isVacationEligible(e, asOf)
  return { ...elig, entitlement: resolveVacationEntitlementFromChain(e, asOf) }
}

// วันแรกที่ "อายุงานครบ N ปี" ตามสูตรเดียวกับ yearsOfTenure (365.25 วัน/ปี) — ปัดขึ้นเป็นวัน
function tenureReachedOn(hiredAt: Date, years: number): Date {
  const ms = hiredAt.getTime() + years * 365.25 * 24 * 60 * 60 * 1000
  const day = 24 * 60 * 60 * 1000
  return new Date(Math.ceil(ms / day) * day)
}
const ymd = (d: Date) => d.toISOString().slice(0, 10)

// ความคืบหน้าสิทธิ์พักร้อนของพนักงานคนนี้ (แสดงในแอปพนักงาน "อีกกี่วันจะได้โควต้า")
// time-based เท่านั้น: eligible_on = วันที่ครบทั้ง "ผ่านโปร" และ "อายุงาน ≥ 1 ปี"
// เหตุผลที่ไม่เกี่ยวกับเวลา (ไม่ใช่รายเดือน/ตำแหน่งไม่ตั้งค่า/ไม่ active) → eligible_on = null ให้ฝั่งแอปซ่อนการ์ด
export async function getVacationProgress(tenantId: string, employeeId: string, asOf: Date = bangkokToday()) {
  const e = await loadVacationEmployee(tenantId, employeeId)
  const elig = isVacationEligible(e, asOf)
  const base = { eligible: elig.eligible, reason: elig.reason, years: elig.years, hired_at: e?.hired_at ? ymd(e.hired_at) : null }
  const timeBased = elig.reason === 'IN_PROBATION' || elig.reason === 'UNDER_1_YEAR'
  if (!e || (!elig.eligible && !timeBased)) return { ...base, entitlement: 0, eligible_on: null, probation_end: null, next_step_on: null, next_entitlement: null }
  const probEnd = e.probation_result !== 'PASS' && e.probation_end_date && e.probation_end_date > asOf ? e.probation_end_date : null
  let eligibleOn: Date | null = null
  if (!elig.eligible && e.hired_at) {
    const t = tenureReachedOn(e.hired_at, 1)
    eligibleOn = probEnd && probEnd > t ? probEnd : t
  }
  let nextStepOn: Date | null = null, nextEnt: number | null = null
  const pos = e.position
  if (elig.eligible && e.hired_at && pos?.vacation_base_days != null && pos.vacation_increment_years && pos.vacation_increment_years > 0) {
    const steps = Math.floor((elig.years - 1) / pos.vacation_increment_years)
    nextStepOn = tenureReachedOn(e.hired_at, 1 + (steps + 1) * pos.vacation_increment_years)
    nextEnt = pos.vacation_base_days + (pos.vacation_increment_days ?? 1) * (steps + 1)
  }
  return {
    ...base,
    entitlement: resolveVacationEntitlementFromChain(e, asOf),
    eligible_on: eligibleOn ? ymd(eligibleOn) : null,
    probation_end: probEnd ? ymd(probEnd) : null,
    next_step_on: nextStepOn ? ymd(nextStepOn) : null,
    next_entitlement: nextEnt,
  }
}

// bulk — ใช้กับ cron/รายงาน กันยิง query ต่อคน (N+1) เมื่อต้อง resolve ทั้ง tenant
export async function resolveVacationEntitlementBulk(
  tenantId: string, asOf: Date = bangkokToday(), employeeIds?: string[],
): Promise<Map<string, { entitlement: number; eligible: boolean; reason: string }>> {
  const employees = await prisma.employee.findMany({
    where: { tenant_id: tenantId, deleted_at: null, ...(employeeIds ? { id: { in: employeeIds } } : {}) },
    select: { id: true, ...VACATION_EMPLOYEE_SELECT },
  })
  const out = new Map<string, { entitlement: number; eligible: boolean; reason: string }>()
  for (const e of employees) {
    const elig = isVacationEligible(e, asOf)
    out.set(e.id, { entitlement: resolveVacationEntitlementFromChain(e, asOf), eligible: elig.eligible, reason: elig.reason })
  }
  return out
}

// ── โควต้ารวม 10 วัน/เดือน (ข้อ 5) ─────────────────────────────────────────
export const MONTHLY_TOTAL_CAP = 10 // ค่าเริ่มต้น — ใช้จริงคือ Tenant.monthly_total_cap (ปรับได้ใน นโยบายการลา)

// เพดานของสาขาพนักงาน (Branch.monthly_total_cap) ชนะค่าของบริษัท — ไม่ระบุสาขา/สาขาไม่ตั้ง = ใช้ค่าบริษัท
export async function getMonthlyTotalCap(tenantId: string, employeeId?: string): Promise<number> {
  if (employeeId) {
    const emp = await prisma.employee.findFirst({ where: { id: employeeId, tenant_id: tenantId }, select: { branch: { select: { monthly_total_cap: true } } } })
    if (emp?.branch?.monthly_total_cap != null) return emp.branch.monthly_total_cap
  }
  const t = await prisma.tenant.findFirst({ where: { id: tenantId }, select: { monthly_total_cap: true } })
  return t?.monthly_total_cap ?? MONTHLY_TOTAL_CAP
}

// นับวันหยุดที่จอง (PENDING+APPROVED) เดือนนั้น — ใช้ query เดียวกับ countMonthOffRequests
// เดิมใน weekly-off.service.ts (export มาจากที่นั่นเพื่อไม่ fork ตรรกะ ±6 วัน)
export async function countMonthlyCommitment(
  tenantId: string, employeeId: string, ym: string,
  opts: { excludeWeeklyOffId?: string; excludeLeaveId?: string } = {},
): Promise<{ dayOff: number; vacation: number; total: number }> {
  const { countMonthOffRequests } = await import('../weekly-off/weekly-off.service')
  const dayOff = await countMonthOffRequests(tenantId, employeeId, ym, opts.excludeWeeklyOffId)

  const [y, m] = ym.split('-').map(Number)
  const rangeStart = new Date(Date.UTC(y, m - 1, 1))
  const rangeEnd   = new Date(Date.UTC(y, m, 0, 23, 59, 59))
  const leaves = await prisma.leaveRequest.findMany({
    where: {
      tenant_id: tenantId, employee_id: employeeId, leave_type: 'VACATION',
      status: { in: ['PENDING', 'APPROVED'] },
      start_date: { gte: rangeStart, lte: rangeEnd },
      ...(opts.excludeLeaveId ? { id: { not: opts.excludeLeaveId } } : {}),
    },
    select: { days: true },
  })
  const vacation = leaves.reduce((sum, l) => sum + l.days, 0)
  return { dayOff, vacation, total: dayOff + vacation }
}

// throw 'MONTHLY_CAP_EXCEEDED' ถ้ารวมเกิน 10 วัน/เดือน — เรียกจากทั้ง weekly-off.service
// และ leave.service (เฉพาะ leave_type=VACATION) ก่อนสร้าง record จริง
export async function assertMonthlyCap(
  tenantId: string, employeeId: string, ym: string, adding: number,
  opts: { excludeWeeklyOffId?: string; excludeLeaveId?: string } = {},
) {
  const [{ dayOff, vacation, total }, cap] = await Promise.all([countMonthlyCommitment(tenantId, employeeId, ym, opts), getMonthlyTotalCap(tenantId, employeeId)])
  if (total + adding > cap) throw new MonthlyCapError({ dayOff, vacation, total, cap, adding })
}

// ── Grant/deduct primitives — เขียน LeaveBalance + log ทุกครั้งในธุรกรรมเดียว ─────
async function writeVacationGrant(
  tenantId: string, employeeId: string, year: number, ym: string,
  source: 'UNDER_QUOTA_BONUS' | 'ANNUAL_RESET' | 'HOLIDAY_WORKED' | 'CONFLICT_DEDUCTION' | 'MANUAL',
  opts: { setTotal?: number; incTotal?: number; incUsed?: number; leaveType?: 'SICK' | 'PERSONAL' | 'VACATION' | 'MATERNITY' | 'COMPENSATE' | 'OTHER'; note?: string; createdBy?: string },
): Promise<boolean> { // false = ให้ไปแล้วรอบนี้ ไม่ได้เขียนอะไรเพิ่ม
  const leaveType = opts.leaveType ?? 'VACATION'
  const days = opts.setTotal != null ? opts.setTotal : (opts.incTotal ?? -(opts.incUsed ?? 0))
  try {
    await prisma.$transaction(async tx => {
      const existing = await tx.leaveBalance.findFirst({ where: { employee_id: employeeId, leave_type: leaveType, custom_type_id: null, year } })
      if (opts.setTotal != null) {
        if (existing) await tx.leaveBalance.update({ where: { id: existing.id }, data: { total_days: opts.setTotal, used_days: 0 } })
        else await tx.leaveBalance.create({ data: { tenant_id: tenantId, employee_id: employeeId, leave_type: leaveType, year, total_days: opts.setTotal, used_days: 0 } })
      } else if (opts.incTotal != null) {
        if (existing) await tx.leaveBalance.update({ where: { id: existing.id }, data: { total_days: { increment: opts.incTotal } } })
        else await tx.leaveBalance.create({ data: { tenant_id: tenantId, employee_id: employeeId, leave_type: leaveType, year, total_days: opts.incTotal } })
      } else if (opts.incUsed != null) {
        // การหัก (ข้อ 1) — จงใจปล่อยให้ used_days > total_days ได้ (แอดมินสั่งหักเป็นบทลงโทษ
        // ไม่ใช่พนักงานขอเอง บล็อกแล้วค้างสถานะอนุมัติไม่ได้)
        if (existing) await tx.leaveBalance.update({ where: { id: existing.id }, data: { used_days: { increment: opts.incUsed } } })
        else await tx.leaveBalance.create({ data: { tenant_id: tenantId, employee_id: employeeId, leave_type: leaveType, year, total_days: 0, used_days: opts.incUsed } })
      }
      await tx.vacationGrantLog.create({
        data: { tenant_id: tenantId, employee_id: employeeId, year, ym, source, days, note: opts.note, created_by: opts.createdBy },
      })
    })
  } catch (e: any) {
    // unique([employee_id, source, year, ym]) ชน = ให้ไปแล้วรอบนี้ (idempotent กัน cron รันซ้ำ)
    if (e.code === 'P2002') return false
    throw e
  }
  return true
}

// ข้อ 1 — แอดมินหักโควต้าตอนอนุมัติคำขอที่ has_conflict=true
export async function applyConflictDeduction(
  tenantId: string, employeeId: string, leaveType: 'SICK' | 'PERSONAL' | 'VACATION' | 'MATERNITY' | 'COMPENSATE' | 'OTHER',
  year: number, actorUserId?: string,
) {
  await writeVacationGrant(tenantId, employeeId, year, `${year}`, 'CONFLICT_DEDUCTION', {
    incUsed: 1, leaveType, note: 'หักจากการชนตำแหน่งเดียวกัน — แอดมินอนุมัติให้หยุดต่อ', createdBy: actorUserId,
  })
}
export async function reverseConflictDeduction(
  tenantId: string, employeeId: string, leaveType: 'SICK' | 'PERSONAL' | 'VACATION' | 'MATERNITY' | 'COMPENSATE' | 'OTHER',
  year: number, actorUserId?: string,
) {
  await prisma.leaveBalance.updateMany({
    where: { employee_id: employeeId, leave_type: leaveType, custom_type_id: null, year },
    data: { used_days: { decrement: 1 } },
  })
  await prisma.vacationGrantLog.create({
    data: { tenant_id: tenantId, employee_id: employeeId, year, ym: `${year}`, source: 'MANUAL', days: 1, note: 'คืนวันจากการยกเลิก/ลบคำขอที่เคยหักไว้', created_by: actorUserId },
  }).catch(() => {}) // ไม่ critical ถ้า log ซ้ำ/พลาด — balance คืนไปแล้วเป็นหลัก
}

// ข้อ 3 — มาทำงานวันหยุดบริษัท (เรียกจาก grantHolidayCompensation ที่ holiday.service.ts
// เมื่อ holiday.compensate_leave_type === 'VACATION')
export async function logHolidayWorkedVacationGrant(tenantId: string, employeeId: string, year: number, days: number) {
  await prisma.vacationGrantLog.create({
    data: { tenant_id: tenantId, employee_id: employeeId, year, ym: `${year}`, source: 'HOLIDAY_WORKED', days },
  }).catch(() => {})
}

// นับ "วันหยุดที่ได้พักจริง" ของเดือนนี้ — ต่างจาก countMonthOffRequests(['APPROVED'])
// ตรงที่ตัดวันที่จองไว้แต่ดันมีเช็คอินจริง (แปลว่าไม่ได้พักจริง) ออก ยกเว้นวันที่ HR
// resolve alert "เช็คอินวันที่จองหยุดเอง" ด้วย "ให้วันชดเชย" ไปแล้ว (ดู
// resolveWorkedOnOwnDayOffAlert ใน weekly-off.service.ts) ถือว่าได้รับการชดเชยแยก
// ต่างหากเป็น COMPENSATE ไปแล้ว ไม่หักซ้ำอีกชั้นตรงนี้ (feedback 2026-10-01: "จองไว้
// 5 วัน มาทำงาน 1 วันก็เก็บเป็นพักร้อน" — ยืนยันแล้วว่าคนละกรณีกับ alert ที่ HR
// resolve เอง ไม่ใช่มาแทนที่กัน แค่ใช้ fact เดียวกัน (เช็คอินจริงไหม) คำนวณแยก)
async function countEffectiveOffDays(tenantId: string, employeeId: string, ym: string): Promise<number> {
  const { resolveActualDateStr } = await import('../weekly-off/weekly-off.service')
  const [y, m] = ym.split('-').map(Number)
  const rangeStart = new Date(Date.UTC(y, m - 1, 1)); rangeStart.setUTCDate(rangeStart.getUTCDate() - 6)
  const rangeEnd   = new Date(Date.UTC(y, m, 0));     rangeEnd.setUTCDate(rangeEnd.getUTCDate() + 6)

  const approvedRows = await prisma.weeklyOffRequest.findMany({
    where: { tenant_id: tenantId, employee_id: employeeId, status: 'APPROVED', week_start: { gte: rangeStart, lte: rangeEnd } },
    select: { week_start: true, day_of_week: true },
  })
  let bookedDates = approvedRows
    .map(r => resolveActualDateStr(r.week_start, r.day_of_week))
    .filter(d => d.slice(0, 7) === ym)
  // สถานะ "โควต้า = เสาร์-อาทิตย์ของเดือน" ที่ไม่ได้จองเลยในเดือนนั้น: วันหยุดคือเสาร์-อาทิตย์ทุกวันของเดือน (ค่าเริ่มต้น) —
  // มาทำงานในวันเหล่านั้นก็นับเป็น "หยุดไม่ครบ" ได้โบนัสตามจำนวนวันที่มาทำงานเหมือนวันหยุดที่จอง
  if (bookedDates.length === 0 && await usesWeekendPool(tenantId, employeeId)) {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
    bookedDates = []
    for (let d = 1; d <= last; d++) {
      const dt = new Date(Date.UTC(y, m - 1, d))
      if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) bookedDates.push(dt.toISOString().slice(0, 10))
    }
  }
  if (bookedDates.length === 0) return 0

  const worked = await prisma.attendanceRecord.findMany({
    where: {
      tenant_id: tenantId, employee_id: employeeId,
      date: { in: bookedDates.map(d => new Date(d + 'T00:00:00Z')) },
      check_in_at: { not: null },
    },
    select: { date: true, weekly_off_resolved: true, weekly_off_resolution: true },
  })
  const notReallyOff = new Set(
    worked
      .filter(w => !(w.weekly_off_resolved && (w.weekly_off_resolution === 'COMPENSATE' || w.weekly_off_resolution === 'VACATION')))
      .map(w => w.date.toISOString().slice(0, 10)),
  )
  return bookedDates.length - notReallyOff.size
}

// ข้อ 2 — โบนัสพักร้อนตาม "ส่วนต่างจริง" ถ้า "หยุดได้จริง" ไม่ครบโควต้า/เดือน
// (เรียกจาก cron รายเดือน) — ให้ = quota - effectiveOff พอดี ไม่ใช่ +1 คงที่แบบเดิม
// (feedback 2026-10-01: "มาทำ 3 วัน จาก limit 5 ก็ควรได้ +3 ไม่ใช่ +1 เดียว")
// ครอบคลุมทั้งจองไม่ครบโควต้า และจองครบแต่ดันมาทำงานในวันที่จองไว้ (ดู
// countEffectiveOffDays ด้านบน) — เฉพาะคนที่ "อยู่ในโปรแกรมพักร้อนจริง"
// (isVacationEligible) ไม่ให้คนที่ไม่มีสิทธิ์พักร้อนเลยจู่ๆมี balance โผล่มา
export interface BonusReviewRow {
  employee_id: string; employee_code: string; full_name: string; nickname: string | null; branch_name: string | null
  photo_url: string | null
  quota: number; booked: number; effective_off: number; shortfall: number
  granted_days: number | null   // ถ้าเดือนนี้ให้โบนัสไปแล้ว = จำนวนวันที่ให้ (กดให้ซ้ำไม่ได้)
}

// คำนวณว่าเดือน ym ใครควรได้โบนัสกี่วัน (ยังไม่ให้จริง) — ใช้ทั้งหน้า "ตรวจโบนัสสิ้นเดือน" และตอนให้จริง ให้ตัวเลขตรงกันเสมอ
// onlyIds: จำกัดเฉพาะพนักงานที่ระบุ (ให้เฉพาะคนที่แอดมินติ๊กเลือก)
async function computeUnderQuotaRows(tenantId: string, ym: string, onlyIds?: string[]) {
  const asOf = bangkokToday()
  const { countMonthOffRequests } = await import('../weekly-off/weekly-off.service')
  const tenant = await prisma.tenant.findFirst({ where: { id: tenantId }, select: { vacation_count_worked_off_days: true } })
  const countWorkedDays = tenant?.vacation_count_worked_off_days ?? true
  const employees = await prisma.employee.findMany({
    where: { tenant_id: tenantId, deleted_at: null, status: 'ACTIVE', ...(onlyIds ? { id: { in: onlyIds } } : {}) },
    select: { id: true, employee_code: true, first_name: true, last_name: true, nickname: true, photo_url: true, branch: { select: { name: true } }, ...VACATION_EMPLOYEE_SELECT },
    orderBy: { employee_code: 'asc' },
  })
  const rows: Omit<BonusReviewRow, 'granted_days'>[] = []
  let skipped = 0
  // ไม่เช็คเงื่อนไขโปรแกรมพักร้อน (อายุงาน ≥ 1 ปี / ตำแหน่งตั้งค่าไว้ / โหมดจอง) — ใครจองไม่ครบโควต้าหรือมาทำงานในวันหยุดที่จอง ได้คืนเป็นพักร้อนหมด (feedback 2026-10-26)
  for (const e of employees) {
    // คนที่ไม่ได้รับสิทธิ์จองวันหยุด (ปิดสิทธิ์ตามกลุ่ม/สาขา/แผนก/ตำแหน่ง/รายบุคคล) ไม่ต้องแสดง — feedback 2026-10-26
    if (!(await resolveHolidayPolicy(tenantId, e.id)).booking_enabled) continue
    const quota = await resolveBookingQuota(tenantId, e.id, ym)
    const pool = await usesWeekendPool(tenantId, e.id)
    const booked = await countMonthOffRequests(tenantId, e.id, ym, undefined, ['APPROVED'])
    const effectiveOff = countWorkedDays
      ? await countEffectiveOffDays(tenantId, e.id, ym)
      : (pool && booked === 0 ? quota : booked)
    const shortfall = quota - effectiveOff
    if (shortfall > 0) rows.push({ employee_id: e.id, employee_code: e.employee_code, full_name: `${e.first_name} ${e.last_name}`, nickname: e.nickname, photo_url: e.photo_url ?? null, branch_name: e.branch?.name ?? null, quota, booked, effective_off: effectiveOff, shortfall })
    else skipped++
  }
  return { rows, skipped }
}

// หน้า "ตรวจโบนัสพักร้อนสิ้นเดือน": รายชื่อที่จะได้โบนัส + สถานะว่าให้ไปแล้วหรือยัง
// เดือน ym จบแล้วหรือยัง (เทียบกับเดือนปัจจุบันตามเวลาไทย) — เดือนที่ยังไม่จบดูประมาณการได้ แต่ให้จริงไม่ได้
export function isMonthEnded(ym: string): boolean {
  return ym < bangkokToday().toISOString().slice(0, 7)
}

export async function setBonusSkip(tenantId: string, employeeId: string, ym: string, skip: boolean, userId?: string) {
  if (skip) {
    await prisma.vacationBonusSkip.upsert({
      where: { employee_id_ym: { employee_id: employeeId, ym } },
      update: {},
      create: { tenant_id: tenantId, employee_id: employeeId, ym, created_by: userId ?? null },
    })
  } else {
    await prisma.vacationBonusSkip.deleteMany({ where: { tenant_id: tenantId, employee_id: employeeId, ym } })
  }
}

export async function listUnderQuotaBonusReview(tenantId: string, ym: string) {
  const { rows, skipped } = await computeUnderQuotaRows(tenantId, ym)
  const skipRows = await prisma.vacationBonusSkip.findMany({ where: { tenant_id: tenantId, ym }, select: { employee_id: true } })
  const logs = await prisma.vacationGrantLog.findMany({ where: { tenant_id: tenantId, source: 'UNDER_QUOTA_BONUS', ym }, select: { employee_id: true, days: true } })
  const grantedBy = new Map(logs.map(l => [l.employee_id, l.days]))
  const out: BonusReviewRow[] = rows.map(r => ({ ...r, granted_days: grantedBy.get(r.employee_id) ?? null }))
  return { ym, month_ended: isMonthEnded(ym), skip_ids: skipRows.map(s => s.employee_id), rows: out, skipped, auto: (await prisma.tenant.findFirst({ where: { id: tenantId }, select: { vacation_bonus_auto: true } }))?.vacation_bonus_auto ?? false }
}

// grantedBy = แอดมินที่กดให้เอง (แจ้งพนักงานในแอป) · cron อัตโนมัติไม่ส่ง
export async function grantUnderQuotaBonus(tenantId: string, ym: string, onlyEmployeeIds?: string[], grantedBy?: string) {
  const [y] = ym.split('-').map(Number)
  const calc = await computeUnderQuotaRows(tenantId, ym, onlyEmployeeIds)
  let { rows } = calc
  const { skipped } = calc
  if (!onlyEmployeeIds) {
    const skipSet = new Set((await prisma.vacationBonusSkip.findMany({ where: { tenant_id: tenantId, ym }, select: { employee_id: true } })).map(s => s.employee_id))
    rows = rows.filter(r => !skipSet.has(r.employee_id))
  }
  let granted = 0, totalDays = 0
  for (const r of rows) {
    const added = await writeVacationGrant(tenantId, r.employee_id, y, ym, 'UNDER_QUOTA_BONUS', { incTotal: r.shortfall, note: `หยุดได้จริงไม่ครบโควต้า ${ym} (${r.effective_off}/${r.quota}) ได้รับ +${r.shortfall} วัน` })
    if (added && grantedBy) await recordVacationChange(tenantId, r.employee_id, y, r.shortfall, grantedBy)
    granted++; totalDays += r.shortfall
  }
  return { ym, granted, skipped, totalDays }
}

// ข้อ 8 — reset ประจำปี 1 ม.ค.: ตั้ง total_days ใหม่ตามสูตรอายุงาน, used_days=0
// ไม่ carry-over (ตามที่ยืนยัน: "reset ค่าเริ่มต้น") — ข้ามคนที่ไม่มีสิทธิ์ (ไม่ทำให้เป็น 0)
export async function runVacationAnnualReset(tenantId: string, year: number) {
  const asOf = new Date(Date.UTC(year, 0, 1))
  const employees = await prisma.employee.findMany({
    where: { tenant_id: tenantId, deleted_at: null, status: 'ACTIVE' },
    select: { id: true, ...VACATION_EMPLOYEE_SELECT },
  })
  let reset = 0, skipped = 0
  for (const e of employees) {
    const elig = isVacationEligible(e, asOf)
    if (!elig.eligible) { skipped++; continue }
    const entitlement = resolveVacationEntitlementFromChain(e, asOf)
    const written = await writeVacationGrant(tenantId, e.id, year, `${year}`, 'ANNUAL_RESET', { setTotal: entitlement, note: `reset ประจำปี ${year} ตามอายุงาน ${elig.years} ปี` })
    if (written) await recordAnnualVacationNotice(tenantId, e.id, year, entitlement)
    reset++
  }
  return { year, reset, skipped }
}

// ข้อ 8b — รายงานพักร้อนคงเหลือของปีก่อน (ขายคืนได้ไม่เกิน 10 วัน — HR คิดจ่ายนอกระบบ)
export async function listVacationRemainingReport(tenantId: string, year: number) {
  const rows = await prisma.leaveBalance.findMany({
    where: { tenant_id: tenantId, leave_type: 'VACATION', year },
    include: {
      employee: {
        select: {
          id: true, first_name: true, last_name: true, nickname: true, employee_code: true,
          branch: { select: { name: true } }, position: { select: { name: true } },
        },
      },
    },
  })
  return rows
    .filter(r => r.employee) // กันพนักงานที่ถูกลบไปแล้ว
    .map(r => {
      const remaining = Math.max(0, r.total_days - r.used_days)
      return {
        employee_id: r.employee_id,
        full_name: `${r.employee.first_name} ${r.employee.last_name}`,
        nickname: r.employee.nickname,
        employee_code: r.employee.employee_code,
        branch_name: r.employee.branch?.name ?? null,
        position_name: r.employee.position?.name ?? null,
        total_days: r.total_days, used_days: r.used_days, remaining,
        sellable: Math.min(remaining, 10),
      }
    })
    .sort((a, b) => b.remaining - a.remaining)
}
