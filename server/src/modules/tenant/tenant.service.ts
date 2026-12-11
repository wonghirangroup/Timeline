// server/src/modules/tenant/tenant.service.ts
import { prisma } from '../../common/utils/prisma'
import bcrypt from 'bcryptjs'
import { seedPermissionsFromTemplate } from '../permissions/permission.service'

export async function listTenants() {
  const [tenants, lineLinkedCounts] = await Promise.all([
    prisma.tenant.findMany({
      where: { deleted_at: null },
      include: {
        _count: { select: { employees: true, branches: true } },
        line_config: { select: { line_channel_id: true, line_liff_id: true } },
        users: {
          where: { role: 'ADMIN', deleted_at: null },
          select: { email: true, first_name: true, last_name: true },
          take: 1,
        },
      },
      orderBy: { created_at: 'desc' },
    }),
    // จำนวนพนักงานที่ผูก LINE แล้วต่อ tenant (feedback 2026-09-24, Onboarding
    // Checklist "ผูก Line พนักงาน" — เดิม hardcode เป็น % ปลอมต่อ tenant id ปลอม)
    // — Prisma ไม่รองรับ conditional _count ตรงๆ เลยใช้ groupBy แยกแล้ว merge เอง
    prisma.employee.groupBy({
      by: ['tenant_id'],
      where: { deleted_at: null, line_user_id: { not: null } },
      _count: { _all: true },
    }),
  ])
  const linkedMap = new Map(lineLinkedCounts.map(r => [r.tenant_id, r._count._all]))
  return tenants.map(t => ({ ...t, employees_line_linked: linkedMap.get(t.id) ?? 0 }))
}

export async function getTenant(id: string) {
  return prisma.tenant.findFirst({
    where: { id, deleted_at: null },
    include: {
      users:       { where: { deleted_at: null }, select: { id: true, email: true, first_name: true, last_name: true, role: true } },
      branches:    { where: { deleted_at: null } },
      _count:      { select: { employees: { where: { deleted_at: null } }, groups: { where: { deleted_at: null } } } },
      line_config: { select: { line_channel_id: true, line_channel_access_token: true, line_liff_id: true } },
    },
  })
}

export async function createTenant(data: {
  name: string
  plan?: 'FREE' | 'STARTER' | 'PRO' | 'ENTERPRISE'
  max_employees?: number
  max_branches?: number
  max_groups?: number
  admin_email: string
  admin_password: string
  admin_first_name: string
  admin_last_name: string
}) {
  const hashedPassword = await bcrypt.hash(data.admin_password, 10)

  const result = await prisma.$transaction(async (tx) => {
    const tenant = await tx.tenant.create({
      data: {
        name:          data.name,
        plan:          data.plan ?? 'FREE',
        max_employees: data.max_employees ?? 5,
        max_branches:  data.max_branches ?? 1,
        max_groups:    data.max_groups ?? 1,
      },
    })

    const admin = await tx.user.create({
      data: {
        tenant_id:  tenant.id,
        email:      data.admin_email,
        password:   hashedPassword,
        first_name: data.admin_first_name,
        last_name:  data.admin_last_name,
        role:       'ADMIN',
        is_active:  true,
        is_root_admin: true, // บัญชีแรกที่ SUPER_ADMIN สร้างให้ตอนตั้ง tenant — คนเดียวที่เข้าหน้า "ผู้ใช้งานเว็บ" ได้ (feedback 2026-09-23)
      },
    })

    return { tenant, admin: { id: admin.id, email: admin.email } }
  })

  // บัญชีแอดมินคนแรกของ tenant ใหม่ — ต้อง seed สิทธิ์แบบละเอียดด้วยเหมือนบัญชีที่
  // สร้างผ่านทางอื่น (createUser/setEmployeeAdminAccess) — เดิมจุดนี้หลุดไป ทำให้
  // บัญชีแรกของทุก tenant ไม่มีแถวสิทธิ์เลย (feedback 2026-09-23: "account ที่
  // superadmin สร้างให้จะถือว่าเป็นผู้ดูแลในระบบนั้นๆ" — ต้องมีสิทธิ์เต็มจริงตั้งแต่
  // สร้างบัญชี ไม่ใช่พึ่ง fallback "ไม่มีแถว = อนุญาตผ่าน" เฉยๆ เพราะทำให้หน้า UI
  // จัดการสิทธิ์ (v187) โชว์ผิดว่ายังไม่มีสิทธิ์อะไรเลย)
  await seedPermissionsFromTemplate(result.tenant.id, result.admin.id, 'ADMIN')
  return result
}

export async function updateTenant(id: string, data: {
  name?: string
  plan?: 'FREE' | 'STARTER' | 'PRO' | 'ENTERPRISE'
  max_employees?: number
  max_branches?: number
  max_groups?: number
  is_active?: boolean
  firebase_sync_enabled?: boolean
}) {
  const count = await prisma.tenant.updateMany({
    where: { id, deleted_at: null },
    data,
  })
  if (count.count === 0) return null
  return prisma.tenant.findFirst({ where: { id } })
}

