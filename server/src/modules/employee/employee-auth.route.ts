// server/src/modules/employee/employee-auth.route.ts
import { FastifyInstance } from 'fastify'
import { ok, fail }        from '../../common/utils/response'
import { getTenantByChannelId, verifyLiffIdToken } from '../line/line.service'
import { prisma } from '../../common/utils/prisma'
import { resolveHolidayPolicy } from '../group/group.service'
import { isFeatureEnabled } from '../../common/utils/features'

// URL เว็บแอดมิน — สำหรับพนักงานที่ได้สิทธิ์แอดมิน กด "สลับไปเว็บแอดมิน" ใน LIFF
const ADMIN_APP_URL = process.env.ADMIN_APP_URL || 'https://timeline-admin.vercel.app'

// กันเดา employee_code (feedback 2026-09-28 "verify code นี่เอามาจากไหน" —
// พบว่า employee_code เป็นแค่รหัสพนักงานที่โชว์ทั่วแอดมิน ไม่ใช่ความลับจริง
// รูปแบบ {ปี พ.ศ. 2 หลัก}-{แผนก 2 ตัว}-{เลขรัน 3 หลัก} เดาง่ายมาก) — lock
// ตาม line_user_id ที่ verify กับ LINE จริงแล้ว (ยืนยันตัวตนจริงก่อนถึงจุดนี้
// เสมอ กันสร้างบัญชี LINE ใหม่ไล่เดาได้ง่ายเกินไป) ไม่ใช้ library ใหม่ เพราะรัน
// instance เดียว (single container) in-memory พอ
const CODE_ATTEMPT_MAX   = 5
const CODE_LOCKOUT_MS    = 15 * 60 * 1000
const codeAttempts       = new Map<string, { count: number; lockedUntil?: number }>()

function checkCodeLockout(key: string): number | null {
  const rec = codeAttempts.get(key)
  if (rec?.lockedUntil && rec.lockedUntil > Date.now()) return Math.ceil((rec.lockedUntil - Date.now()) / 1000)
  return null
}
function recordCodeFailure(key: string) {
  const rec = codeAttempts.get(key) ?? { count: 0 }
  rec.count++
  if (rec.count >= CODE_ATTEMPT_MAX) { rec.lockedUntil = Date.now() + CODE_LOCKOUT_MS; rec.count = 0 }
  codeAttempts.set(key, rec)
}
function recordCodeSuccess(key: string) {
  codeAttempts.delete(key)
}

