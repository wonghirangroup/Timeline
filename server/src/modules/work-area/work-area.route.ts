// server/src/modules/work-area/work-area.route.ts
import { FastifyInstance } from 'fastify'
import { tenantMiddleware } from '../../common/middleware/tenant'
import { requireRole }      from '../../common/middleware/rbac'
import { requirePermission } from '../../common/middleware/permission'
import { ok, fail }         from '../../common/utils/response'
import { listWorkAreas, createWorkArea, updateWorkArea, deleteWorkArea, setAreaAssignees } from './work-area.service'

const READ  = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'DEPT_HEAD']
const WRITE = ['SUPER_ADMIN', 'ADMIN', 'MANAGER']

function mapErr(e: any, reply: any) {
  const m: Record<string, [number, string]> = {
    BRANCH_NOT_FOUND:   [404, 'ไม่พบสาขา'],
    CODE_REQUIRED:      [400, 'กรุณากรอกรหัสพื้นที่'],
    CODE_DUPLICATE:     [409, 'รหัสพื้นที่นี้มีอยู่แล้วในสาขาเดียวกัน'],
    PRIMARY_NOT_IN_LIST: [400, 'ผู้ดูแลหลักต้องอยู่ในรายชื่อผู้ดูแล'],
    EMPLOYEE_NOT_FOUND: [404, 'ไม่พบพนักงานบางคนในรายชื่อ'],
  }
  const hit = m[e?.message]
  if (!hit) throw e
  return reply.code(hit[0]).send(fail(e.message, hit[1]))
}

export async function workAreaRoutes(app: FastifyInstance) {
  app.get('/admin/work-areas', {
    preHandler: [tenantMiddleware, requireRole(...READ), requirePermission('branch', 'view')],
    schema: {
      tags: ['Admin'], summary: 'ดูพื้นที่รับผิดชอบ (กรองสาขา/พนักงานได้) พร้อมผู้ดูแล', security: [{ oauth2: [] }],
      querystring: { type: 'object', properties: { branchId: { type: 'string' }, employeeId: { type: 'string' } } },
    },
  }, async (req: any) => ok(await listWorkAreas(req.tenantId, { branchId: req.query.branchId, employeeId: req.query.employeeId })))

  app.post('/admin/work-areas', {
    preHandler: [tenantMiddleware, requireRole(...WRITE), requirePermission('branch', 'add')],
    schema: {
      tags: ['Admin'], summary: 'เพิ่มพื้นที่รับผิดชอบ', security: [{ oauth2: [] }],
      body: {
        type: 'object', required: ['branch_id', 'code', 'name'], additionalProperties: false,
        properties: {
          branch_id: { type: 'string' }, code: { type: 'string', minLength: 1, maxLength: 30 }, name: { type: 'string', minLength: 1, maxLength: 120 },
          zone_name: { type: ['string', 'null'], maxLength: 60 }, sort_order: { type: 'integer' },
        },
      },
    },
  }, async (req: any, reply) => {
    try { return reply.code(201).send(ok(await createWorkArea(req.tenantId, req.body), 'เพิ่มพื้นที่สำเร็จ')) } catch (e) { return mapErr(e, reply) }
  })

  app.patch('/admin/work-areas/:id', {
    preHandler: [tenantMiddleware, requireRole(...WRITE), requirePermission('branch', 'edit')],
    schema: {
      tags: ['Admin'], summary: 'แก้ไขพื้นที่รับผิดชอบ', security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object', additionalProperties: false,
        properties: {
          code: { type: 'string', minLength: 1, maxLength: 30 }, name: { type: 'string', minLength: 1, maxLength: 120 },
          zone_name: { type: ['string', 'null'], maxLength: 60 }, sort_order: { type: 'integer' }, is_active: { type: 'boolean' },
          layout_x: { type: ['integer', 'null'], minimum: 0, maximum: 120 }, layout_y: { type: ['integer', 'null'], minimum: 0, maximum: 160 },
          layout_w: { type: ['integer', 'null'], minimum: 1, maximum: 120 }, layout_h: { type: ['integer', 'null'], minimum: 1, maximum: 160 },
          layout_color: { type: ['string', 'null'], enum: ['gray', 'tan', 'yellow', 'blue', 'green', 'orange', null] },
        },
      },
    },
  }, async (req: any, reply) => {
    try {
      const r = await updateWorkArea(req.tenantId, req.params.id, req.body)
      return r ? ok(r, 'แก้ไขสำเร็จ') : reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพื้นที่'))
    } catch (e) { return mapErr(e, reply) }
  })

  app.delete('/admin/work-areas/:id', {
    preHandler: [tenantMiddleware, requireRole(...WRITE), requirePermission('branch', 'delete')],
    schema: { tags: ['Admin'], summary: 'ลบพื้นที่รับผิดชอบ (soft delete)', security: [{ oauth2: [] }], params: { type: 'object', properties: { id: { type: 'string' } } } },
  }, async (req: any, reply) => {
    const done = await deleteWorkArea(req.tenantId, req.params.id)
    return done ? ok(null, 'ลบพื้นที่แล้ว') : reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพื้นที่'))
  })

  app.put('/admin/work-areas/:id/assignees', {
    preHandler: [tenantMiddleware, requireRole(...WRITE), requirePermission('branch', 'edit')],
    schema: {
      tags: ['Admin'], summary: 'กำหนดผู้ดูแลพื้นที่ (แทนที่ทั้งชุด)', security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object', required: ['employee_ids'], additionalProperties: false,
        properties: { employee_ids: { type: 'array', items: { type: 'string' }, maxItems: 50 }, primary_id: { type: ['string', 'null'] } },
      },
    },
  }, async (req: any, reply) => {
    try {
      const r = await setAreaAssignees(req.tenantId, req.params.id, req.body.employee_ids, req.body.primary_id)
      return r ? ok(r, 'บันทึกผู้ดูแลแล้ว') : reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพื้นที่'))
    } catch (e) { return mapErr(e, reply) }
  })
}
