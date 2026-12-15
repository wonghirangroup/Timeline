// server/src/modules/hr-lifecycle/hr-lifecycle.service.ts
// HR lifecycle add-ons (Tier A): เอกสารพนักงาน / ทดลองงาน / หนังสือเตือน / ลาออก
// แต่ละอันเป็น feature ที่ Super Admin เปิด/ปิดต่อ tenant ได้ (ดู common/utils/features.ts)
import { isResignationEffective, canSubmitResignation } from './resignation-rules'
import { bangkokDateStr } from '../../common/utils/time'
import { prisma } from '../../common/utils/prisma'
import { nextRequestNo } from '../../common/utils/requestNo'
import { bangkokToday, bangkokAddDays } from '../../common/utils/time'
import { changeEmployeeStatus } from '../employee/employee.service'
import { addMonthsUTC, policyProbationEnd, daysBetween, probationRemainingText } from './probation-notice'

// ── helper: ตรวจว่า employeeId อยู่ใน scope ของ DEPT_HEAD ──────────────────
function assertScope(employeeId: string, scoped?: string[]) {
  if (scoped && !scoped.includes(employeeId)) throw new Error('OUT_OF_SCOPE')
}

// ═══ เอกสารพนักงาน ═══════════════════════════════════════════════════════════
export const DOC_TYPES = ['CONTRACT', 'ID_CARD', 'HOUSE_REG', 'WORK_PERMIT', 'VISA', 'LICENSE', 'CERT', 'OTHER'] as const

export async function listEmployeeDocuments(tenantId: string, employeeId: string, scoped?: string[]) {
  assertScope(employeeId, scoped)
  return prisma.employeeDocument.findMany({
    where: { tenant_id: tenantId, employee_id: employeeId },
    orderBy: [{ expiry_date: 'asc' }, { created_at: 'desc' }],
  })
}

export async function createEmployeeDocument(tenantId: string, data: {
  employee_id: string; type: string; name: string; file_url: string
  issued_date?: string | null; expiry_date?: string | null; note?: string | null; uploaded_by?: string
}, scoped?: string[]) {
  assertScope(data.employee_id, scoped)
  return prisma.employeeDocument.create({
    data: {
      tenant_id: tenantId, employee_id: data.employee_id, type: data.type, name: data.name, file_url: data.file_url,
      issued_date: data.issued_date ? new Date(data.issued_date) : null,
      expiry_date: data.expiry_date ? new Date(data.expiry_date) : null,
      note: data.note ?? null, uploaded_by: data.uploaded_by ?? null,
    },
  })
}

export async function updateEmployeeDocument(tenantId: string, id: string, data: {
  type?: string; name?: string; file_url?: string; issued_date?: string | null; expiry_date?: string | null; note?: string | null
}) {
  const doc = await prisma.employeeDocument.findFirst({ where: { id, tenant_id: tenantId } })
  if (!doc) return null
  return prisma.employeeDocument.update({
    where: { id },
    data: {
      ...(data.type !== undefined ? { type: data.type } : {}),
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.file_url !== undefined ? { file_url: data.file_url } : {}),
      ...(data.issued_date !== undefined ? { issued_date: data.issued_date ? new Date(data.issued_date) : null } : {}),
      ...(data.expiry_date !== undefined ? { expiry_date: data.expiry_date ? new Date(data.expiry_date) : null } : {}),
      ...(data.note !== undefined ? { note: data.note } : {}),
    },
  })
}

export async function deleteEmployeeDocument(tenantId: string, id: string) {
  const count = await prisma.employeeDocument.deleteMany({ where: { id, tenant_id: tenantId } })
  return count.count > 0
}

