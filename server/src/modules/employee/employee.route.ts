// server/src/modules/employee/employee.route.ts
import { FastifyInstance } from 'fastify'
import { tenantMiddleware } from '../../common/middleware/tenant'
import { requireRole }      from '../../common/middleware/rbac'
import { requirePermission, requirePermissionAny, requireRootAdmin } from '../../common/middleware/permission'
import { resolveDeptScope } from '../../common/middleware/deptScope'
import { ok, fail }         from '../../common/utils/response'
import { listEmployees, getEmployee, createEmployee, updateEmployee, deleteEmployee, bulkSetWeeklyOffMode, changeEmployeeStatus, getEmployeeStatusHistory, setEmployeeAdminAccess } from './employee.service'
import { logAudit, resolveActorName, WEB_ROLE_LABEL } from '../../common/utils/auditLog'
import { prisma } from '../../common/utils/prisma'

const TAG = 'Admin'

// สคีมาที่อยู่ใช้ร่วมกันทั้งที่อยู่ตามบัตร ปชช. และที่อยู่ปัจจุบัน
const ADDRESS_SCHEMA = {
  type: 'object',
  properties: {
    house: { type: 'string' }, road: { type: 'string' }, soi: { type: 'string' }, moo: { type: 'string' },
    sub: { type: 'string' }, district: { type: 'string' }, province: { type: 'string' }, zip: { type: 'string' },
  },
} as const

// ฟิลด์ "ข้อมูลส่วนตัว" เพิ่มเติม (feedback 2026-09-23) — ใช้ร่วมกันทั้ง POST/PATCH
const PERSONAL_INFO_PROPS = {
  prefix:      { type: 'string', description: 'คำนำหน้า (นาย/นาง/นางสาว)' },
  email:       { type: 'string' },
  id_card:     { type: 'string', description: 'เลขบัตรประชาชน' },
  birthdate:   { type: 'string', description: 'YYYY-MM-DD' },
  blood_type:  { type: 'string' },
  phone_alt:   { type: 'string', description: 'เบอร์ติดต่อสำรอง' },
  emergency_contacts: {
    type: 'array', description: 'ผู้ติดต่อฉุกเฉิน',
    items: { type: 'object', properties: { name: { type: 'string' }, relation: { type: 'string' }, phone: { type: 'string' } } },
  },
  address_id:      { ...ADDRESS_SCHEMA, description: 'ที่อยู่ตามบัตรประชาชน' },
  address_current: { ...ADDRESS_SCHEMA, description: 'ที่อยู่ปัจจุบัน — ไม่ส่ง/null = เหมือนที่อยู่ตามบัตรประชาชน' },
  educations: {
    type: 'array', description: 'ประวัติการศึกษา',
    items: { type: 'object', properties: { level: { type: 'string' }, institution: { type: 'string' }, field: { type: 'string' }, year: { type: 'string' } } },
  },
  skills: {
    type: 'array', description: 'ทักษะ',
    items: { type: 'object', properties: { name: { type: 'string' }, level: { type: 'string' } } },
  },
  emp_type: { type: 'string', description: 'ประเภทพนักงาน (ประจำ/พาร์ทไทม์/สัญญาจ้าง/ฝึกงาน) — คนละเรื่องกับ employee_status_type_id' },
  salary:   { type: 'number' },
  notes:    { type: 'string' },
} as const

