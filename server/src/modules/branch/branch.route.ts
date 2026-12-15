// server/src/modules/branch/branch.route.ts
import { FastifyInstance } from 'fastify'
import { tenantMiddleware } from '../../common/middleware/tenant'
import { requireRole }      from '../../common/middleware/rbac'
import { requirePermission, requirePermissionAny } from '../../common/middleware/permission'
import { ok, fail }         from '../../common/utils/response'
import { listBranches, getBranch, createBranch, updateBranch, deleteBranch } from './branch.service'
import { generateBranchQR } from '../shift/shift.service'

const TAG = 'Admin'

export async function branchRoutes(app: FastifyInstance) {
  // GET /api/v1/admin/branches
  app.get('/branches', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE'), requirePermissionAny([
      { feature: 'branch', action: 'view' },
      { feature: 'report_branch', action: 'view' }, { feature: 'report_executive', action: 'view' },
      { feature: 'report_holiday', action: 'view' }, { feature: 'report_checkin', action: 'view' },
    ])],
    schema: {
      tags: [TAG],
      summary: 'ดูรายการสาขาทั้งหมดของ tenant',
      security: [{ oauth2: [] }],
    },
  }, async (req, reply) => {
    const branches = await listBranches(req.tenantId)
    return ok(branches)
  })

  // GET /api/v1/admin/branches/:id
  app.get('/branches/:id', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE'), requirePermission('branch', 'view')],
    schema: {
      tags: [TAG],
      summary: 'ดูข้อมูลสาขาตาม ID',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    const branch = await getBranch(req.tenantId, req.params.id)
    if (!branch) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบสาขา'))
    return ok(branch)
  })

  // POST /api/v1/admin/branches
  app.post('/branches', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('branch', 'add')],
    schema: {
      tags: [TAG],
      summary: 'สร้างสาขาใหม่',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['name'],
        properties: {
          name:       { type: 'string' },
          branch_code: { type: 'string', maxLength: 20, description: 'รหัสสาขา — ไม่ส่ง = ระบบรันให้ (BR001...)' },
          location:   { type: 'string' },
          lat:        { type: 'number' },
          lng:        { type: 'number' },
          gps_radius: { type: 'number', description: 'รัศมียอมรับ (เมตร) default 200' },
          geo_mode:   { type: 'string', enum: ['WARN', 'BLOCK'], description: 'WARN=แจ้งเตือน, BLOCK=บล็อค' },
          require_location_for_scan: { type: 'boolean', description: 'พนักงานต้องอนุญาตตำแหน่งก่อนเปิดสแกน QR' },
          booking_enabled: { type: ['boolean', 'null'], description: 'null = inherit จากกลุ่ม' },
          leave_enabled:   { type: ['boolean', 'null'], description: 'null = inherit จากกลุ่ม' },
          late_fine_enabled: { type: ['boolean', 'null'], description: 'ปรับเงินเมื่อเช็คอินสายไหม — null = inherit จากกลุ่ม' },
          absent_fine_enabled: { type: ['boolean', 'null'], description: 'ปรับเงินเมื่อขาดงานไหม — null = inherit จากกลุ่ม' },
          monthly_total_cap: { type: ['integer', 'null'], minimum: 1, maximum: 62, description: 'เพดานรวมหยุดจอง+พักร้อน/เดือน/คนของสาขา — null = ใช้ค่าของบริษัท' },
          saturday_rule:   { type: ['string', 'null'], enum: ['WORK', 'OFF', 'OFFSITE', null], description: 'null = inherit จากกลุ่ม' },
          sunday_rule:     { type: ['string', 'null'], enum: ['WORK', 'OFF', 'OFFSITE', null] },
          booking_quota:   { type: ['integer', 'null'], minimum: 0, maximum: 31, description: 'จองวันหยุด/เดือน · null = inherit' },
        },
      },
    },
  }, async (req: any, reply) => {
    try {
      const branch = await createBranch(req.tenantId, req.body)
      return reply.code(201).send(ok(branch, 'สร้างสาขาสำเร็จ'))
    } catch (e: any) {
      if (e.message === 'BRANCH_CODE_DUPLICATE') return reply.code(409).send(fail('BRANCH_CODE_DUPLICATE', 'รหัสสาขานี้ถูกใช้แล้ว — ใช้รหัสอื่น'))
      if (e.message === 'LIMIT_REACHED') return reply.code(409).send(fail('LIMIT_REACHED', 'จำนวนสาขาเต็มตามแพ็กเกจแล้ว — ติดต่อผู้ดูแลระบบเพื่อขยายแพ็กเกจ'))
      throw e
    }
  })

  // PATCH /api/v1/admin/branches/:id
  app.patch('/branches/:id', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('branch', 'edit')],
    schema: {
      tags: [TAG],
      summary: 'แก้ไขข้อมูลสาขา',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object',
        properties: {
          name:       { type: 'string' },
          branch_code: { type: 'string', maxLength: 20, description: 'รหัสสาขา — ไม่ส่ง = ระบบรันให้ (BR001...)' },
          location:   { type: 'string' },
          lat:        { type: 'number' },
          lng:        { type: 'number' },
          gps_radius: { type: 'number' },
          geo_mode:   { type: 'string', enum: ['WARN', 'BLOCK'] },
          require_location_for_scan: { type: 'boolean' },
          is_active:  { type: 'boolean' },
          booking_enabled: { type: ['boolean', 'null'] },
          leave_enabled:   { type: ['boolean', 'null'] },
          late_fine_enabled: { type: ['boolean', 'null'] },
          absent_fine_enabled: { type: ['boolean', 'null'] },
          monthly_total_cap: { type: ['integer', 'null'], minimum: 1, maximum: 62 },
          saturday_rule:   { type: ['string', 'null'], enum: ['WORK', 'OFF', 'OFFSITE', null] },
          sunday_rule:     { type: ['string', 'null'], enum: ['WORK', 'OFF', 'OFFSITE', null] },
          booking_quota:   { type: ['integer', 'null'], minimum: 0, maximum: 31 },
        },
      },
    },
  }, async (req: any, reply) => {
    let branch
    try { branch = await updateBranch(req.tenantId, req.params.id, req.body) }
    catch (e: any) {
      if (e.message === 'BRANCH_CODE_DUPLICATE') return reply.code(409).send(fail('BRANCH_CODE_DUPLICATE', 'รหัสสาขานี้ถูกใช้แล้ว — ใช้รหัสอื่น'))
      throw e
    }
    if (!branch) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบสาขา'))
    return ok(branch, 'อัปเดตสาขาสำเร็จ')
  })

  // GET /api/v1/admin/branches/:id/qr  — QR ถาวรต่อสาขา (ไม่มีวันหมดอายุ)
  app.get('/branches/:id/qr', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE'), requirePermission('branch', 'view')],
    schema: {
      tags: [TAG],
      summary: 'สร้าง QR payload ถาวรสำหรับสาขา — พนักงานสแกนแล้วระบบ auto-detect กะจากเวลา',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    try {
      const result = await generateBranchQR(req.tenantId, req.params.id)
      return ok(result)
    } catch (e: any) {
      if (e.message === 'BRANCH_NOT_FOUND') return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบสาขา'))
      throw e
    }
  })

  // DELETE /api/v1/admin/branches/:id
  app.delete('/branches/:id', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('branch', 'delete')],
    schema: {
      tags: [TAG],
      summary: 'ลบสาขา (soft delete)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    const result = await deleteBranch(req.tenantId, req.params.id)
    if (result.employeeCount !== undefined) {
      // มีพนักงาน/กะทำงานผูกอยู่ — ไม่ลบ ให้แอดมินย้ายออกก่อน (ดู comment ที่ deleteBranch)
      const parts: string[] = []
      if (result.employeeCount > 0) parts.push(`พนักงาน ${result.employeeCount} คน`)
      if (result.shiftCount! > 0) parts.push(`กะทำงาน ${result.shiftCount} กะ`)
      return reply.code(409).send(fail('HAS_DEPENDENTS', `ลบไม่ได้ — ยังมี${parts.join(' และ ')}สังกัดสาขานี้อยู่ ย้ายออกก่อนแล้วค่อยลบ`))
    }
    if (!result.ok) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบสาขา'))
    return ok(null, 'ลบสาขาสำเร็จ')
  })
}