// เอกสารที่ใกล้หมดอายุ/หมดแล้ว — สำหรับการ์ดเตือนบน Dashboard (default หน้าต่าง 45 วัน)
export async function listExpiringDocuments(tenantId: string, withinDays = 45, scoped?: string[]) {
  const cutoff = bangkokAddDays(bangkokToday(), withinDays)
  const docs = await prisma.employeeDocument.findMany({
    where: {
      tenant_id: tenantId,
      expiry_date: { not: null, lte: cutoff },
      employee: { deleted_at: null, status: 'ACTIVE', ...(scoped ? { id: { in: scoped } } : {}) },
    },
    orderBy: { expiry_date: 'asc' },
    include: { employee: { select: { id: true, first_name: true, last_name: true, nickname: true, employee_code: true } } },
    take: 100,
  })
  const today = bangkokToday()
  return docs.map(d => ({
    id: d.id, type: d.type, name: d.name,
    expiry_date: d.expiry_date!.toISOString().slice(0, 10),
    days_left: Math.round((d.expiry_date!.getTime() - today.getTime()) / 86400000),
    employee: d.employee,
  }))
}

// ═══ ทดลองงาน (probation) ══════════════════════════════════════════════════
export async function setProbation(tenantId: string, employeeId: string, data: {
  probation_end_date?: string | null
  probation_result?: 'PASS' | 'FAIL' | null
  probation_note?: string | null
}, scoped?: string[]) {
  assertScope(employeeId, scoped)
  const emp = await prisma.employee.findFirst({ where: { id: employeeId, tenant_id: tenantId, deleted_at: null } })
  if (!emp) return null
  return prisma.employee.update({
    where: { id: employeeId },
    data: {
      ...(data.probation_end_date !== undefined ? { probation_end_date: data.probation_end_date ? new Date(data.probation_end_date) : null } : {}),
      ...(data.probation_result !== undefined ? { probation_result: data.probation_result } : {}),
      ...(data.probation_note !== undefined ? { probation_note: data.probation_note } : {}),
    },
  })
}

// พนักงานที่ครบทดลองงานภายใน N วัน และยังไม่ได้ประเมิน — การ์ดเตือน Dashboard
// แจ้ง "ใกล้ครบทดลองงาน" ล่วงหน้ากี่วัน (1 สัปดาห์) และคนที่วันครบ "ตามนโยบายบริษัท" เลยมาแล้วไม่เกินกี่วันถึงยังเตือน
// (วันครบที่แอดมินกรอกเองไม่มีเพดานย้อนหลัง — ค้างจนกว่าจะบันทึกผล ส่วนวันที่คำนวณจากนโยบายจำกัด
// ไม่ให้พนักงานเก่าที่เริ่มงานมานานแล้วโผล่เต็มกระดิ่ง)
export const PROBATION_NOTICE_DAYS = 7
export const PROBATION_POLICY_OVERDUE_DAYS = 30

export async function listProbationDue(tenantId: string, withinDays = PROBATION_NOTICE_DAYS, scoped?: string[]) {
  const today = bangkokToday()
  const cutoff = bangkokAddDays(today, withinDays)
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { probation_months: true } })
  const months = tenant?.probation_months ?? null

  const base = {
    tenant_id: tenantId, deleted_at: null, status: 'ACTIVE' as const, probation_result: null,
    ...(scoped ? { id: { in: scoped } } : {}),
  }
  const select = { id: true, first_name: true, last_name: true, nickname: true, employee_code: true, probation_end_date: true, hired_at: true } as const

  const [explicit, byPolicy] = await Promise.all([
    prisma.employee.findMany({ where: { ...base, probation_end_date: { not: null, lte: cutoff } }, select, take: 100 }),
    // ยังไม่ได้กรอกวันครบโปรเอง + บริษัทตั้งจำนวนเดือนไว้ → คำนวณจาก hired_at (กรองคร่าวๆ ที่ DB เผื่อ ±1 วัน แล้วเช็คจริงด้านล่าง)
    months
      ? prisma.employee.findMany({
          where: {
            ...base, probation_end_date: null,
            hired_at: {
              gte: bangkokAddDays(addMonthsUTC(bangkokAddDays(today, -PROBATION_POLICY_OVERDUE_DAYS), -months), -1),
              lte: bangkokAddDays(addMonthsUTC(cutoff, -months), 1),
            },
          },
          select, take: 100,
        })
      : Promise.resolve([] as typeof explicit),
  ])

  const items = [
    ...explicit.map(e => ({ e, end: e.probation_end_date!, source: 'SET' as const })),
    ...byPolicy
      .map(e => ({ e, end: policyProbationEnd(e.hired_at!, months!), source: 'POLICY' as const }))
      .filter(x => {
        const left = daysBetween(today, x.end)
        return left <= withinDays && left >= -PROBATION_POLICY_OVERDUE_DAYS
      }),
  ]
  return items
    .sort((a, b) => a.end.getTime() - b.end.getTime())
    .map(({ e, end, source }) => ({
      id: e.id, first_name: e.first_name, last_name: e.last_name, nickname: e.nickname, employee_code: e.employee_code,
      probation_end_date: end.toISOString().slice(0, 10),
      days_left: daysBetween(today, end),
      remaining_text: probationRemainingText(today, end), // เช่น "1 เดือน 5 วัน" / "เกินกำหนด 3 วัน"
      source,                                              // SET = แอดมินกรอกวันเอง · POLICY = คำนวณจากนโยบายบริษัท
    }))
}

