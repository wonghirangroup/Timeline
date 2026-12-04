// server/src/modules/leave/leave-balance.service.ts
import { prisma } from '../../common/utils/prisma'
import { recordVacationChange } from './vacation-notice.service'

export async function listLeaveBalances(tenantId: string, filters: {
  employeeId?: string
  year?: number
}) {
  const year = filters.year ?? new Date().getFullYear()
  return prisma.leaveBalance.findMany({
    where: {
      ...(tenantId ? { tenant_id: tenantId } : {}),
      year,
      ...(filters.employeeId ? { employee_id: filters.employeeId } : {}),
    },
    include: {
      employee: {
        select: { id: true, first_name: true, last_name: true, employee_code: true,
          branch: { select: { id: true, name: true } } },
      },
      custom_type: { select: { id: true, name: true, color: true } },
    },
    orderBy: [{ employee_id: 'asc' }, { leave_type: 'asc' }],
  })
}

type LeaveTypeEnum = 'SICK' | 'PERSONAL' | 'VACATION' | 'MATERNITY' | 'COMPENSATE' | 'OTHER'

export async function upsertLeaveBalance(
  tenantId: string,
  data: { employee_id: string; leave_type: LeaveTypeEnum; year: number; total_days: number; custom_type_id?: string | null },
  actorUserId?: string, // แอดมินที่แก้ — ใช้สร้างรายการแจ้งพนักงานเมื่อพักร้อนเพิ่ม
) {
  const custom_type_id = data.leave_type === 'OTHER' ? (data.custom_type_id ?? null) : null
  const existing = await prisma.leaveBalance.findFirst({
    where: { employee_id: data.employee_id, leave_type: data.leave_type, custom_type_id, year: data.year },
  })
  const saved = existing
    ? await prisma.leaveBalance.update({ where: { id: existing.id }, data: { total_days: data.total_days } })
    : await prisma.leaveBalance.create({
        data: { tenant_id: tenantId, employee_id: data.employee_id, leave_type: data.leave_type, custom_type_id, year: data.year, total_days: data.total_days },
      })
  if (data.leave_type === 'VACATION') {
    await recordVacationChange(tenantId, data.employee_id, data.year, data.total_days - (existing?.total_days ?? 0), actorUserId)
  }
  return saved
}

// batch upsert — ใช้สำหรับ apply default / seniority ให้หลายคนพร้อมกัน
export async function batchUpsertLeaveBalances(
  tenantId: string,
  items: { employee_id: string; leave_type: LeaveTypeEnum; year: number; total_days: number; custom_type_id?: string | null }[],
  actorUserId?: string,
) {
  for (const item of items) await upsertLeaveBalance(tenantId, item, actorUserId)
  return { count: items.length }
}

// ดึงพนักงานทุกคนพร้อม balance ทุก type รวมเป็น 1 record ต่อพนักงาน
export async function listEmployeesWithBalances(tenantId: string, year: number) {
  const employees = await prisma.employee.findMany({
    where: { tenant_id: tenantId, deleted_at: null, is_active: true },
    include: {
      branch: { select: { id: true, name: true } },
      leave_balances: { where: { year } },
    },
    orderBy: [{ branch_id: 'asc' }, { first_name: 'asc' }],
  })

  return employees.map(emp => {
    const bal = (type: LeaveTypeEnum) => {
      const b = emp.leave_balances.find(lb => lb.leave_type === type)
      return { total: b?.total_days ?? 0, used: b?.used_days ?? 0 }
    }
    return {
      employee_id:   emp.id,
      employee_code: emp.employee_code,
      full_name:     `${emp.first_name} ${emp.last_name}`,
      nickname:      emp.nickname ?? emp.first_name,
      photo_url:     emp.photo_url,
      branch_id:     emp.branch_id,
      branch_name:   emp.branch.name,
      hired_at:      emp.hired_at,
      sick:          bal('SICK'),
      personal:      bal('PERSONAL'),
      vacation:      bal('VACATION'),
      maternity:     bal('MATERNITY'),
      compensate:    bal('COMPENSATE'),
    }
  })
}
