// server/src/modules/leave/leave.route.ts
import { capMessage } from './monthly-cap'
import { getVacationProgress } from './vacation-policy.service'
import { listUnseenVacationNotices, markVacationNoticesSeen } from './vacation-notice.service'
import { FastifyInstance } from 'fastify'
import { tenantMiddleware } from '../../common/middleware/tenant'
import { requireRole }      from '../../common/middleware/rbac'
import { requirePermission, requirePermissionAny } from '../../common/middleware/permission'
import { resolveDeptScope } from '../../common/middleware/deptScope'
import { requireFeature }   from '../../common/middleware/feature'
import { ok, fail }         from '../../common/utils/response'
import { listLeaveRequests, getLeaveRequest, createLeaveRequest, updateLeaveRequest, approveLeaveRequest, rejectLeaveRequest, deleteLeaveRequest, getMonthColleagueLeaves } from './leave.service'
import { computeLeaveConflict } from './leave-conflict'
import { listLeaveBalances, upsertLeaveBalance, batchUpsertLeaveBalances, listEmployeesWithBalances } from './leave-balance.service'
import { notifyAdminsLine, notifyEmployeeLine } from '../notifications/line-push.service'

const LEAVE_LABEL_TH: Record<string, string> = {
  SICK: 'ลาป่วย', PERSONAL: 'ลากิจ', VACATION: 'พักร้อน', MATERNITY: 'ลาคลอด', COMPENSATE: 'หยุดชดเชย', OTHER: 'ลา',
}
const DOW_TH   = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัส', 'ศุกร์', 'เสาร์']
const MONTH_TH = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม']

// แจ้งทาง LINE เดิมใช้วันที่ดิบ "2026-10-01" อ่านไม่รู้ว่าวันอะไร (feedback:
// "เพิ่มวันด้วยว่าเป็นวันไหน") — แปลงเป็น "พฤหัสที่ 1 ตุลาคม 2569" แทน
function formatThaiDate(dateStr: string): string {
  const d = new Date(dateStr.slice(0, 10) + 'T00:00:00')
  return `${DOW_TH[d.getDay()]}ที่ ${d.getDate()} ${MONTH_TH[d.getMonth()]} ${d.getFullYear() + 543}`
}

// endpoint ฝั่ง LIFF ต้องใช้ req.employeeId (จาก JWT ที่ verify แล้วใน
// tenantMiddleware) เสมอ ห้ามเชื่อ employee_id/employeeId ที่ client ส่งมาตรงๆ —
// ไม่งั้นพนักงานคนหนึ่งจะยื่น/ดูวันลาแทนคนอื่นได้
function requireOwnEmployeeId(req: any, reply: any): boolean {
  if (!req.employeeId) {
    reply.code(401).send(fail('UNAUTHORIZED', 'ไม่พบตัวตนพนักงานจาก session'))
    return false
  }
  return true
}

// แจ้งพนักงานกลับทาง LINE ตอนใบลาถูกอนุมัติ/ปฏิเสธ — เดิมไม่มีเลย (มีแค่แจ้งแอดมิน
// ตอนยื่นคำขอ) พนักงานเลยไม่รู้ผลจนกว่าจะเปิดแอปมาเช็คเอง (feedback 2026-09-14)
function notifyLeaveResult(tenantId: string, req: { employee_id: string; leave_type: string; start_date: Date | string; end_date: Date | string; days: number; reject_note?: string | null }, approved: boolean) {
  const start = new Date(req.start_date).toISOString().slice(0, 10)
  const end   = new Date(req.end_date).toISOString().slice(0, 10)
  const dateRange = start === end ? formatThaiDate(start) : `${formatThaiDate(start)} – ${formatThaiDate(end)}`
  const label = LEAVE_LABEL_TH[req.leave_type] ?? 'ลา'
  notifyEmployeeLine(tenantId, req.employee_id, 'ฝ่ายบุคคล', approved ? {
    title: 'ใบลาอนุมัติแล้ว',
    detail: `${label} ${dateRange} (${req.days} วัน) ได้รับการอนุมัติแล้ว`,
    color: '#16A34A',
    path: '/leave?tab=request',
  } : {
    title: 'ใบลาไม่ได้รับการอนุมัติ',
    detail: `${label} ${dateRange} (${req.days} วัน)${req.reject_note ? ` — เหตุผล: ${req.reject_note}` : ''}`,
    color: '#DC2626',
    path: '/leave?tab=request',
  })
}