// ═══ หนังสือเตือน (disciplinary) ═══════════════════════════════════════════
export const DISC_CATEGORIES = ['LATE', 'ABSENCE', 'MISCONDUCT', 'PERFORMANCE', 'SAFETY', 'OTHER'] as const

export async function listDisciplinary(tenantId: string, employeeId: string, scoped?: string[]) {
  assertScope(employeeId, scoped)
  return prisma.disciplinaryRecord.findMany({
    where: { tenant_id: tenantId, employee_id: employeeId },
    orderBy: { incident_date: 'desc' },
  })
}

export async function createDisciplinary(tenantId: string, data: {
  employee_id: string; level: number; category: string; detail: string
  incident_date: string; issued_by?: string; attachment_url?: string | null
}, scoped?: string[]) {
  assertScope(data.employee_id, scoped)
  return prisma.disciplinaryRecord.create({
    data: {
      tenant_id: tenantId, employee_id: data.employee_id, level: data.level, category: data.category,
      detail: data.detail, incident_date: new Date(data.incident_date),
      issued_by: data.issued_by ?? null, attachment_url: data.attachment_url ?? null,
    },
  })
}

export async function updateDisciplinary(tenantId: string, id: string, data: {
  level?: number; category?: string; detail?: string; incident_date?: string; attachment_url?: string | null
}) {
  const rec = await prisma.disciplinaryRecord.findFirst({ where: { id, tenant_id: tenantId } })
  if (!rec) return null
  return prisma.disciplinaryRecord.update({
    where: { id },
    data: {
      ...(data.level !== undefined ? { level: data.level } : {}),
      ...(data.category !== undefined ? { category: data.category } : {}),
      ...(data.detail !== undefined ? { detail: data.detail } : {}),
      ...(data.incident_date !== undefined ? { incident_date: new Date(data.incident_date) } : {}),
      ...(data.attachment_url !== undefined ? { attachment_url: data.attachment_url } : {}),
    },
  })
}

export async function deleteDisciplinary(tenantId: string, id: string) {
  const count = await prisma.disciplinaryRecord.deleteMany({ where: { id, tenant_id: tenantId } })
  return count.count > 0
}

// LIFF: พนักงานดูหนังสือเตือนของตัวเอง + กดรับทราบ
export async function listOwnDisciplinary(tenantId: string, employeeId: string) {
  return prisma.disciplinaryRecord.findMany({
    where: { tenant_id: tenantId, employee_id: employeeId },
    orderBy: { incident_date: 'desc' },
    select: { id: true, level: true, category: true, detail: true, incident_date: true, acknowledged_at: true, created_at: true },
  })
}

export async function acknowledgeDisciplinary(tenantId: string, id: string, employeeId: string) {
  const count = await prisma.disciplinaryRecord.updateMany({
    where: { id, tenant_id: tenantId, employee_id: employeeId, acknowledged_at: null },
    data: { acknowledged_at: new Date() },
  })
  return count.count > 0
}

// ═══ ลาออก (resignation) ═══════════════════════════════════════════════════
export async function listResignations(tenantId: string, filters: { status?: string; scoped?: string[] }) {
  return prisma.resignationRequest.findMany({
    where: {
      tenant_id: tenantId,
      ...(filters.status ? { status: filters.status as any } : {}),
      ...(filters.scoped ? { employee_id: { in: filters.scoped } } : {}),
    },
    orderBy: { created_at: 'desc' },
    include: { employee: { select: { id: true, first_name: true, last_name: true, nickname: true, employee_code: true, branch: { select: { name: true } } } } },
  })
}

