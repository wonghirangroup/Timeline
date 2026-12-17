// server/src/modules/ot/ot.route.ts
import { FastifyInstance } from 'fastify'
import { tenantMiddleware } from '../../common/middleware/tenant'
import { requireFeature }   from '../../common/middleware/feature'
import { requireRole }      from '../../common/middleware/rbac'
import { requirePermission, requirePermissionAny } from '../../common/middleware/permission'
import { resolveDeptScope } from '../../common/middleware/deptScope'
import { ok, fail }         from '../../common/utils/response'
import { listOtRequests, createOtRequest, createOtRequestByAdmin, approveOtRequest, rejectOtRequest } from './ot.service'
import { notifyAdminsLine } from '../notifications/line-push.service'

// endpoint ฝั่ง LIFF ต้องใช้ req.employeeId (จาก JWT ที่ verify แล้วใน
// tenantMiddleware) เสมอ ห้ามเชื่อ employee_id/employeeId ที่ client ส่งมาตรงๆ —
// ไม่งั้นพนักงานคนหนึ่งจะยื่น/ดู OT แทนคนอื่นได้
function requireOwnEmployeeId(req: any, reply: any): boolean {
  if (!req.employeeId) {
    reply.code(401).send(fail('UNAUTHORIZED', 'ไม่พบตัวตนพนักงานจาก session'))
    return false
  }
  return true
}

