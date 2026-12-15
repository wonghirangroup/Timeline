// server/src/modules/attendance/attendance.service.ts
import { prisma } from '../../common/utils/prisma'
import { holidayAppliesTo, grantHolidayCompensation } from '../tenant/holiday.service'
import { getEmployeeWeeklyOff, hasApprovedBookingInMonth } from '../weekly-off/weekly-off.service'
import { resolveWeekendRule, resolveLateFineEnabled, resolveAbsentFineEnabled } from '../group/group.service'
import { toMins, computeLateStatus, computeFine, type LateStatus } from './late'
import { isAllowedBranch, pickShiftForCheckIn, isOvernightShift, haversineMeters, resolveGeoCheckIn, isGpsRequiredButMissing } from './checkin-rules'
import { bangkokToday, bangkokAddDays } from '../../common/utils/time'
import { employeeBranchWhere } from '../employee/employee.service'

// ค่าปรับสายตามกะ แต่ถ้าสิทธิ์ "ปรับเงินเมื่อเช็คอินสาย" ของคนนี้ปิด (cascade บุคคล→ตำแหน่ง→แผนก→ฝ่าย→สาขา→กลุ่ม) = 0
// เช็ค cascade เฉพาะตอนมีค่าปรับ > 0 เพื่อไม่เพิ่ม query ให้เช็คอินปกติ — ใช้กับค่าปรับ "สาย" เท่านั้น ไม่รวมค่าปรับขาด (absent_fine)
async function lateFineFor(tenantId: string, employeeId: string, shift: Parameters<typeof computeFine>[0], late: LateStatus): Promise<number> {
  const fine = computeFine(shift, late)
  if (fine <= 0) return 0
  return (await resolveLateFineEnabled(tenantId, employeeId)) ? fine : 0
}

// ── Day rule (สถานะพนักงาน: เสาร์/อาทิตย์/นักขัตฤกษ์/วันหยุดที่จองไว้เอง) ─────
// เช็คอินยังทำได้เสมอไม่ว่าวันนี้จะเป็นวันหยุดหรือไม่ (ไม่บล็อค) แต่ผลลัพธ์
// ต่างกัน: OFF → ยกเว้นสาย/ขาด/ค่าปรับ (ไม่ได้ถูกกำหนดให้มาอยู่แล้ว), OFFSITE →
// คำนวณสาย/ค่าปรับตามปกติ แค่แนบหมายเหตุให้ admin เห็นว่าวันนี้กำหนดทำงานนอกสถานที่
// source แยกที่มาของ OFF เพราะพฤติกรรมต่อจากนี้ไม่เหมือนกัน: HOLIDAY ให้วันชดเชย
// อัตโนมัติทันที (บริษัทประกาศเอง), WEEKLY_OFF (พนักงานจองวันหยุดของตัวเอง) ไม่
// auto grant — ต้องรอ HR resolve ว่าจะทำยังไง (feedback 2026-08-27)
type LeaveTypeStr = 'SICK' | 'PERSONAL' | 'VACATION' | 'MATERNITY' | 'COMPENSATE' | 'OTHER'
interface DayRuleResult { rule: 'WORK' | 'OFF' | 'OFFSITE'; holidayName?: string; compensateDays?: number; compensateLeaveType?: LeaveTypeStr; source?: 'HOLIDAY' | 'WEEKLY_OFF' }

async function resolveDayRule(tenantId: string, employeeId: string, date: Date): Promise<DayRuleResult> {
  const employee = await prisma.employee.findFirst({
    where: { id: employeeId, tenant_id: tenantId },
    select: {
      branch_id: true, department: true,
      employee_status_type: { select: { saturday_rule: true, sunday_rule: true, off_on_public_holiday: true, off_quota_mode: true } },
    },
  })
  const st = employee?.employee_status_type

  // เสาร์/อาทิตย์ — resolve จาก cascade 6 ชั้น (สถานะพนักงาน→ตำแหน่ง→…→กลุ่ม; default OFF)
  const dow = date.getUTCDay()
  if (dow === 6 || dow === 0) {
    // สถานะแบบ "โควต้า = จำนวนเสาร์-อาทิตย์ของเดือน": เดือนไหนที่พนักงานมีวันหยุดจองอนุมัติแล้ว เสาร์-อาทิตย์ไม่ใช่วันหยุดอัตโนมัติอีก
    // (วันหยุดคือเฉพาะวันที่อนุมัติ — เช็คต่อด้านล่าง) · ไม่ได้จอง/ยังไม่อนุมัติ = หยุดเสาร์-อาทิตย์ตามเดิม
    const pooled = st?.off_quota_mode === 'WEEKENDS_IN_MONTH' && await hasApprovedBookingInMonth(tenantId, employeeId, date.toISOString().slice(0, 7))
    if (!pooled) {
      const wr = await resolveWeekendRule(tenantId, employeeId, dow === 6 ? 'saturday' : 'sunday')
      if (wr !== 'WORK') return { rule: wr }
    }
  }

  // เช็ควันหยุดนักขัตฤกษ์เสมอ ไม่ผูกกับว่ามีสถานะพนักงานหรือไม่ (เดิมอยู่ใน
  // if(st) ด้านบน ทำให้พนักงานที่ไม่ได้ผูกสถานะ — ส่วนใหญ่ของจริงในระบบตอนนี้
  // — ไม่เคยได้ผลจากวันหยุดนักขัตฤกษ์เลยแม้แต่น้อย ทั้งที่ควร apply เป็นค่า
  // เริ่มต้น) — default = apply กับทุกคน เว้นแต่มีสถานะพนักงานตั้ง
  // off_on_public_holiday=false ไว้ชัดเจน (feedback 2026-09-02)
  if (employee && (st ? st.off_on_public_holiday : true)) {
    const holiday = await prisma.holiday.findFirst({ where: { tenant_id: tenantId, date } })
    if (holiday) {
      if (holidayAppliesTo(holiday, { ...employee, id: employeeId })) {
        return { rule: 'OFF', holidayName: holiday.name, compensateDays: holiday.compensate_days, compensateLeaveType: holiday.compensate_leave_type, source: 'HOLIDAY' }
      }
      // ระบุไว้ชัดเจนว่า "คนนี้ต้องมาทำงาน" วันหยุดนี้ (employee_excludes) —
      // ให้ชนะวันหยุดที่จองเองด้วย ไม่งั้นถ้าบังเอิญจองวันหยุดตัวเองไว้ตรงวัน
      // เดียวกัน จะทับ exclude เงียบๆ ขัดกับ intent ตรงๆ (feedback 2026-09-02)
      // — จำกัดแค่กรณี exclude ชัดเจนเท่านั้น ไม่แตะกรณีแค่ไม่เข้าเงื่อนไข
      // สาขา/แผนกปกติ (นั่นไม่ใช่คำสั่งบังคับให้ทำงาน แค่ไม่เกี่ยวข้อง)
      const excludes = (holiday.employee_excludes as string[] | null) ?? []
      if (excludes.includes(employeeId)) return { rule: 'WORK' }
    }
  }

  // จองวันหยุดประจำสัปดาห์ของตัวเองไว้ (อนุมัติแล้ว) ตรงกับวันนี้ไหม
  const weeklyOff = await getEmployeeWeeklyOff(tenantId, employeeId, date)
  if (weeklyOff && weeklyOff.status === 'APPROVED' && weeklyOff.day_of_week === date.getUTCDay()) {
    return { rule: 'OFF', source: 'WEEKLY_OFF' }
  }

  return { rule: 'WORK' }
}

