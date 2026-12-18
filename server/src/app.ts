// server/src/app.ts
import 'dotenv/config'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import jwt from '@fastify/jwt'
import swagger from '@fastify/swagger'
import swaggerUi from '@fastify/swagger-ui'
import formbody from '@fastify/formbody'

import { authRoutes }         from './modules/auth/auth.route'
import { tenantRoutes }       from './modules/tenant/tenant.route'
import { branchRoutes }       from './modules/branch/branch.route'
import { employeeRoutes }     from './modules/employee/employee.route'
import { employeeAuthRoutes } from './modules/employee/employee-auth.route'
import { employeeMeRoutes }   from './modules/employee/employee-me.route'
import { shiftRoutes }        from './modules/shift/shift.route'
import { shiftAssignmentRoutes } from './modules/shift-assignment/shift-assignment.route'
import { attendanceRoutes }   from './modules/attendance/attendance.route'
import { leaveRoutes }        from './modules/leave/leave.route'
import { otRoutes }           from './modules/ot/ot.route'
import { workAreaRoutes }     from './modules/work-area/work-area.route'
import { lineRoutes }         from './modules/line/line.route'
import { announcementRoutes } from './modules/announcement/announcement.route'
import { weeklyOffRoutes }    from './modules/weekly-off/weekly-off.route'
import { feedbackRoutes }     from './modules/feedback/feedback.route'
import { issueReportRoutes }  from './modules/issue-report/issue-report.route'
import { billingRoutes }      from './modules/billing/billing.route'
import { activityRoutes }     from './modules/activity/activity.route'
import { offsiteRoutes }      from './modules/offsite/offsite.route'
import { orgStructureRoutes } from './modules/org-structure/org-structure.route'
import { employeeStatusTypeRoutes } from './modules/employee-status-type/employee-status-type.route'
import { groupRoutes } from './modules/group/group.route'
import { rosterTemplateRoutes } from './modules/roster-template/roster-template.route'
import { usageRoutes } from './modules/usage/usage.route'
import { registerUsageMetrics, startUsageMetricsJob } from './modules/usage/usage.metrics'
import { dashboardRoutes } from './modules/dashboard/dashboard.route'
import { annualReportRoutes } from './modules/annual-report/annual-report.route'
import { notificationRoutes } from './modules/notifications/notifications.route'
import { settingsRoutes } from './modules/settings/settings.route'
import { firebaseSyncRoutes } from './modules/firebase-sync/firebase-sync.route'
import { hrLifecycleRoutes } from './modules/hr-lifecycle/hr-lifecycle.route'
import { auditLogRoutes } from './modules/audit-log/audit-log.route'
import { hrDocumentRoutes } from './modules/hr-document/hr-document.route'
import { leaveTypesRoutes } from './modules/leave-types/leave-types.route'
import { vacationPolicyRoutes } from './modules/leave/vacation-policy.route'
import { permissionRoutes } from './modules/permissions/permission.route'
import { packagePlanRoutes, packagePlanPublicRoutes } from './modules/package-plan/package-plan.route'
import { systemAnnouncementRoutes } from './modules/system-announcement/system-announcement.route'
import { platformSettingsRoutes, platformSettingsPublicRoutes } from './modules/platform-settings/platform-settings.route'
import { loginAdsRoutes, loginAdsPublicRoutes } from './modules/login-ads/login-ads.route'
import { startFirebaseSyncCron } from './jobs/firebase-sync.job'
import { startLeaveAccrualCron } from './jobs/leave-accrual.job'
import { helpBotRoutes } from './modules/help-bot/help-bot.route'
import { registerAdminActivityLog, startAdminActivityCleanupCron } from './common/utils/adminActivity'
import { startVacationPolicyCron } from './jobs/vacation-policy.job'
import { startResignationEffectiveCron } from './jobs/resignation-effective.job'

const app = Fastify({
  logger: process.env.NODE_ENV === 'development',
  ajv: {
    customOptions: {
      strict: 'log',       // warn แทน error สำหรับ unknown keywords
      keywords: ['example'], // รับ 'example' keyword จาก OpenAPI
    },
  },
})

// ── Swagger ───────────────────────────────────────────────────────
app.register(swagger, {
  openapi: {
    openapi: '3.0.0',
    info: {
      title: 'TimeLine HR API',
      description: 'HR Attendance & Leave Management System — Multi-tenant SaaS',
      version: '1.0.0',
    },
    servers: [{ url: `http://localhost:${process.env.PORT || 3000}`, description: 'Local' }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
        oauth2: {
          type: 'oauth2',
          flows: {
            password: {
              tokenUrl: '/api/v1/auth/token',
              scopes: {},
            },
          },
        },
      },
    },
    security: [{ bearerAuth: [] }, { oauth2: [] }],
    tags: [
      { name: 'Auth',        description: 'Login / Refresh token / Me' },
      { name: 'Super Admin', description: 'จัดการ Tenant (SUPER_ADMIN เท่านั้น)' },
      { name: 'Admin',       description: 'Branch / Employee / Shift / Announcement (ADMIN)' },
      { name: 'Manager',     description: 'Attendance / Leave approval (MANAGER)' },
      { name: 'Employee',    description: 'Check-in / Leave request via LIFF (EMPLOYEE)' },
      { name: 'Line',        description: 'Line Webhook' },
    ],
  },
})