async function latestResignationWithEligibility(tenantId: string, employeeId: string) {
  const [latest, emp] = await Promise.all([
    prisma.resignationRequest.findFirst({ where: { tenant_id: tenantId, employee_id: employeeId }, orderBy: { created_at: 'desc' } }),
    prisma.employee.findFirst({ where: { id: employeeId, tenant_id: tenantId, deleted_at: null }, select: { status: true } }),
  ])
  return { latest, canSubmit: canSubmitResignation(latest, emp?.status) }
}

// LIFF: พนักงานยื่นลาออก (กันยื่นซ้ำถ้ามี PENDING ค้าง หรืออนุมัติแล้วรอมีผล)
export async function createResignation(tenantId: string, data: {
  employee_id: string; reason?: string | null; last_working_date: string
}) {
  const { latest, canSubmit } = await latestResignationWithEligibility(tenantId, data.employee_id)
  if (!canSubmit) throw new Error(latest?.status === 'APPROVED' ? 'ALREADY_APPROVED' : 'ALREADY_PENDING')
  return prisma.resignationRequest.create({
    data: {
      tenant_id: tenantId, request_no: await nextRequestNo(tenantId, 'RS'), employee_id: data.employee_id,
      reason: data.reason ?? null, last_working_date: new Date(data.last_working_date),
    },
  })
}

export async function getOwnResignation(tenantId: string, employeeId: string) {
  const { latest, canSubmit } = await latestResignationWithEligibility(tenantId, employeeId)
  return latest ? { ...latest, can_resubmit: canSubmit } : null
}

// แอดมินอนุมัติ — สถานะ RESIGNED มีผล "หลังวันทำงานสุดท้าย" (feedback 2026-10-14: เดิมเปลี่ยนทันที ทำให้พนักงาน
// เช็คอินวันสุดท้ายไม่ได้) · ถ้าวันสุดท้ายผ่านไปแล้วตอนอนุมัติ → เปลี่ยนทันที · ไม่งั้น job รายวันเปลี่ยนให้ (applyDueResignations)
// ใช้กลไก changeEmployeeStatus เดิมที่เขียน EmployeeStatusLog ให้อยู่แล้ว
const resignReason = (req: { last_working_date: Date; reason: string | null }) =>
  `ลาออก (วันสุดท้าย ${req.last_working_date.toISOString().slice(0, 10)})${req.reason ? ` — ${req.reason}` : ''}`

export async function reviewResignation(tenantId: string, id: string, data: {
  approve: boolean; reviewed_by: string; reject_note?: string
}, scoped?: string[]) {
  const req = await prisma.resignationRequest.findFirst({ where: { id, tenant_id: tenantId } })
  if (!req || req.status !== 'PENDING') return null
  if (scoped && !scoped.includes(req.employee_id)) throw new Error('OUT_OF_SCOPE')

  const applyNow = data.approve && isResignationEffective(req.last_working_date, bangkokDateStr())
  const updated = await prisma.resignationRequest.update({
    where: { id },
    data: {
      status: data.approve ? 'APPROVED' : 'REJECTED',
      reviewed_by: data.reviewed_by, reviewed_at: new Date(),
      reject_note: data.approve ? null : (data.reject_note ?? null),
      applied_at: applyNow ? new Date() : null,
    },
  })
  if (applyNow) {
    await changeEmployeeStatus(tenantId, req.employee_id, { to_status: 'RESIGNED', reason: resignReason(req), changed_by: data.reviewed_by })
  }
  return updated
}