// ปรับผล late/absent ตาม day rule — OFF: ยังคำนวณสาย/ขาดตามเวลากะตามปกติ (ผู้ใช้สั่ง 2026-12-14:
// มาเช็คอินในวันหยุดแล้วเกินเวลากะก็ต้องสาย) แค่แนบหมายเหตุบอกว่าเป็นวันหยุด · OFFSITE แนบหมายเหตุ · WORK ไม่ยุ่ง
function applyDayRule(late: LateStatus, dayRule: DayRuleResult): { late: LateStatus; dayRuleNote?: string } {
  if (dayRule.rule === 'OFF') {
    const reason = dayRule.holidayName
      ? `วันหยุดนักขัตฤกษ์ (${dayRule.holidayName})`
      : dayRule.source === 'WEEKLY_OFF'
        ? 'วันหยุดที่จองไว้เอง (รอ HR ตรวจสอบ)'
        : 'วันหยุดประจำตามสถานะพนักงาน'
    return { late, dayRuleNote: `เช็คอินในวันหยุด — ${reason} · นับสาย/ขาดตามเวลากะ` }
  }
  if (dayRule.rule === 'OFFSITE') {
    return { late, dayRuleNote: 'วันนี้กำหนดให้ทำงานนอกสถานที่ตามสถานะพนักงาน' }
  }
  return { late }
}

// เช็คอินในวันหยุดนักขัตฤกษ์ที่ apply กับคนนี้ (source = HOLIDAY) → ให้วันชดเชย
// อัตโนมัติ + flag worked_on_holiday ไว้ทำ Alert — ไม่ให้พังการเช็คอินหลักถ้า
// grant ล้มเหลว (compensation เป็นแค่ของแถม ไม่ใช่ critical path)
// (เช็คอินวันที่จองวันหยุดเองต่างหาก — ไม่ auto grant ตรงนี้ ดู worked_on_weekly_off
// + resolveWorkedOnOwnDayOffAlert ใน weekly-off.service.ts แทน)
async function grantCompensationIfWorkedHoliday(tenantId: string, employeeId: string, dayRule: DayRuleResult, date: Date) {
  if (dayRule.rule !== 'OFF' || dayRule.source !== 'HOLIDAY') return
  try {
    await grantHolidayCompensation(tenantId, employeeId, dayRule.compensateDays ?? 1, date.getUTCFullYear(), dayRule.compensateLeaveType ?? 'COMPENSATE')
  } catch (e) {
    console.error('grantHolidayCompensation failed:', e)
  }
}

// scopedEmployeeIds: undefined = ไม่ scope (role ปกติ), array = DEPT_HEAD จำกัดแค่คนในแผนก
// ที่ดูแล (ดู resolveDeptScope middleware)
export async function getAttendanceReport(tenantId: string, filters: {
  date?: string
  startDate?: string
  endDate?: string
  branchId?: string
  employeeId?: string
  scopedEmployeeIds?: string[]
}) {
  const dateFilter = filters.date
    ? { date: new Date(filters.date + 'T00:00:00.000Z') }
    : filters.startDate || filters.endDate
      ? {
          date: {
            ...(filters.startDate ? { gte: new Date(filters.startDate + 'T00:00:00.000Z') } : {}),
            ...(filters.endDate   ? { lte: new Date(filters.endDate   + 'T00:00:00.000Z') } : {}),
          },
        }
      : {}

  // ถ้าระบุ employeeId เจาะจงมาด้วย ต้องอยู่ใน scope ด้วย ไม่งั้นคืนว่างเปล่า (ไม่ใช่เผลอ
  // ทับ filter scope จน DEPT_HEAD เห็นคนนอกแผนกได้ผ่านการระบุ employeeId ตรงๆ)
  const employeeFilter = filters.scopedEmployeeIds
    ? (filters.employeeId
        ? (filters.scopedEmployeeIds.includes(filters.employeeId) ? { employee_id: filters.employeeId } : { employee_id: '__none__' })
        : { employee_id: { in: filters.scopedEmployeeIds } })
    : (filters.employeeId ? { employee_id: filters.employeeId } : {})

  return prisma.attendanceRecord.findMany({
    where: {
      tenant_id: tenantId,
      ...dateFilter,
      ...employeeFilter,
      ...(filters.branchId ? { employee: employeeBranchWhere(filters.branchId) } : {}),
    },
    include: {
      employee: {
        select: {
          id: true, first_name: true, last_name: true, nickname: true,
          employee_code: true, photo_url: true,
          branch: { select: { id: true, name: true } },
        },
      },
      shift: { select: {
        id: true, name: true, branch_id: true, start_time: true, end_time: true,
        late_threshold_1: true, late_threshold_2: true, absent_threshold: true,
        late_fine_1: true, late_fine_2: true,
        fine_mode: true, late_grace_minutes: true, late_fine_per_minute: true, late_fine_max: true,
        branch: { select: { id: true, name: true } },
      } },
    },
    orderBy: [{ date: 'asc' }, { check_in_at: 'asc' }],
  })
}

function dateToBangkokMins(d: Date): number {
  const utcMins = d.getUTCHours() * 60 + d.getUTCMinutes()
  return (utcMins + 7 * 60) % (24 * 60)
}

function getNowBangkokMins(): number {
  return dateToBangkokMins(new Date())
}

// เช็คว่ายังไม่ถึงเวลา min_checkout ของกะนี้ไหม — เทียบ "นาที" ตรงๆ แบบเดิม
// (nowMins < minMins) ใช้ไม่ได้กับกะข้ามคืนที่ min_checkout เป็นเวลาหลังเที่ยงคืน
// (เช่น กะ 18:00→02:00 ตั้ง min_checkout 00:30 — เวลาจริงผ่านเที่ยงคืนไปแล้ว แต่
// nowMins (~30) ยังน้อยกว่า minMins เดิมที่ไม่ normalize เลยเข้าใจผิดว่า "ยังไม่ถึง
// เวลา" — แก้โดยคำนวณเป็น instant จริงเทียบกับ record.date (วันที่กะเริ่ม) แทน
// การเทียบแค่ "นาทีในวัน" ตรงๆ ซึ่งไม่รู้ว่าข้ามเที่ยงคืนมาหรือยัง (feedback 2026-09-22)
export function isBeforeMinCheckout(shift: { start_time: string; end_time: string; min_checkout: string | null }, recordDate: Date, now: Date = new Date()): boolean {
  if (!shift.min_checkout) return false
  const minMins   = toMins(shift.min_checkout)
  const startMins = toMins(shift.start_time)
  const overnight = isOvernightShift(shift)
  // min_checkout ตั้งเป็นเวลาน้อยกว่าเวลาเริ่มกะของกะข้ามคืน = หมายถึงรุ่งขึ้น (+1 วัน)
  const dayOffset  = overnight && minMins < startMins ? 1 : 0
  const targetDate = dayOffset ? bangkokAddDays(recordDate, dayOffset) : recordDate
  // recordDate เป็น UTC-midnight ที่ "แทน" เที่ยงคืนไทย (ค่าจริงต้อง -7 ชม. ถึงจะเป็น instant จริง)
  const targetInstant = targetDate.getTime() - 7 * 60 * 60 * 1000 + minMins * 60 * 1000
  return now.getTime() < targetInstant
}

// อ่านค่าปรับขาดที่ยกมาจากการขาดงานครั้งก่อน (ถ้ามี) แล้วเคลียร์ทิ้งทันที
// (ต้องเรียกใน $transaction เดียวกับการสร้าง attendance record เสมอ กัน race)
async function settlePendingFine(tx: any, employeeId: string): Promise<number> {
  const emp = await tx.employee.findUnique({ where: { id: employeeId }, select: { pending_fine: true } })
  const carried = emp?.pending_fine ? Number(emp.pending_fine) : 0
  if (carried > 0) await tx.employee.update({ where: { id: employeeId }, data: { pending_fine: 0 } })
  return carried
}

