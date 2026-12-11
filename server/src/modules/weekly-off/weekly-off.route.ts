// server/src/modules/weekly-off/weekly-off.route.ts
import { capMessage } from '../leave/monthly-cap'
import { FastifyInstance } from 'fastify'
import { tenantMiddleware } from '../../common/middleware/tenant'
import { requireRole }      from '../../common/middleware/rbac'
import { requirePermission, requirePermissionAny } from '../../common/middleware/permission'
import { resolveDeptScope } from '../../common/middleware/deptScope'
import { ok, fail }         from '../../common/utils/response'
import {
  listWeeklyOff, createWeeklyOff, updateWeeklyOff, deleteWeeklyOff, createMonthlyOff, createMonthlyBatchOff,
  getMonthView, getMonthQuotaSummary, createWeeklyOffBatch, requestWeeklyOffChange, resetEmployeeMonthBookings, deleteMonthlyOff, listWorkedOnOwnDayOffAlerts, listPendingMonths, resolveWorkedOnOwnDayOffAlert, swapWeeklyOff,
  requestWeeklyOffSwap, listMyWeeklyOffSwapRequests, respondWeeklyOffSwap, resolveActualDateStr, countMonthOffRequests,
} from './weekly-off.service'
import { listPeriods, openPeriod, closePeriod, updatePeriod, checkPeriodOpen, notifyPeriodOpened, listEmployeeOpens, openForEmployee, removeEmployeeOpen, fmtMonthTH } from './weekly-off-period.service'
import { prisma } from '../../common/utils/prisma'
import { notifyAdminsLine, notifyEmployeeLine } from '../notifications/line-push.service'

const DOW_TH = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์']

// ข้อความวันที่ในแจ้งเตือนไลน์ถึงแอดมิน (เดิมโชว์แค่ "2026-10 รวม 1 วัน" ไม่บอกว่าวันไหน — feedback 2026-10-22)
// "ส. 24, อ. 27, ศ. 30 ต.ค. 2569" (เดือนเดียวกันรวมเป็นชุดเดียว) · ข้ามเดือนจะใส่เดือนกำกับทุกวัน
const DOW_ABBR = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.']
const MONTH_ABBR = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']
function thaiDayList(dates: string[]): string {
  const ds = [...new Set(dates.map(d => d.slice(0, 10)))].sort()
  if (ds.length === 0) return ''
  const p = (d: string) => { const [y, m, day] = d.split('-').map(Number); return { y: y + 543, m: m - 1, d: day, dow: new Date(Date.UTC(y, m - 1, day)).getUTCDay() } }
  const sameMonth = ds.every(d => d.slice(0, 7) === ds[0].slice(0, 7))
  if (sameMonth) { const f = p(ds[0]); return `${ds.map(d => { const x = p(d); return `${DOW_ABBR[x.dow]} ${x.d}` }).join(', ')} ${MONTH_ABBR[f.m]} ${f.y}` }
  return ds.map(d => { const x = p(d); return `${DOW_ABBR[x.dow]} ${x.d} ${MONTH_ABBR[x.m]} ${x.y}` }).join(', ')
}

