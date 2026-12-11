// server/src/modules/attendance/attendance.route.ts
import { FastifyInstance } from 'fastify'
import { tenantMiddleware } from '../../common/middleware/tenant'
import { requireRole }      from '../../common/middleware/rbac'
import { requirePermission, requirePermissionAny } from '../../common/middleware/permission'
import { resolveDeptScope } from '../../common/middleware/deptScope'
import { ok, fail }         from '../../common/utils/response'
import { prisma }           from '../../common/utils/prisma'
import {
  getAttendanceReport, createManualAttendance, updateAttendanceTime, deleteAttendanceRecord,
  checkIn, checkInQR, checkInAuto, checkInScan, checkInOffsite, checkOut, checkOutAuto, checkOutScan, resolveGpsCheckinBranch,
  getTodayAttendance, getEmployeeHistory, getOffsiteShifts, getFirstCheckinDates, previewShiftMismatch,
} from './attendance.service'
import { verifyBranchQrPayload } from '../shift/shift.service'
import { notifyAdminsLine } from '../notifications/line-push.service'

// ช่องโหว่จริงที่เจอ (feedback 2026-09-28 "มีช่องโหว่ของ usecase อะไรอีกไหม") —
// endpoint ฝั่งพนักงาน (LIFF) ทั้งหมดด้านล่างเดิมเชื่อ employee_id ที่ client
// ส่งมาตรงๆ (body/query) โดยไม่เช็คกับ req.employeeId (ตัวตนจริงจาก LIFF token
// ที่ verify แล้วใน tenantMiddleware) — พนักงานคนหนึ่งเลยเช็คอิน/เช็คเอาต์แทน
// เพื่อนร่วมงานคนอื่นได้แค่เดา/รู้ employee_id ของเขา ไม่ใช่แค่ปัญหาข้อมูลหลุด
// แต่กระทบความถูกต้องของบันทึกเวลาทำงานซึ่งเป็นแกนหลักของระบบเลย — แก้ด้วยการ
// override ค่าที่ client ส่งมาทิ้งเสมอ ใช้ req.employeeId แทนทุกจุด (เหมือน
// pattern ที่ employee-me.route.ts ทำถูกอยู่แล้วก่อนหน้านี้)
function requireOwnEmployeeId(req: any, reply: any): boolean {
  if (!req.employeeId) {
    reply.code(401).send(fail('UNAUTHORIZED', 'ไม่พบตัวตนพนักงานจาก session'))
    return false
  }
  return true
}