// ยกค่าปรับขาดไปหักในวันที่มาเช็คอินถัดไป
// ถ้าสิทธิ์ "ปรับเงินเมื่อขาดงาน" ของคนนี้ปิด (cascade) = ไม่ยกยอดไปหัก
async function absentFineAllowed(tx: any, employeeId: string): Promise<boolean> {
  const emp = await tx.employee.findUnique({ where: { id: employeeId }, select: { tenant_id: true } })
  return emp ? resolveAbsentFineEnabled(emp.tenant_id, employeeId) : true
}

async function schedulePendingFine(tx: any, employeeId: string, amount: number): Promise<void> {
  if (amount <= 0) return
  if (!(await absentFineAllowed(tx, employeeId))) return
  await tx.employee.update({ where: { id: employeeId }, data: { pending_fine: { increment: amount } } })
}

function absentNote(checkInAt: Date): string {
  const mins = dateToBangkokMins(checkInAt)
  const hh = String(Math.floor(mins / 60)).padStart(2, '0')
  const mm = String(mins % 60).padStart(2, '0')
  return `หยุด (มาสายเกินกำหนด — เช็คอิน ${hh}:${mm})`
}

export async function createManualAttendance(tenantId: string, data: {
  employee_id: string
  shift_id: string
  date: string        // YYYY-MM-DD
  check_in_at?: string   // HH:mm
  check_out_at?: string  // HH:mm
  note: string           // บังคับ — แอดมินลงเวลาแทนต้องระบุเหตุผลเสมอ
  status?: 'ON_TIME' | 'LATE_1' | 'LATE_2' | 'ABSENT'  // override ผลคำนวณอัตโนมัติด้วยมือ
  fine?: number                                        // override ค่าปรับด้วยมือ (บาท)
}) {
  // Parse as UTC midnight to avoid timezone shift (MySQL DATE column is date-only)
  const [y, mo, d] = data.date.split('-').map(Number)
  const dateObj = new Date(Date.UTC(y, mo - 1, d))

  // ตรวจซ้ำ
  const existing = await prisma.attendanceRecord.findUnique({
    where: {
      employee_id_shift_id_date: {
        employee_id: data.employee_id,
        shift_id: data.shift_id,
        date: dateObj,
      },
    },
  })
  if (existing) throw new Error('ALREADY_CHECKED_IN')

  const shift = await prisma.shift.findUnique({ where: { id: data.shift_id } })
  const checkInAt = buildDateTime(data.date, data.check_in_at)

  let late: LateStatus = { is_late: false, late_level: 0, late_minutes: 0, is_absent: false }
  let levelFine = 0
  if (shift && checkInAt) {
    late = computeLateStatus(shift, dateToBangkokMins(checkInAt))
    levelFine = await lateFineFor(tenantId, data.employee_id, shift, late)
  }

  // เริ่มจากผล auto-calc แล้วให้แอดมิน override ด้วยมือได้ (เหมือน updateAttendanceTime)
  let is_late      = late.is_late
  let late_minutes = late.late_minutes
  let is_absent    = late.is_absent
  let fine         = levelFine
  if (data.status !== undefined) {
    const ov = applyStatusOverride(data.status, late_minutes)
    is_late = ov.is_late; late_minutes = ov.late_minutes; is_absent = ov.is_absent
  }
  if (data.fine !== undefined) fine = data.fine

  return prisma.$transaction(async (tx) => {
    const carried = await settlePendingFine(tx, data.employee_id)
    const record = await tx.attendanceRecord.create({
      data: {
        tenant_id:       tenantId,
        employee_id:     data.employee_id,
        shift_id:        data.shift_id,
        date:            dateObj,
        check_in_at:     checkInAt ?? undefined,
        check_out_at:    buildDateTime(data.date, data.check_out_at) ?? undefined,
        check_in_method: 'ADMIN',
        is_late,
        late_minutes,
        is_absent,
        fine,
        carried_fine:    carried,
        note:            data.note,
      },
    })
    // ค่าปรับขาดที่ยกไปหักวันถัดไป: อิงผล auto-calc (การ override สถานะเป็น ABSENT
    // ด้วยมือ ถือว่าแอดมินจัดการค่าปรับเองผ่านช่อง fine แล้ว)
    if (late.is_absent && shift?.absent_fine) await schedulePendingFine(tx, data.employee_id, Number(shift.absent_fine))
    return record
  })
}

// map สถานะที่ Admin เลือกเอง (override) → flag ภายใน — ใช้ตอนแอดมินแก้ผลลัพธ์
// auto-calculation ด้วยมือ (เช่น รู้ว่ามีเหตุผลสมควรก็เลยยกเว้นให้ไม่นับสาย)
// late_minutes คงค่าที่ auto-calc ล่าสุดไว้ (เผื่ออ้างอิง) ยกเว้น ON_TIME ที่ต้องเป็น 0 เสมอ
function applyStatusOverride(
  status: 'ON_TIME' | 'LATE_1' | 'LATE_2' | 'ABSENT',
  currentLateMinutes: number,
): { is_late: boolean; late_minutes: number; is_absent: boolean } {
  switch (status) {
    case 'ON_TIME': return { is_late: false, late_minutes: 0,                       is_absent: false }
    case 'LATE_1':  return { is_late: true,  late_minutes: currentLateMinutes || 1, is_absent: false }
    case 'LATE_2':  return { is_late: true,  late_minutes: currentLateMinutes || 1, is_absent: false }
    case 'ABSENT':  return { is_late: true,  late_minutes: currentLateMinutes || 1, is_absent: true  }
  }
}