// พนักงานจองวันหยุดเดือนที่ "ปิดรับจองแล้ว" ได้เฉพาะคนที่มีวันจองของตัวเอง (รอพิจารณา/อนุมัติ) ในเดือนนั้นอยู่แล้ว
// (โควต้าที่เหลือเช็คใน service อยู่แล้ว OVER_QUOTA) — ตรงกับกติกาหน้าจอพนักงาน · แอดมินลงให้ใช้ endpoint /admin ไม่ผ่านด่านนี้
async function assertEmployeeBookingWindow(req: any, reply: any, month: string): Promise<boolean> {
  const emp = await prisma.employee.findFirst({ where: { id: req.employeeId, tenant_id: req.tenantId }, select: { branch_id: true } })
  if (!emp) { reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพนักงาน')); return false }
  if (await checkPeriodOpen(req.tenantId, emp.branch_id, month, req.employeeId)) return true
  if (await countMonthOffRequests(req.tenantId, req.employeeId, month) > 0) return true
  reply.code(409).send(fail('PERIOD_CLOSED', 'เดือนนี้ปิดรับจองแล้ว — เพิ่มวันจองได้เฉพาะคนที่มีวันจองของตัวเองในเดือนนี้อยู่แล้ว ติดต่อแอดมินเพื่อเปิดจองให้'))
  return false
}

// endpoint ฝั่ง LIFF ต้องใช้ req.employeeId (จาก JWT ที่ verify แล้วใน
// tenantMiddleware) เสมอ ห้ามเชื่อ employee_id/employeeId ที่ client ส่งมาตรงๆ —
// ไม่งั้นพนักงานคนหนึ่งจะจอง/ยกเลิก/ตอบรับสลับวันหยุดแทนคนอื่นได้
function requireOwnEmployeeId(req: any, reply: any): boolean {
  if (!req.employeeId) {
    reply.code(401).send(fail('UNAUTHORIZED', 'ไม่พบตัวตนพนักงานจาก session'))
    return false
  }
  return true
}

export async function weeklyOffRoutes(app: FastifyInstance) {

  // ── Admin: ดูรายการ weekly off ──────────────────────────────────────
  app.get('/admin/weekly-off', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'DEPT_HEAD'), requirePermissionAny([
      { feature: 'leave', action: 'view' }, { feature: 'report_holiday', action: 'view' }, { feature: 'report_checkin', action: 'view' },
    ]), resolveDeptScope],
    schema: {
      tags: ['Admin'],
      summary: 'ดูวันหยุดสัปดาห์ของพนักงาน (กรอง weekStart / branchId / status — DEPT_HEAD เห็นแค่แผนกที่ดูแล)',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        properties: {
          month:      { type: 'string', description: 'YYYY-MM (ทั้งเดือน)' },
          weekStart:  { type: 'string', description: 'YYYY-MM-DD (สัปดาห์เดียว)' },
          branchId:   { type: 'string' },
          employeeId: { type: 'string' },
          status:     { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED'] },
        },
      },
    },
  }, async (req: any) => {
    const list = await listWeeklyOff(req.tenantId, {
      month:      req.query.month,
      weekStart:  req.query.weekStart,
      branchId:   req.query.branchId,
      employeeId: req.query.employeeId,
      status:     req.query.status,
      scopedEmployeeIds: req.scopedEmployeeIds,
    })
    return ok(list)
  })

  // ── Admin: จองไปแล้วกี่วัน / โควต้าเท่าไหร่ ต่อพนักงาน (ทั้งเดือน) ───────────
  app.get('/admin/weekly-off/quotas', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'DEPT_HEAD'), requirePermissionAny([
      { feature: 'leave', action: 'view' }, { feature: 'report_holiday', action: 'view' }, { feature: 'report_checkin', action: 'view' },
    ]), resolveDeptScope],
    schema: {
      tags: ['Admin'],
      summary: 'โควต้าวันหยุดจอง/เดือน ต่อพนักงาน — จองแล้ว (รอพิจารณา+อนุมัติ) / โควต้า / เหลือ',
      security: [{ oauth2: [] }],
      querystring: { type: 'object', required: ['month'], properties: { month: { type: 'string', description: 'YYYY-MM' }, all: { type: 'boolean', description: 'true = พนักงานที่ยังใช้งานทุกคน (ไม่ใช่เฉพาะคนที่มีรายการจอง)' } } },
    },
  }, async (req: any) => ok(await getMonthQuotaSummary(req.tenantId, req.query.month, req.scopedEmployeeIds, req.query.all === true)))

  // ── Admin: ล้างการจองทั้งเดือนของพนักงาน (รวมที่อนุมัติแล้ว) ให้จองใหม่ — เฉพาะเดือนที่เปิดรับจอง ─────────────────
  app.post('/admin/weekly-off/reset-month', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('leave', 'delete')],
    schema: {
      tags: ['Admin'],
      summary: 'ล้างการจองวันหยุดทั้งเดือนของพนักงาน (ทุกสถานะ) ให้พนักงานจองใหม่ — ทำได้เฉพาะเดือนที่ช่วงจองยังเปิด + แจ้งพนักงานทาง LINE',
      security: [{ oauth2: [] }],
      body: { type: 'object', required: ['employee_id', 'month'], properties: { employee_id: { type: 'string' }, month: { type: 'string', pattern: '^\\d{4}-\\d{2}$' } } },
    },
  }, async (req: any, reply) => {
    try {
      const count = await resetEmployeeMonthBookings(req.tenantId, req.body.employee_id, req.body.month)
      if (count > 0) {
        notifyEmployeeLine(req.tenantId, req.body.employee_id, 'แอดมิน', {
          title: 'ให้จองวันหยุดใหม่',
          detail: `แอดมินล้างการจองวันหยุดเดือน ${req.body.month} ของคุณแล้ว (${count} วัน) กรุณาจองใหม่`,
          color: '#D97706',
          path: '/leave?tab=booking',
          buttonLabel: 'จองเลย',
        })
      }
      return ok({ count }, count > 0 ? `ล้างการจอง ${count} วัน — พนักงานจองใหม่ได้แล้ว` : 'เดือนนี้ไม่มีวันหยุดจองให้ล้าง')
    } catch (e: any) {
      if (e.message === 'NOT_FOUND') return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพนักงาน'))
      if (e.message === 'PERIOD_CLOSED') return reply.code(409).send(fail('PERIOD_CLOSED', 'ช่วงเปิดรับจองของเดือนนี้ยังไม่เปิด/ปิดไปแล้ว — เปิดช่วงจองที่แท็บ "เปิด/ปิดการจอง" ก่อน พนักงานถึงจะจองใหม่ได้'))
      throw e
    }
  })

  // ── Admin: ลงวันหยุดหลายวัน/หลายคนในครั้งเดียว (ปฏิทินรวม) ─────────────────
  app.post('/admin/weekly-off/batch', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('leave', 'add')],
    schema: {
      tags: ['Admin'],
      summary: 'Admin ลงวันหยุดให้พนักงานหลายวัน/หลายคนในครั้งเดียว (อนุมัติอัตโนมัติ) — คืนผลรายวัน',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['items'],
        properties: {
          force: { type: 'boolean', description: 'true = ยืนยันเพิ่มให้ทั้งที่สาขา/กลุ่มปิดสิทธิ์จอง' },
          items: {
            type: 'array', minItems: 1, maxItems: 200,
            items: {
              type: 'object', required: ['employee_id'],
              properties: {
                employee_id: { type: 'string' },
                dates: { type: 'array', maxItems: 31, items: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } },
                vacation_dates: { type: 'array', maxItems: 31, description: 'วันที่เกินโควต้าแล้วเลือกใช้ลาพักร้อนแทน (ลงเป็นใบลาพักร้อน อนุมัติอัตโนมัติ)', items: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } },
              },
            },
          },
        },
      },
    },
  }, async (req: any) => {
    const results = await createWeeklyOffBatch(req.tenantId, req.body.items, { force: req.body.force === true, actorUserId: req.userId })
    const created = results.filter(r => r.ok).length
    return ok({ created, failed: results.filter(r => !r.ok), total: results.length }, `ลงสำเร็จ ${created}/${results.length} วัน`)
  })

  // ── Admin: เพิ่มวันหยุดให้พนักงาน ──────────────────────────────────
  app.post('/admin/weekly-off', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('leave', 'add')],
    schema: {
      tags: ['Admin'],
      summary: 'Admin เพิ่มวันหยุดสัปดาห์ให้พนักงาน',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'week_start', 'day_of_week'],
        properties: {
          employee_id: { type: 'string' },
          week_start:  { type: 'string', description: 'YYYY-MM-DD' },
          day_of_week: { type: 'integer', minimum: 0, maximum: 6 },
          force:       { type: 'boolean', description: 'true = ยืนยันเพิ่มให้ ทั้งที่ cascade ปิดสิทธิ์จองวันหยุด (เก็บ audit)' },
        },
      },
    },
  }, async (req: any, reply) => {
    try {
      const result = await createWeeklyOff(req.tenantId, req.body, { force: req.body.force === true, actorUserId: req.userId })
      return reply.code(201).send(ok(result, 'เพิ่มวันหยุดสำเร็จ'))
    } catch (e: any) {
      if (e.message === 'ALREADY_REQUESTED') return reply.code(409).send(fail('ALREADY_REQUESTED', 'พนักงานนี้มีวันหยุดในสัปดาห์นี้แล้ว'))
      if (e.message === 'BOOKING_DISABLED') return reply.code(403).send(fail('BOOKING_DISABLED', 'สาขา/กลุ่มของพนักงานนี้ปิดสิทธิ์จองวันหยุด — ส่ง force=true เพื่อยืนยันเพิ่มให้อยู่ดี'))
      if (e.message === 'OVER_QUOTA') return reply.code(400).send(fail('OVER_QUOTA', 'จองวันหยุดครบโควต้าของเดือนนี้แล้ว — ส่ง force=true เพื่อเพิ่มให้อยู่ดี'))
      if (e.message === 'MONTHLY_CAP_EXCEEDED') return reply.code(400).send(fail('MONTHLY_CAP_EXCEEDED', capMessage(e.detail, 'รวมวันหยุด + พักร้อนเดือนนี้เกิน 10 วันแล้ว — ส่ง force=true เพื่อเพิ่มให้อยู่ดี')))
      throw e
    }
  })

  // ── Admin/DEPT_HEAD: Approve ─────────────────────────────────────────
  app.post('/admin/weekly-off/:id/approve', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'DEPT_HEAD'), requirePermission('leave', 'approve'), resolveDeptScope],
    schema: {
      tags: ['Admin'],
      summary: 'อนุมัติวันหยุดสัปดาห์ (DEPT_HEAD อนุมัติได้แค่คนในแผนกที่ดูแล)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object',
        properties: {
          conflict_deduct_type: { type: ['string', 'null'], enum: ['SICK', 'PERSONAL', 'VACATION', 'MATERNITY', 'COMPENSATE', 'OTHER', null], description: 'ถ้ารายการนี้ has_conflict=true เลือกได้ว่าจะหัก 1 วันจากโควต้าไหน — ไม่ส่ง/null = ไม่หัก' },
        },
      },
    },
  }, async (req: any, reply) => {
    const result = await updateWeeklyOff(req.tenantId, req.params.id, { status: 'APPROVED', reviewed_by: req.userId, conflict_deduct_type: req.body?.conflict_deduct_type }, req.scopedEmployeeIds)
    if (!result) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบรายการ'))
    return ok(result, 'อนุมัติวันหยุดสำเร็จ')
  })

  // ── Admin/DEPT_HEAD: Reject ───────────────────────────────────────────
  app.post('/admin/weekly-off/:id/reject', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'DEPT_HEAD'), requirePermission('leave', 'approve'), resolveDeptScope],
    schema: {
      tags: ['Admin'],
      summary: 'ปฏิเสธวันหยุดสัปดาห์ (DEPT_HEAD ปฏิเสธได้แค่คนในแผนกที่ดูแล)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: { type: 'object', properties: { reject_note: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    const result = await updateWeeklyOff(req.tenantId, req.params.id, { status: 'REJECTED', reviewed_by: req.userId, reject_note: req.body?.reject_note }, req.scopedEmployeeIds)
    if (!result) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบรายการ'))
    return ok(null, 'ปฏิเสธวันหยุดแล้ว')
  })

  // ── Admin/DEPT_HEAD: ย้อนวันที่อนุมัติ/ปฏิเสธแล้ว กลับเป็น "รอพิจารณา" (เช่น เผลอกดอนุมัติทั้งหมด) ───────────────
  app.post('/admin/weekly-off/:id/reopen', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'DEPT_HEAD'), requirePermission('leave', 'approve'), resolveDeptScope],
    schema: {
      tags: ['Admin'],
      summary: 'ย้อนวันหยุดที่อนุมัติ/ปฏิเสธไปแล้วกลับเป็นรอพิจารณา (คืนโควต้าที่เคยหักตอนอนุมัติด้วย)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    const result = await updateWeeklyOff(req.tenantId, req.params.id, { status: 'PENDING' }, req.scopedEmployeeIds)
    if (!result) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบรายการ'))
    return ok(null, 'ย้อนกลับเป็นรอพิจารณาแล้ว')
  })

  // ── Admin: แก้ไขวัน (เปลี่ยน day_of_week / ย้ายสัปดาห์) ───────────────
  app.patch('/admin/weekly-off/:id', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('leave', 'edit')],
    schema: {
      tags: ['Admin'],
      summary: 'แก้ไขวันหยุดสัปดาห์ (เปลี่ยนวันในสัปดาห์เดิม หรือย้ายไปสัปดาห์อื่นทั้งที — ปฏิทินรวม: ลากวาง)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object',
        properties: {
          day_of_week: { type: 'integer', minimum: 0, maximum: 6 },
          week_start:  { type: 'string', description: 'YYYY-MM-DD — ย้ายไปสัปดาห์อื่น (normalize เป็น Monday อัตโนมัติ)' },
        },
      },
    },
  }, async (req: any, reply) => {
    try {
      const result = await updateWeeklyOff(req.tenantId, req.params.id, req.body)
      if (!result) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบรายการ'))
      return ok(result, 'แก้ไขสำเร็จ')
    } catch (e: any) {
      if (e.message === 'ALREADY_REQUESTED') return reply.code(409).send(fail('ALREADY_REQUESTED', 'พนักงานนี้มีวันหยุดในสัปดาห์ที่ย้ายไปแล้ว'))
      throw e
    }
  })

  // ── Admin: ลบ ────────────────────────────────────────────────────────
  app.delete('/admin/weekly-off/:id', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('leave', 'delete')],
    schema: {
      tags: ['Admin'],
      summary: 'ลบวันหยุดสัปดาห์',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    const deleted = await deleteWeeklyOff(req.tenantId, req.params.id)
    if (!deleted) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบรายการ'))
    return ok(null, 'ลบสำเร็จ')
  })

  // ── Admin: Approve ทั้งหมดในเดือน ───────────────────────────────────
  app.post('/admin/weekly-off/approve-all', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('leave', 'approve')],
    schema: {
      tags: ['Admin'],
      summary: 'อนุมัติ Weekly Off ทุกรายการที่ PENDING ในเดือนที่กำหนด',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['month'],
        properties: {
          month: { type: 'string', description: 'YYYY-MM' },
        },
      },
    },
  }, async (req: any) => {
    const { month } = req.body
    const [y, m] = month.split('-').map(Number)
    const start = new Date(Date.UTC(y, m - 1, 1))
    const end   = new Date(Date.UTC(y, m, 0))

    const pending = await prisma.weeklyOffRequest.findMany({
      where: { tenant_id: req.tenantId, status: 'PENDING', week_start: { gte: start, lte: end } },
    })

    await prisma.weeklyOffRequest.updateMany({
      where: { tenant_id: req.tenantId, status: 'PENDING', week_start: { gte: start, lte: end } },
      data:  { status: 'APPROVED', reviewed_by: req.userId, reviewed_at: new Date() },
    })

    // คำขอ "เปลี่ยนวัน" ที่ถูกอนุมัติ → ลบวันเดิมที่ถูกแทนที่ (updateMany ข้าม updateWeeklyOff ไปเลยต้องทำตรงนี้)
    for (const p of pending) if (p.replaces_request_id) await deleteWeeklyOff(req.tenantId, p.replaces_request_id)

    return ok({ count: pending.length }, `อนุมัติ ${pending.length} รายการสำเร็จ`)
  })

  // ── Admin/DEPT_HEAD: คำขอจองวันหยุดที่รอพิจารณา แยกตามเดือน (ไว้ชี้ทางจากเลข badge ไปหาเดือนที่มีคำขอ) ──
  app.get('/admin/weekly-off/pending-months', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'DEPT_HEAD'), requirePermission('leave', 'view'), resolveDeptScope],
    schema: { tags: ['Admin'], summary: 'จำนวนคำขอจองวันหยุดที่รอพิจารณา แยกตามเดือน', security: [{ oauth2: [] }] },
  }, async (req: any) => ok(await listPendingMonths(req.tenantId, req.scopedEmployeeIds)))

  // ── Admin/DEPT_HEAD: Alert "เช็คอินวันที่จองวันหยุดไว้เอง" ──────────────────
  app.get('/admin/weekly-off/worked-alerts', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'DEPT_HEAD'), requirePermission('leave', 'view'), resolveDeptScope],
    schema: {
      tags: ['Admin'],
      summary: 'ดูรายชื่อคนที่เช็คอินในวันที่ตัวเองจองวันหยุดไว้เอง (รอ HR resolve — DEPT_HEAD เห็นแค่แผนกที่ดูแล)',
      security: [{ oauth2: [] }],
    },
  }, async (req: any) => ok(await listWorkedOnOwnDayOffAlerts(req.tenantId, req.scopedEmployeeIds)))

  // ── Admin/DEPT_HEAD: Resolve alert ───────────────────────────────────
  app.post('/admin/weekly-off/worked-alerts/:id/resolve', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'DEPT_HEAD'), requirePermission('leave', 'edit'), resolveDeptScope],
    schema: {
      tags: ['Admin'],
      summary: 'Resolve alert เช็คอินวันหยุดที่จองเอง — REPLACE (แอดมินเลือกวันหยุดใหม่ให้, ส่ง replacement_date), VACATION (เก็บเป็นพักร้อนสะสม), RESCHEDULE (คืนให้พนักงานจองเอง) หรือ COMPENSATE (เดิม)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object',
        required: ['action'],
        properties: {
          action:          { type: 'string', enum: ['RESCHEDULE', 'COMPENSATE', 'VACATION', 'REPLACE', 'DISMISS'] },
          replacement_date: { type: 'string' },
          note:            { type: 'string' },
          compensate_days: { type: 'integer', minimum: 0, maximum: 5 },
        },
      },
    },
  }, async (req: any, reply) => {
    try {
      const result = await resolveWorkedOnOwnDayOffAlert(req.tenantId, req.params.id, {
        action: req.body.action, resolvedBy: req.userId, note: req.body.note, compensateDays: req.body.compensate_days,
        replacementDate: req.body.replacement_date,
      }, req.scopedEmployeeIds)
      if (!result) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบรายการ'))
      return ok(result, ({ RESCHEDULE: 'คืนวันจองให้พนักงานแล้ว จองวันใหม่ได้เลย', REPLACE: 'ย้ายวันหยุดให้พนักงานเรียบร้อย', VACATION: 'เก็บเป็นวันลาพักร้อนสะสมเรียบร้อย', COMPENSATE: 'ให้วันหยุดชดเชยเรียบร้อย', DISMISS: 'ลบรายการแจ้งเตือนแล้ว' } as Record<string, string>)[req.body.action])
    } catch (e: any) {
      if (e.message === 'ALREADY_RESOLVED') return reply.code(409).send(fail('ALREADY_RESOLVED', 'รายการนี้ resolve ไปแล้ว'))
      if (e.message === 'INVALID_DATE') return reply.code(400).send(fail('INVALID_DATE', 'เลือกวันหยุดใหม่ที่ไม่ใช่วันเดิม'))
      if (e.message === 'REPLACEMENT_CLASH') return reply.code(409).send(fail('REPLACEMENT_CLASH', 'พนักงานมีวันหยุดวันที่เลือกอยู่แล้ว'))
      throw e
    }
  })

  // ── Admin: สลับวันหยุดกันระหว่าง 2 คน ─────────────────────────────────
  app.post('/admin/weekly-off/swap', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('leave', 'edit')],
    schema: {
      tags: ['Admin'],
      summary: 'สลับวันหยุดกันระหว่าง 2 คน (แอดมิน/HR ทำให้โดยตรง — mark APPROVED ทั้งคู่ทันที)',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_a_off_id', 'employee_b_off_id'],
        properties: {
          employee_a_off_id: { type: 'string' },
          employee_b_off_id: { type: 'string' },
        },
      },
    },
  }, async (req: any, reply) => {
    try {
      const result = await swapWeeklyOff(req.tenantId, {
        employeeAOffId: req.body.employee_a_off_id, employeeBOffId: req.body.employee_b_off_id, swappedBy: req.userId,
      })
      return ok(result, 'สลับวันหยุดสำเร็จ')
    } catch (e: any) {
      if (e.message === 'NOT_FOUND')     return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบรายการวันหยุดที่ระบุ'))
      if (e.message === 'SAME_EMPLOYEE') return reply.code(400).send(fail('SAME_EMPLOYEE', 'ต้องเป็นคนละคนกัน'))
      if (e.message === 'CONFLICT_A' || e.message === 'CONFLICT_B') return reply.code(409).send(fail('CONFLICT', 'มีพนักงานฝั่งใดฝั่งหนึ่งจองวันหยุดสัปดาห์นั้นไว้แล้ว'))
      throw e
    }
  })

  // ── Admin: ดูสถานะการเปิดจองต่อสาขา ─────────────────────────────────────────
  app.get('/admin/weekly-off/periods', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE'), requirePermission('leave', 'view')],
    schema: { tags: ['Admin'], summary: 'ดูสถานะเปิด/ปิดการจองวันหยุดต่อสาขา', security: [{ oauth2: [] }],
      querystring: { type: 'object', required: ['month'], properties: { month: { type: 'string' } } } },
  }, async (req: any) => {
    return ok(await listPeriods(req.tenantId, req.query.month))
  })

  // ── Admin: เปิดการจองสำหรับสาขา ──────────────────────────────────────────────
  app.post('/admin/weekly-off/periods', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('leave', 'edit')],
    schema: { tags: ['Admin'], summary: 'เปิดการจองวันหยุดให้สาขา', security: [{ oauth2: [] }],
      body: { type: 'object', required: ['branch_id', 'month'],
        properties: { branch_id: { type: 'string' }, month: { type: 'string' }, deadline: { type: ['string', 'null'] }, note: { type: ['string', 'null'] } } } },
  }, async (req: any, reply) => {
    const { period, justOpened } = await openPeriod(req.tenantId, req.body)
    console.log(`[openPeriod route] branch=${req.body.branch_id} month=${req.body.month} justOpened=${justOpened}`)
    // แจ้งเตือน Line ก็ต่อเมื่อเพิ่งเปิดจริง (ปิดอยู่ก่อน) — กัน spam ตอนแก้แค่ deadline/note
    // ไม่ await ผล/ไม่โยน error ต่อ เพราะการเปิดจองสำเร็จแล้วไม่ควรพังเพราะ Line ส่งไม่ได้
    if (justOpened) notifyPeriodOpened(req.tenantId, req.body.branch_id, req.body.month).catch((e: any) => console.error('[notifyPeriodOpened] uncaught:', e.message))
    return reply.code(201).send(ok(period, 'เปิดการจองสำเร็จ'))
  })

  // ── Admin: ปิดการจองสำหรับสาขา ───────────────────────────────────────────────
  app.post('/admin/weekly-off/periods/close', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('leave', 'edit')],
    schema: { tags: ['Admin'], summary: 'ปิดการจองวันหยุดของสาขา', security: [{ oauth2: [] }],
      body: { type: 'object', required: ['branch_id', 'month'], properties: { branch_id: { type: 'string' }, month: { type: 'string' } } } },
  }, async (req: any, reply) => {
    await closePeriod(req.tenantId, req.body.branch_id, req.body.month)
    return ok(null, 'ปิดการจองแล้ว')
  })

  // ── Admin: แก้ deadline / note ────────────────────────────────────────────────
  app.patch('/admin/weekly-off/periods/:id', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('leave', 'edit')],
    schema: { tags: ['Admin'], summary: 'แก้ไข period', security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: { type: 'object', properties: { is_open: { type: 'boolean' }, deadline: { type: ['string', 'null'] }, note: { type: ['string', 'null'] } } } },
  }, async (req: any, reply) => {
    const updated = await updatePeriod(req.tenantId, req.params.id, req.body)
    if (!updated) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบรายการ'))
    return ok(null, 'อัปเดตสำเร็จ')
  })

  // ── Admin: เปิดจองวันหยุด "รายคน" (พนักงานเข้าใหม่กลางเดือน — ไม่ต้องเปิดทั้งสาขา) ──────────────
  app.get('/admin/weekly-off/employee-opens', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('leave', 'view')],
    schema: { tags: ['Admin'], summary: 'รายชื่อพนักงานที่แอดมินเปิดจองวันหยุดให้เป็นรายคน (ต่อเดือน)', security: [{ oauth2: [] }],
      querystring: { type: 'object', required: ['month'], properties: { month: { type: 'string' } } } },
  }, async (req: any) => ok(await listEmployeeOpens(req.tenantId, req.query.month)))

  app.post('/admin/weekly-off/employee-opens', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('leave', 'edit')],
    schema: { tags: ['Admin'], summary: 'เปิดจองวันหยุดให้พนักงาน 1 คน (เดือนที่ระบุ) แม้ช่วงจองของสาขาปิดอยู่ — แจ้งพนักงานทาง LINE', security: [{ oauth2: [] }],
      body: { type: 'object', required: ['employee_id', 'month'], properties: { employee_id: { type: 'string' }, month: { type: 'string', pattern: '^\\d{4}-\\d{2}$' }, note: { type: ['string', 'null'], maxLength: 180 } } } },
  }, async (req: any, reply) => {
    try {
      const { row, isNew } = await openForEmployee(req.tenantId, { employee_id: req.body.employee_id, month: req.body.month, note: req.body.note, opened_by: req.userId })
      if (isNew) {
        notifyEmployeeLine(req.tenantId, req.body.employee_id, 'ระบบ', {
          title: 'เปิดจองวันหยุดให้คุณแล้ว', detail: `จองวันหยุดเดือน ${fmtMonthTH(req.body.month)} ได้เลย${req.body.note ? ` · ${req.body.note}` : ''}`,
          color: '#2563EB', path: `/leave?tab=booking&month=${req.body.month}`, buttonLabel: 'จองเลย',
        })
      }
      return reply.code(201).send(ok(row, isNew ? 'เปิดจองให้พนักงานแล้ว' : 'อัปเดตแล้ว'))
    } catch (e: any) {
      if (e.message === 'NOT_FOUND') return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพนักงาน'))
      throw e
    }
  })

  app.delete('/admin/weekly-off/employee-opens/:id', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('leave', 'edit')],
    schema: { tags: ['Admin'], summary: 'ยกเลิกการเปิดจองรายคน', security: [{ oauth2: [] }], params: { type: 'object', properties: { id: { type: 'string' } } } },
  }, async (req: any, reply) => {
    if (!(await removeEmployeeOpen(req.tenantId, req.params.id))) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบรายการ'))
    return ok(null, 'ยกเลิกแล้ว')
  })

  // ── Employee (LIFF): เช็คว่า period เปิดไหม ────────────────────────────────
  app.get('/employee/weekly-off/period-status', {
    preHandler: [tenantMiddleware],
    schema: { tags: ['Employee'], summary: 'เช็คว่าเปิดจองอยู่ไหม (LIFF)', security: [{ oauth2: [] }],
      querystring: { type: 'object', required: ['branchId', 'month'], properties: { branchId: { type: 'string' }, month: { type: 'string' } } } },
  }, async (req: any) => {
    // req.employeeId = ผู้ที่ล็อกอินอยู่ (จาก token) — เปิดจองรายคนให้คนนี้ไว้ไหมก็นับเป็น "เปิด" ด้วย
    const isOpen = await checkPeriodOpen(req.tenantId, req.query.branchId, req.query.month, req.employeeId)
    return ok({ is_open: isOpen })
  })

  // ── Employee (LIFF): ขอวันหยุดสัปดาห์ ──────────────────────────────
  app.post('/employee/weekly-off', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ขอวันหยุดประจำสัปดาห์ (LIFF)',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'week_start', 'day_of_week'],
        properties: {
          employee_id: { type: 'string' },
          week_start:  { type: 'string', description: 'YYYY-MM-DD' },
          day_of_week: { type: 'integer', minimum: 0, maximum: 6 },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    req.body.employee_id = req.employeeId
    if (!(await assertEmployeeBookingWindow(req, reply, resolveActualDateStr(new Date(req.body.week_start.slice(0, 10) + 'T00:00:00Z'), req.body.day_of_week).slice(0, 7)))) return
    try {
      const result = await createWeeklyOff(req.tenantId, req.body)
      notifyAdminsLine(req.tenantId, req.body.employee_id, {
        type: 'weekly_off',
        title: 'จองวันหยุดรออนุมัติ',
        detail: `หยุด ${thaiDayList([(() => { const d = new Date(req.body.week_start.slice(0, 10) + 'T00:00:00Z'); const off = req.body.day_of_week === 0 ? 6 : req.body.day_of_week - 1; if (d.getUTCDay() === req.body.day_of_week) return d.toISOString().slice(0, 10); d.setUTCDate(d.getUTCDate() + off); return d.toISOString().slice(0, 10) })()])}`,
        color: '#2563EB',
        // ต้องส่ง month มาด้วยเสมอ ไม่งั้นแอดมินกดจากไลน์แล้วหน้า weekly-off จะโชว์
        // เดือนปัจจุบันตามค่า default เฉยๆ ไม่ใช่เดือนที่พนักงานจองจริง (feedback
        // 2026-09-15: "กดแล้วมันไม่ไปยังหน้านั้นเลย")
        path: `/leave?tab=time-off&month=${req.body.week_start.slice(0, 7)}&focus=${result.id}`,
        buttonLabel: 'เปิดดู',
      })
      return reply.code(201).send(ok(result, 'ส่งคำขอวันหยุดสำเร็จ'))
    } catch (e: any) {
      if (e.message === 'ALREADY_REQUESTED') return reply.code(409).send(fail('ALREADY_REQUESTED', 'มีการขอวันหยุดสัปดาห์นี้แล้ว'))
      if (e.message === 'BOOKING_DISABLED') return reply.code(403).send(fail('BOOKING_DISABLED', 'กลุ่มของคุณปิดสิทธิ์จองวันหยุด'))
      if (e.message === 'OVER_QUOTA') return reply.code(400).send(fail('OVER_QUOTA', 'จองวันหยุดครบโควต้าของเดือนนี้แล้ว'))
      if (e.message === 'MONTHLY_CAP_EXCEEDED') return reply.code(400).send(fail('MONTHLY_CAP_EXCEEDED', capMessage(e.detail, 'รวมวันหยุด + พักร้อนเดือนนี้เกิน 10 วันแล้ว')))
      throw e
    }
  })

  // ── Employee (LIFF): ดูประวัติ weekly off ──────────────────────────
  app.get('/employee/weekly-off', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ดูประวัติวันหยุดสัปดาห์ของตัวเอง (LIFF)',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        required: ['employeeId'],
        properties: { employeeId: { type: 'string' } },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    const list = await listWeeklyOff(req.tenantId, { employeeId: req.employeeId })
    return ok(list)
  })

  // ── Employee (LIFF): ขอวันหยุดประจำเดือน ────────────────────────────
  app.post('/employee/weekly-off/monthly', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ขอวันหยุดประจำเดือน — 1 วันต่อเดือน (LIFF)',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'date'],
        properties: {
          employee_id: { type: 'string' },
          date:        { type: 'string', description: 'YYYY-MM-DD — วันที่จริงที่ต้องการหยุด' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    req.body.employee_id = req.employeeId
    if (!(await assertEmployeeBookingWindow(req, reply, req.body.date.slice(0, 7)))) return
    try {
      const result = await createMonthlyOff(req.tenantId, req.body)
      notifyAdminsLine(req.tenantId, req.body.employee_id, {
        type: 'weekly_off',
        title: 'จองวันหยุดรออนุมัติ',
        detail: `วันหยุดประจำเดือน ${thaiDayList([req.body.date])}`,
        color: '#2563EB',
        path: `/leave?tab=time-off&month=${req.body.date.slice(0, 7)}&focus=${result.id}`,
        buttonLabel: 'เปิดดู',
      })
      return reply.code(201).send(ok(result, 'ส่งคำขอวันหยุดสำเร็จ'))
    } catch (e: any) {
      if (e.message === 'ALREADY_REQUESTED') return reply.code(409).send(fail('ALREADY_REQUESTED', 'มีการขอวันหยุดเดือนนี้แล้ว'))
      if (e.message === 'BOOKING_DISABLED')  return reply.code(403).send(fail('BOOKING_DISABLED', 'สาขาของคุณปิดสิทธิ์จองวันหยุด'))
      throw e
    }
  })

  // ── Employee (LIFF): ขอวันหยุดทั้งเดือนรวดเดียว (weekly_off_mode = MONTHLY_BATCH) ──
  app.post('/employee/weekly-off/monthly-batch', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ขอวันหยุดครบทุกสัปดาห์ในเดือนรวดเดียว (LIFF) — สำหรับ employee ที่ weekly_off_mode = MONTHLY_BATCH',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'month', 'dates'],
        properties: {
          employee_id: { type: 'string' },
          month:       { type: 'string', description: 'YYYY-MM' },
          dates:       { type: 'array', items: { type: 'string' }, description: 'YYYY-MM-DD หนึ่งวันต่อสัปดาห์ ต้องครบทุกสัปดาห์ของเดือน' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    req.body.employee_id = req.employeeId
    if (!(await assertEmployeeBookingWindow(req, reply, req.body.month))) return
    try {
      const result = await createMonthlyBatchOff(req.tenantId, req.body)
      notifyAdminsLine(req.tenantId, req.body.employee_id, {
        type: 'weekly_off',
        title: 'จองวันหยุดรออนุมัติ',
        detail: `วันหยุด ${thaiDayList(req.body.dates ?? [])} (รวม ${(req.body.dates ?? []).length} วัน)`,
        color: '#2563EB',
        // เดิมไม่ส่ง month/focus มาเลย — กดจากไลน์แล้วเจอหน้าเดือนปัจจุบัน (ไม่ใช่
        // เดือนที่จอง) ไม่มีวันไหนให้โฟกัส มองเหมือนกดแล้วไม่ไปไหน (feedback 2026-09-15)
        path: `/leave?tab=time-off&month=${req.body.month}&focus=${result[0]?.id ?? ''}`,
        buttonLabel: 'เปิดดู',
      })
      return reply.code(201).send(ok(result, 'ส่งคำขอวันหยุดทั้งเดือนสำเร็จ'))
    } catch (e: any) {
      if (e.message === 'ALREADY_REQUESTED') return reply.code(409).send(fail('ALREADY_REQUESTED', 'มีการขอวันหยุดสัปดาห์ใดสัปดาห์หนึ่งในเดือนนี้ไปแล้ว'))
      if (e.message === 'INCOMPLETE_MONTH')  return reply.code(400).send(fail('INCOMPLETE_MONTH', 'ต้องเลือกวันหยุดให้ครบทุกสัปดาห์ของเดือนก่อนส่ง'))
      if (e.message === 'DUPLICATE_WEEK')    return reply.code(400).send(fail('DUPLICATE_WEEK', 'เลือกวันหยุดซ้ำสัปดาห์เดียวกัน'))
      if (e.message === 'DUPLICATE_DATE')    return reply.code(400).send(fail('DUPLICATE_DATE', 'เลือกวันที่ซ้ำกัน'))
      if (e.message === 'OVER_QUOTA')        return reply.code(400).send(fail('OVER_QUOTA', 'เลือกวันหยุดเกินโควต้าจองต่อเดือน'))
      if (e.message === 'INCOMPLETE_QUOTA')  return reply.code(400).send(fail('INCOMPLETE_QUOTA', 'ต้องจองวันหยุดให้ครบเท่าจำนวนเสาร์-อาทิตย์ของเดือนนั้นก่อนส่ง'))
      if (e.message === 'BOOKING_DISABLED')  return reply.code(403).send(fail('BOOKING_DISABLED', 'กลุ่มของคุณปิดสิทธิ์จองวันหยุด'))
      if (e.message === 'MONTHLY_CAP_EXCEEDED') return reply.code(400).send(fail('MONTHLY_CAP_EXCEEDED', capMessage(e.detail, 'รวมวันหยุด + พักร้อนเดือนนี้เกิน 10 วันแล้ว')))
      throw e
    }
  })

  // ── Employee (LIFF): ดู month-view (ตัวเอง + เพื่อนร่วมสาขา) ─────────
  app.get('/employee/weekly-off/month-view', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ดูวันหยุดประจำเดือนของตัวเองและเพื่อนร่วมสาขา (LIFF)',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        required: ['employeeId', 'month'],
        properties: {
          employeeId: { type: 'string' },
          month:      { type: 'string', description: 'YYYY-MM' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    const { month } = req.query
    const result = await getMonthView(req.tenantId, req.employeeId, month)
    return ok(result)
  })

  // ── Employee (LIFF): ยกเลิก/แก้ไขคำขอวันหยุดของตัวเอง ────────────────────
  // PENDING ยกเลิกได้เสมอ — APPROVED ยกเลิกได้ก็ต่อเมื่อช่วงเปิดรับจองของเดือนนั้น
  // ยังเปิดอยู่ (feedback 2026-09-14: เดิมอนุมัติแล้วแก้ไม่ได้เลย)
  app.delete('/employee/weekly-off/:id', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ยกเลิก/แก้ไขคำขอวันหยุด (LIFF) — PENDING ได้เสมอ, APPROVED ได้ถ้าช่วงจองยังเปิด',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      querystring: { type: 'object', required: ['employeeId'], properties: { employeeId: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    try {
      const deleted = await deleteMonthlyOff(req.tenantId, req.params.id, req.employeeId)
      if (!deleted) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบรายการ'))
      return ok(null, 'ยกเลิกคำขอแล้ว')
    } catch (e: any) {
      if (e.message === 'APPROVED_LOCKED') return reply.code(403).send(fail('APPROVED_LOCKED', 'วันที่อนุมัติแล้วแก้ไขเองไม่ได้ — กด "แก้ไขวันที่จอง" เพื่อขอเปลี่ยนวัน แล้วรอแอดมินอนุมัติ'))
      if (e.message === 'NOT_PENDING')    return reply.code(409).send(fail('NOT_PENDING', 'ยกเลิกได้เฉพาะรายการที่รอพิจารณา'))
      if (e.message === 'PERIOD_CLOSED')  return reply.code(409).send(fail('PERIOD_CLOSED', 'ช่วงเปิดรับจองของเดือนนี้ปิดแล้ว — แก้ไขไม่ได้'))
      throw e
    }
  })

  // ── Employee (LIFF): ขอเปลี่ยนวันของวันหยุดที่อนุมัติแล้ว (ต้องให้แอดมินอนุมัติ) ─────────────
  app.post('/employee/weekly-off/change', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ขอเปลี่ยนวันหยุดที่อนุมัติแล้วไปเป็นวันอื่น — วันเดิมยังอยู่จนกว่าแอดมินจะอนุมัติ (LIFF)',
      security: [{ oauth2: [] }],
      body: {
        type: 'object', required: ['request_id', 'new_date'],
        properties: { request_id: { type: 'string' }, new_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    try {
      const created = await requestWeeklyOffChange(req.tenantId, req.employeeId, req.body.request_id, req.body.new_date)
      // วันเดิมที่ขอเปลี่ยนจาก — ไว้ใส่ในการ์ดแจ้งเตือนว่า "จากวันไหนเป็นวันไหน"
      const oldReq = await prisma.weeklyOffRequest.findFirst({ where: { id: req.body.request_id, tenant_id: req.tenantId }, select: { week_start: true, day_of_week: true } })
      const oldDate = oldReq ? resolveActualDateStr(oldReq.week_start, oldReq.day_of_week) : null
      notifyAdminsLine(req.tenantId, req.employeeId, {
        type: 'weekly_off',
        title: 'ขอเปลี่ยนวันหยุด รออนุมัติ',
        detail: oldDate
          ? `ขอเปลี่ยนวันหยุดจาก ${thaiDayList([oldDate])} เป็น ${thaiDayList([req.body.new_date])}`
          : `ขอเปลี่ยนวันหยุดเป็น ${thaiDayList([req.body.new_date])}`,
        color: '#2563EB',
        path: `/leave?tab=time-off&month=${req.body.new_date.slice(0, 7)}&focus=${created.id}`,
        buttonLabel: 'เปิดดู',
      })
      return reply.code(201).send(ok(created, 'ส่งคำขอเปลี่ยนวันแล้ว — รอแอดมินอนุมัติ'))
    } catch (e: any) {
      const map: Record<string, [number, string]> = {
        NOT_FOUND: [404, 'ไม่พบวันหยุดที่ต้องการเปลี่ยน'],
        NOT_APPROVED: [409, 'เปลี่ยนวันได้เฉพาะวันหยุดที่อนุมัติแล้ว (รอพิจารณาอยู่ ยกเลิกแล้วจองใหม่ได้เลย)'],
        CHANGE_ALREADY_PENDING: [409, 'วันนี้มีคำขอเปลี่ยนวันที่รออนุมัติอยู่แล้ว'],
        SAME_DATE: [400, 'เลือกวันเดิม — กรุณาเลือกวันใหม่'],
        PAST_DATE: [400, 'เปลี่ยนไปเป็นวันที่ผ่านมาแล้วไม่ได้'],
        ALREADY_REQUESTED: [409, 'คุณมีวันหยุดวันนั้นอยู่แล้ว'],
        PERIOD_CLOSED: [409, 'ช่วงเปิดรับจองของเดือนนั้นปิดแล้ว'],
        OVER_QUOTA: [400, 'วันหยุดของเดือนนั้นครบโควต้าแล้ว'],
        MONTHLY_CAP_EXCEEDED: [400, 'รวมวันหยุด + พักร้อนเดือนนั้นเกิน 10 วันแล้ว'],
      }
      const hit = map[e.message]
      if (hit) return reply.code(hit[0]).send(fail(e.message, hit[1]))
      throw e
    }
  })

  // ── Employee (LIFF): ขอสลับวันหยุดกับเพื่อน (self-service) ──────────────
  // สลับได้เฉพาะระหว่างวันหยุดที่ "อนุมัติแล้ว" ทั้งคู่ — ยังไม่สลับจริงตรงนี้
  // แค่ส่งคำขอ + LINE ไปหาเพื่อนให้กดตอบรับก่อน (ดู /respond ด้านล่าง)
  app.post('/employee/weekly-off/swap-requests', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ขอสลับวันหยุดกับเพื่อน (ต้องอนุมัติแล้วทั้งคู่) — ส่ง LINE ไปให้เพื่อนตอบรับ',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'requester_off_id', 'target_off_id'],
        properties: {
          employee_id:      { type: 'string' },
          requester_off_id: { type: 'string' },
          target_off_id:    { type: 'string' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    req.body.employee_id = req.employeeId
    try {
      const result = await requestWeeklyOffSwap(req.tenantId, req.body.employee_id, {
        requesterOffId: req.body.requester_off_id, targetOffId: req.body.target_off_id,
      })
      const requesterName = result.requester.nickname ? `${result.requester.first_name} (${result.requester.nickname})` : `${result.requester.first_name} ${result.requester.last_name}`
      const [reqOff, targetOff] = await Promise.all([
        prisma.weeklyOffRequest.findUnique({ where: { id: req.body.requester_off_id } }),
        prisma.weeklyOffRequest.findUnique({ where: { id: req.body.target_off_id } }),
      ])
      if (reqOff && targetOff) {
        notifyEmployeeLine(req.tenantId, result.target_employee_id, requesterName, {
          title: 'ขอสลับวันหยุด',
          detail: `${requesterName} ขอสลับวันหยุด ${thaiDayList([resolveActualDateStr(targetOff.week_start, targetOff.day_of_week)])} ของคุณ กับวันหยุด ${thaiDayList([resolveActualDateStr(reqOff.week_start, reqOff.day_of_week)])} ของเขา`,
          color: '#7C3AED',
          path: `/leave?tab=booking&swap=${result.id}`,
          buttonLabel: 'ดูคำขอ',
        })
      }
      return reply.code(201).send(ok(result, 'ส่งคำขอสลับวันหยุดแล้ว รอเพื่อนตอบรับ'))
    } catch (e: any) {
      if (e.message === 'NOT_FOUND')      return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบรายการวันหยุดที่ระบุ'))
      if (e.message === 'SAME_EMPLOYEE')  return reply.code(400).send(fail('SAME_EMPLOYEE', 'ต้องเป็นคนละคนกัน'))
      if (e.message === 'NOT_APPROVED')   return reply.code(400).send(fail('NOT_APPROVED', 'สลับได้เฉพาะวันหยุดที่อนุมัติแล้วทั้งคู่'))
      if (e.message === 'ALREADY_PENDING') return reply.code(409).send(fail('ALREADY_PENDING', 'มีคำขอสลับที่รอตอบรับผูกกับวันนี้อยู่แล้ว'))
      throw e
    }
  })

  // ── Employee (LIFF): ดูคำขอสลับที่เกี่ยวกับตัวเอง (ขอไป/มีคนขอมา) ────────
  app.get('/employee/weekly-off/swap-requests', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ดูคำขอสลับวันหยุดที่เกี่ยวกับตัวเอง (LIFF)',
      security: [{ oauth2: [] }],
      querystring: { type: 'object', required: ['employeeId'], properties: { employeeId: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    return ok(await listMyWeeklyOffSwapRequests(req.tenantId, req.employeeId))
  })

  // ── Employee (LIFF): ตอบรับ/ปฏิเสธคำขอสลับ ───────────────────────────────
  app.post('/employee/weekly-off/swap-requests/:id/respond', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ตอบรับ/ปฏิเสธคำขอสลับวันหยุด — ยอมรับ = สลับจริงทันที + แจ้ง LINE ผู้ขอ/แอดมิน',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object',
        required: ['employee_id', 'accept'],
        properties: { employee_id: { type: 'string' }, accept: { type: 'boolean' } },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    req.body.employee_id = req.employeeId
    try {
      const { swapReq, swapped } = await respondWeeklyOffSwap(req.tenantId, req.params.id, req.body.employee_id, req.body.accept)
      const requesterName = swapReq.requester.nickname ? `${swapReq.requester.first_name} (${swapReq.requester.nickname})` : `${swapReq.requester.first_name} ${swapReq.requester.last_name}`
      const targetName    = swapReq.target.nickname    ? `${swapReq.target.first_name} (${swapReq.target.nickname})`       : `${swapReq.target.first_name} ${swapReq.target.last_name}`

      if (req.body.accept && swapped) {
        const newReqDate    = resolveActualDateStr(swapped.a.week_start, swapped.a.day_of_week)
        const newTargetDate = resolveActualDateStr(swapped.b.week_start, swapped.b.day_of_week)
        notifyEmployeeLine(req.tenantId, swapReq.requester_employee_id, targetName, {
          title: 'เพื่อนยอมรับคำขอสลับแล้ว',
          detail: `${targetName} ยอมรับการสลับวันหยุดแล้ว — ตอนนี้คุณหยุด ${thaiDayList([newReqDate])} แทน`,
          color: '#16A34A',
        })
        notifyAdminsLine(req.tenantId, swapReq.requester_employee_id, {
          type: 'weekly_off_swap',
          title: 'พนักงานสลับวันหยุดกันเอง',
          detail: `${requesterName} ↔ ${targetName}: ${requesterName} เปลี่ยนไปหยุด ${thaiDayList([newReqDate])}, ${targetName} เปลี่ยนไปหยุด ${thaiDayList([newTargetDate])}`,
          color: '#7C3AED',
          path: `/leave?tab=time-off&month=${newReqDate.slice(0, 7)}&focus=${swapped.a.id}`,
          buttonLabel: 'เปิดดู',
        })
      } else if (!req.body.accept) {
        notifyEmployeeLine(req.tenantId, swapReq.requester_employee_id, targetName, {
          title: 'เพื่อนปฏิเสธคำขอสลับ',
          detail: `${targetName} ไม่สะดวกสลับวันหยุดกับคุณ`,
          color: '#DC2626',
        })
      }

      return ok(null, req.body.accept ? 'สลับวันหยุดสำเร็จ' : 'ปฏิเสธคำขอแล้ว')
    } catch (e: any) {
      if (e.message === 'NOT_FOUND')    return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบคำขอ'))
      if (e.message === 'NOT_PENDING')  return reply.code(409).send(fail('NOT_PENDING', 'คำขอนี้ถูกตอบไปแล้ว'))
      if (e.message === 'NOT_APPROVED') return reply.code(409).send(fail('NOT_APPROVED', 'วันหยุดฝั่งใดฝั่งหนึ่งไม่ใช่สถานะอนุมัติแล้ว — สลับไม่ได้'))
      if (e.message === 'CONFLICT_A' || e.message === 'CONFLICT_B') return reply.code(409).send(fail('CONFLICT', 'มีฝั่งใดฝั่งหนึ่งจองวันหยุดสัปดาห์นั้นซ้อนอยู่แล้ว'))
      throw e
    }
  })
}