export async function otRoutes(app: FastifyInstance) {

  // ── Admin/Manager/DEPT_HEAD: ดู OT ─────────────────────────────────
  app.get('/admin/ot-requests', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'DEPT_HEAD'), requirePermissionAny([
      { feature: 'ot', action: 'view' }, { feature: 'report_executive', action: 'view' },
    ]), resolveDeptScope, requireFeature('ot_management')],
    schema: {
      tags: ['Admin'],
      summary: 'ดูรายการขอ OT (กรอง status / branchId / employeeId ได้ — DEPT_HEAD เห็นแค่แผนกที่ดูแล)',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        properties: {
          status:     { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED'] },
          branchId:   { type: 'string' },
          employeeId: { type: 'string' },
        },
      },
    },
  }, async (req: any) => {
    const list = await listOtRequests(req.tenantId, {
      status: req.query.status, branchId: req.query.branchId, employeeId: req.query.employeeId,
      scopedEmployeeIds: req.scopedEmployeeIds,
    })
    return ok(list)
  })

  // ── Admin/Manager/DEPT_HEAD: เพิ่ม OT แทนพนักงาน ───────────────────
  app.post('/admin/ot-requests', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'DEPT_HEAD'), requirePermission('ot', 'approve'), resolveDeptScope, requireFeature('ot_management')],
    schema: {
      tags: ['Admin'],
      summary: 'เพิ่มรายการ OT แทนพนักงาน (status=APPROVED = อนุมัติเลย) — DEPT_HEAD เพิ่มได้แค่คนในแผนกที่ดูแล',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'date', 'start_time', 'end_time', 'hours'],
        additionalProperties: false,
        properties: {
          employee_id: { type: 'string' },
          date:        { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'YYYY-MM-DD' },
          start_time:  { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', description: 'HH:mm' },
          end_time:    { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', description: 'HH:mm' },
          hours:       { type: 'number', exclusiveMinimum: 0, maximum: 24 },
          reason:      { type: 'string', maxLength: 500 },
          status:      { type: 'string', enum: ['PENDING', 'APPROVED'] },
        },
      },
    },
  }, async (req: any, reply) => {
    try {
      const rec = await createOtRequestByAdmin(req.tenantId, req.userId!, req.body, req.scopedEmployeeIds)
      return reply.code(201).send(ok(rec, req.body.status === 'APPROVED' ? 'เพิ่ม OT (อนุมัติแล้ว) สำเร็จ' : 'เพิ่ม OT สำเร็จ'))
    } catch (e: any) {
      if (e.message === 'EMPLOYEE_NOT_FOUND') return reply.code(404).send(fail('EMPLOYEE_NOT_FOUND', 'ไม่พบพนักงาน หรือไม่อยู่ในแผนกที่คุณดูแล'))
      throw e
    }
  })

  // ── Admin/Manager/DEPT_HEAD: Approve OT ────────────────────────────
  app.post('/admin/ot-requests/:id/approve', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'DEPT_HEAD'), requirePermission('ot', 'approve'), resolveDeptScope, requireFeature('ot_management')],
    schema: {
      tags: ['Admin'],
      summary: 'อนุมัติ OT (DEPT_HEAD อนุมัติได้แค่คนในแผนกที่ดูแล)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    const ok_ = await approveOtRequest(req.tenantId, req.params.id, req.userId!, req.scopedEmployeeIds)
    if (!ok_) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบคำขอ หรือไม่อยู่ในสถานะ PENDING'))
    return ok(null, 'อนุมัติ OT สำเร็จ')
  })

  // ── Admin/Manager/DEPT_HEAD: Reject OT ─────────────────────────────
  app.post('/admin/ot-requests/:id/reject', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'DEPT_HEAD'), requirePermission('ot', 'approve'), resolveDeptScope, requireFeature('ot_management')],
    schema: {
      tags: ['Admin'],
      summary: 'ปฏิเสธ OT (DEPT_HEAD ปฏิเสธได้แค่คนในแผนกที่ดูแล)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object',
        properties: { reject_note: { type: 'string' } },
      },
    },
  }, async (req: any, reply) => {
    const ok_ = await rejectOtRequest(req.tenantId, req.params.id, req.userId!, req.body?.reject_note, req.scopedEmployeeIds)
    if (!ok_) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบคำขอ หรือไม่อยู่ในสถานะ PENDING'))
    return ok(null, 'ปฏิเสธ OT แล้ว')
  })

  // ── Admin/Manager/DEPT_HEAD: Bulk approve / reject OT ─────────────
  for (const action of ['approve', 'reject'] as const) {
    app.post(`/admin/ot-requests/bulk-${action}`, {
      preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'DEPT_HEAD'), requirePermission('ot', 'approve'), resolveDeptScope, requireFeature('ot_management')],
      schema: {
        tags: ['Admin'],
        summary: `${action === 'approve' ? 'อนุมัติ' : 'ปฏิเสธ'} OT หลายรายการในครั้งเดียว`,
        security: [{ oauth2: [] }],
        body: {
          type: 'object',
          required: ['ids'],
          properties: {
            ids:         { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 200 },
            reject_note: { type: 'string' },
          },
        },
      },
    }, async (req: any) => {
      let done = 0, skipped = 0
      for (const id of req.body.ids as string[]) {
        try {
          const r = action === 'approve'
            ? await approveOtRequest(req.tenantId, id, req.userId!, req.scopedEmployeeIds)
            : await rejectOtRequest(req.tenantId, id, req.userId!, req.body?.reject_note, req.scopedEmployeeIds)
          if (r) done++; else skipped++
        } catch { skipped++ }
      }
      return ok({ done, skipped }, `${action === 'approve' ? 'อนุมัติ' : 'ปฏิเสธ'} ${done} รายการ${skipped ? ` · ข้าม ${skipped}` : ''}`)
    })
  }

  // ── Employee (LIFF): ยื่นขอ OT ───────────────────────────────────
  app.post('/employee/ot-requests', {
    preHandler: [tenantMiddleware, requireFeature('ot_management')],
    schema: {
      tags: ['Employee'],
      summary: 'ยื่นขอ OT (LIFF)',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'date', 'start_time', 'end_time', 'hours'],
        properties: {
          employee_id: { type: 'string' },
          date:        { type: 'string', description: 'YYYY-MM-DD' },
          start_time:  { type: 'string', description: 'HH:mm' },
          end_time:    { type: 'string', description: 'HH:mm' },
          hours:       { type: 'number' },
          reason:      { type: 'string' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    req.body.employee_id = req.employeeId
    const request = await createOtRequest(req.tenantId, req.body)
    const { employee_id, date, start_time, end_time, hours } = req.body
    notifyAdminsLine(req.tenantId, employee_id, {
      type: 'ot',
      title: 'คำขอ OT รออนุมัติ',
      detail: `${date} ${start_time}–${end_time} (${hours} ชม.)${request.request_no ? ` · เลขที่ ${request.request_no}` : ''}`,
      color: '#7C3AED',
      path: `/ot?approve=${request.id}`,
    })
    return reply.code(201).send(ok(request, 'ยื่นขอ OT สำเร็จ'))
  })

  // ── Employee (LIFF): ดูประวัติ OT ────────────────────────────────
  app.get('/employee/ot-requests', {
    preHandler: [tenantMiddleware, requireFeature('ot_management')],
    schema: {
      tags: ['Employee'],
      summary: 'ดูประวัติขอ OT ของตัวเอง (LIFF)',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        required: ['employeeId'],
        properties: { employeeId: { type: 'string' } },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    const list = await listOtRequests(req.tenantId, { employeeId: req.employeeId })
    return ok(list)
  })
}