export async function updateAttendanceTime(tenantId: string, id: string, data: {
  date?: string
  shift_id?: string              // เปลี่ยนกะที่บันทึกนี้สังกัดอยู่
  check_in_at?: string | null    // HH:mm หรือ null
  check_out_at?: string | null   // HH:mm หรือ null
  status?: 'ON_TIME' | 'LATE_1' | 'LATE_2' | 'ABSENT'  // override ผลคำนวณอัตโนมัติด้วยมือ
  fine?: number                  // override ค่าปรับด้วยมือ (บาท)
  note?: string
}) {
  const record = await prisma.attendanceRecord.findFirst({
    where: { id, tenant_id: tenantId },
    include: { shift: true },
  })
  if (!record) return null

  const dateStr = data.date ?? record.date.toISOString().slice(0, 10)

  // เปลี่ยนกะ (ทั้งกะอื่นในสาขาเดิม หรือสาขาอื่นไปเลย) — ต้องเช็ค unique constraint
  // (employee+shift+date) กันชนกับ record อื่นที่มีอยู่แล้วในกะปลายทาง
  let shift = record.shift
  const shiftChanged = data.shift_id !== undefined && data.shift_id !== record.shift_id
  if (shiftChanged) {
    const newShift = await prisma.shift.findFirst({ where: { id: data.shift_id, tenant_id: tenantId, deleted_at: null } })
    if (!newShift) throw new Error('SHIFT_NOT_FOUND')
    const conflict = await prisma.attendanceRecord.findFirst({
      where: { id: { not: id }, employee_id: record.employee_id, shift_id: newShift.id, date: record.date },
    })
    if (conflict) throw new Error('ALREADY_CHECKED_IN')
    shift = newShift
  }

  let is_late      = record.is_late
  let late_minutes = record.late_minutes
  let is_absent    = record.is_absent
  let fine         = Number(record.fine)   // carried_fine ไม่แตะ — คงค่าเดิมเสมอ (settle/schedule เกิดครั้งเดียวตอนสร้าง record)

  const checkInAt = data.check_in_at !== undefined
    ? (data.check_in_at ? buildDateTime(dateStr, data.check_in_at) : null)
    : record.check_in_at

  // Auto-calculation: เปลี่ยนเวลาเข้า หรือเปลี่ยนกะ (ซึ่งอาจอยู่คนละสาขา/เกณฑ์สาย
  // ต่างกัน) → คำนวณสถานะ+ค่าปรับใหม่จากเกณฑ์ของกะที่ใช้อยู่ตอนนี้เสมอ
  if ((data.check_in_at !== undefined || shiftChanged) && checkInAt && shift) {
    const late = computeLateStatus(shift, dateToBangkokMins(checkInAt))
    is_late      = late.is_late
    late_minutes = late.late_minutes
    is_absent    = late.is_absent
    fine         = await lateFineFor(tenantId, record.employee_id, shift, late)
  } else if (data.check_in_at !== undefined && !checkInAt) {
    is_late = false; late_minutes = 0; is_absent = false; fine = 0
  }

  // Override ด้วยมือ (ทับผล auto-calculation ด้านบน) — ใช้ตอน Admin ไม่เห็นด้วยกับ
  // ผลคำนวณอัตโนมัติ เช่น รู้เหตุผลที่สมควรยกเว้นให้
  if (data.status !== undefined) {
    const ov = applyStatusOverride(data.status, late_minutes)
    is_late = ov.is_late; late_minutes = ov.late_minutes; is_absent = ov.is_absent
  }
  if (data.fine !== undefined) fine = data.fine

  const checkOutAt = data.check_out_at !== undefined
    ? (data.check_out_at ? buildDateTime(dateStr, data.check_out_at) : null)
    : record.check_out_at

  // ค่าปรับขาดที่ยกไปหักวันถัดไป (pending_fine) ต้องตามสถานะ "ขาด" ของ record นี้เสมอ — เดิมแก้เวลา/กะจากขาดเป็นไม่ขาด
  // แล้วยอดค้างไม่ถูกคืน ไปโผล่เป็น "รวมยกมา" ในวันถัดไปทั้งที่ไม่ได้ขาดจริง (feedback 2026-10-27: มิลล์ยกมา 50 บาท)
  return prisma.$transaction(async (tx) => {
    if (record.is_absent !== is_absent) {
      if (record.is_absent && !is_absent) {
        const refund = record.shift?.absent_fine && await absentFineAllowed(tx, record.employee_id) ? Number(record.shift.absent_fine) : 0
        if (refund > 0) {
          const emp = await tx.employee.findUnique({ where: { id: record.employee_id }, select: { pending_fine: true } })
          const current = emp?.pending_fine ? Number(emp.pending_fine) : 0
          await tx.employee.update({ where: { id: record.employee_id }, data: { pending_fine: Math.max(0, current - refund) } })
        }
      } else if (!record.is_absent && is_absent && shift?.absent_fine) {
        await schedulePendingFine(tx, record.employee_id, Number(shift.absent_fine))
      }
    }
    return tx.attendanceRecord.update({
      where: { id },
      data: {
        ...(shiftChanged ? { shift_id: shift!.id } : {}),
        check_in_at:  checkInAt,
        check_out_at: checkOutAt,
        is_late,
        late_minutes,
        is_absent,
        fine,
        ...(data.note !== undefined ? { note: data.note } : {}),
      },
    })
  })
}

// ลบ/รีเซ็ตบันทึกเช็คชื่อ — ถ้า record นี้เป็นวันขาด (is_absent) ที่เคยตั้งค่าปรับ
// ไปรอหักวันถัดไปแล้ว (schedulePendingFine) ต้องคืนยอดนั้นออกจาก pending_fine ด้วย
// ไม่งั้นจะเหลือค่าปรับผีค้างอยู่ทั้งที่ record ต้นเหตุถูกลบไปแล้ว
// (ถ้ายอดนั้นถูกใช้ไปแล้วจากการเช็คอินครั้งถัดมา — clamp ไม่ให้ pending_fine ติดลบ)
export async function deleteAttendanceRecord(tenantId: string, id: string): Promise<boolean> {
  const record = await prisma.attendanceRecord.findFirst({ where: { id, tenant_id: tenantId } })
  if (!record) return false

  await prisma.$transaction(async (tx) => {
    if (record.is_absent) {
      const shift = await tx.shift.findUnique({ where: { id: record.shift_id }, select: { absent_fine: true } })
      const refund = shift?.absent_fine && await absentFineAllowed(tx, record.employee_id) ? Number(shift.absent_fine) : 0
      if (refund > 0) {
        const emp = await tx.employee.findUnique({ where: { id: record.employee_id }, select: { pending_fine: true } })
        const current = emp?.pending_fine ? Number(emp.pending_fine) : 0
        await tx.employee.update({ where: { id: record.employee_id }, data: { pending_fine: Math.max(0, current - refund) } })
      }
    }
    await tx.attendanceRecord.delete({ where: { id } })
  })
  return true
}

// วันที่ Bangkok ณ ตอนนี้ เก็บเป็น UTC midnight ของวันนั้น — ดู common/utils/time.ts
const getTodayBangkok = bangkokToday

// ค้นหากะที่ match กับเวลาปัจจุบัน (ภายใน window ของกะ) — คืนค่า { shift,
// isOutsideShift, attendanceDate } — attendanceDate อาจเป็น "เมื่อวาน" ถ้าจับ
// เป็นกะข้ามคืนที่เริ่มเมื่อวานแล้วยังไม่ปิดรับ (feedback 2026-09-16: "กะข้าม
// เที่ยงคืนแบบเต็ม" — เช่น กะ 22:00-06:00 มีคนมาเช็คอิน 00:30 ต้องนับเป็นกะของ
// เมื่อวาน ไม่ใช่กะใหม่ของวันนี้ที่ยังไม่มีใครตั้ง)
async function autoDetectShift(tenantId: string, branchId: string, employeeId: string): Promise<{
  shift: Awaited<ReturnType<typeof prisma.shift.findFirst>> & {}
  isOutsideShift: boolean
  attendanceDate: Date
} | null> {
  const nowMins = getNowBangkokMins()
  const today = getTodayBangkok()

  const shifts = await prisma.shift.findMany({
    where: { tenant_id: tenantId, branch_id: branchId, is_active: true, deleted_at: null },
    orderBy: { start_time: 'asc' },
  })
  if (shifts.length === 0) return null

  // กะเป็น template ต่อสาขา ไม่ได้ผูกวันที่ — "เมื่อวาน" คือ config กะข้ามคืน
  // (end_time <= start_time) ชุดเดียวกันนี้เอง แค่เช็คว่า "รอบที่เริ่มเมื่อวาน"
  // ยังเปิดรับเช็คอินถึงตอนนี้ไหม
  const overnightShifts = shifts.filter(isOvernightShift)
  const yesterday = new Date(today)
  yesterday.setUTCDate(yesterday.getUTCDate() - 1)

  // เช็คว่ากะไหนเช็คอินไปแล้วบ้าง ทั้งของวันนี้และของเมื่อวาน (เผื่อกะข้ามคืน)
  // ดึงครั้งเดียว แทนที่จะ query ทีละกะในลูปแบบเดิม แล้วส่งต่อให้
  // pickShiftForCheckIn() (pure function — unit test ได้ครบทุกเคสเวลาโดยไม่ต้อง
  // mock prisma — ดู checkin-rules.test.ts)
  const [existingToday, existingYesterday] = await Promise.all([
    prisma.attendanceRecord.findMany({
      where: { employee_id: employeeId, date: today, shift_id: { in: shifts.map(s => s.id) } },
      select: { shift_id: true },
    }),
    overnightShifts.length === 0 ? Promise.resolve([]) : prisma.attendanceRecord.findMany({
      where: { employee_id: employeeId, date: yesterday, shift_id: { in: overnightShifts.map(s => s.id) } },
      select: { shift_id: true },
    }),
  ])
  const checkedInToday     = new Set(existingToday.map(r => r.shift_id))
  const checkedInYesterday = new Set(existingYesterday.map(r => r.shift_id))

  const picked = pickShiftForCheckIn(
    shifts, nowMins,
    (id, fromPreviousDay) => fromPreviousDay ? checkedInYesterday.has(id) : checkedInToday.has(id),
    overnightShifts,
  )
  if (!picked) return null

  const shift = shifts.find(s => s.id === picked.shiftId)!
  return { shift, isOutsideShift: picked.isOutsideShift, attendanceDate: picked.fromPreviousDay ? yesterday : today }
}