export async function attendanceRoutes(app: FastifyInstance) {

  // ── Admin: รายงานเช็คชื่อ ─────────────────────────────────────────
  app.get('/admin/attendance', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'DEPT_HEAD'), requirePermissionAny([
      { feature: 'shift', action: 'view' },
      { feature: 'report_branch', action: 'view' }, { feature: 'report_employee', action: 'view' },
      { feature: 'report_executive', action: 'view' }, { feature: 'report_checkin', action: 'view' },
    ]), resolveDeptScope],
    schema: {
      tags: ['Admin'],
      summary: 'รายงานการเช็คชื่อ (กรอง date / branchId / employeeId ได้ — DEPT_HEAD เห็นแค่แผนกที่ดูแล)',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        properties: {
          date:       { type: 'string', description: 'YYYY-MM-DD (วันเดียว)' },
          startDate:  { type: 'string', description: 'YYYY-MM-DD (ช่วงเริ่ม)' },
          endDate:    { type: 'string', description: 'YYYY-MM-DD (ช่วงสิ้นสุด)' },
          branchId:   { type: 'string' },
          employeeId: { type: 'string' },
        },
      },
    },
  }, async (req: any) => {
    const records = await getAttendanceReport(req.tenantId, {
      date:       req.query.date,
      startDate:  req.query.startDate,
      endDate:    req.query.endDate,
      branchId:   req.query.branchId,
      employeeId: req.query.employeeId,
      scopedEmployeeIds: req.scopedEmployeeIds,
    })
    return ok(records)
  })

  // ── Admin: วันเช็คอินแรกสุดของแต่ละคน — ใช้ตรวจสอบข้อมูลย้อนหลังในหน้ารายงาน ──
  app.get('/admin/attendance/first-checkin', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EXECUTIVE', 'DEPT_HEAD'), requirePermissionAny([
      { feature: 'shift', action: 'view' }, { feature: 'report_checkin', action: 'view' },
    ]), resolveDeptScope],
    schema: {
      tags: ['Admin'],
      summary: 'วันเช็คอินแรกสุดของพนักงานแต่ละคน (employee_id → YYYY-MM-DD)',
      security: [{ oauth2: [] }],
      querystring: { type: 'object', properties: { branchId: { type: 'string' } } },
    },
  }, async (req: any) => {
    const dates = await getFirstCheckinDates(req.tenantId, req.query.branchId)
    if (!req.scopedEmployeeIds) return ok(dates)
    const scoped: Record<string, string> = {}
    for (const id of req.scopedEmployeeIds) if (dates[id]) scoped[id] = dates[id]
    return ok(scoped)
  })

  // ── Admin: ลงเวลาแทนพนักงาน (manual) ────────────────────────────
  app.post('/admin/attendance', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('shift', 'add')],
    schema: {
      tags: ['Admin'],
      summary: 'Admin ลงเวลาแทนพนักงาน — บังคับกรอกหมายเหตุ, เลือก override สถานะ/ค่าปรับได้',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'shift_id', 'date', 'note'],
        properties: {
          employee_id:  { type: 'string' },
          shift_id:     { type: 'string' },
          date:         { type: 'string', description: 'YYYY-MM-DD' },
          check_in_at:  { type: 'string', description: 'HH:mm' },
          check_out_at: { type: 'string', description: 'HH:mm' },
          note:         { type: 'string', minLength: 1, description: 'บังคับ — เหตุผลที่แอดมินลงเวลาแทน' },
          status:       { type: 'string', enum: ['ON_TIME', 'LATE_1', 'LATE_2', 'ABSENT'], description: 'override ผลคำนวณอัตโนมัติด้วยมือ' },
          fine:         { type: 'number', minimum: 0, description: 'override ค่าปรับด้วยมือ (บาท)' },
        },
      },
    },
  }, async (req: any, reply) => {
    try {
      const record = await createManualAttendance(req.tenantId, req.body)
      return reply.code(201).send(ok(record, 'ลงเวลาสำเร็จ'))
    } catch (e: any) {
      if (e.message === 'ALREADY_CHECKED_IN' || e.code === 'P2002') {
        return reply.code(409).send(fail('ALREADY_CHECKED_IN', 'พนักงานนี้มีบันทึกในกะนี้แล้ว'))
      }
      throw e
    }
  })

  // ── Admin: แก้ไขเวลาเช็คอิน/เช็คเอาต์ ───────────────────────────
  app.patch('/admin/attendance/:id', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('shift', 'edit')],
    schema: {
      tags: ['Admin'],
      summary: 'แก้ไขเวลาเช็คอิน/เช็คเอาต์ — เปลี่ยนกะ/สถานะ/ค่าปรับได้ด้วย (auto-calc เมื่อเปลี่ยนเวลา/กะ, override ด้วยมือได้)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
      body: {
        type: 'object',
        properties: {
          shift_id:     { type: 'string' },
          check_in_at:  { type: 'string', description: 'HH:mm' },
          check_out_at: { type: 'string', description: 'HH:mm' },
          status:       { type: 'string', enum: ['ON_TIME', 'LATE_1', 'LATE_2', 'ABSENT'], description: 'override ผลคำนวณอัตโนมัติด้วยมือ' },
          fine:         { type: 'number', description: 'override ค่าปรับด้วยมือ (บาท)' },
          note:         { type: 'string' },
        },
      },
    },
  }, async (req: any, reply) => {
    try {
      const record = await updateAttendanceTime(req.tenantId, req.params.id, req.body)
      if (!record) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบบันทึก'))
      return ok(record, 'แก้ไขเวลาสำเร็จ')
    } catch (e: any) {
      if (e.message === 'SHIFT_NOT_FOUND') return reply.code(404).send(fail('SHIFT_NOT_FOUND', 'ไม่พบกะที่เลือก'))
      if (e.message === 'ALREADY_CHECKED_IN') return reply.code(409).send(fail('ALREADY_CHECKED_IN', 'พนักงานนี้มีบันทึกในกะนั้นของวันนี้อยู่แล้ว'))
      throw e
    }
  })

  // ── Admin: Reset (ลบ) บันทึกเช็คชื่อ ────────────────────────────────
  app.delete('/admin/attendance/:id', {
    preHandler: [tenantMiddleware, requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'), requirePermission('shift', 'delete')],
    schema: {
      tags: ['Admin'],
      summary: 'ลบบันทึกเช็คชื่อ (reset เป็นค่าว่าง)',
      security: [{ oauth2: [] }],
      params: { type: 'object', properties: { id: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    const deleted = await deleteAttendanceRecord(req.tenantId, req.params.id)
    if (!deleted) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบบันทึก'))
    return ok(null, 'ลบบันทึกสำเร็จ')
  })

  // ── Employee (LIFF): ดูข้อมูล shift ก่อน confirm check-in ─────────
  app.get('/employee/shift-preview', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ดูชื่อ/เวลา shift + branch สำหรับแสดงใน confirm screen',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        required: ['shift_id', 'branch_id'],
        properties: {
          shift_id:  { type: 'string' },
          branch_id: { type: 'string' },
        },
      },
    },
  }, async (req: any, reply) => {
    const shift = await prisma.shift.findFirst({
      where: { id: req.query.shift_id, tenant_id: req.tenantId, deleted_at: null },
      include: { branch: { select: { id: true, name: true } } },
    })
    if (!shift) return reply.code(404).send(fail('NOT_FOUND', 'ไม่พบกะ'))
    return ok({
      name:        shift.name,
      start_time:  shift.start_time,
      end_time:    shift.end_time,
      branch_name: shift.branch.name,
    })
  })

  // ── Employee (LIFF): Check-in ─────────────────────────────────────
  app.post('/employee/attendance/check-in', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'เช็คอิน (LIFF only)',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'shift_id'],
        properties: {
          employee_id: { type: 'string' },
          shift_id:    { type: 'string' },
          branch_id:   { type: 'string' },
          gps_lat:     { type: 'number' },
          gps_lng:     { type: 'number' },
          note:        { type: 'string' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    req.body.employee_id = req.employeeId
    try {
      const record = await checkIn(req.tenantId, req.body)
      return reply.code(201).send(ok(record, 'เช็คอินสำเร็จ'))
    } catch (e: any) {
      if (e.message === 'ALREADY_CHECKED_IN') return reply.code(409).send(fail('ALREADY_CHECKED_IN', 'เช็คอินในกะนี้แล้ว'))
      if (e.message === 'GPS_REQUIRED')       return reply.code(403).send(fail('GPS_REQUIRED', 'สาขานี้ต้องเปิด GPS ก่อนเช็คอิน — เปิดตำแหน่ง (Location) และอนุญาตให้แอปเข้าถึง แล้วลองใหม่'))
      if (e.message === 'OUTSIDE_GEOFENCE')   return reply.code(403).send(fail('OUTSIDE_GEOFENCE', 'คุณอยู่นอกพื้นที่ สาขานี้บล็อคการเช็คอินนอกพื้นที่'))
      throw e
    }
  })

  // ── Employee (LIFF): เช็คก่อนว่าสแกน QR นี้แล้วจะโดนจับเข้ากะไหน เทียบกับ
  // กะที่ตัวเองสังกัด — ไม่เขียน DB แค่ดูเพื่อเตือนก่อนยืนยันจริง (feedback
  // 2026-10-01 — ดู previewShiftMismatch() คอมเมนต์เต็มในนั้น)
  app.post('/employee/attendance/check-in-preview', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'พรีวิวก่อนเช็คอิน — เทียบกะที่จะตรวจจับได้กับกะที่สังกัด',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'qr_payload'],
        properties: {
          employee_id: { type: 'string' },
          qr_payload:  { type: 'string' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    let payload: any
    try { payload = JSON.parse(req.body.qr_payload) } catch {
      return reply.code(400).send(fail('INVALID_QR', 'QR Code ไม่ถูกต้อง'))
    }
    if (payload.tid !== req.tenantId || !verifyBranchQrPayload(payload)) {
      return reply.code(400).send(fail('INVALID_QR_SIG', 'QR Code ไม่ถูกต้องหรือถูกดัดแปลง'))
    }
    const result = await previewShiftMismatch(req.tenantId, req.employeeId, payload.bid)
    return ok(result)
  })

  // ── Employee (LIFF): Check-in ด้วย QR Scan (signed payload) ────
  app.post('/employee/attendance/check-in-scan', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'เช็คอินด้วย QR Code scan — verify HMAC signature + check-in',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'qr_payload'],
        properties: {
          employee_id: { type: 'string' },
          qr_payload:  { type: 'string', description: 'JSON string จาก QR Code' },
          gps_lat:     { type: 'number' },
          gps_lng:     { type: 'number' },
          shift_id:    { type: 'string', description: 'บังคับเลือกกะเอง (ข้าม auto-detect) — ใช้ตอนยืนยัน "เช็คกะของฉันแทน" จากหน้าพรีวิว' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    req.body.employee_id = req.employeeId
    // ประกาศไว้นอก try หลัก เพราะ catch block ด้านล่างต้องใช้ payload.bid ด้วย
    // (ตอนแจ้งแอดมินกรณี NOT_IN_BRANCH) — ไม่งั้นจะพ้น scope ของ try แรก
    let payload: any
    try {
      try { payload = JSON.parse(req.body.qr_payload) } catch {
        return reply.code(400).send(fail('INVALID_QR', 'QR Code ไม่ถูกต้อง'))
      }

      // ตรวจว่า tenant ตรงกัน
      if (payload.tid !== req.tenantId) {
        return reply.code(403).send(fail('INVALID_QR', 'QR Code ไม่ใช่ของ tenant นี้'))
      }

      // Verify HMAC signature (branch-level — ถาวร ไม่มีวันหมดอายุ)
      if (!verifyBranchQrPayload(payload)) {
        return reply.code(400).send(fail('INVALID_QR_SIG', 'QR Code ไม่ถูกต้องหรือถูกดัดแปลง'))
      }

      // Branch QR → auto-detect กะจากเวลา (หรือบังคับใช้ shift_id ที่ยืนยันมา
      // จากหน้าพรีวิว)
      const result = await checkInAuto(req.tenantId, {
        employee_id: req.body.employee_id,
        branch_id:   payload.bid,
        gps_lat:     req.body.gps_lat,
        gps_lng:     req.body.gps_lng,
        shift_id:    req.body.shift_id,
      })
      // แจ้งแอดมิน (feedback 2026-09-14): เช็คอินสำเร็จแต่ไม่มีกะที่ตรงเวลาพอดี
      // ระบบเลยหากะที่ใกล้เคียงที่สุดมาให้แทน (ยังเช็คอินได้ปกติ แค่ผิดปกติ ให้แอดมินรู้)
      if (result.is_outside_shift) {
        notifyAdminsLine(req.tenantId, req.body.employee_id, {
          type: 'attendance_anomaly',
          title: 'เช็คอินนอกเวลากะ',
          detail: `เช็คอินสำเร็จ แต่ไม่มีกะที่ตรงเวลาเช็คอินพอดี — ระบบจับเข้ากะ "${result.shift.name}" (${result.shift.start_time}-${result.shift.end_time}) ให้แทน`,
          color: '#7C3AED',
          path: `/shift?date=${result.record.date.toISOString().slice(0, 10)}&employee=${req.body.employee_id}`,
          buttonLabel: 'เปิดดู',
        })
      }
      return reply.code(201).send(ok(result, 'เช็คอินสำเร็จ'))
    } catch (e: any) {
      if (e.message === 'ALREADY_CHECKED_IN' || e.code === 'P2002') return reply.code(409).send(fail('ALREADY_CHECKED_IN', 'เช็คอินในกะนี้แล้ว'))
      if (e.message === 'GPS_REQUIRED')       return reply.code(403).send(fail('GPS_REQUIRED', 'สาขานี้ต้องเปิด GPS ก่อนเช็คอิน — เปิดตำแหน่ง (Location) และอนุญาตให้แอปเข้าถึง แล้วลองใหม่'))
      if (e.message === 'OUTSIDE_GEOFENCE')   return reply.code(403).send(fail('OUTSIDE_GEOFENCE', 'คุณอยู่นอกพื้นที่สาขา'))
      if (e.message === 'BRANCH_NOT_FOUND')   return reply.code(404).send(fail('BRANCH_NOT_FOUND', 'ไม่พบสาขา'))
      if (e.message === 'NOT_IN_BRANCH') {
        // แจ้งแอดมิน (feedback 2026-09-14): พยายามเช็คอินสาขาที่ตัวเองไม่ได้สังกัด —
        // เช็คอินไม่สำเร็จเลย แต่เป็นสัญญาณผิดปกติที่แอดมินควรรู้ (สแกน QR ผิดสาขา/
        // ยังไม่ได้ย้ายสาขาในระบบให้ตรง ฯลฯ)
        const branch = await prisma.branch.findFirst({ where: { id: payload.bid }, select: { name: true } })
        notifyAdminsLine(req.tenantId, req.body.employee_id, {
          type: 'attendance_anomaly',
          title: 'เช็คอินผิดสาขา (ถูกบล็อก)',
          detail: `พยายามเช็คอินที่สาขา "${branch?.name ?? payload.bid}" แต่ไม่ได้สังกัดสาขานี้ — เช็คอินไม่สำเร็จ`,
          color: '#DC2626',
        })
        return reply.code(403).send(fail('NOT_IN_BRANCH', 'คุณไม่ได้สังกัดสาขานี้ — ไม่สามารถเช็คอินได้'))
      }
      if (e.message === 'EMPLOYEE_NOT_FOUND') return reply.code(404).send(fail('EMPLOYEE_NOT_FOUND', 'ไม่พบข้อมูลพนักงาน'))
      if (e.message === 'SHIFT_NOT_IN_TIME')  return reply.code(400).send(fail('SHIFT_NOT_IN_TIME', 'ยังไม่ถึงเวลาเช็คอินกะนี้'))
      if (e.message === 'NO_SHIFT_AVAILABLE') return reply.code(404).send(fail('NO_SHIFT_AVAILABLE', 'ไม่มีกะงานที่กำหนดไว้สำหรับสาขานี้'))
      throw e
    }
  })

  // ── Employee (LIFF): เช็คอิน/เช็คเอาต์ด้วยพิกัดแทนสแกน QR (กรณีสแกนไม่ได้) ─────────
  // ต้องมีสิทธิ์รายบุคคล (gps_checkin_enabled) + อยู่ในรัศมีสาขาจริง (บังคับทุกโหมด) + พิกัดแม่นยำพอ
  const gpsBody = {
    type: 'object',
    required: ['gps_lat', 'gps_lng'],
    properties: {
      gps_lat:      { type: 'number', minimum: -90,  maximum: 90 },
      gps_lng:      { type: 'number', minimum: -180, maximum: 180 },
      gps_accuracy: { type: 'number', description: 'ความคลาดเคลื่อนของพิกัด (เมตร) จาก Geolocation API' },
      shift_id:     { type: 'string' },
    },
  } as const
  const gpsErrors = (e: any, reply: any) => {
    const map: Record<string, [number, string]> = {
      GPS_CHECKIN_NOT_ALLOWED:   [403, 'บัญชีนี้ยังไม่ได้รับสิทธิ์เช็คอินด้วยพิกัด — ติดต่อแอดมิน'],
      BRANCH_GPS_NOT_CONFIGURED: [400, 'สาขายังไม่ได้ตั้งพิกัด — ติดต่อแอดมินให้ตั้งพิกัดสาขาก่อน'],
      GPS_LOW_ACCURACY:          [400, 'พิกัดยังไม่แม่นยำพอ — เปิดตำแหน่งแบบ "แม่นยำสูง" และออกมาที่โล่งแล้วลองใหม่'],
      OUTSIDE_GEOFENCE:          [403, 'คุณอยู่นอกพื้นที่สาขา — เช็คอินด้วยพิกัดไม่ได้'],
      ALREADY_CHECKED_IN:        [409, 'เช็คอินในกะนี้แล้ว'],
      NO_SHIFT_AVAILABLE:        [404, 'ไม่มีกะงานที่กำหนดไว้สำหรับสาขานี้'],
      SHIFT_NOT_IN_TIME:         [400, 'ยังไม่ถึงเวลาเช็คอินกะนี้'],
      EMPLOYEE_NOT_FOUND:        [404, 'ไม่พบข้อมูลพนักงาน'],
      NOT_CHECKED_IN:            [400, 'ยังไม่ได้เช็คอินวันนี้'],
      ALREADY_CHECKED_OUT:       [409, 'เช็คเอาต์แล้ว'],
    }
    if (e.code === 'P2002') return reply.code(409).send(fail('ALREADY_CHECKED_IN', map.ALREADY_CHECKED_IN[1]))
    if (e.message?.startsWith('TOO_EARLY:')) return reply.code(400).send(fail('TOO_EARLY', `ยังเช็คเอาต์ไม่ได้ — เช็คเอาต์ได้หลัง ${e.message.split(':')[1]} น.`))
    const hit = map[e.message]
    if (hit) return reply.code(hit[0]).send(fail(e.message, hit[1]))
    throw e
  }

  app.post('/employee/attendance/check-in-gps', {
    preHandler: [tenantMiddleware],
    schema: { tags: ['Employee'], summary: 'เช็คอินด้วยพิกัดแทนสแกน QR (ต้องมีสิทธิ์รายบุคคล + อยู่ในรัศมีสาขา)', security: [{ oauth2: [] }], body: gpsBody },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    try {
      const { branchId, distance } = await resolveGpsCheckinBranch(req.tenantId, req.employeeId, { lat: req.body.gps_lat, lng: req.body.gps_lng, accuracy: req.body.gps_accuracy })
      const result = await checkInAuto(req.tenantId, {
        employee_id: req.employeeId, branch_id: branchId,
        gps_lat: req.body.gps_lat, gps_lng: req.body.gps_lng, shift_id: req.body.shift_id, method: 'GPS',
      })
      if (result.is_outside_shift) {
        notifyAdminsLine(req.tenantId, req.employeeId, {
          type: 'attendance_anomaly',
          title: 'เช็คอินนอกเวลากะ',
          detail: `เช็คอินด้วยพิกัด — ไม่มีกะที่ตรงเวลาพอดี ระบบจับเข้ากะ "${result.shift.name}" (${result.shift.start_time}-${result.shift.end_time}) ให้แทน`,
          color: '#7C3AED',
          path: `/shift?date=${result.record.date.toISOString().slice(0, 10)}&employee=${req.employeeId}`,
          buttonLabel: 'เปิดดู',
        })
      }
      return reply.code(201).send(ok({ ...result, gps_distance: distance }, 'เช็คอินด้วยพิกัดสำเร็จ'))
    } catch (e: any) { return gpsErrors(e, reply) }
  })

  app.post('/employee/attendance/check-out-gps', {
    preHandler: [tenantMiddleware],
    schema: { tags: ['Employee'], summary: 'เช็คเอาต์ด้วยพิกัดแทนสแกน QR (ต้องมีสิทธิ์รายบุคคล + อยู่ในรัศมีสาขา)', security: [{ oauth2: [] }], body: gpsBody },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    try {
      const { branchId } = await resolveGpsCheckinBranch(req.tenantId, req.employeeId, { lat: req.body.gps_lat, lng: req.body.gps_lng, accuracy: req.body.gps_accuracy })
      return ok(await checkOutScan(req.tenantId, req.employeeId, branchId), 'เช็คเอาต์ด้วยพิกัดสำเร็จ')
    } catch (e: any) { return gpsErrors(e, reply) }
  })

  // ── Employee (LIFF): Auto check-in จาก QR (branchId เท่านั้น) ───
  app.post('/employee/attendance/check-in-auto', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'Auto check-in — ระบบ detect กะจากเวลาปัจจุบัน (QR scan)',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'branch_id'],
        properties: {
          employee_id: { type: 'string' },
          branch_id:   { type: 'string' },
          gps_lat:     { type: 'number' },
          gps_lng:     { type: 'number' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    req.body.employee_id = req.employeeId
    try {
      const result = await checkInAuto(req.tenantId, req.body)
      return reply.code(201).send(ok(result, 'เช็คอินสำเร็จ'))
    } catch (e: any) {
      if (e.message === 'NO_SHIFT_AVAILABLE') return reply.code(400).send(fail('NO_SHIFT_AVAILABLE', 'ไม่มีกะที่เปิดรับเช็คอินในเวลานี้ — อาจเลยเวลาที่กำหนดแล้ว'))
      if (e.message === 'GPS_REQUIRED')       return reply.code(403).send(fail('GPS_REQUIRED', 'สาขานี้ต้องเปิด GPS ก่อนเช็คอิน — เปิดตำแหน่ง (Location) และอนุญาตให้แอปเข้าถึง แล้วลองใหม่'))
      if (e.message === 'OUTSIDE_GEOFENCE')   return reply.code(403).send(fail('OUTSIDE_GEOFENCE', 'คุณอยู่นอกพื้นที่สาขา'))
      if (e.message === 'BRANCH_NOT_FOUND')   return reply.code(404).send(fail('BRANCH_NOT_FOUND', 'ไม่พบสาขา'))
      if (e.code === 'P2002')                 return reply.code(409).send(fail('ALREADY_CHECKED_IN', 'เช็คอินในกะนี้แล้ว'))
      throw e
    }
  })

  // ── Employee (LIFF): Check-in ด้วย QR (BLOCK mode) ──────────────
  app.post('/employee/attendance/check-in-qr', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'เช็คอินด้วย QR scan — ต้องอยู่ในพื้นที่เท่านั้น',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'shift_id', 'branch_id', 'gps_lat', 'gps_lng'],
        properties: {
          employee_id: { type: 'string' },
          shift_id:    { type: 'string' },
          branch_id:   { type: 'string' },
          gps_lat:     { type: 'number' },
          gps_lng:     { type: 'number' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    req.body.employee_id = req.employeeId
    try {
      const record = await checkInQR(req.tenantId, req.body)
      return reply.code(201).send(ok(record, 'เช็คอินสำเร็จ'))
    } catch (e: any) {
      if (e.message === 'GPS_REQUIRED')       return reply.code(403).send(fail('GPS_REQUIRED', 'สาขานี้ต้องเปิด GPS ก่อนเช็คอิน — เปิดตำแหน่ง (Location) และอนุญาตให้แอปเข้าถึง แล้วลองใหม่'))
      if (e.message === 'OUTSIDE_GEOFENCE')   return reply.code(403).send(fail('OUTSIDE_GEOFENCE', 'คุณอยู่นอกพื้นที่ — QR นี้ใช้ได้เฉพาะในสาขา'))
      if (e.message === 'ALREADY_CHECKED_IN') return reply.code(409).send(fail('ALREADY_CHECKED_IN', 'เช็คอินในกะนี้แล้ว'))
      if (e.message === 'BRANCH_NOT_FOUND')   return reply.code(404).send(fail('BRANCH_NOT_FOUND', 'ไม่พบสาขา'))
      throw e
    }
  })

  // ── Employee (LIFF): Check-out ด้วย QR Scan ─────────────────────────
  app.post('/employee/attendance/check-out-scan', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'เช็คเอาต์ด้วย QR Code scan — verify HMAC signature + check-out',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'qr_payload'],
        properties: {
          employee_id: { type: 'string' },
          qr_payload:  { type: 'string', description: 'JSON string จาก QR Code (เดิมกับที่ใช้เช็คอิน)' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    req.body.employee_id = req.employeeId
    try {
      let payload: any
      try { payload = JSON.parse(req.body.qr_payload) } catch {
        return reply.code(400).send(fail('INVALID_QR', 'QR Code ไม่ถูกต้อง'))
      }

      if (payload.tid !== req.tenantId) {
        return reply.code(403).send(fail('INVALID_QR', 'QR Code ไม่ใช่ของ tenant นี้'))
      }

      if (!verifyBranchQrPayload(payload)) {
        return reply.code(400).send(fail('INVALID_QR_SIG', 'QR Code ไม่ถูกต้องหรือถูกดัดแปลง'))
      }

      const result = await checkOutScan(req.tenantId, req.body.employee_id, payload.bid)
      return ok(result, 'เช็คเอาต์สำเร็จ')
    } catch (e: any) {
      if (e.message === 'NOT_CHECKED_IN')      return reply.code(400).send(fail('NOT_CHECKED_IN', 'ยังไม่ได้เช็คอินวันนี้'))
      if (e.message === 'ALREADY_CHECKED_OUT') return reply.code(409).send(fail('ALREADY_CHECKED_OUT', 'เช็คเอาต์แล้ว'))
      if (e.message?.startsWith('TOO_EARLY:')) {
        const time = e.message.split(':')[1]
        return reply.code(400).send(fail('TOO_EARLY', `ยังเช็คเอาต์ไม่ได้ — เช็คเอาต์ได้หลัง ${time} น.`))
      }
      throw e
    }
  })

  // ── Employee (LIFF): บันทึกวันนี้ ───────────────────────────────────
  app.get('/employee/attendance/today', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ดูบันทึกเช็คชื่อวันนี้ของตัวเอง (LIFF)',
      security: [{ oauth2: [] }],
      querystring: { type: 'object', required: ['employeeId'], properties: { employeeId: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    const records = await getTodayAttendance(req.tenantId, req.employeeId)
    return ok(records)
  })

  // ── Employee (LIFF): Check-out Auto ──────────────────────────────
  app.post('/employee/attendance/check-out-auto', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'เช็คเอาต์อัตโนมัติ — หากะที่ยังไม่เช็คเอาต์วันนี้ (LIFF)',
      security: [{ oauth2: [] }],
      body: { type: 'object', required: ['employee_id'], properties: { employee_id: { type: 'string' } } },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    try {
      const result = await checkOutAuto(req.tenantId, req.employeeId)
      return ok(result, 'เช็คเอาต์สำเร็จ')
    } catch (e: any) {
      if (e.message === 'NOT_CHECKED_IN')      return reply.code(400).send(fail('NOT_CHECKED_IN', 'ยังไม่ได้เช็คอินวันนี้'))
      if (e.message === 'ALREADY_CHECKED_OUT') return reply.code(409).send(fail('ALREADY_CHECKED_OUT', 'เช็คเอาต์แล้ว'))
      if (e.message?.startsWith('TOO_EARLY:')) {
        const time = e.message.split(':')[1]
        return reply.code(400).send(fail('TOO_EARLY', `ยังเช็คเอาต์ไม่ได้ — เช็คเอาต์ได้หลัง ${time} น.`))
      }
      throw e
    }
  })

  // ── Employee (LIFF): Check-out ────────────────────────────────────
  app.post('/employee/attendance/check-out', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'เช็คเอาต์ (LIFF only)',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'shift_id'],
        properties: {
          employee_id: { type: 'string' },
          shift_id:    { type: 'string' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    req.body.employee_id = req.employeeId
    try {
      const record = await checkOut(req.tenantId, req.body)
      return ok(record, 'เช็คเอาต์สำเร็จ')
    } catch (e: any) {
      if (e.message === 'NOT_CHECKED_IN')      return reply.code(400).send(fail('NOT_CHECKED_IN', 'ยังไม่ได้เช็คอินในกะนี้'))
      if (e.message === 'ALREADY_CHECKED_OUT') return reply.code(409).send(fail('ALREADY_CHECKED_OUT', 'เช็คเอาต์แล้ว'))
      throw e
    }
  })

  // ── Employee (LIFF): ดูกะ OFFSITE ของสาขา ──────────────────────
  app.get('/employee/attendance/offsite-shifts', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ดูกะ OFFSITE ที่ active สำหรับสาขาพนักงาน',
      security: [{ oauth2: [] }],
      querystring: { type: 'object', required: ['branchId'], properties: { branchId: { type: 'string' } } },
    },
  }, async (req: any) => {
    const shifts = await getOffsiteShifts(req.tenantId, req.query.branchId)
    return ok(shifts)
  })

  // ── Employee (LIFF): Check-in OFFSITE (งานนอกสถานที่) ──────────
  app.post('/employee/attendance/check-in-offsite', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'เช็คอินงานนอกสถานที่ — บันทึกพิกัด GPS แต่ไม่มี geofence',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['employee_id', 'gps_lat', 'gps_lng'],
        properties: {
          employee_id: { type: 'string' },
          gps_lat:     { type: 'number' },
          gps_lng:     { type: 'number' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    req.body.employee_id = req.employeeId
    try {
      const result = await checkInOffsite(req.tenantId, req.body)
      return reply.code(201).send(ok(result, 'เช็คอินสำเร็จ'))
    } catch (e: any) {
      if (e.message === 'EMPLOYEE_NOT_FOUND') return reply.code(404).send(fail('EMPLOYEE_NOT_FOUND', 'ไม่พบพนักงาน'))
      if (e.message === 'NO_SHIFT_AVAILABLE') return reply.code(400).send(fail('NO_SHIFT_AVAILABLE', 'ไม่มีกะงานออกนอกสถานที่ในขณะนี้'))
      if (e.message === 'NOT_OFFSITE_SHIFT')  return reply.code(400).send(fail('NOT_OFFSITE_SHIFT', 'กะนี้ไม่ใช่กะออกนอกสถานที่'))
      if (e.code === 'P2002')                 return reply.code(409).send(fail('ALREADY_CHECKED_IN', 'เช็คอินในกะนี้แล้ว'))
      throw e
    }
  })

  // ── Employee (LIFF): ประวัติของตัวเอง ────────────────────────────
  app.get('/employee/attendance/history', {
    preHandler: [tenantMiddleware],
    schema: {
      tags: ['Employee'],
      summary: 'ประวัติการเช็คชื่อ (LIFF) — ส่ง month=YYYY-MM เพื่อดูย้อนหลังทั้งเดือน',
      security: [{ oauth2: [] }],
      querystring: {
        type: 'object',
        required: ['employeeId'],
        properties: {
          employeeId: { type: 'string' },
          month:      { type: 'string', description: 'YYYY-MM (ไม่ส่ง = ล่าสุด ~14 เดือน)' },
        },
      },
    },
  }, async (req: any, reply) => {
    if (!requireOwnEmployeeId(req, reply)) return
    const history = await getEmployeeHistory(req.tenantId, req.employeeId, req.query.month)
    return ok(history)
  })
}