app.register(swaggerUi, {
  routePrefix: '/docs',
  uiConfig: {
    docExpansion: 'list',
    deepLinking: true,
    persistAuthorization: true,
  },
})

// ── Plugins ───────────────────────────────────────────────────────
// Parse comma-separated origins from env or use defaults
const corsOrigins = [
  process.env.CORS_ADMIN_URL,
  process.env.CORS_SUPERADMIN_URL,
  process.env.CORS_EMPLOYEE_URL,
]
  .filter(Boolean)
  .flatMap(v => v!.split(',').map(s => s.trim()))

app.register(cors, {
  origin: corsOrigins.length > 0 ? corsOrigins : true,
  credentials: true,
})

app.register(formbody)   // รับ application/x-www-form-urlencoded (OAuth2 token endpoint)
app.register(jwt, { secret: process.env.JWT_ACCESS_SECRET! })

registerAdminActivityLog(app)   // บันทึกทุกคำขอของแอดมิน (หน้า บันทึกกิจกรรม → การกระทำของแอดมิน)
registerUsageMetrics(app)       // นับโหลดต่อ tenant ต่อชั่วโมง (Superadmin → การใช้งานระบบ)

// ── Health ────────────────────────────────────────────────────────
app.get('/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }))

// ── Routes ────────────────────────────────────────────────────────
app.register(authRoutes,         { prefix: '/api/v1/auth' })
app.register(helpBotRoutes,      { prefix: '/api/v1' })              // บอทถามวิธีใช้ (แอดมิน)
app.register(tenantRoutes,       { prefix: '/api/v1/super-admin' })  // SUPER_ADMIN
app.register(branchRoutes,       { prefix: '/api/v1/admin' })        // ADMIN
app.register(employeeRoutes,     { prefix: '/api/v1/admin' })        // ADMIN
app.register(shiftRoutes,        { prefix: '/api/v1/admin' })        // ADMIN
app.register(shiftAssignmentRoutes, { prefix: '/api/v1/admin' })     // ADMIN
app.register(employeeAuthRoutes,  { prefix: '/api/v1' })              // LIFF auth (no JWT required)
app.register(employeeMeRoutes,   { prefix: '/api/v1' })              // LIFF: employee profile + shifts
app.register(attendanceRoutes,   { prefix: '/api/v1' })              // MANAGER read + EMPLOYEE write (LIFF)
app.register(leaveRoutes,        { prefix: '/api/v1' })              // MANAGER approve + EMPLOYEE request (LIFF)
app.register(workAreaRoutes,    { prefix: '/api/v1' })              // พื้นที่รับผิดชอบ (ล็อกในคลัง) + ผู้ดูแล
app.register(otRoutes,           { prefix: '/api/v1' })              // MANAGER approve + EMPLOYEE request (LIFF)
app.register(announcementRoutes, { prefix: '/api/v1/admin' })        // ADMIN broadcast
app.register(weeklyOffRoutes,   { prefix: '/api/v1' })               // ADMIN manage + EMPLOYEE request
app.register(feedbackRoutes,    { prefix: '/api/v1' })               // ADMIN view + EMPLOYEE submit (ไม่ระบุตัวตน, LIFF)
app.register(issueReportRoutes, { prefix: '/api/v1' })               // EMPLOYEE: แจ้งปัญหาการใช้งานแอปให้แอดมิน (ไม่ต้อง login — ใช้ตอนเข้าแอปไม่ได้เลย)
app.register(billingRoutes,     { prefix: '/api/v1/super-admin' })   // SUPER_ADMIN: Invoice tracking (manual, ไม่มี payment gateway)
app.register(activityRoutes,    { prefix: '/api/v1/super-admin' })   // SUPER_ADMIN: กิจกรรมล่าสุด (Dashboard feed)
app.register(offsiteRoutes,     { prefix: '/api/v1' })               // ADMIN view + EMPLOYEE ปักหมุดเช็คอิน-เอาต์นอกสถานที่ (LIFF)
app.register(auditLogRoutes, { prefix: '/api/v1/admin' })            // ADMIN: บันทึกกิจกรรมพนักงาน (เพิ่ม/ลบ/แก้ไข/แจ้งเตือน) — feedback 2026-09-28
app.register(groupRoutes, { prefix: '/api/v1/admin' })               // ADMIN: กลุ่ม(บริษัท) — ชั้นนโยบายเหนือสาขา
app.register(rosterTemplateRoutes, { prefix: '/api/v1/admin' })      // ADMIN: เทมเพลต Export ตารางแยกกลุ่ม (ปฏิทินรวม) ใช้ร่วมกันทั้งบริษัท
app.register(orgStructureRoutes, { prefix: '/api/v1/admin' })        // ADMIN: ผังองค์กร Division→Department→Position (ใต้กลุ่ม)
app.register(employeeStatusTypeRoutes, { prefix: '/api/v1/admin' })  // ADMIN: สถานะพนักงาน + โควต้าวันหยุดต่อเดือน
app.register(dashboardRoutes,    { prefix: '/api/v1/admin' })        // ADMIN: KPI สรุปตามช่วงวันที่ (Dashboard)
app.register(annualReportRoutes, { prefix: '/api/v1/admin' })        // ADMIN: รายงานประจำปีต่อพนักงาน (ข้อมูลดิบสำหรับ KPI)
app.register(notificationRoutes, { prefix: '/api/v1/admin' })        // ADMIN: กระดิ่งแจ้งเตือนรวม
app.register(settingsRoutes,     { prefix: '/api/v1/admin' })        // ADMIN: การตั้งค่าบริษัท (โปรไฟล์/แบรนด์/นโยบาย)
app.register(hrLifecycleRoutes,  { prefix: '/api/v1' })              // ADMIN: เอกสาร/ทดลองงาน/หนังสือเตือน/ลาออก + EMPLOYEE (LIFF) รับทราบ/ยื่นลาออก
app.register(hrDocumentRoutes,   { prefix: '/api/v1' })              // ADMIN: สร้างเอกสาร HR ในระบบ (สลิป/รับรองเงินเดือน/ใบลาออก) — feedback 2026-09-15
app.register(leaveTypesRoutes,   { prefix: '/api/v1' })              // ADMIN: ประเภทการลากำหนดเอง + accrual · EMPLOYEE (LIFF) ดูประเภท
app.register(vacationPolicyRoutes, { prefix: '/api/v1' })            // ADMIN: นโยบายพักร้อนตามอายุงาน (preview/run-bonus/run-reset/รายงาน)
app.register(permissionRoutes,   { prefix: '/api/v1/admin' })        // ADMIN: สิทธิ์แบบละเอียดต่อบัญชี (Phase 1 — จัดการได้ ยังไม่ enforce จริง)
app.register(lineRoutes,         { prefix: '/api/v1/line' })         // Line webhook
app.register(firebaseSyncRoutes, { prefix: '/api/v1/super-admin' })  // SUPER_ADMIN: ซิงค์ระบบเก่า (Firebase) — bespoke, ดู modules/firebase-sync
app.register(packagePlanRoutes,  { prefix: '/api/v1/super-admin' })  // SUPER_ADMIN: เทมเพลตแพ็กเกจจริงต่อ plan (feedback 2026-09-24)
app.register(packagePlanPublicRoutes, { prefix: '/api/v1' })         // public: ราคา/ลิมิตแพ็กเกจ — เว็บไซต์แนะนำระบบ (โปรเจกต์แยก)
app.register(systemAnnouncementRoutes, { prefix: '/api/v1/super-admin' }) // SUPER_ADMIN: ประกาศถึงแอดมิน tenant ข้ามบริษัท (LINE push จริง)
app.register(platformSettingsRoutes,       { prefix: '/api/v1/super-admin' }) // SUPER_ADMIN: ช่องทางชำระเงิน/ติดต่อระดับแพลตฟอร์ม (feedback 2026-09-24)
app.register(platformSettingsPublicRoutes, { prefix: '/api/v1/admin' })       // แอดมิน tenant: อ่านช่องทางชำระเงิน/ติดต่อ (read-only)
app.register(loginAdsRoutes,       { prefix: '/api/v1/super-admin' })         // SUPER_ADMIN: จัดการแบนเนอร์หน้า login แอดมิน
app.register(usageRoutes,          { prefix: '/api/v1/super-admin' })         // SUPER_ADMIN: การใช้งานระบบ (ลิมิต/วัน-เดือน-ปี/จุดพีค)
app.register(loginAdsPublicRoutes, { prefix: '/api/v1' })                     // public: หน้า login ดึงก่อนล็อกอิน (ไม่มี auth)

// ── Start ─────────────────────────────────────────────────────────
const start = async () => {
  try {
    await app.listen({ port: Number(process.env.PORT) || 3000, host: '0.0.0.0' })
    console.log(`🚀 TimeLine Server → http://localhost:${process.env.PORT || 3000}`)
    startFirebaseSyncCron()
    startLeaveAccrualCron()
    startAdminActivityCleanupCron()
    startVacationPolicyCron()
    startResignationEffectiveCron()
    startUsageMetricsJob()
  } catch (err) {
    app.log.error(err)
    process.exit(1)
  }
}

start()