// เช็คก่อนเช็คอินจริง (ไม่เขียน DB) ว่าเวลาปัจจุบันจะตรวจจับเข้ากะไหน แล้ว
// เทียบกับกะที่พนักงานสังกัดอยู่ (default_shift_id — informational เท่านั้น
// ปกติไม่บังคับ) ถ้ากะที่ตรวจจับได้เป็นคนละกะ และเริ่ม "ช้ากว่า" กะของตัวเอง
// ให้ frontend เตือนถามยืนยันก่อนว่าจะเช็คกะตัวเอง (เร็วกว่า) แทนไหม (feedback
// 2026-10-01: "คนที่ไม่ได้อยู่ในกะที่ตั้งไว้เช็คอินได้ แต่ไม่มีอะไรแจ้ง... ให้ขึ้น
// เตือนเพื่อยืนยันที่จะเช็คกะเช้า" — ตัวอย่าง: มีกะเช้า 08:00 กะสาย 09:00 เป็นกะ
// ตัวเอง แต่เช็คอินตอน 09:05 จะโดน auto-detect ไปกะสายแทน) ไม่ได้บังคับห้ามเช็ค
// กะอื่นเด็ดขาด (ยังมีกรณีไปช่วยกะอื่นจริงๆ) แค่เตือนให้เลือกเอง
export async function previewShiftMismatch(tenantId: string, employeeId: string, branchId: string): Promise<{
  detected: { id: string; name: string; start_time: string } | null
  own: { id: string; name: string; start_time: string } | null
  mismatch: boolean
}> {
  const [detected, employee] = await Promise.all([
    autoDetectShift(tenantId, branchId, employeeId),
    prisma.employee.findFirst({ where: { id: employeeId, tenant_id: tenantId }, select: { default_shift_id: true } }),
  ])
  const ownShift = employee?.default_shift_id
    ? await prisma.shift.findFirst({ where: { id: employee.default_shift_id, tenant_id: tenantId, branch_id: branchId, is_active: true, deleted_at: null } })
    : null

  const detectedOut = detected ? { id: detected.shift.id, name: detected.shift.name, start_time: detected.shift.start_time } : null
  const ownOut = ownShift ? { id: ownShift.id, name: ownShift.name, start_time: ownShift.start_time } : null
  const mismatch = !!(detected && ownShift && detected.shift.id !== ownShift.id && toMins(detected.shift.start_time) > toMins(ownShift.start_time))

  return { detected: detectedOut, own: ownOut, mismatch }
}

export async function checkInAuto(tenantId: string, data: {
  employee_id: string
  branch_id: string
  gps_lat?: number
  gps_lng?: number
  shift_id?: string   // บังคับเลือกกะเอง (ข้าม auto-detect) — ใช้ตอนพนักงานยืนยัน
  // "เช็คกะของฉันแทน" หลังระบบเตือนว่าเวลาปัจจุบันตรงกับกะอื่นที่ไม่ใช่กะตัวเอง
  // (feedback 2026-10-01 — ดู previewShiftMismatch())
  method?: 'QR' | 'GPS' // วิธีเช็คอินที่บันทึกลง record — default QR (GPS = เช็คอินด้วยพิกัดแทนสแกน)
}) {
  const branch = await prisma.branch.findFirst({
    where: { id: data.branch_id, tenant_id: tenantId, deleted_at: null },
  })
  if (!branch) throw new Error('BRANCH_NOT_FOUND')

  // ตรวจว่าพนักงานสังกัดสาขานี้ — สาขาหลัก (branch_id) หรือสาขาเสริม (extra_branches)
  // ก็เช็คอินได้ (feedback 2026-09-14: พนักงาน 1 คนอยู่ได้มากกว่า 1 สาขา)
  const employee = await prisma.employee.findFirst({
    where: { id: data.employee_id, tenant_id: tenantId, deleted_at: null },
    select: { branch_id: true, extra_branches: { select: { branch_id: true } } },
  })
  if (!employee) throw new Error('EMPLOYEE_NOT_FOUND')
  if (!isAllowedBranch(employee, data.branch_id)) throw new Error('NOT_IN_BRANCH')

  // ตรวจ GPS
  if (isGpsRequiredButMissing(branch, data)) throw new Error('GPS_REQUIRED')
  let is_outside_area = false
  let detected: { shift: NonNullable<Awaited<ReturnType<typeof autoDetectShift>>>['shift']; isOutsideShift: boolean; attendanceDate: Date } | null
  if (data.shift_id) {
    const forcedShift = await prisma.shift.findFirst({
      where: { id: data.shift_id, tenant_id: tenantId, branch_id: data.branch_id, is_active: true, deleted_at: null },
    })
    if (!forcedShift) throw new Error('NO_SHIFT_AVAILABLE')
    // บังคับเลือกเอง = เช็คอินนอกช่วงเวลาปกติของกะนั้นเสมอ (ไม่งั้น auto-detect
    // จะเลือกให้เองไปแล้ว) — flag ให้แอดมินเห็นเหมือนเคสกะใกล้เคียงที่สุดทั่วไป
    detected = { shift: forcedShift, isOutsideShift: true, attendanceDate: getTodayBangkok() }
  } else {
    detected = await autoDetectShift(tenantId, data.branch_id, data.employee_id)
  }
  if (!detected) throw new Error('NO_SHIFT_AVAILABLE')

  // attendanceDate อาจเป็น "เมื่อวาน" ถ้าจับเป็นกะข้ามคืนที่เริ่มเมื่อวานแล้วยัง
  // ไม่ปิดรับ (feedback 2026-09-16) — บันทึก record ผูกกับวันที่กะเริ่มจริง ไม่ใช่
  // วันที่ปฏิทินตอนกดเช็คอิน ถึงจะนับวันทำงาน/รายงานถูกวัน
  const { shift, isOutsideShift, attendanceDate } = detected
  const overnightShift = isOvernightShift(shift)

  if (branch.lat && branch.lng && data.gps_lat != null && data.gps_lng != null) {
    // 0 ก็ต้องตกไปใช้ค่าสาขาเหมือน null — ในฟอร์มแอดมิน "ปล่อยว่าง/0" สื่อว่า
    // "ไม่จำกัดพื้นที่พิเศษ ใช้ค่าเริ่มต้นสาขา" (ดู shift/manage.tsx) แต่ ?? เช็คแค่
    // null/undefined เฉยๆ พอมีค่า 0 ติดมาจริงจะกลายเป็นบังคับ "ต้องอยู่ตรงพิกัดเป๊ะ"
    // ซึ่งไม่มีใครผ่านได้เลยจริงในทางปฏิบัติ (GPS มีคลาดเคลื่อนเสมอ)
    const radius = (shift as any)?.gps_radius || branch.gps_radius
    const dist = Math.round(haversineMeters(
      data.gps_lat, data.gps_lng,
      Number(branch.lat), Number(branch.lng),
    ))
    const geo = resolveGeoCheckIn(dist, radius, branch.geo_mode)
    if (geo.blocked) throw new Error('OUTSIDE_GEOFENCE')
    is_outside_area = geo.isOutsideArea
  }

  const now = new Date()
  const today = getTodayBangkok()
  const fromPreviousDay = attendanceDate.getTime() !== today.getTime()
  // เช็คอินหลังเที่ยงคืนของกะที่เริ่มเมื่อวาน — ต้องบวกนาทีปัจจุบันด้วย 1440 ก่อน
  // ส่งเข้า computeLateStatus() ไม่งั้นจะเทียบกับ start_time (เช่น 22:00) ผิดสเกล
  // (นาที "หลังเที่ยงคืน" เล็กกว่า start_time เสมอ จะเข้าใจผิดว่ามาไม่สายเลย)
  const lateCheckMins = dateToBangkokMins(now) + (fromPreviousDay ? 1440 : 0)
  const dayRule = await resolveDayRule(tenantId, data.employee_id, attendanceDate)
  const { late, dayRuleNote } = applyDayRule(computeLateStatus(shift, lateCheckMins, overnightShift), dayRule)
  const levelFine = await lateFineFor(tenantId, data.employee_id, shift, late)

  const { record, carried } = await prisma.$transaction(async (tx) => {
    const carried = await settlePendingFine(tx, data.employee_id)
    const record = await tx.attendanceRecord.create({
      data: {
        tenant_id:        tenantId,
        employee_id:      data.employee_id,
        shift_id:         shift.id,
        date:             attendanceDate,
        check_in_at:      now,
        check_in_method:  data.method ?? 'QR',
        is_late:          late.is_late,
        late_minutes:     late.late_minutes,
        is_absent:        late.is_absent,
        fine:             levelFine,
        carried_fine:     carried,
        note:             dayRuleNote ?? (late.is_absent ? absentNote(now) : undefined),
        gps_lat:          data.gps_lat,
        gps_lng:          data.gps_lng,
        is_outside_area,
        is_outside_shift: isOutsideShift,
        worked_on_holiday: dayRule.rule === 'OFF' && dayRule.source === 'HOLIDAY',
        worked_on_weekly_off: dayRule.rule === 'OFF' && dayRule.source === 'WEEKLY_OFF',
      },
    })
    if (late.is_absent && shift.absent_fine) await schedulePendingFine(tx, data.employee_id, Number(shift.absent_fine))
    return { record, carried }
  })
  await grantCompensationIfWorkedHoliday(tenantId, data.employee_id, dayRule, attendanceDate)

  return {
    record,
    shift: {
      id:         shift.id,
      name:       shift.name,
      start_time: shift.start_time,
      end_time:   shift.end_time,
    },
    branch:           { id: branch.id, name: branch.name },
    late_level:       late.late_level,
    late_minutes:     late.late_minutes,
    is_absent:        late.is_absent,
    fine:             levelFine + carried,
    is_outside_area,
    is_outside_shift: isOutsideShift,
  }
}