// ยกเลิกการอนุมัติ → คำขอกลับเป็น "รอพิจารณา" (ตัดสินใจใหม่ได้) · ถ้าสถานะลาออกมีผลไปแล้ว คืนพนักงานเป็น ACTIVE ให้ด้วย
export async function cancelResignationApproval(tenantId: string, id: string, by: string, scoped?: string[]) {
  const req = await prisma.resignationRequest.findFirst({ where: { id, tenant_id: tenantId } })
  if (!req || req.status !== 'APPROVED') return null
  if (scoped && !scoped.includes(req.employee_id)) throw new Error('OUT_OF_SCOPE')

  if (req.applied_at) {
    const emp = await prisma.employee.findFirst({ where: { id: req.employee_id, tenant_id: tenantId, deleted_at: null }, select: { status: true } })
    if (emp?.status === 'RESIGNED') {
      await changeEmployeeStatus(tenantId, req.employee_id, { to_status: 'ACTIVE', reason: 'ยกเลิกการอนุมัติลาออก', changed_by: by })
    }
  }
  return prisma.resignationRequest.update({
    where: { id },
    data: { status: 'PENDING', reviewed_by: null, reviewed_at: null, applied_at: null, reject_note: null },
  })
}

// job รายวัน: อนุมัติแล้ว + วันทำงานสุดท้ายผ่านไปแล้ว + ยังไม่เคยมีผล → เปลี่ยนสถานะเป็นลาออก
// (ข้ามพนักงานที่ไม่ใช่ ACTIVE แล้ว เช่น แอดมินปิดเองไปก่อน — แต่ยังตีตรา applied_at กันวนซ้ำ)
export async function applyDueResignations(): Promise<number> {
  const today = bangkokDateStr()
  const due = await prisma.resignationRequest.findMany({
    where: { status: 'APPROVED', applied_at: null, last_working_date: { lt: new Date(`${today}T00:00:00.000Z`) } },
  })
  let n = 0
  for (const req of due) {
    const emp = await prisma.employee.findFirst({ where: { id: req.employee_id, tenant_id: req.tenant_id, deleted_at: null }, select: { status: true } })
    if (emp?.status === 'ACTIVE') {
      await changeEmployeeStatus(req.tenant_id, req.employee_id, { to_status: 'RESIGNED', reason: resignReason(req), changed_by: req.reviewed_by ?? undefined })
      n++
    }
    await prisma.resignationRequest.update({ where: { id: req.id }, data: { applied_at: new Date() } })
  }
  return n
}

// ═══ ขอเอกสาร HR (document_request) ═════════════════════════════════════════
// พนักงานขอเอกสาร (สลิปเงินเดือน/หนังสือรับรองเงินเดือน/หนังสือรับรองการทำงาน)
// ผ่าน LIFF — ไม่มีระบบ payroll ในนี้ ไฟล์จริงแอดมินอัปโหลดเองตอน mark เสร็จ
// (ผ่าน Cloudinary เหมือนเอกสารอื่นๆ ในระบบ) ต่างจาก EmployeeDocument (แอดมินเก็บ
// เอกสารของพนักงานไว้เอง ไม่ใช่คำขอที่พนักงานเริ่ม)
export const DOCUMENT_REQUEST_TYPES = ['PAYSLIP', 'SALARY_CERT', 'WORK_CERT', 'OTHER'] as const

export async function listDocumentRequests(tenantId: string, filters: { status?: string; scoped?: string[] }) {
  return prisma.documentRequest.findMany({
    where: {
      tenant_id: tenantId,
      ...(filters.status ? { status: filters.status as any } : {}),
      ...(filters.scoped ? { employee_id: { in: filters.scoped } } : {}),
    },
    orderBy: { created_at: 'desc' },
    include: { employee: { select: { id: true, first_name: true, last_name: true, nickname: true, employee_code: true, branch: { select: { name: true } } } } },
  })
}

// LIFF: พนักงานขอเอกสาร — ไม่กันยื่นซ้ำ (ต่างจากลาออก) เพราะขอสลิปเดือนต่างกัน
// หรือขอซ้ำเพื่อยื่นธุรกรรมคนละที่ได้ตามปกติ
export async function createDocumentRequest(tenantId: string, data: {
  employee_id: string; type: string; custom_type?: string | null; period?: string | null; note?: string | null
}) {
  return prisma.documentRequest.create({
    data: {
      tenant_id: tenantId, request_no: await nextRequestNo(tenantId, 'DOC'), employee_id: data.employee_id, type: data.type as any,
      custom_type: data.type === 'OTHER' ? (data.custom_type ?? null) : null,
      period: data.period ?? null, note: data.note ?? null,
    },
  })
}