// การใช้งานเทียบขีดจำกัดแพ็กเกจของ tenant (พนักงาน/สาขา/กลุ่ม) — ใช้ทั้งฝั่ง admin
// (แสดง meter + เตือนใกล้เต็ม) และ super admin (หน้า tenant detail)
export async function getPlanUsage(tenantId: string) {
  const [tenant, employees, branches, groups] = await Promise.all([
    prisma.tenant.findFirst({ where: { id: tenantId, deleted_at: null }, select: { plan: true, max_employees: true, max_branches: true, max_groups: true } }),
    prisma.employee.count({ where: { tenant_id: tenantId, deleted_at: null } }),
    prisma.branch.count({ where: { tenant_id: tenantId, deleted_at: null } }),
    prisma.group.count({ where: { tenant_id: tenantId, deleted_at: null } }),
  ])
  if (!tenant) return null
  return {
    plan: tenant.plan,
    employees: { used: employees, limit: tenant.max_employees },
    branches:  { used: branches,  limit: tenant.max_branches },
    groups:    { used: groups,    limit: tenant.max_groups },
  }
}

// throw 'LIMIT_REACHED' ถ้าสร้างเพิ่มจะเกินขีดจำกัดแพ็กเกจ — เรียกก่อน create พนักงาน/สาขา
export async function assertPlanCapacity(tenantId: string, kind: 'employees' | 'branches') {
  const tenant = await prisma.tenant.findFirst({ where: { id: tenantId, deleted_at: null }, select: { max_employees: true, max_branches: true } })
  if (!tenant) throw new Error('TENANT_NOT_FOUND')
  const used = kind === 'employees'
    ? await prisma.employee.count({ where: { tenant_id: tenantId, deleted_at: null } })
    : await prisma.branch.count({ where: { tenant_id: tenantId, deleted_at: null } })
  const limit = kind === 'employees' ? tenant.max_employees : tenant.max_branches
  if (used >= limit) throw new Error('LIMIT_REACHED')
}

// ── การตั้งค่าที่ Admin ของ tenant แก้ได้เอง (แยกจาก max_* / plan ที่เป็นของ Super Admin) ──
const TENANT_SETTINGS_SELECT = {
  name: true, address: true, tax_id: true, logo_url: true, primary_color: true,
  signer_name: true, signer_title: true,
  leave_backdate_days: true, probation_months: true, self_resignation_enabled: true, plan: true,
  notification_prefs: true, enabled_features: true, vacation_count_worked_off_days: true,
  leave_conflict_fee_enabled: true, leave_conflict_fee_weekday: true, leave_conflict_fee_weekend: true, monthly_total_cap: true, vacation_bonus_auto: true,
} as const

export async function getTenantSettings(tenantId: string) {
  return prisma.tenant.findFirst({ where: { id: tenantId, deleted_at: null }, select: TENANT_SETTINGS_SELECT })
}

export async function updateTenantSettings(tenantId: string, data: {
  name?: string
  address?: string | null
  tax_id?: string | null
  logo_url?: string | null
  primary_color?: string | null
  signer_name?: string | null
  signer_title?: string | null
  leave_backdate_days?: number | null
  probation_months?: number | null
  self_resignation_enabled?: boolean
  vacation_count_worked_off_days?: boolean
  monthly_total_cap?: number
  vacation_bonus_auto?: boolean
  leave_conflict_fee_enabled?: boolean
  leave_conflict_fee_weekday?: number
  leave_conflict_fee_weekend?: number
}) {
  const count = await prisma.tenant.updateMany({ where: { id: tenantId, deleted_at: null }, data })
  if (count.count === 0) return null
  return prisma.tenant.findFirst({ where: { id: tenantId }, select: TENANT_SETTINGS_SELECT })
}

export async function updateTenantFeatures(id: string, features: Partial<Record<string, boolean>>) {
  const existing = await prisma.tenant.findFirst({ where: { id, deleted_at: null }, select: { enabled_features: true } })
  if (!existing) return null

  const current = (existing.enabled_features && typeof existing.enabled_features === 'object')
    ? existing.enabled_features as Record<string, boolean>
    : {}
  const merged = { ...current, ...features } // merge — ไม่เขียนทับ key อื่นที่ไม่ได้ส่งมารอบนี้

  return prisma.tenant.update({
    where: { id },
    data: { enabled_features: merged },
  })
}

// เปิด/ปิดการแจ้งเตือน LINE ไปแอดมินแต่ละประเภท — Admin ของ tenant แก้เองได้ (ต่างจาก
// enabled_features ที่ Super Admin เท่านั้น) merge pattern เดียวกันทุกประการ
export async function updateTenantNotificationPrefs(id: string, prefs: Partial<Record<string, boolean>>) {
  const existing = await prisma.tenant.findFirst({ where: { id, deleted_at: null }, select: { notification_prefs: true } })
  if (!existing) return null

  const current = (existing.notification_prefs && typeof existing.notification_prefs === 'object')
    ? existing.notification_prefs as Record<string, boolean>
    : {}
  const merged = { ...current, ...prefs }

  return prisma.tenant.update({
    where: { id },
    data: { notification_prefs: merged },
    select: { notification_prefs: true },
  })
}

export async function deleteTenant(id: string) {
  const count = await prisma.tenant.updateMany({
    where: { id, deleted_at: null },
    data: { deleted_at: new Date(), is_active: false },
  })
  return count.count > 0
}