function buildDateTime(dateStr: string, timeStr?: string): Date | null {
  if (!timeStr) return null
  const [y, mo, d]  = dateStr.split('-').map(Number)
  const [h, m]      = timeStr.split(':').map(Number)
  // UTC date + Bangkok offset (+7h) so the stored timestamp reflects local time
  return new Date(Date.UTC(y, mo - 1, d, h - 7, m, 0, 0))
}

export async function checkIn(tenantId: string, data: {
  employee_id: string
  shift_id: string
  branch_id?: string
  gps_lat?: number
  gps_lng?: number
  note?: string
}) {
  const today = getTodayBangkok()

  const existing = await prisma.attendanceRecord.findUnique({
    where: {
      employee_id_shift_id_date: {
        employee_id: data.employee_id,
        shift_id: data.shift_id,
        date: today,
      },
    },
  })
  if (existing) throw new Error('ALREADY_CHECKED_IN')

  const shift = await prisma.shift.findUnique({ where: { id: data.shift_id } })
  const now = new Date()
  const dayRule = await resolveDayRule(tenantId, data.employee_id, today)
  const rawLate = shift ? computeLateStatus(shift, dateToBangkokMins(now)) : { is_late: false, late_level: 0 as const, late_minutes: 0, is_absent: false }
  const { late, dayRuleNote } = applyDayRule(rawLate, dayRule)
  const levelFine = shift ? await lateFineFor(tenantId, data.employee_id, shift, late) : 0

  // ตรวจสอบ GPS vs geo_mode ของสาขา
  let is_outside_area = false

  if (data.branch_id) {
    const gpsBranch = await prisma.branch.findFirst({ where: { id: data.branch_id } })
    if (gpsBranch && isGpsRequiredButMissing(gpsBranch, data)) throw new Error('GPS_REQUIRED')
  }

  if (data.branch_id && data.gps_lat != null && data.gps_lng != null) {
    const branch = await prisma.branch.findFirst({ where: { id: data.branch_id } })
    // 0 ตกไปใช้ค่าสาขาเหมือน null ด้วย — ดูคอมเมนต์เดียวกันใน checkInAuto() ด้านบน
    const shiftRadius = (shift as any)?.gps_radius || null
    if (branch?.lat && branch?.lng) {
      const radius = shiftRadius ?? branch.gps_radius
      const dist = Math.round(haversineMeters(
        data.gps_lat, data.gps_lng,
        Number(branch.lat), Number(branch.lng),
      ))
      const geo = resolveGeoCheckIn(dist, radius, branch.geo_mode)
      if (geo.blocked) throw new Error('OUTSIDE_GEOFENCE')
      is_outside_area = geo.isOutsideArea
    }
  }

  const record = await prisma.$transaction(async (tx) => {
    const carried = await settlePendingFine(tx, data.employee_id)
    const record = await tx.attendanceRecord.create({
      data: {
        tenant_id:       tenantId,
        employee_id:     data.employee_id,
        shift_id:        data.shift_id,
        date:            today,
        check_in_at:     now,
        check_in_method: 'LIFF',
        is_late:         late.is_late,
        late_minutes:    late.late_minutes,
        is_absent:       late.is_absent,
        fine:            levelFine,
        carried_fine:    carried,
        gps_lat:         data.gps_lat,
        gps_lng:         data.gps_lng,
        is_outside_area,
        note:            data.note ?? dayRuleNote ?? (late.is_absent ? absentNote(now) : null),
        worked_on_holiday: dayRule.rule === 'OFF' && dayRule.source === 'HOLIDAY',
        worked_on_weekly_off: dayRule.rule === 'OFF' && dayRule.source === 'WEEKLY_OFF',
      },
    })
    if (shift && late.is_absent && shift.absent_fine) await schedulePendingFine(tx, data.employee_id, Number(shift.absent_fine))
    return record
  })
  await grantCompensationIfWorkedHoliday(tenantId, data.employee_id, dayRule, today)
  return record
}