export async function employeeAuthRoutes(app: FastifyInstance) {

  // POST /api/v1/employee/auth/liff
  // Exchange LIFF idToken → JWT (ไม่ต้องมี auth middleware — นี่คือ auth endpoint)
  app.post('/employee/auth/liff', {
    schema: {
      tags: ['Employee'],
      summary: 'แลก LIFF idToken เป็น JWT (สำหรับ LIFF app)',
      body: {
        type: 'object',
        required: ['liff_token', 'line_user_id', 'line_channel_id'],
        properties: {
          liff_token:      { type: 'string' },
          line_user_id:    { type: 'string' },
          line_channel_id: { type: 'string' },
        },
      },
    },
  }, async (req: any, reply) => {
    const { liff_token, line_user_id, line_channel_id } = req.body

    // 1. หา tenant จาก channel_id
    const config = await getTenantByChannelId(line_channel_id)
    if (!config) return reply.code(401).send(fail('INVALID_CHANNEL', 'ไม่พบ tenant สำหรับ Line Channel นี้'))
    if (!config.tenant.is_active) return reply.code(403).send(fail('TENANT_INACTIVE', 'บัญชีไม่ได้ใช้งาน'))

    // 2. ยืนยัน LIFF token กับ Line API
    const verifiedUserId = await verifyLiffIdToken(liff_token, line_channel_id)
    if (!verifiedUserId || verifiedUserId !== line_user_id) {
      return reply.code(401).send(fail('INVALID_TOKEN', 'LIFF token ไม่ถูกต้อง'))
    }

    // 3. หา employee จาก line_user_id + tenant_id
    const employee = await prisma.employee.findFirst({
      where: { line_user_id, tenant_id: config.tenant.id, deleted_at: null, is_active: true },
      include: {
        branch: { select: { id: true, name: true, require_location_for_scan: true } },
        employee_status_type: { select: { id: true, name: true, monthly_off_quota: true, off_quota_mode: true, saturday_rule: true, sunday_rule: true, off_on_public_holiday: true } },
        admin_user: { select: { is_active: true } },
        extra_branches: { select: { branch: { select: { id: true, name: true, require_location_for_scan: true } } } },
      },
    })
    if (!employee) {
      return reply.code(404).send(fail('EMPLOYEE_NOT_FOUND', 'ไม่พบพนักงาน กรุณายืนยันตัวตนก่อน'))
    }

    // 4. ออก JWT
    const token = await (app as any).jwt.sign({
      id:          employee.id,
      tenant_id:   config.tenant.id,
      role:        'EMPLOYEE',
      employee_id: employee.id,
    }, { expiresIn: '12h' })

    // สิทธิ์จอง/ลา — cascade 6 ชั้น กลุ่ม→สาขา→ฝ่าย→แผนก→ตำแหน่ง→บุคคล (ดู group.service.ts)
    // ใช้ซ่อน UI ฝั่ง LIFF เมื่อปิด (เช่น สมาร์ทจิ๊กซอว์ หยุดได้แค่เสาร์-อาทิตย์ตายตัว)
    const [policy, tenant] = await Promise.all([
      resolveHolidayPolicy(config.tenant.id, employee.id),
      prisma.tenant.findFirst({ where: { id: config.tenant.id }, select: { leave_backdate_days: true, enabled_features: true, self_resignation_enabled: true } }),
    ])
    const { booking_enabled, leave_enabled, saturday_rule, sunday_rule, booking_quota, off_quota_mode } = policy
    const ff = (k: string) => isFeatureEnabled(tenant?.enabled_features, k as any)
    const admin_access = !!employee.admin_user?.is_active

    return ok({ token, employee: {
      id: employee.id, first_name: employee.first_name, last_name: employee.last_name, nickname: employee.nickname,
      employee_code: employee.employee_code, branch: employee.branch,
      extra_branches: employee.extra_branches.map(eb => eb.branch),
      hired_at: employee.hired_at, status: employee.status,
      weekly_off_mode: employee.weekly_off_mode, employee_status_type: employee.employee_status_type,
      photo_url: employee.photo_url ?? null, booking_enabled, leave_enabled, saturday_rule, sunday_rule, booking_quota, off_quota_mode,
      leave_backdate_days: tenant?.leave_backdate_days ?? null,
      feat_disciplinary: ff('disciplinary'), feat_resignation: ff('resignation') && (tenant?.self_resignation_enabled ?? true),
      feat_document_request: ff('document_request'),
      offsite_checkin_enabled: employee.offsite_checkin_enabled,
      gps_checkin_enabled: employee.gps_checkin_enabled,
      // สาขาหลัก/สาขารองที่เช็คอินได้ มีสาขาไหนบังคับ "ต้องอนุญาตตำแหน่งก่อนสแกน" ไหม — แอปใช้ตัดสินใจก่อนเปิดกล้อง
      require_location_for_scan: !!employee.branch?.require_location_for_scan || employee.extra_branches.some(eb => eb.branch.require_location_for_scan),
      admin_access, admin_url: admin_access ? ADMIN_APP_URL : null,
    } }, 'เข้าสู่ระบบสำเร็จ')
  })

  // GET /api/v1/employee/list?line_channel_id=xxx
  // ดึงรายชื่อพนักงานที่ยังไม่ผูก Line (สำหรับหน้า verify)
  app.get('/employee/list', {
    schema: {
      tags: ['Employee'],
      summary: 'รายชื่อพนักงานที่ยังไม่ผูก Line (ใช้ตอน verify)',
      querystring: {
        type: 'object',
        required: ['line_channel_id'],
        properties: { line_channel_id: { type: 'string' } },
      },
    },
  }, async (req: any, reply) => {
    const config = await getTenantByChannelId(req.query.line_channel_id)
    if (!config) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบ tenant'))

    const employees = await prisma.employee.findMany({
      where: {
        tenant_id:  config.tenant.id,
        deleted_at: null,
        is_active:  true,
      },
      select: {
        id: true, first_name: true, last_name: true,
        nickname: true, department: true, employee_code: true,
        branch: { select: { id: true, name: true } },
      },
      orderBy: [{ branch_id: 'asc' }, { first_name: 'asc' }],
    })

    return ok(employees)
  })

  // POST /api/v1/employee/link
  // พนักงานเลือกชื่อตัวเองจากรายการ → ผูก line_user_id ทันที (ไม่ต้องกรอกรหัส)
  app.post('/employee/link', {
    schema: {
      tags: ['Employee'],
      summary: 'ผูก Line UID กับพนักงานที่เลือก — ต้องกรอกรหัสพนักงานยืนยันด้วย (กันเลือกชื่อคนอื่นจากลิสต์แล้วผูกสวมรอย)',
      body: {
        type: 'object',
        required: ['liff_token', 'line_user_id', 'line_channel_id', 'employee_id', 'employee_code'],
        properties: {
          liff_token:      { type: 'string' },
          line_user_id:    { type: 'string' },
          line_channel_id: { type: 'string' },
          employee_id:     { type: 'string' },
          employee_code:   { type: 'string' },
        },
      },
    },
  }, async (req: any, reply) => {
    const { liff_token, line_user_id, line_channel_id, employee_id, employee_code } = req.body

    const config = await getTenantByChannelId(line_channel_id)
    if (!config) return reply.code(401).send(fail('INVALID_CHANNEL', 'ไม่พบ tenant'))

    const verifiedUid = await verifyLiffIdToken(liff_token, line_channel_id)
    if (!verifiedUid || verifiedUid !== line_user_id) {
      return reply.code(401).send(fail('INVALID_TOKEN', 'LIFF token ไม่ถูกต้อง'))
    }

    const retryAfterSec = checkCodeLockout(line_user_id)
    if (retryAfterSec) {
      return reply.code(429).send(fail('TOO_MANY_ATTEMPTS', `กรอกรหัสพนักงานผิดหลายครั้งเกินไป กรุณาลองใหม่ใน ${Math.ceil(retryAfterSec / 60)} นาที`))
    }

    const employee = await prisma.employee.findFirst({
      where: { id: employee_id, tenant_id: config.tenant.id, deleted_at: null, is_active: true },
    })
    if (!employee) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพนักงาน'))

    if (employee.employee_code.trim().toLowerCase() !== String(employee_code).trim().toLowerCase()) {
      recordCodeFailure(line_user_id)
      return reply.code(401).send(fail('INVALID_CODE', 'รหัสพนักงานไม่ถูกต้อง'))
    }

    if (employee.line_user_id && employee.line_user_id !== line_user_id) {
      return reply.code(409).send(fail('ALREADY_LINKED', 'พนักงานนี้ผูก Line อื่นไปแล้ว'))
    }

    try {
      await prisma.employee.update({ where: { id: employee.id }, data: { line_user_id } })
    } catch (e: any) {
      // line_user_id นี้ผูกอยู่กับ employee คนอื่นแล้ว (unique constraint tenant_id+line_user_id)
      // เช่น เคยผูกกับ record เก่าที่ถูกปิดใช้งานไปแล้วแต่ line_user_id ไม่ได้ถูกเคลียร์
      if (e.code === 'P2002') return reply.code(409).send(fail('LINE_ID_IN_USE', 'บัญชี Line นี้ผูกกับพนักงานคนอื่นอยู่แล้ว ติดต่อแอดมิน'))
      throw e
    }

    recordCodeSuccess(line_user_id)
    const token = await (app as any).jwt.sign({
      id: employee.id, tenant_id: config.tenant.id, role: 'EMPLOYEE', employee_id: employee.id,
    }, { expiresIn: '12h' })

    return ok({ token, employee: { id: employee.id, first_name: employee.first_name, last_name: employee.last_name } }, 'ผูกบัญชีสำเร็จ')
  })

  // POST /api/v1/employee/verify
  // พนักงานยืนยันตัวตนครั้งแรก — ผูก line_user_id กับ employee_code
  app.post('/employee/verify', {
    schema: {
      tags: ['Employee'],
      summary: 'ยืนยันตัวตนครั้งแรก — ผูก Line กับรหัสพนักงาน',
      body: {
        type: 'object',
        required: ['liff_token', 'line_user_id', 'line_channel_id', 'employee_code'],
        properties: {
          liff_token:      { type: 'string' },
          line_user_id:    { type: 'string' },
          line_channel_id: { type: 'string' },
          employee_code:   { type: 'string' },
        },
      },
    },
  }, async (req: any, reply) => {
    const { liff_token, line_user_id, line_channel_id, employee_code } = req.body

    const config = await getTenantByChannelId(line_channel_id)
    if (!config) return reply.code(401).send(fail('INVALID_CHANNEL', 'ไม่พบ tenant'))

    const verifiedUid = await verifyLiffIdToken(liff_token, line_channel_id)
    if (!verifiedUid || verifiedUid !== line_user_id) {
      return reply.code(401).send(fail('INVALID_TOKEN', 'LIFF token ไม่ถูกต้อง'))
    }

    const retryAfterSec = checkCodeLockout(line_user_id)
    if (retryAfterSec) {
      return reply.code(429).send(fail('TOO_MANY_ATTEMPTS', `กรอกรหัสพนักงานผิดหลายครั้งเกินไป กรุณาลองใหม่ใน ${Math.ceil(retryAfterSec / 60)} นาที`))
    }

    // หาพนักงานจากรหัส
    const employee = await prisma.employee.findFirst({
      where: { employee_code, tenant_id: config.tenant.id, deleted_at: null },
    })
    if (!employee) {
      recordCodeFailure(line_user_id)
      return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบพนักงานที่มีรหัสนี้'))
    }

    // เช็คว่า line_user_id ถูกใช้แล้วหรือยัง
    if (employee.line_user_id && employee.line_user_id !== line_user_id) {
      return reply.code(409).send(fail('ALREADY_LINKED', 'รหัสนี้ผูกกับ Line อื่นแล้ว'))
    }

    // ผูก line_user_id
    try {
      await prisma.employee.update({
        where: { id: employee.id },
        data:  { line_user_id },
      })
    } catch (e: any) {
      if (e.code === 'P2002') return reply.code(409).send(fail('LINE_ID_IN_USE', 'บัญชี Line นี้ผูกกับพนักงานคนอื่นอยู่แล้ว ติดต่อแอดมิน'))
      throw e
    }

    recordCodeSuccess(line_user_id)
    // ออก JWT
    const token = await (app as any).jwt.sign({
      id: employee.id, tenant_id: config.tenant.id, role: 'EMPLOYEE', employee_id: employee.id,
    }, { expiresIn: '12h' })

    return ok({ token, employee: { id: employee.id, first_name: employee.first_name, last_name: employee.last_name, employee_code: employee.employee_code } }, 'ยืนยันตัวตนสำเร็จ')
  })
}
