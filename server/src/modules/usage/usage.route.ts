// server/src/modules/usage/usage.route.ts
// SUPER_ADMIN เท่านั้น — การใช้งานระบบ (prefix /api/v1/super-admin)
import { FastifyInstance } from 'fastify'
import { tenantMiddleware } from '../../common/middleware/tenant'
import { requireRole } from '../../common/middleware/rbac'
import { ok } from '../../common/utils/response'
import * as svc from './usage.service'

const TAG = 'Super Admin'
const guard = [tenantMiddleware, requireRole('SUPER_ADMIN')]

export async function usageRoutes(app: FastifyInstance) {
  app.get('/usage/overview', {
    preHandler: guard,
    schema: { tags: [TAG], summary: 'ลิมิตระบบ + ขนาดข้อมูลต่อ tenant', security: [{ oauth2: [] }] },
  }, async () => ok(await svc.getOverview()))

  app.get('/usage/activity', {
    preHandler: guard,
    schema: {
      tags: [TAG], summary: 'การใช้งานตามเวลา วัน/เดือน/ปี', security: [{ oauth2: [] }],
      querystring: { type: 'object', properties: { granularity: { type: 'string', enum: ['day', 'month', 'year'] }, tenantId: { type: 'string' } } },
    },
  }, async (req: any) => ok(await svc.getActivity(req.query.granularity ?? 'day', req.query.tenantId || undefined)))

  app.get('/usage/peaks', {
    preHandler: guard,
    schema: {
      tags: [TAG], summary: 'จุดพีค 90 วันล่าสุด', security: [{ oauth2: [] }],
      querystring: { type: 'object', properties: { tenantId: { type: 'string' } } },
    },
  }, async (req: any) => ok(await svc.getPeaks(req.query.tenantId || undefined)))

  app.put('/usage/db-capacity', {
    preHandler: guard,
    schema: {
      tags: [TAG], summary: 'ตั้งความจุดิสก์เครื่องฐานข้อมูล (GB)', security: [{ oauth2: [] }],
      body: { type: 'object', required: ['db_capacity_gb'], properties: { db_capacity_gb: { type: ['integer', 'null'], minimum: 1, maximum: 100000 } } },
    },
  }, async (req: any) => ok(await svc.setDbCapacity(req.body.db_capacity_gb), 'บันทึกแล้ว'))
}
