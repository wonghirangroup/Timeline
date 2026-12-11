// server/src/modules/annual-report/annual-report.route.ts
import { FastifyInstance } from 'fastify'
import { tenantMiddleware } from '../../common/middleware/tenant'
import { requireRole }      from '../../common/middleware/rbac'
import { requirePermission } from '../../common/middleware/permission'
import { resolveDeptScope } from '../../common/middleware/deptScope'
import { ok, fail }         from '../../common/utils/response'
import { getAnnualReport }  from './annual-report.service'

export async function annualReportRoutes(app: FastifyInstance) {
  // GET /api/v1/admin/reports/annual?year=2026[&branchId=] — สรุปทั้งปีต่อพนักงาน (DEPT_HEAD เห็นแค่แผนกที่ดูแล)
  app.get('/reports/annual', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'DEPT_HEAD'), requirePermission('report_employee', 'view'), resolveDeptScope],
    schema: {
      tags: ['Admin'],
      summary: 'รายงานประจำปีต่อพนักงาน: เช็คอิน มาสาย ขาด ลาแต่ละประเภท ค่าปรับ OT (ค.ศ.)',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        required: ['year'],
        properties: { year: { type: 'integer', minimum: 2000, maximum: 2100 }, branchId: { type: 'string' } },
      },
    },
  }, async (req: any, reply: any) => {
    const year = Number(req.query.year)
    if (!Number.isInteger(year)) return reply.code(400).send(fail('INVALID_YEAR', 'ปีไม่ถูกต้อง'))
    const rows = await getAnnualReport(req.tenantId, {
      year,
      branchId: req.query.branchId,
      scopedEmployeeIds: req.scopedEmployeeIds,
    })
    return ok({ year, rows })
  })
}