export async function listOwnDocumentRequests(tenantId: string, employeeId: string) {
  return prisma.documentRequest.findMany({
    where: { tenant_id: tenantId, employee_id: employeeId },
    orderBy: { created_at: 'desc' },
  })
}

// แอดมินสร้างคำขอเอกสารแทนพนักงาน (feedback 2026-09-24 — เดิมมีแต่พนักงานยื่น
// เองผ่าน LIFF เท่านั้น เผื่อกรณีพนักงานโทร/เดินมาขอตรงๆ ไม่ได้ยื่นผ่านแอป)
export async function createDocumentRequestByAdmin(tenantId: string, data: {
  employee_id: string; type: string; custom_type?: string | null; period?: string | null; note?: string | null
}) {
  const employee = await prisma.employee.findFirst({ where: { id: data.employee_id, tenant_id: tenantId, deleted_at: null } })
  if (!employee) throw new Error('EMPLOYEE_NOT_FOUND')
  return createDocumentRequest(tenantId, data)
}

// แก้ไขคำขอ — เฉพาะตอนยัง PENDING เท่านั้น (COMPLETED/REJECTED ตัดสินใจไปแล้ว
// แก้ประเภท/งวดย้อนหลังจะไม่ตรงกับไฟล์แนบ/เหตุผลปฏิเสธที่บันทึกไว้) — scoped
// เช็คแบบเดียวกับ reviewDocumentRequest (DEPT_HEAD แก้ได้แค่คนในแผนกที่ดูแล)
export async function updateDocumentRequest(tenantId: string, id: string, data: {
  type?: string; custom_type?: string | null; period?: string | null; note?: string | null
}, scoped?: string[]) {
  const existing = await prisma.documentRequest.findFirst({ where: { id, tenant_id: tenantId } })
  if (!existing) return null
  if (scoped && !scoped.includes(existing.employee_id)) throw new Error('OUT_OF_SCOPE')
  if (existing.status !== 'PENDING') throw new Error('NOT_PENDING')

  return prisma.documentRequest.update({
    where: { id },
    data: {
      ...(data.type !== undefined ? { type: data.type as any, custom_type: data.type === 'OTHER' ? (data.custom_type ?? null) : null } : {}),
      ...(data.period !== undefined ? { period: data.period } : {}),
      ...(data.note !== undefined ? { note: data.note } : {}),
    },
  })
}

// ลบคำขอทิ้ง (เช่น รายการซ้ำ/กรอกผิด) — ลบได้ทุกสถานะ ไม่กระทบเอกสารที่สร้างไว้
// แล้วจริงในระบบ (HrDocument คนละ record กัน อยู่ที่ /admin/hr-documents)
export async function deleteDocumentRequest(tenantId: string, id: string, scoped?: string[]): Promise<boolean> {
  if (scoped) {
    const existing = await prisma.documentRequest.findFirst({ where: { id, tenant_id: tenantId } })
    if (!existing) return false
    if (!scoped.includes(existing.employee_id)) throw new Error('OUT_OF_SCOPE')
  }
  const result = await prisma.documentRequest.deleteMany({ where: { id, tenant_id: tenantId } })
  return result.count > 0
}

// แอดมิน mark เสร็จ (แนบไฟล์) หรือปฏิเสธพร้อมเหตุผล
export async function reviewDocumentRequest(tenantId: string, id: string, data: {
  approve: boolean; reviewed_by: string; file_url?: string | null; reject_note?: string
}, scoped?: string[]) {
  const req = await prisma.documentRequest.findFirst({ where: { id, tenant_id: tenantId } })
  if (!req || req.status !== 'PENDING') return null
  if (scoped && !scoped.includes(req.employee_id)) throw new Error('OUT_OF_SCOPE')
  if (data.approve && !data.file_url) throw new Error('FILE_REQUIRED')

  return prisma.documentRequest.update({
    where: { id },
    data: {
      status: data.approve ? 'COMPLETED' : 'REJECTED',
      reviewed_by: data.reviewed_by, reviewed_at: new Date(),
      file_url: data.approve ? data.file_url : null,
      reject_note: data.approve ? null : (data.reject_note ?? null),
    },
  })
}