export async function checkInQR(tenantId: string, data: {
  employee_id: string
  shift_id: string
  branch_id: string
  gps_lat: number
  gps_lng: number
}) {
  const branch = await prisma.branch.findFirst({
    where: { id: data.branch_id, tenant_id: tenantId, deleted_at: null },
  })
  if (!branch) throw new Error('BRANCH_NOT_FOUND')

  if (branch.lat && branch.lng) {
    const dist = Math.round(haversineMeters(
      data.gps_lat, data.gps_lng,
      Number(branch.lat), Number(branch.lng),
    ))
    if (dist > branch.gps_radius) throw new Error('OUTSIDE_GEOFENCE')
  }

  const today = getTodayBangkok()

  const existing = await prisma.attendanceRecord.findUnique({
    where: {
      employee_id_shift_id_date: {
        employee_id: data.employee_id,
        shift_id: data.shift_id,
        date: today,
      },
    },
  })
  if (existing) throw new Error('ALREADY_CHECKED_IN')

  const shift = await prisma.shift.findUnique({ where: { id: data.shift_id } })
  const now = new Date()
  const dayRule = await resolveDayRule(tenantId, data.employee_id, today)
  const rawLate = shift ? computeLateStatus(shift, dateToBangkokMins(now)) : { is_late: false, late_level: 0 as const, late_minutes: 0, is_absent: false }
  const { late, dayRuleNote } = applyDayRule(rawLate, dayRule)
  const levelFine = shift ? await lateFineFor(tenantId, data.employee_id, shift, late) : 0

  const record = await prisma.$transaction(async (tx) => {
    const carried = await settlePendingFine(tx, data.employee_id)
    const record = await tx.attendanceRecord.create({
      data: {
        tenant_id:       tenantId,
        employee_id:     data.employee_id,
        shift_id:        data.shift_id,
        date:            today,
        check_in_at:     now,
        check_in_method: 'QR',
        is_late:         late.is_late,
        late_minutes:    late.late_minutes,
        is_absent:       late.is_absent,
        fine:            levelFine,
        carried_fine:    carried,
        gps_lat:         data.gps_lat,
        gps_lng:         data.gps_lng,
        is_outside_area: false,
        note:            dayRuleNote ?? (late.is_absent ? absentNote(now) : undefined),
        worked_on_holiday: dayRule.rule === 'OFF' && dayRule.source === 'HOLIDAY',
        worked_on_weekly_off: dayRule.rule === 'OFF' && dayRule.source === 'WEEKLY_OFF',
      },
    })
    if (shift && late.is_absent && shift.absent_fine) await schedulePendingFine(tx, data.employee_id, Number(shift.absent_fine))
    return record
  })
  await grantCompensationIfWorkedHoliday(tenantId, data.employee_id, dayRule, today)
  return record
}

export async function checkInScan(tenantId: string, data: {
  employee_id: string
  shift_id: string
  branch_id: string
  gps_lat?: number
  gps_lng?: number
}): Promise<{
  record: any; shift: any; branch: any
  late_level: 0 | 1 | 2; late_minutes: number; is_absent: boolean; fine: number; is_outside_area: boolean
}> {
  const branch = await prisma.branch.findFirst({
    where: { id: data.branch_id, tenant_id: tenantId, deleted_at: null },
  })
  if (!branch) throw new Error('BRANCH_NOT_FOUND')

  const shift = await prisma.shift.findFirst({
    where: { id: data.shift_id, tenant_id: tenantId, deleted_at: null },
  })
  if (!shift) throw new Error('SHIFT_NOT_FOUND')

  // ตรวจ GPS
  if (isGpsRequiredButMissing(branch, data)) throw new Error('GPS_REQUIRED')
  let is_outside_area = false
  if (branch.lat && branch.lng && data.gps_lat != null && data.gps_lng != null) {
    const radius = branch.gps_radius ?? 200
    const dist = haversineMeters(data.gps_lat, data.gps_lng, Number(branch.lat), Number(branch.lng))
    const geo = resolveGeoCheckIn(dist, radius, branch.geo_mode)
    if (geo.blocked) throw new Error('OUTSIDE_GEOFENCE')
    is_outside_area = geo.isOutsideArea
  }

  const today = getTodayBangkok()

  const existing = await prisma.attendanceRecord.findUnique({
    where: { employee_id_shift_id_date: { employee_id: data.employee_id, shift_id: data.shift_id, date: today } },
  })
  if (existing) throw new Error('ALREADY_CHECKED_IN')

  const now = new Date()
  const late = computeLateStatus(shift, dateToBangkokMins(now))
  const levelFine = await lateFineFor(tenantId, data.employee_id, shift, late)

  const { record, carried } = await prisma.$transaction(async (tx) => {
    const carried = await settlePendingFine(tx, data.employee_id)
    const record = await tx.attendanceRecord.create({
      data: {
        tenant_id: tenantId, employee_id: data.employee_id, shift_id: data.shift_id,
        date: today, check_in_at: now, check_in_method: 'QR',
        is_late: late.is_late, late_minutes: late.late_minutes, is_absent: late.is_absent,
        fine: levelFine, carried_fine: carried,
        gps_lat: data.gps_lat, gps_lng: data.gps_lng, is_outside_area,
        note: late.is_absent ? absentNote(now) : undefined,
      },
    })
    if (late.is_absent && shift.absent_fine) await schedulePendingFine(tx, data.employee_id, Number(shift.absent_fine))
    return { record, carried }
  })

  return {
    record,
    shift: { id: shift.id, name: shift.name, start_time: shift.start_time, end_time: shift.end_time },
    branch: { id: branch.id, name: branch.name },
    late_level: late.late_level, late_minutes: late.late_minutes, is_absent: late.is_absent,
    fine: levelFine + carried, is_outside_area,
  }
}

export async function checkInOffsite(tenantId: string, data: {
  employee_id: string
  gps_lat: number
  gps_lng: number
}) {
  const employee = await prisma.employee.findFirst({
    where: { id: data.employee_id, tenant_id: tenantId, deleted_at: null },
    select: { branch_id: true },
  })
  if (!employee) throw new Error('EMPLOYEE_NOT_FOUND')

  const detected = await autoDetectShift(tenantId, employee.branch_id, data.employee_id)
  if (!detected) throw new Error('NO_SHIFT_AVAILABLE')

  const { shift } = detected
  if ((shift as any).shift_type !== 'OFFSITE') throw new Error('NOT_OFFSITE_SHIFT')

  const now = new Date()
  const late = computeLateStatus(shift, dateToBangkokMins(now))
  const levelFine = await lateFineFor(tenantId, data.employee_id, shift, late)

  const today = getTodayBangkok()
  const { record, carried } = await prisma.$transaction(async (tx) => {
    const carried = await settlePendingFine(tx, data.employee_id)
    const record = await tx.attendanceRecord.create({
      data: {
        tenant_id:       tenantId,
        employee_id:     data.employee_id,
        shift_id:        shift.id,
        date:            today,
        check_in_at:     now,
        check_in_method: 'OFFSITE',
        is_late: late.is_late, late_minutes: late.late_minutes, is_absent: late.is_absent,
        fine: levelFine, carried_fine: carried,
        gps_lat:         data.gps_lat,
        gps_lng:         data.gps_lng,
        is_outside_area: false,
        note:            late.is_absent ? absentNote(now) : undefined,
      },
    })
    if (late.is_absent && shift.absent_fine) await schedulePendingFine(tx, data.employee_id, Number(shift.absent_fine))
    return { record, carried }
  })

  return {
    record,
    shift: { id: shift.id, name: shift.name, start_time: shift.start_time, end_time: shift.end_time },
    late_level: late.late_level, late_minutes: late.late_minutes, is_absent: late.is_absent,
    fine: levelFine + carried,
    gps_lat: data.gps_lat,
    gps_lng: data.gps_lng,
  }
}

export async function getOffsiteShifts(tenantId: string, branchId: string) {
  return prisma.shift.findMany({
    where: { tenant_id: tenantId, branch_id: branchId, shift_type: 'OFFSITE', is_active: true, deleted_at: null },
    select: { id: true, name: true, start_time: true, end_time: true },
    orderBy: { start_time: 'asc' },
  })
}

export async function checkOut(tenantId: string, data: {
  employee_id: string
  shift_id: string
}) {
  const today = getTodayBangkok()

  const record = await prisma.attendanceRecord.findUnique({
    where: { employee_id_shift_id_date: { employee_id: data.employee_id, shift_id: data.shift_id, date: today } },
  })
  if (!record) throw new Error('NOT_CHECKED_IN')
  if (record.check_out_at) throw new Error('ALREADY_CHECKED_OUT')

  return prisma.attendanceRecord.update({
    where: { id: record.id },
    data: { check_out_at: new Date() },
  })
}

