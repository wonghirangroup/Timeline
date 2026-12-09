// server/src/modules/help-bot/help-bot.route.ts — บอท "ถามวิธีใช้" ในเว็บแอดมิน
import { FastifyInstance } from 'fastify'
import { tenantMiddleware } from '../../common/middleware/tenant'
import { requireRole } from '../../common/middleware/rbac'
import { ok, fail } from '../../common/utils/response'
import { askHelpBot, createDailyLimiter, providerConfig, MAX_QUESTION_CHARS } from './help-bot.service'

const ADMIN_WEB_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'DEPT_HEAD']

export async function helpBotRoutes(app: FastifyInstance) {
  const limiter = createDailyLimiter(Number(process.env.HELP_BOT_DAILY_LIMIT) || 100)

  app.get('/admin/help-bot/status', {
    preHandler: [tenantMiddleware, requireRole(...ADMIN_WEB_ROLES)],
    schema: { tags: ['Admin'], summary: 'บอทถามวิธีใช้เปิดอยู่ไหม', security: [{ oauth2: [] }] },
  }, async () => ok({ enabled: providerConfig().enabled }))

  app.post('/admin/help-bot/ask', {
    preHandler: [tenantMiddleware, requireRole(...ADMIN_WEB_ROLES)],
    schema: {
      tags: ['Admin'], summary: 'ถามวิธีใช้งาน (ตอบจากคู่มือ)', security: [{ oauth2: [] }],
      body: {
        type: 'object', required: ['question'],
        properties: {
          question: { type: 'string', minLength: 1, maxLength: MAX_QUESTION_CHARS },
          history: {
            type: 'array', maxItems: 20,
            items: { type: 'object', required: ['role', 'text'], properties: { role: { type: 'string', enum: ['user', 'assistant'] }, text: { type: 'string', maxLength: 8000 } } },
          },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!providerConfig().enabled) return reply.code(503).send(fail('NOT_CONFIGURED', 'ยังไม่ได้เปิดใช้บอท'))
    if (!limiter.take(req.tenantId || req.userId)) return reply.code(429).send(fail('DAILY_LIMIT', 'วันนี้ถามครบจำนวนแล้ว ลองใหม่พรุ่งนี้ หรือดูที่เมนูวิธีการใช้งาน'))
    try {
      return ok(await askHelpBot(req.body.question.trim(), req.body.history ?? []))
    } catch (e: any) {
      // ห้ามส่ง 401 ของผู้ให้บริการกลับไป — แอดมินจะถูกเด้งออกจากระบบ
      // ใช้ console เพราะ Fastify logger ปิดอยู่บน production (บันทึกเฉพาะสาเหตุ ไม่บันทึกคำถาม)
      console.error('[help-bot] ถามไม่สำเร็จ:', String(e?.message ?? e).slice(0, 300))
      return reply.code(502).send(fail('BOT_UNAVAILABLE', 'บอทตอบไม่ได้ชั่วคราว ลองใหม่อีกครั้ง หรือดูที่เมนูวิธีการใช้งาน'))
    }
  })
}