export async function employeeRoutes(app: FastifyInstance) {
  // GET /api/v1/admin/employees?branchId=
  app.get('/employees', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'DEPT_HEAD'), requirePermissionAny([
      { feature: 'employee', action: 'view' },
      { feature: 'report_branch', action: 'view' }, { feature: 'report_employee', action: 'view' },
      { feature: 'report_executive', action: 'view' }, { feature: 'report_checkin', action: 'view' },
    ]), resolveDeptScope],
    schema: {
      tags: [TAG],
      summary: 'ดูรายการพนักงานทั้งหมด (กรองตาม branchId ได้ — DEPT_HEAD เห็นแค่แผนกที่ดูแล)',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        properties: { branchId: { type: 'string' }, includeInactive: { type: 'boolean' } },
      },
    },
  }, async (req: any) => {
    const employees = await listEmployees(req.tenantId, req.query.branchId, req.query.includeInactive, req.scopedEmployeeIds)
    return ok(employees)
  })

  // GET /api/v1/admin/employees/:id
  app.get('/employees/:id', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'DEPT_HEAD'), requirePermission('employee', 'view'), resolveDeptScope],
    schema: {
      tags: [TAG],
      summary: 'ดูข้อมูลพนักงานตาม ID (DEPT_HEAD เข้าได้แค่แผนกที่ดูแล)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    if (req.scopedEmployeeIds && !req.scopedEmployeeIds.includes(req.params.id)) {
      return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพนักงาน'))
    }
    const employee = await getEmployee(req.tenantId, req.params.id)
    if (!employee) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพนักงาน'))
    return ok(employee)
  })

  // POST /api/v1/admin/employees
  app.post('/employees', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('employee', 'add')],
    schema: {
      tags: [TAG],
      summary: 'เพิ่มพนักงานใหม่ (รหัสพนักงานถูกสร้างอัตโนมัติ)',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['branch_id', 'first_name', 'last_name'],
        properties: {
          branch_id:   { type: 'string' },
          first_name:  { type: 'string' },
          last_name:   { type: 'string' },
          nickname:    { type: 'string' },
          department:  { type: 'string' },
          phone:       { type: 'string' },
          hired_at:    { type: 'string', description: 'YYYY-MM-DD' },
          position_id: { type: 'string', description: 'ตำแหน่งในผังองค์กร (ใหม่, ใช้คู่กับ department เดิม)' },
          employee_status_type_id: { type: 'string', description: 'สถานะพนักงาน (ประจำ/ชั่วคราว/...) — กำหนดโควต้าวันหยุดต่อเดือน' },
          checkin_exempt: { type: 'boolean', description: 'ไม่ต้องเช็คอิน (เช่น ผู้บริหาร) — ไม่นับ ยังไม่เช็ค/ขาด/สาย' },
          extra_branch_ids: { type: 'array', items: { type: 'string' }, description: 'สาขาเสริม นอกเหนือจาก branch_id (สาขาหลัก) — เช็คอิน/ปรากฏในรายงานของสาขาเหล่านี้ได้ด้วย' },
          ...PERSONAL_INFO_PROPS,
        },
      },
    },
  }, async (req: any, reply) => {
    try {
      const employee = await createEmployee(req.tenantId, req.body)
      const actorName = await resolveActorName(req.userId)
      const fullName = `${employee.first_name} ${employee.last_name}`
      logAudit({
        tenantId: req.tenantId, branchId: employee.branch_id, actorName,
        action: 'EMPLOYEE_CREATED', entityName: fullName,
        message: `${actorName} เพิ่มพนักงาน ${fullName} (${employee.employee_code})`,
      })
      return reply.code(201).send(ok(employee, 'เพิ่มพนักงานสำเร็จ'))
    } catch (e: any) {
      if (e.message === 'LIMIT_REACHED') return reply.code(409).send(fail('LIMIT_REACHED', 'จำนวนพนักงานเต็มตามแพ็กเกจแล้ว — ติดต่อผู้ดูแลระบบเพื่อขยายแพ็กเกจ'))
      throw e
    }
  })

  // PATCH /api/v1/admin/employees/:id
  app.patch('/employees/:id', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('employee', 'edit')],
    schema: {
      tags: [TAG],
      summary: 'แก้ไขข้อมูลพนักงาน',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object',
        properties: {
          branch_id:    { type: 'string' },
          first_name:   { type: 'string' },
          last_name:    { type: 'string' },
          nickname:     { type: 'string' },
          department:   { type: 'string' },
          phone:        { type: 'string' },
          hired_at:     { type: 'string', description: 'YYYY-MM-DD' },
          line_user_id: { type: 'string' },
          is_active:    { type: 'boolean' },
          weekly_off_mode: { type: 'string', enum: ['WEEKLY', 'MONTHLY_BATCH'] },
          default_shift_id: { type: ['string', 'null'] },
          pending_fine: { type: 'number', description: 'ค่าปรับขาดที่ยกมา — แอดมินปรับมือได้ เช่น ยกเลิก/แก้' },
          position_id: { type: ['string', 'null'] },
          employee_status_type_id: { type: ['string', 'null'] },
          booking_enabled_override: { type: ['boolean', 'null'], description: 'override สิทธิ์จองวันหยุดรายคน — null = inherit จากตำแหน่ง/แผนก/…/กลุ่ม' },
          leave_enabled_override:   { type: ['boolean', 'null'], description: 'override สิทธิ์การลารายคน — null = inherit' },
          late_fine_enabled_override: { type: ['boolean', 'null'], description: 'override การปรับเงินเมื่อเช็คอินสายรายคน — null = inherit' },
          absent_fine_enabled_override: { type: ['boolean', 'null'], description: 'override การปรับเงินเมื่อขาดงานรายคน — null = inherit' },
          checkin_exempt:           { type: 'boolean', description: 'ไม่ต้องเช็คอิน (เช่น ผู้บริหาร) — ไม่นับ ยังไม่เช็ค/ขาด/สาย' },
          offsite_checkin_enabled:  { type: 'boolean', description: 'สิทธิ์เช็คอินนอกสถานที่รายคน — default false ต้องแอดมินเปิดให้เอง (ไม่มี cascade)' },
          gps_checkin_enabled:      { type: 'boolean', description: 'สิทธิ์เช็คอิน/เช็คเอาต์ด้วยพิกัดแทนสแกน QR รายคน — default false (ต้องอยู่ในรัศมีสาขา)' },
          photo_url:    { type: ['string', 'null'], description: 'URL รูปโปรไฟล์ (อัปโหลดผ่าน Cloudinary ฝั่ง client)' },
          extra_branch_ids: { type: 'array', items: { type: 'string' }, description: 'สาขาเสริม นอกเหนือจาก branch_id (สาขาหลัก) — ไม่ส่ง = ไม่แตะ, ส่ง [] = ล้างทั้งหมด' },
          ...PERSONAL_INFO_PROPS,
        },
      },
    },
  }, async (req: any, reply) => {
    const employee = await updateEmployee(req.tenantId, req.params.id, req.body)
    if (!employee) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพนักงาน'))
    const actorName = await resolveActorName(req.userId)
    const fullName = `${employee.first_name} ${employee.last_name}`
    logAudit({
      tenantId: req.tenantId, branchId: employee.branch_id, actorName,
      action: 'EMPLOYEE_UPDATED', entityName: fullName,
      message: `${actorName} แก้ไขข้อมูลพนักงาน ${fullName} (${employee.employee_code})`,
    })
    return ok(employee, 'อัปเดตพนักงานสำเร็จ')
  })

  // PATCH /api/v1/admin/employees/bulk-weekly-off-mode — ตั้งค่าโหมดจองวันหยุดทั้งแผนกในคราวเดียว
  app.patch('/employees/bulk-weekly-off-mode', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('employee', 'edit')],
    schema: {
      tags: [TAG],
      summary: 'ตั้งค่า weekly_off_mode ให้พนักงานทั้งแผนกในคราวเดียว',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['department', 'mode'],
        properties: {
          department: { type: 'string' },
          mode:       { type: 'string', enum: ['WEEKLY', 'MONTHLY_BATCH'] },
        },
      },
    },
  }, async (req: any) => {
    const count = await bulkSetWeeklyOffMode(req.tenantId, req.body.department, req.body.mode)
    return ok({ count }, `อัปเดต ${count} คนสำเร็จ`)
  })

  // PATCH /api/v1/admin/employees/:id/status — เปลี่ยนสถานะบัญชีพนักงาน (บังคับระบุหมายเหตุ)
  app.patch('/employees/:id/status', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('employee', 'edit')],
    schema: {
      tags: [TAG],
      summary: 'เปลี่ยนสถานะบัญชีพนักงาน (ต้องระบุหมายเหตุทุกครั้ง) — บันทึกประวัติด้วย',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object',
        required: ['status', 'reason'],
        properties: {
          status: { type: 'string', enum: ['ACTIVE', 'INACTIVE', 'RESIGNED', 'TERMINATED'] },
          reason: { type: 'string', minLength: 1 },
          effective_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'วันที่มีผล (วันทำงานสุดท้าย) ย้อนหลังได้ ไม่เกินวันนี้ — ใช้กับสถานะที่ไม่ใช่ ACTIVE ไม่ส่ง = วันนี้' },
        },
      },
    },
  }, async (req: any, reply) => {
    let employee
    try {
      employee = await changeEmployeeStatus(req.tenantId, req.params.id, {
        to_status: req.body.status, reason: req.body.reason, changed_by: req.userId, effective_date: req.body.effective_date,
      })
    } catch (e: any) {
      if (e.message === 'INVALID_EFFECTIVE_DATE') return reply.code(400).send(fail('INVALID_EFFECTIVE_DATE', 'วันที่มีผลต้องไม่เกินวันนี้'))
      throw e
    }
    if (!employee) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพนักงาน'))
    return ok(employee, 'เปลี่ยนสถานะสำเร็จ')
  })

  // PATCH /api/v1/admin/employees/:id/admin-access — ให้/ถอนสิทธิ์เข้าเว็บแอดมิน
  // — จำกัดเฉพาะ root admin (feedback 2026-09-28 "คนที่จะแบ่งสิทธิ์ได้ต้องเป็น
  // ผู้ดูแลระบบ") เดิม ADMIN/MANAGER ทุกคนแก้ role ของคนอื่นได้ รวมถึงยกระดับ
  // เป็น ADMIN เองก็ได้ — เข้มกว่า requirePermission ธรรมดาเพราะเป็นการยกระดับ
  // สิทธิ์คนอื่น ไม่ใช่แค่แก้ข้อมูลทั่วไป (เหมือนกับหน้า "ผู้ใช้งานเว็บ" เดิมที่ทำ
  // ไว้แบบนี้อยู่แล้วใน tenant.route.ts)
  app.patch('/employees/:id/admin-access', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('employee', 'edit'), requireRootAdmin()],
    schema: {
      tags: [TAG],
      summary: 'ให้/ถอนสิทธิ์เข้าเว็บแอดมินของพนักงาน — role=null ถอนสิทธิ์, มี role ครั้งแรกต้องส่ง email เพื่อสร้างบัญชี (ได้รหัสชั่วคราวกลับมา)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object',
        required: ['role'],
        properties: {
          role:           { type: ['string', 'null'], enum: ['ADMIN', 'MANAGER', 'EXECUTIVE', 'DEPT_HEAD', null] },
          email:          { type: 'string', minLength: 1 }, // ใช้เป็น login identifier — ไม่บังคับรูปแบบอีเมล เป็น username ล้วนก็ได้ (feedback 2026-09-14)
          department_ids: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  }, async (req: any, reply) => {
    const r = await setEmployeeAdminAccess(req.tenantId, req.params.id, {
      role: req.body.role ?? null,
      email: req.body.email,
      department_ids: req.body.department_ids,
    })
    if ('notFound' in r)       return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพนักงาน'))
    if ('needEmail' in r)      return reply.code(400).send(fail('EMAIL_REQUIRED', 'ต้องกรอกอีเมลเพื่อสร้างบัญชีแอดมิน'))
    if ('duplicateEmail' in r) return reply.code(409).send(fail('DUPLICATE_EMAIL', 'อีเมลนี้มีบัญชีอยู่แล้ว'))
    const emp = await prisma.employee.findFirst({
      where: { id: req.params.id, tenant_id: req.tenantId },
      select: { first_name: true, last_name: true, employee_code: true, branch_id: true },
    })
    if (emp) {
      const actorName = await resolveActorName(req.userId)
      const fullName = `${emp.first_name} ${emp.last_name}`
      const role = req.body.role ?? null
      logAudit({
        tenantId: req.tenantId, branchId: emp.branch_id, actorName,
        action: role === null ? 'WEB_USER_DELETED' : r.temp_password ? 'WEB_USER_CREATED' : 'WEB_USER_UPDATED',
        entityName: fullName,
        message: role === null
          ? `${actorName} ถอนสิทธิ์เข้าเว็บแอดมินของ ${fullName} (${emp.employee_code})`
          : `${actorName} ${r.temp_password ? 'ให้สิทธิ์เข้าเว็บแอดมิน' : 'เปลี่ยนสิทธิ์เข้าเว็บแอดมิน'}ของ ${fullName} (${emp.employee_code}) เป็น${WEB_ROLE_LABEL[role] ?? role}`,
      })
    }
    return ok(r, r.temp_password ? 'สร้างบัญชีแอดมินให้พนักงานแล้ว' : 'อัปเดตสิทธิ์แล้ว')
  })

  // GET /api/v1/admin/employees/:id/status-history — ประวัติการเปลี่ยนสถานะ
  app.get('/employees/:id/status-history', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE'), requirePermission('employee', 'view')],
    schema: {
      tags: [TAG],
      summary: 'ดูประวัติการเปลี่ยนสถานะบัญชีพนักงาน',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
    },
  }, async (req: any) => {
    return ok(await getEmployeeStatusHistory(req.tenantId, req.params.id))
  })

  // GET /api/v1/admin/employees/:id/profile (Employee self profile via LIFF)
  app.get('/employees/profile', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ดูข้อมูลตัวเองผ่าน lineUserId (LIFF)',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        required: ['employeeId'],
        properties: { employeeId: { type: 'string' } },
      },
    },
  }, async (req: any, reply) => {
    const { prisma } = await import('../../common/utils/prisma')
    const employee = await prisma.employee.findFirst({
      where: { id: (req.query as any).employeeId, tenant_id: req.tenantId || undefined, deleted_at: null },
      include: { branch: { select: { id: true, name: true } } },
    })
    if (!employee) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'ไม่พบพนักงาน' } })
    return { success: true, data: employee }
  })

  // DELETE /api/v1/admin/employees/:id/line — reset LINE binding
  app.delete('/employees/:id/line', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('employee', 'edit')],
    schema: {
      tags: [TAG],
      summary: 'ยกเลิกการผูก Line account ของพนักงาน (reset)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    const { prisma } = await import('../../common/utils/prisma')
    const employee = await prisma.employee.findFirst({
      where: { id: req.params.id, tenant_id: req.tenantId, deleted_at: null },
    })
    if (!employee) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพนักงาน'))
    await prisma.employee.update({ where: { id: employee.id }, data: { line_user_id: null } })
    return ok(null, 'ยกเลิกการผูก Line สำเร็จ')
  })

  // DELETE /api/v1/admin/employees/:id
  app.delete('/employees/:id', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('employee', 'delete')],
    schema: {
      tags: [TAG],
      summary: 'ลบพนักงาน (soft delete)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    // ต้องดึงข้อมูลพนักงานไว้ก่อนลบ — deleteEmployee คืนแค่ true/false ไม่มีชื่อ/สาขา
    // ให้ log แล้ว (soft delete — เลย query ได้ปกติก่อนเรียก)
    const before = await getEmployee(req.tenantId, req.params.id)
    const deleted = await deleteEmployee(req.tenantId, req.params.id)
    if (!deleted) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพนักงาน'))
    if (before) {
      const actorName = await resolveActorName(req.userId)
      const fullName = `${before.first_name} ${before.last_name}`
      logAudit({
        tenantId: req.tenantId, branchId: before.branch_id, actorName,
        action: 'EMPLOYEE_DELETED', entityName: fullName,
        message: `${actorName} ลบพนักงาน ${fullName} (${before.employee_code})`,
      })
    }
    return ok(null, 'ลบพนักงานสำเร็จ')
  })
}