export async function checkOutScan(tenantId: string, employeeId: string, branchId: string) {
  const today = getTodayBangkok()

  // หาทุก record วันนี้ที่ check-in แล้วยังไม่ check-out
  const openRecords = await prisma.attendanceRecord.findMany({
    where: {
      tenant_id:    tenantId,
      employee_id:  employeeId,
      date:         today,
      check_in_at:  { not: null },
      check_out_at: null,
    },
    include: { shift: { include: { branch: { select: { id: true, name: true } } } } },
    orderBy: { check_in_at: 'asc' },
  })

  if (openRecords.length === 0) throw new Error('NOT_CHECKED_IN')

  // เลือก record ที่ตรงกับ branch จาก QR ก่อน — ถ้าไม่มีให้ใช้ record ล่าสุด
  const record = openRecords.find(r => r.shift.branch_id === branchId) ?? openRecords[openRecords.length - 1]

  if (isBeforeMinCheckout(record.shift, record.date)) {
    throw new Error(`TOO_EARLY:${record.shift.min_checkout}`)
  }

  const updated = await prisma.attendanceRecord.update({
    where: { id: record.id },
    data:  { check_out_at: new Date() },
    include: { shift: { select: { id: true, name: true, start_time: true, end_time: true } } },
  })

  const workMinutes = Math.round(
    (new Date(updated.check_out_at!).getTime() - new Date(record.check_in_at!).getTime()) / 60000
  )

  return {
    record:     updated,
    shift:      updated.shift,
    branch:     record.shift.branch,
    workMinutes,
  }
}

export async function checkOutAuto(tenantId: string, employeeId: string) {
  const today = getTodayBangkok()

  const records = await prisma.attendanceRecord.findMany({
    where: {
      tenant_id:    tenantId,
      employee_id:  employeeId,
      date:         today,
      check_in_at:  { not: null },
      check_out_at: null,
    },
    include: { shift: true },
    orderBy: { check_in_at: 'asc' },
  })

  if (records.length === 0) throw new Error('NOT_CHECKED_IN')

  const record = records[records.length - 1]

  if (isBeforeMinCheckout(record.shift, record.date)) {
    throw new Error(`TOO_EARLY:${record.shift.min_checkout}`)
  }

  const updated = await prisma.attendanceRecord.update({
    where: { id: record.id },
    data:  { check_out_at: new Date() },
    include: { shift: { select: { id: true, name: true, start_time: true, end_time: true } } },
  })

  const checkInMs  = new Date(record.check_in_at!).getTime()
  const checkOutMs = new Date(updated.check_out_at!).getTime()
  const workMinutes = Math.round((checkOutMs - checkInMs) / 60000)

  return { record: updated, workMinutes }
}

export async function getTodayAttendance(tenantId: string, employeeId: string) {
  const today = getTodayBangkok()

  return prisma.attendanceRecord.findMany({
    where: { tenant_id: tenantId, employee_id: employeeId, date: today },
    include: { shift: { select: { id: true, name: true, start_time: true, end_time: true, min_checkout: true } } },
    orderBy: { check_in_at: 'asc' },
  })
}

export async function getEmployeeHistory(tenantId: string, employeeId: string, month?: string) {
  // month = 'YYYY-MM' → คืนทั้งเดือนนั้น (ไม่จำกัดจำนวน) เพื่อให้ dropdown เลือกเดือนย้อนหลังได้จริง
  // ไม่ส่ง month → คืนล่าสุด ~14 เดือน สำหรับ first paint + สร้างรายการเดือนใน dropdown
  const where: any = { tenant_id: tenantId, employee_id: employeeId }
  if (month && /^\d{4}-\d{2}$/.test(month)) {
    const [y, m] = month.split('-').map(Number)
    const start = new Date(Date.UTC(y, m - 1, 1))
    const end   = new Date(Date.UTC(y, m, 1))
    where.date = { gte: start, lt: end }
  }
  return prisma.attendanceRecord.findMany({
    where,
    include: { shift: { select: { id: true, name: true, start_time: true, end_time: true, fine_mode: true } } },
    orderBy: { date: 'desc' },
    ...(where.date ? {} : { take: 400 }),
  })
}

// วันเช็คอินแรกสุดของพนักงานแต่ละคน (employee_id → 'YYYY-MM-DD') — ใช้ตรวจสอบข้อมูล
// ย้อนหลังในหน้ารายงาน โดยนับตั้งแต่วันที่มีการใช้งานจริงในระบบ (แม่นกว่า hired_at ซึ่ง
// เป็นข้อมูลกรอกมือที่บางทีไม่ตรง/ไม่ได้กรอก)
export async function getFirstCheckinDates(tenantId: string, branchId?: string): Promise<Record<string, string>> {
  const rows = await prisma.attendanceRecord.groupBy({
    by: ['employee_id'],
    where: {
      tenant_id: tenantId,
      check_in_at: { not: null },
      ...(branchId ? { employee: employeeBranchWhere(branchId) } : {}),
    },
    _min: { date: true },
  })
  const out: Record<string, string> = {}
  for (const r of rows) if (r._min.date) out[r.employee_id] = r._min.date.toISOString().slice(0, 10)
  return out
}


// ── เช็คอิน/เช็คเอาต์ด้วยพิกัดแทนสแกน QR ─────────────────────────────────────────
// สำหรับคนที่สแกนไม่ได้ (กล้องสั่น/พัง) — ต้องมีสิทธิ์รายบุคคล (gps_checkin_enabled) และอยู่ในรัศมีสาขา
// "บังคับ" เสมอ ไม่ว่าสาขาจะตั้งโหมด WARN หรือ BLOCK (ไม่งั้นจะกลายเป็นช่องเช็คอินจากที่ไหนก็ได้)
export const GPS_MAX_ACCURACY_M = 100

// pure — เลือกสาขาที่พนักงานอยู่ในรัศมีจริง (ใกล้สุดก่อน) จากสาขาที่มีสิทธิ์เช็คอิน
export function pickBranchByGps(
  branches: { id: string; lat: unknown; lng: unknown; gps_radius: number | null }[],
  gps: { lat: number; lng: number; accuracy?: number | null },
): { branchId: string; distance: number } {
  if (gps.accuracy != null && gps.accuracy > GPS_MAX_ACCURACY_M) throw new Error('GPS_LOW_ACCURACY')
  const withCoords = branches.filter(b => b.lat != null && b.lng != null && Number(b.lat) !== 0 && Number(b.lng) !== 0)
  if (withCoords.length === 0) throw new Error('BRANCH_GPS_NOT_CONFIGURED')
  const inside = withCoords
    .map(b => ({ id: b.id, distance: Math.round(haversineMeters(gps.lat, gps.lng, Number(b.lat), Number(b.lng))), radius: b.gps_radius ?? 200 }))
    .filter(b => b.distance <= b.radius)
    .sort((a, b) => a.distance - b.distance)
  if (inside.length === 0) throw new Error('OUTSIDE_GEOFENCE')
  return { branchId: inside[0].id, distance: inside[0].distance }
}

export async function resolveGpsCheckinBranch(tenantId: string, employeeId: string, gps: { lat: number; lng: number; accuracy?: number | null }) {
  const employee = await prisma.employee.findFirst({
    where: { id: employeeId, tenant_id: tenantId, deleted_at: null },
    select: {
      gps_checkin_enabled: true,
      branch: { select: { id: true, lat: true, lng: true, gps_radius: true } },
      extra_branches: { select: { branch: { select: { id: true, lat: true, lng: true, gps_radius: true } } } },
    },
  })
  if (!employee) throw new Error('EMPLOYEE_NOT_FOUND')
  if (!employee.gps_checkin_enabled) throw new Error('GPS_CHECKIN_NOT_ALLOWED')
  const branches = [employee.branch, ...employee.extra_branches.map(e => e.branch)].filter(Boolean) as { id: string; lat: unknown; lng: unknown; gps_radius: number | null }[]
  return pickBranchByGps(branches, gps)
}
