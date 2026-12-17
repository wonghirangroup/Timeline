// server/src/modules/ot/ot.service.ts
import { prisma } from '../../common/utils/prisma'
import { nextRequestNo } from '../../common/utils/requestNo'
import { employeeBranchWhere } from '../employee/employee.service'

// scopedEmployeeIds: undefined = ไม่ scope, array = DEPT_HEAD จำกัดแค่คนในแผนกที่ดูแล
export async function listOtRequests(tenantId: string, filters: {
  employeeId?: string
  status?: string
  branchId?: string
  scopedEmployeeIds?: string[]
}) {
  const employeeFilter = filters.scopedEmployeeIds
    ? (filters.employeeId
        ? (filters.scopedEmployeeIds.includes(filters.employeeId) ? { employee_id: filters.employeeId } : { employee_id: '__none__' })
        : { employee_id: { in: filters.scopedEmployeeIds } })
    : (filters.employeeId ? { employee_id: filters.employeeId } : {})

  return prisma.otRequest.findMany({
    where: {
      ...(tenantId ? { tenant_id: tenantId } : {}),
      ...employeeFilter,
      ...(filters.status     ? { status: filters.status as any }   : {}),
      ...(filters.branchId   ? { employee: employeeBranchWhere(filters.branchId) } : {}),
    },
    include: {
      employee: {
        select: { id: true, first_name: true, last_name: true, employee_code: true,
          branch: { select: { id: true, name: true } } },
      },
    },
    orderBy: { created_at: 'desc' },
  })
}

export async function createOtRequest(
  tenantId: string,
  data: {
    employee_id: string
    date: string
    start_time: string
    end_time: string
    hours: number
    reason?: string
  },
) {
  return prisma.otRequest.create({
    data: {
      tenant_id:   tenantId,
      request_no:  await nextRequestNo(tenantId, 'OT'),
      employee_id: data.employee_id,
      date:        new Date(data.date),
      start_time:  data.start_time,
      end_time:    data.end_time,
      hours:       data.hours,
      reason:      data.reason,
    },
  })
}

export async function approveOtRequest(tenantId: string, id: string, reviewerId: string, scopedEmployeeIds?: string[]) {
  const count = await prisma.otRequest.updateMany({
    where: { id, ...(tenantId ? { tenant_id: tenantId } : {}), status: 'PENDING', ...(scopedEmployeeIds ? { employee_id: { in: scopedEmployeeIds } } : {}) },
    data: { status: 'APPROVED', reviewed_by: reviewerId, reviewed_at: new Date() },
  })
  return count.count > 0
}

export async function rejectOtRequest(
  tenantId: string,
  id: string,
  reviewerId: string,
  reject_note?: string,
  scopedEmployeeIds?: string[],
) {
  const count = await prisma.otRequest.updateMany({
    where: { id, ...(tenantId ? { tenant_id: tenantId } : {}), status: 'PENDING', ...(scopedEmployeeIds ? { employee_id: { in: scopedEmployeeIds } } : {}) },
    data: { status: 'REJECTED', reviewed_by: reviewerId, reviewed_at: new Date(), reject_note },
  })
  return count.count > 0
}

// แอดมิน/หัวหน้าแผนกเพิ่ม OT แทนพนักงาน — status APPROVED = บันทึกว่าอนุมัติแล้วเลย (ลงชื่อผู้อนุมัติ+เวลา)
// scopedEmployeeIds: DEPT_HEAD เพิ่มได้เฉพาะคนในแผนกที่ดูแล
export async function createOtRequestByAdmin(
  tenantId: string,
  reviewerId: string,
  data: { employee_id: string; date: string; start_time: string; end_time: string; hours: number; reason?: string; status?: 'PENDING' | 'APPROVED' },
  scopedEmployeeIds?: string[],
) {
  if (scopedEmployeeIds && !scopedEmployeeIds.includes(data.employee_id)) throw new Error('EMPLOYEE_NOT_FOUND')
  const employee = await prisma.employee.findFirst({
    where: { id: data.employee_id, tenant_id: tenantId, deleted_at: null },
    select: { id: true },
  })
  if (!employee) throw new Error('EMPLOYEE_NOT_FOUND')
  const approved = data.status === 'APPROVED'
  return prisma.otRequest.create({
    data: {
      tenant_id:   tenantId,
      request_no:  await nextRequestNo(tenantId, 'OT'),
      employee_id: data.employee_id,
      date:        new Date(data.date + 'T00:00:00.000Z'),
      start_time:  data.start_time,
      end_time:    data.end_time,
      hours:       data.hours,
      reason:      data.reason || null,
      status:      approved ? 'APPROVED' : 'PENDING',
      ...(approved ? { reviewed_by: reviewerId, reviewed_at: new Date() } : {}),
    },
  })
}
