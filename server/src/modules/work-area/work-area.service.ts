// server/src/modules/work-area/work-area.service.ts
// พื้นที่รับผิดชอบ (ล็อกในคลัง) + การกำหนดพนักงานผู้ดูแล — ทุก query มี tenant_id เสมอ
import { prisma } from '../../common/utils/prisma'

export const AREA_INCLUDE = {
  branch: { select: { id: true, name: true } },
  assignments: {
    orderBy: [{ is_primary: 'desc' as const }, { created_at: 'asc' as const }],
    include: { employee: { select: { id: true, first_name: true, last_name: true, nickname: true, employee_code: true, status: true } } },
  },
}

export function normalizeAreaCode(code: unknown): string {
  return String(code ?? '').trim().toUpperCase().replace(/\s+/g, '')
}

export async function listWorkAreas(tenantId: string, filters: { branchId?: string; employeeId?: string }) {
  return prisma.workArea.findMany({
    where: {
      tenant_id: tenantId, deleted_at: null,
      ...(filters.branchId ? { branch_id: filters.branchId } : {}),
      ...(filters.employeeId ? { assignments: { some: { employee_id: filters.employeeId, tenant_id: tenantId } } } : {}),
    },
    include: AREA_INCLUDE,
    orderBy: [{ zone_name: 'asc' }, { sort_order: 'asc' }, { code: 'asc' }],
  })
}

async function codeTaken(tenantId: string, branchId: string, code: string, exceptId?: string) {
  const dup = await prisma.workArea.findFirst({
    where: { tenant_id: tenantId, branch_id: branchId, code, deleted_at: null, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  })
  return !!dup
}

export async function createWorkArea(tenantId: string, data: { branch_id: string; code: string; name: string; zone_name?: string | null; sort_order?: number }) {
  const branch = await prisma.branch.findFirst({ where: { id: data.branch_id, tenant_id: tenantId, deleted_at: null }, select: { id: true } })
  if (!branch) throw new Error('BRANCH_NOT_FOUND')
  const code = normalizeAreaCode(data.code)
  if (!code) throw new Error('CODE_REQUIRED')
  if (await codeTaken(tenantId, data.branch_id, code)) throw new Error('CODE_DUPLICATE')
  return prisma.workArea.create({
    data: { tenant_id: tenantId, branch_id: data.branch_id, code, name: data.name.trim(), zone_name: data.zone_name?.trim() || null, sort_order: data.sort_order ?? 0 },
    include: AREA_INCLUDE,
  })
}

export interface AreaLayout { layout_x?: number | null; layout_y?: number | null; layout_w?: number | null; layout_h?: number | null; layout_color?: string | null }

export async function updateWorkArea(tenantId: string, id: string, data: { code?: string; name?: string; zone_name?: string | null; sort_order?: number; is_active?: boolean } & AreaLayout) {
  const cur = await prisma.workArea.findFirst({ where: { id, tenant_id: tenantId, deleted_at: null } })
  if (!cur) return null
  const patch: Record<string, unknown> = {}
  if (data.code !== undefined) {
    const code = normalizeAreaCode(data.code)
    if (!code) throw new Error('CODE_REQUIRED')
    if (code !== cur.code && await codeTaken(tenantId, cur.branch_id, code, id)) throw new Error('CODE_DUPLICATE')
    patch.code = code
  }
  if (data.name !== undefined) patch.name = data.name.trim()
  if (data.zone_name !== undefined) patch.zone_name = data.zone_name?.trim() || null
  if (data.sort_order !== undefined) patch.sort_order = data.sort_order
  if (data.is_active !== undefined) patch.is_active = data.is_active
  for (const k of ['layout_x', 'layout_y', 'layout_w', 'layout_h', 'layout_color'] as const) if (data[k] !== undefined) patch[k] = data[k]
  return prisma.workArea.update({ where: { id }, data: patch, include: AREA_INCLUDE })
}

// soft delete (ห้ามลบจริง) — ปล่อยผู้ดูแลของพื้นที่นั้นด้วย
export async function deleteWorkArea(tenantId: string, id: string): Promise<boolean> {
  const cur = await prisma.workArea.findFirst({ where: { id, tenant_id: tenantId, deleted_at: null }, select: { id: true } })
  if (!cur) return false
  await prisma.$transaction([
    prisma.workAreaAssignment.deleteMany({ where: { area_id: id, tenant_id: tenantId } }),
    prisma.workArea.update({ where: { id }, data: { deleted_at: new Date(), is_active: false } }),
  ])
  return true
}

// แทนที่รายชื่อผู้ดูแลของพื้นที่ทั้งชุด — primary_id ต้องอยู่ใน employee_ids
export async function setAreaAssignees(tenantId: string, areaId: string, employeeIds: string[], primaryId?: string | null) {
  const area = await prisma.workArea.findFirst({ where: { id: areaId, tenant_id: tenantId, deleted_at: null }, select: { id: true } })
  if (!area) return null
  const ids = [...new Set(employeeIds)]
  if (primaryId && !ids.includes(primaryId)) throw new Error('PRIMARY_NOT_IN_LIST')
  if (ids.length) {
    const found = await prisma.employee.count({ where: { id: { in: ids }, tenant_id: tenantId, deleted_at: null } })
    if (found !== ids.length) throw new Error('EMPLOYEE_NOT_FOUND')
  }
  await prisma.$transaction([
    prisma.workAreaAssignment.deleteMany({ where: { area_id: areaId, tenant_id: tenantId } }),
    ...(ids.length
      ? [prisma.workAreaAssignment.createMany({ data: ids.map(eid => ({ tenant_id: tenantId, area_id: areaId, employee_id: eid, is_primary: eid === primaryId })) })]
      : []),
  ])
  return prisma.workArea.findFirst({ where: { id: areaId, tenant_id: tenantId }, include: AREA_INCLUDE })
}