export async function leaveRoutes(app: FastifyInstance) {

  // ── Admin/Manager: ดู Leave requests ─────────────────────────────
  app.get('/admin/leave-requests', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'DEPT_HEAD'), requirePermissionAny([
      { feature: 'leave', action: 'view' },
      { feature: 'report_branch', action: 'view' }, { feature: 'report_employee', action: 'view' },
      { feature: 'report_executive', action: 'view' }, { feature: 'report_checkin', action: 'view' },
      { feature: 'report_leave', action: 'view' },
    ]), resolveDeptScope, requireFeature('leave_management')],
    schema: {
      tags: ['Admin'],
      summary: 'ดูรายการคำขอวันลาทั้งหมด (กรอง status / branchId / employeeId ได้ — DEPT_HEAD เห็นแค่แผนกที่ดูแล)',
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
    const requests = await listLeaveRequests(req.tenantId, {
      status: req.query.status,
      branchId: req.query.branchId,
      employeeId: req.query.employeeId,
      scopedEmployeeIds: req.scopedEmployeeIds,
    })
    return ok(requests)
  })

  // ── Admin/Manager/DEPT_HEAD: Approve ──────────────────────────────
  app.post('/admin/leave-requests/:id/approve', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'DEPT_HEAD'), requirePermission('leave', 'approve'), resolveDeptScope, requireFeature('leave_management')],
    schema: {
      tags: ['Admin'],
      summary: 'อนุมัติวันลา (DEPT_HEAD อนุมัติได้แค่คำขอของคนในแผนกที่ดูแล)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object',
        properties: {
          conflict_deduct_type: { type: ['string', 'null'], enum: ['SICK', 'PERSONAL', 'VACATION', 'MATERNITY', 'COMPENSATE', 'OTHER', null], description: 'ถ้าคำขอนี้ has_conflict=true เลือกได้ว่าจะหัก 1 วันจากโควต้าไหน — ไม่ส่ง/null = ไม่หัก' },
        },
      },
    },
  }, async (req: any, reply) => {
    const result = await approveLeaveRequest(req.tenantId, req.params.id, req.userId!, req.scopedEmployeeIds, req.body?.conflict_deduct_type)
    if (!result) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบคำขอ หรือไม่อยู่ในสถานะ PENDING'))
    notifyLeaveResult(req.tenantId, result, true)
    return ok(result, 'อนุมัติวันลาสำเร็จ')
  })

  // ── Admin/Manager/DEPT_HEAD: Reject ───────────────────────────────
  app.post('/admin/leave-requests/:id/reject', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'DEPT_HEAD'), requirePermission('leave', 'approve'), resolveDeptScope, requireFeature('leave_management')],
    schema: {
      tags: ['Admin'],
      summary: 'ปฏิเสธวันลา (DEPT_HEAD ปฏิเสธได้แค่คำขอของคนในแผนกที่ดูแล)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object',
        properties: { reject_note: { type: 'string' } },
      },
    },
  }, async (req: any, reply) => {
    const rejected = await rejectLeaveRequest(req.tenantId, req.params.id, req.userId!, req.body?.reject_note, req.scopedEmployeeIds)
    if (!rejected) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบคำขอ หรือไม่อยู่ในสถานะ PENDING'))
    notifyLeaveResult(req.tenantId, rejected, false)
    return ok(null, 'ปฏิเสธวันลาแล้ว')
  })

  // ── Admin/Manager/DEPT_HEAD: Bulk approve / reject ────────────────
  // อนุมัติ/ปฏิเสธหลายคำขอในครั้งเดียว (งาน triage รายวัน) — ทำทีละอันตามลำดับ,
  // คืนจำนวนที่สำเร็จ/ข้าม (คำขอที่ไม่ใช่ PENDING แล้ว หรืออยู่นอก scope ของ DEPT_HEAD)
  const bulkBodySchema = {
    type: 'object',
    required: ['ids'],
    properties: {
      ids:         { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 200 },
      reject_note: { type: 'string' },
    },
  }
  for (const action of ['approve', 'reject'] as const) {
    app.post(`/admin/leave-requests/bulk-${action}`, {
      preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'DEPT_HEAD'), requirePermission('leave', 'approve'), resolveDeptScope, requireFeature('leave_management')],
      schema: {
        tags: ['Admin'],
        summary: `${action === 'approve' ? 'อนุมัติ' : 'ปฏิเสธ'}คำขอวันลาหลายรายการในครั้งเดียว`,
        security: [{ oauth2: [] }],
        body: bulkBodySchema,
      },
    }, async (req: any) => {
      let done = 0, skipped = 0
      for (const id of req.body.ids as string[]) {
        try {
          const r = action === 'approve'
            ? await approveLeaveRequest(req.tenantId, id, req.userId!, req.scopedEmployeeIds)
            : await rejectLeaveRequest(req.tenantId, id, req.userId!, req.body?.reject_note, req.scopedEmployeeIds)
          if (r) { done++; notifyLeaveResult(req.tenantId, r, action === 'approve') } else skipped++
        } catch { skipped++ }
      }
      return ok({ done, skipped }, `${action === 'approve' ? 'อนุมัติ' : 'ปฏิเสธ'} ${done} รายการ${skipped ? ` · ข้าม ${skipped}` : ''}`)
    })
  }

  // ── Admin: สร้างวันลาแทนพนักงาน (อนุมัติอัตโนมัติทันที) ────────────
  app.post('/admin/leave-requests', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('leave', 'add'), requireFeature('leave_management')],
    schema: {
      tags: ['Admin'],
      summary: 'Admin สร้างคำขอวันลาแทนพนักงาน (อนุมัติอัตโนมัติ — คนลงคือคนอนุมัติอยู่แล้วในตัว)',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'leave_type', 'start_date', 'end_date', 'days'],
        properties: {
          employee_id: { type: 'string' },
          leave_type:  { type: 'string', enum: ['SICK', 'PERSONAL', 'VACATION', 'MATERNITY', 'COMPENSATE', 'OTHER'] },
          custom_type_id: { type: 'string', description: 'เมื่อ leave_type = OTHER' },
          start_date:  { type: 'string', description: 'YYYY-MM-DD' },
          end_date:    { type: 'string', description: 'YYYY-MM-DD' },
          days:        { type: 'number', description: 'ใช้กับ leave_period=FULL — ครึ่งวัน/CUSTOM ระบบคำนวณเอง' },
          leave_period:{ type: 'string', enum: ['FULL', 'MORNING', 'AFTERNOON', 'CUSTOM'], description: 'FULL=เต็มวัน, MORNING/AFTERNOON=ครึ่งวัน (0.5), CUSTOM=ระบุช่วงเวลา — ไม่เต็มวันต้องลา 1 วัน' },
          start_time:  { type: 'string', description: 'HH:mm — เฉพาะ leave_period=CUSTOM' },
          end_time:    { type: 'string', description: 'HH:mm — เฉพาะ leave_period=CUSTOM' },
          reason:      { type: 'string' },
          force:       { type: 'boolean', description: 'true = ยืนยันเพิ่มให้ ทั้งที่ cascade ปิดสิทธิ์การลา (เก็บ audit)' },
        },
      },
    },
  }, async (req: any, reply) => {
    try {
      const request = await createLeaveRequest(req.tenantId, { ...req.body, autoApprove: true, reviewedBy: req.userId, force: req.body.force === true })
      return reply.code(201).send(ok(request, 'สร้างคำขอวันลาสำเร็จ (อนุมัติอัตโนมัติ)'))
    } catch (e: any) {
      if (e.message === 'LEAVE_OVERLAP')       return reply.code(409).send(fail('LEAVE_OVERLAP', 'มีวันลาที่ทับซ้อนกันอยู่แล้ว'))
      if (e.message === 'INSUFFICIENT_BALANCE') return reply.code(400).send(fail('INSUFFICIENT_BALANCE', 'วันลาคงเหลือไม่เพียงพอ'))
      if (e.message === 'LEAVE_DISABLED')       return reply.code(403).send(fail('LEAVE_DISABLED', 'สาขา/กลุ่มของพนักงานนี้ปิดการลาประเภทนี้ (ลาป่วย/ลาคลอดยังยื่นได้) — ส่ง force=true เพื่อยืนยันเพิ่มให้อยู่ดี'))
      if (e.message === 'PARTIAL_LEAVE_SINGLE_DAY') return reply.code(400).send(fail('PARTIAL_LEAVE_SINGLE_DAY', 'ลาครึ่งวัน/ระบุช่วงเวลา ต้องเป็นวันเดียว (วันเริ่ม = วันสิ้นสุด)'))
      if (e.message === 'INVALID_TIME_RANGE')  return reply.code(400).send(fail('INVALID_TIME_RANGE', 'ช่วงเวลาที่ลาไม่ถูกต้อง (เวลาสิ้นสุดต้องหลังเวลาเริ่ม)'))
      if (e.message === 'MONTHLY_CAP_EXCEEDED') return reply.code(400).send(fail('MONTHLY_CAP_EXCEEDED', capMessage(e.detail, 'รวมวันหยุด + พักร้อนเดือนนี้เกิน 10 วันแล้ว — ส่ง force=true เพื่อยืนยันเพิ่มให้อยู่ดี')))
      throw e
    }
  })

  // ── Admin: แก้ไขคำขอวันลา ────────────────────────────────────────
  app.patch('/admin/leave-requests/:id', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('leave', 'edit'), requireFeature('leave_management')],
    schema: {
      tags: ['Admin'],
      summary: 'แก้ไขคำขอวันลา',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object',
        properties: {
          leave_type:  { type: 'string', enum: ['SICK', 'PERSONAL', 'VACATION', 'MATERNITY', 'COMPENSATE'] },
          start_date:  { type: 'string', description: 'YYYY-MM-DD' },
          end_date:    { type: 'string', description: 'YYYY-MM-DD' },
          days:        { type: 'number' },
          leave_period:{ type: 'string', enum: ['FULL', 'MORNING', 'AFTERNOON', 'CUSTOM'] },
          start_time:  { type: 'string', description: 'HH:mm — เฉพาะ leave_period=CUSTOM' },
          end_time:    { type: 'string', description: 'HH:mm — เฉพาะ leave_period=CUSTOM' },
          reason:      { type: 'string' },
        },
      },
    },
  }, async (req: any, reply) => {
    try {
      const result = await updateLeaveRequest(req.tenantId, req.params.id, req.body)
      if (!result) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบคำขอ'))
      return ok(result, 'แก้ไขสำเร็จ')
    } catch (e: any) {
      if (e.message === 'LEAVE_OVERLAP') return reply.code(409).send(fail('LEAVE_OVERLAP', 'มีวันลาที่ทับซ้อนกันอยู่แล้ว'))
      if (e.message === 'PARTIAL_LEAVE_SINGLE_DAY') return reply.code(400).send(fail('PARTIAL_LEAVE_SINGLE_DAY', 'ลาครึ่งวัน/ระบุช่วงเวลา ต้องเป็นวันเดียว'))
      if (e.message === 'INVALID_TIME_RANGE')  return reply.code(400).send(fail('INVALID_TIME_RANGE', 'ช่วงเวลาที่ลาไม่ถูกต้อง'))
      if (e.message === 'INVALID_LEAVE_TYPE') return reply.code(400).send(fail('INVALID_LEAVE_TYPE', 'ประเภทการลาไม่ถูกต้อง'))
      throw e
    }
  })

  // ── Admin: ลบคำขอวันลา ───────────────────────────────────────────
  app.delete('/admin/leave-requests/:id', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('leave', 'delete'), requireFeature('leave_management')],
    schema: {
      tags: ['Admin'],
      summary: 'ลบคำขอวันลา (ถ้า APPROVED จะคืนวันลากลับ)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    const result = await deleteLeaveRequest(req.tenantId, req.params.id)
    if (!result) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบคำขอ'))
    return ok(null, 'ลบคำขอวันลาสำเร็จ')
  })

  // ── Employee (LIFF): ขอวันลา ──────────────────────────────────────
  app.post('/employee/leave-requests', {
    preHandler: [tenantMiddleware, requireFeature('leave_management')],
    schema: {
      tags: ['Employee'],
      summary: 'ยื่นคำขอวันลา (LIFF)',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'leave_type', 'start_date', 'end_date', 'days'],
        properties: {
          employee_id: { type: 'string' },
          // COMPENSATE เปิดให้พนักงานยื่นเองได้ (ผ่านหน้าจองวันหยุด → ใช้โควต้าพักร้อน/ชดเชย)
          // แต่ยังถูก gate ด้วย LeaveBalance เหมือนประเภทอื่น — ถ้าแอดมินไม่เคย grant โควต้า
          // ให้ (total_days=0) จะขอไม่ผ่านอยู่ดี (INSUFFICIENT_BALANCE)
          leave_type:  { type: 'string', enum: ['SICK', 'PERSONAL', 'VACATION', 'MATERNITY', 'COMPENSATE', 'OTHER'] },
          custom_type_id: { type: 'string', description: 'เมื่อ leave_type = OTHER' },
          start_date:  { type: 'string', description: 'YYYY-MM-DD' },
          end_date:    { type: 'string', description: 'YYYY-MM-DD' },
          days:        { type: 'number' },
          leave_period:{ type: 'string', enum: ['FULL', 'MORNING', 'AFTERNOON', 'CUSTOM'] },
          start_time:  { type: 'string', description: 'HH:mm — เฉพาะ leave_period=CUSTOM' },
          end_time:    { type: 'string', description: 'HH:mm — เฉพาะ leave_period=CUSTOM' },
          reason:      { type: 'string' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    try {
      // พนักงานยื่นเอง — บังคับ force/autoApprove = false เสมอ (กันส่ง flag ตรงๆ ผ่าน body)
      const employee_id = req.employeeId
      const { leave_type, custom_type_id, start_date, end_date, days, reason, leave_period, start_time, end_time } = req.body
      const request = await createLeaveRequest(req.tenantId, { employee_id, leave_type, custom_type_id, start_date, end_date, days, reason, leave_period, start_time, end_time })
      const dateRange = start_date === end_date ? formatThaiDate(start_date) : `${formatThaiDate(start_date)} – ${formatThaiDate(end_date)}`
      notifyAdminsLine(req.tenantId, employee_id, {
        type: 'leave',
        title: 'ใบลารออนุมัติ',
        detail: `${LEAVE_LABEL_TH[leave_type] ?? 'ลา'} ${dateRange} (${days} วัน)${request.over_limit_note ? ' · ⚠ เกินเพดานรวมหยุด+พักร้อน/เดือน' : ''}`,
        color: '#EA580C',
        path: `/leave?tab=requests&approve=${request.id}`,
      })
      return reply.code(201).send(ok(request, request.over_limit_note ? 'ยื่นคำขอสำเร็จ — เกินเพดานรวมหยุด+พักร้อน/เดือน รอแอดมินพิจารณา' : 'ยื่นคำขอวันลาสำเร็จ'))
    } catch (e: any) {
      if (e.message === 'LEAVE_OVERLAP')       return reply.code(409).send(fail('LEAVE_OVERLAP', 'มีวันลาที่ทับซ้อนกันอยู่แล้ว'))
      if (e.message === 'INSUFFICIENT_BALANCE') return reply.code(400).send(fail('INSUFFICIENT_BALANCE', 'วันลาคงเหลือไม่เพียงพอ'))
      if (e.message === 'LEAVE_DISABLED')       return reply.code(403).send(fail('LEAVE_DISABLED', 'สาขาของคุณปิดการลาประเภทนี้ — ยื่นได้เฉพาะลาป่วย/ลาคลอด'))
      if (e.message === 'LEAVE_BACKDATE_EXCEEDED') return reply.code(400).send(fail('LEAVE_BACKDATE_EXCEEDED', 'ยื่นลาย้อนหลังเกินกำหนดของบริษัท — ติดต่อแอดมินให้บันทึกให้'))
      if (e.message === 'PARTIAL_LEAVE_SINGLE_DAY') return reply.code(400).send(fail('PARTIAL_LEAVE_SINGLE_DAY', 'ลาครึ่งวัน/ระบุช่วงเวลา ต้องเป็นวันเดียว'))
      if (e.message === 'INVALID_TIME_RANGE')  return reply.code(400).send(fail('INVALID_TIME_RANGE', 'ช่วงเวลาที่ลาไม่ถูกต้อง'))
      if (e.message === 'INVALID_LEAVE_TYPE') return reply.code(400).send(fail('INVALID_LEAVE_TYPE', 'ประเภทการลาไม่ถูกต้อง'))
      if (e.message === 'MONTHLY_CAP_EXCEEDED') return reply.code(400).send(fail('MONTHLY_CAP_EXCEEDED', capMessage(e.detail, 'รวมวันหยุด + พักร้อนเดือนนี้เกิน 10 วันแล้ว')))
      throw e
    }
  })

  // ── Employee (LIFF): พรีวิวก่อนกดยื่น — ลาทับวันหยุด/วันลาของคนตำแหน่งเดียวกันไหม + ยอดหักกี่บาท ────
  app.get('/employee/leave-requests/conflict-preview', {
    preHandler: [tenantMiddleware, requireFeature('leave_management')],
    schema: {
      tags: ['Employee'],
      summary: 'พรีวิวการลาทับวันหยุด/วันลาคนตำแหน่งเดียวกัน + ยอดหักเป็นเงิน (LIFF)',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        required: ['start_date', 'end_date'],
        properties: { start_date: { type: 'string', description: 'YYYY-MM-DD' }, end_date: { type: 'string', description: 'YYYY-MM-DD' } },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    return ok(await computeLeaveConflict(req.tenantId, req.employeeId, req.query.start_date, req.query.end_date))
  })

  // ── Employee (LIFF): เพื่อนตำแหน่ง/สาขาเดียวกันที่ลาทับเดือนนี้ ────
  // ใช้แสดงจุดสีบนปฏิทินหน้าจองวันหยุด (โหมดพักร้อน/ชดเชย) เหมือนวันหยุดประจำ
  app.get('/employee/leave-requests/colleagues', {
    preHandler: [tenantMiddleware, requireFeature('leave_management')],
    schema: {
      tags: ['Employee'],
      summary: 'ดูเพื่อนร่วมสาขา/ตำแหน่งที่ลาทับช่วงเดือนนี้ (LIFF) — สำหรับปฏิทินหน้าจองวันหยุด',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        required: ['employeeId', 'month'],
        properties: { employeeId: { type: 'string' }, month: { type: 'string', description: 'YYYY-MM' } },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    return ok(await getMonthColleagueLeaves(req.tenantId, req.employeeId, req.query.month))
  })

  // ── Employee (LIFF): ดูประวัติวันลาตัวเอง ─────────────────────────
  app.get('/employee/leave-requests', {
    preHandler: [tenantMiddleware, requireFeature('leave_management')],
    schema: {
      tags: ['Employee'],
      summary: 'ดูประวัติวันลาของตัวเอง (LIFF)',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        properties: { employeeId: { type: 'string' } },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    const requests = await listLeaveRequests(req.tenantId, { employeeId: req.employeeId })
    return ok(requests)
  })

  // ── Admin: Leave Balance ──────────────────────────────────────────

  // GET /api/v1/admin/leave-balances/employees — พนักงานทุกคนพร้อม balance รวม
  app.get('/admin/leave-balances/employees', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE'), requirePermission('leave', 'view'), requireFeature('leave_balance')],
    schema: {
      tags: ['Admin'],
      summary: 'ดูพนักงานทุกคนพร้อม leave balance ทุกประเภท (สำหรับหน้า leave-balance)',
      security: [{ oauth2: [] }],
      querystring: { type: 'object', properties: { year: { type: 'integer' } } },
    },
  }, async (req: any) => {
    const year = req.query.year ? Number(req.query.year) : new Date().getFullYear()
    const data = await listEmployeesWithBalances(req.tenantId, year)
    return ok(data)
  })

  // POST /api/v1/admin/leave-balances/batch — batch upsert
  app.post('/admin/leave-balances/batch', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('leave', 'edit'), requireFeature('leave_balance')],
    schema: {
      tags: ['Admin'],
      summary: 'Batch upsert leave balances (apply default / seniority)',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['year', 'items'],
        properties: {
          year:  { type: 'integer' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              required: ['employee_id', 'leave_type', 'total_days'],
              properties: {
                employee_id: { type: 'string' },
                leave_type:  { type: 'string', enum: ['SICK', 'PERSONAL', 'VACATION', 'MATERNITY', 'COMPENSATE'] },
                total_days:  { type: 'number' },
              },
            },
          },
        },
      },
    },
  }, async (req: any) => {
    const { year, items } = req.body
    const result = await batchUpsertLeaveBalances(
      req.tenantId,
      items.map((i: any) => ({ ...i, year })),
      req.userId,
    )
    return ok(result, `บันทึก ${result.count} รายการสำเร็จ`)
  })

  // GET /api/v1/admin/leave-balances
  app.get('/admin/leave-balances', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE'), requirePermission('leave', 'view'), requireFeature('leave_balance')],
    schema: {
      tags: ['Admin'],
      summary: 'ดูโควต้าวันลาของพนักงาน',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        properties: {
          employeeId: { type: 'string' },
          year:       { type: 'integer' },
        },
      },
    },
  }, async (req: any) => {
    const balances = await listLeaveBalances(req.tenantId, {
      employeeId: req.query.employeeId,
      year:       req.query.year ? Number(req.query.year) : undefined,
    })
    return ok(balances)
  })

  // PUT /api/v1/admin/leave-balances
  app.put('/admin/leave-balances', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN'), requirePermission('leave', 'edit'), requireFeature('leave_balance')],
    schema: {
      tags: ['Admin'],
      summary: 'ตั้งค่าโควต้าวันลา (upsert)',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'leave_type', 'year', 'total_days'],
        properties: {
          employee_id: { type: 'string' },
          leave_type:  { type: 'string', enum: ['SICK', 'PERSONAL', 'VACATION', 'MATERNITY', 'COMPENSATE'] },
          year:        { type: 'integer' },
          total_days:  { type: 'number' },
        },
      },
    },
  }, async (req: any) => {
    const balance = await upsertLeaveBalance(req.tenantId, req.body, req.userId)
    return ok(balance, 'ตั้งค่าโควต้าสำเร็จ')
  })

  // ── Employee (LIFF): ดูวันลาคงเหลือ ─────────────────────────────

  // GET /api/v1/employee/vacation-progress — อีกกี่วัน/เดือน/ปีจะได้สิทธิ์พักร้อน (ผ่านโปร + ครบ 1 ปี)
  app.get('/employee/vacation-progress', {
    preHandler: [tenantMiddleware, requireFeature('leave_balance')],
    schema: {
      tags: ['Employee'],
      summary: 'ความคืบหน้าสิทธิ์พักร้อนตามอายุงานของตัวเอง (LIFF)',
      security: [{ oauth2: [] }],
      querystring: { type: 'object', required: ['employeeId'], properties: { employeeId: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    return ok(await getVacationProgress(req.tenantId, req.employeeId))
  })

  // GET /api/v1/employee/vacation-notices — พักร้อนที่แอดมินเพิ่มให้และยังไม่ได้กดรับทราบ
  app.get('/employee/vacation-notices', {
    preHandler: [tenantMiddleware, requireFeature('leave_balance')],
    schema: { tags: ['Employee'], summary: 'รายการแจ้งได้พักร้อนเพิ่มที่ยังไม่รับทราบ (LIFF)', security: [{ oauth2: [] }] },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    return ok(await listUnseenVacationNotices(req.tenantId, req.employeeId))
  })

  // POST /api/v1/employee/vacation-notices/ack — กดรับทราบ (เฉพาะรายการของตัวเอง)
  app.post('/employee/vacation-notices/ack', {
    preHandler: [tenantMiddleware, requireFeature('leave_balance')],
    schema: {
      tags: ['Employee'], summary: 'รับทราบการได้พักร้อนเพิ่ม (LIFF)', security: [{ oauth2: [] }],
      body: { type: 'object', required: ['ids'], properties: { ids: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string' } } } },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    return ok(await markVacationNoticesSeen(req.tenantId, req.employeeId, req.body.ids))
  })

  // GET /api/v1/employee/leave-balances
  app.get('/employee/leave-balances', {
    preHandler: [tenantMiddleware, requireFeature('leave_balance')],
    schema: {
      tags: ['Employee'],
      summary: 'ดูวันลาคงเหลือของตัวเอง (LIFF)',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        required: ['employeeId'],
        properties: {
          employeeId: { type: 'string' },
          year:       { type: 'integer' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    const balances = await listLeaveBalances(req.tenantId, {
      employeeId: req.employeeId,
      year:       req.query.year ? Number(req.query.year) : undefined,
    })
    return ok(balances)
  })
}
