// server/src/modules/usage/usage.service.ts
// ข้อมูลหน้า Superadmin → การใช้งานระบบ (ข้าม tenant โดยตั้งใจ — เฉพาะ SUPER_ADMIN)
// ขนาดต่อ tenant เป็น "ค่าประมาณ": แบ่งขนาดแต่ละตาราง (ข้อมูล+index) ตามสัดส่วนจำนวนแถวของ tenant
import { prisma } from '../../common/utils/prisma'
import { readSystem } from './usage.metrics'

const num = (v: unknown) => Number(v ?? 0)

// ตารางที่นับเป็น "การใช้งาน" ตามเวลา (มี created_at + tenant_id) — ชื่อเป็นค่าคงที่ ไม่รับจากผู้ใช้
export const ACTIVITY_TABLES = [
  { key: 'attendance', table: 'attendance_records', label: 'เช็คอิน' },
  { key: 'leave',      table: 'leave_requests',     label: 'ใบลา' },
  { key: 'weekly_off', table: 'weekly_off_requests', label: 'จองวันหยุด' },
  { key: 'ot',         table: 'ot_requests',        label: 'OT' },
  { key: 'line',       table: 'line_message_logs',  label: 'ข้อความ LINE' },
] as const

export type Granularity = 'day' | 'month' | 'year'

const TH_OFFSET_MS = 7 * 3_600_000
const pad = (n: number) => String(n).padStart(2, '0')

// ช่วงเวลาที่แสดง (ตามเวลาไทย): วัน = 30 วันล่าสุด · เดือน = 12 เดือน · ปี = 5 ปี
export function periodKeys(g: Granularity, now = new Date()): string[] {
  const th = new Date(now.getTime() + TH_OFFSET_MS)
  const y = th.getUTCFullYear(), m = th.getUTCMonth(), d = th.getUTCDate()
  if (g === 'day') return Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(y, m, d - 29 + i)).toISOString().slice(0, 10))
  if (g === 'month') return Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(y, m - 11 + i, 1)).toISOString().slice(0, 7))
  return Array.from({ length: 5 }, (_, i) => String(y - 4 + i))
}
// จุดเริ่มของช่วง (เป็นเวลา UTC สำหรับเทียบกับ created_at)
export function periodStart(g: Granularity, now = new Date()): Date {
  const first = periodKeys(g, now)[0]
  const [y, m, d] = first.split('-').map(Number)
  return new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1) - TH_OFFSET_MS)
}
const SQL_FORMAT: Record<Granularity, string> = { day: '%Y-%m-%d', month: '%Y-%m', year: '%Y' }

async function tableSizes() {
  const rows = await prisma.$queryRaw<any[]>`
    SELECT table_name AS t, data_length AS d, index_length AS i FROM information_schema.tables
    WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'`
  return new Map<string, number>(rows.map(r => [String(r.t), num(r.d) + num(r.i)]))
}

let storageCache: { at: number; value: Awaited<ReturnType<typeof computeStorage>> } | null = null

async function computeStorage() {
  const sizes = await tableSizes()
  const cols = await prisma.$queryRaw<any[]>`
    SELECT table_name AS t FROM information_schema.columns WHERE table_schema = DATABASE() AND column_name = 'tenant_id'`
  const withTenant = cols.map(r => String(r.t)).filter(t => sizes.has(t) && /^[a-z0-9_]+$/.test(t))

  const perTenant = new Map<string, number>()
  const bytesPerRow = new Map<string, number>()
  for (const t of withTenant) {
    const counts = await prisma.$queryRawUnsafe<any[]>(`SELECT tenant_id AS tid, COUNT(*) AS c FROM \`${t}\` GROUP BY tenant_id`)
    const total = counts.reduce((a, r) => a + num(r.c), 0)
    if (!total) continue
    const bytes = sizes.get(t)!
    bytesPerRow.set(t, bytes / total)
    for (const r of counts) {
      const id = String(r.tid ?? '')
      perTenant.set(id, (perTenant.get(id) ?? 0) + bytes * num(r.c) / total)
    }
  }
  const dbBytes = [...sizes.values()].reduce((a, b) => a + b, 0)
  return { dbBytes, perTenant, bytesPerRow }
}

// คำนวณหนักพอสมควร (นับแถวทุกตาราง) → cache 5 นาที
async function storage() {
  if (storageCache && Date.now() - storageCache.at < 5 * 60_000) return storageCache.value
  const value = await computeStorage()
  storageCache = { at: Date.now(), value }
  return value
}

export async function getOverview() {
  const [sys, st, settings, tenants, employees] = await Promise.all([
    readSystem(),
    storage(),
    prisma.platformSettings.findUnique({ where: { id: 'singleton' }, select: { db_capacity_gb: true } }),
    prisma.tenant.findMany({ where: { deleted_at: null }, select: { id: true, name: true, plan: true } }),
    prisma.employee.groupBy({ by: ['tenant_id'], where: { deleted_at: null, status: 'ACTIVE' }, _count: { _all: true } }),
  ])

  // การโตใน 30 วันล่าสุด = แถวใหม่ × ขนาดเฉลี่ยต่อแถวของตารางนั้น
  const since = new Date(Date.now() - 30 * 86_400_000)
  const growth = new Map<string, number>()
  for (const a of ACTIVITY_TABLES) {
    const rows = await prisma.$queryRawUnsafe<any[]>(`SELECT tenant_id AS tid, COUNT(*) AS c FROM \`${a.table}\` WHERE created_at >= ? GROUP BY tenant_id`, since)
    const bpr = st.bytesPerRow.get(a.table) ?? 0
    for (const r of rows) growth.set(String(r.tid), (growth.get(String(r.tid)) ?? 0) + num(r.c) * bpr)
  }

  const empBy = new Map(employees.map(e => [e.tenant_id, e._count._all]))
  const list = tenants.map(t => ({
    id: t.id, name: t.name, plan: t.plan,
    active_employees: empBy.get(t.id) ?? 0,
    db_bytes: Math.round(st.perTenant.get(t.id) ?? 0),
    growth_30d_bytes: Math.round(growth.get(t.id) ?? 0),
  })).sort((a, b) => b.db_bytes - a.db_bytes)

  const monthlyGrowth = [...growth.values()].reduce((a, b) => a + b, 0)
  const capacityBytes = settings?.db_capacity_gb ? settings.db_capacity_gb * 1024 ** 3 : null
  return {
    system: sys,
    db: {
      used_bytes: st.dbBytes,
      capacity_gb: settings?.db_capacity_gb ?? null,
      growth_30d_bytes: Math.round(monthlyGrowth),
      months_to_full: capacityBytes && monthlyGrowth > 0 ? Math.max(0, Math.floor((capacityBytes - st.dbBytes) / monthlyGrowth)) : null,
    },
    tenants: list,
  }
}

export async function getActivity(g: Granularity, tenantId?: string) {
  const keys = periodKeys(g)
  const start = periodStart(g)
  const fmt = SQL_FORMAT[g]
  const st = await storage()
  const rows: Record<string, any> = Object.fromEntries(keys.map(k => [k, { period: k, requests: 0, errors: 0, est_bytes: 0, ...Object.fromEntries(ACTIVITY_TABLES.map(a => [a.key, 0])) }]))

  for (const a of ACTIVITY_TABLES) {
    const sql = `SELECT DATE_FORMAT(DATE_ADD(created_at, INTERVAL 7 HOUR), '${fmt}') AS p, COUNT(*) AS c FROM \`${a.table}\` WHERE created_at >= ?${tenantId ? ' AND tenant_id = ?' : ''} GROUP BY p`
    const res = await prisma.$queryRawUnsafe<any[]>(sql, ...(tenantId ? [start, tenantId] : [start]))
    for (const r of res) {
      const row = rows[String(r.p)]
      if (!row) continue
      row[a.key] = num(r.c)
      row.est_bytes += Math.round(num(r.c) * (st.bytesPerRow.get(a.table) ?? 0))
    }
  }
  const reqSql = `SELECT DATE_FORMAT(DATE_ADD(bucket, INTERVAL 7 HOUR), '${fmt}') AS p, SUM(requests) AS r, SUM(errors) AS e FROM usage_hourly WHERE bucket >= ?${tenantId ? ' AND tenant_id = ?' : ''} GROUP BY p`
  for (const r of await prisma.$queryRawUnsafe<any[]>(reqSql, ...(tenantId ? [start, tenantId] : [start]))) {
    const row = rows[String(r.p)]
    if (row) { row.requests = num(r.r); row.errors = num(r.e) }
  }
  return { granularity: g, series: keys.map(k => rows[k]), types: ACTIVITY_TABLES.map(a => ({ key: a.key, label: a.label })) }
}

export async function getPeaks(tenantId?: string) {
  const since = new Date(Date.now() - 90 * 86_400_000)
  const where = tenantId ? ' AND tenant_id = ?' : ''
  const args = tenantId ? [since, tenantId] : [since]

  // วันที่มีรายการเกิดใหม่มากที่สุดใน 90 วัน
  const byDay = new Map<string, any>()
  for (const a of ACTIVITY_TABLES) {
    const res = await prisma.$queryRawUnsafe<any[]>(`SELECT DATE_FORMAT(DATE_ADD(created_at, INTERVAL 7 HOUR), '%Y-%m-%d') AS p, COUNT(*) AS c FROM \`${a.table}\` WHERE created_at >= ?${where} GROUP BY p`, ...args)
    for (const r of res) {
      const row = byDay.get(String(r.p)) ?? { date: String(r.p), total: 0, ...Object.fromEntries(ACTIVITY_TABLES.map(x => [x.key, 0])) }
      row[a.key] = num(r.c); row.total += num(r.c)
      byDay.set(String(r.p), row)
    }
  }
  const days = [...byDay.values()].sort((a, b) => b.total - a.total).slice(0, 10)

  const hours = (await prisma.$queryRawUnsafe<any[]>(
    `SELECT DATE_FORMAT(DATE_ADD(bucket, INTERVAL 7 HOUR), '%Y-%m-%d %H:00') AS h, SUM(requests) AS r, SUM(errors) AS e, SUM(duration_ms) AS d FROM usage_hourly WHERE bucket >= ?${where} GROUP BY h ORDER BY r DESC LIMIT 10`, ...args,
  )).map(r => ({ hour: String(r.h), requests: num(r.r), errors: num(r.e), avg_ms: num(r.r) ? Math.round(num(r.d) / num(r.r)) : 0 }))

  // ค่าเครื่องรวมทั้งระบบ (ไม่แยก tenant)
  const system = (await prisma.$queryRaw<any[]>`
    SELECT DATE_FORMAT(DATE_ADD(bucket, INTERVAL 7 HOUR), '%Y-%m-%d') AS p, MAX(mem_used_mb) AS m, MAX(mem_total_mb) AS mt, MAX(load_pct) AS l
    FROM system_hourly WHERE bucket >= ${since} GROUP BY p ORDER BY p DESC LIMIT 30`)
    .map(r => ({ date: String(r.p), mem_used_mb: num(r.m), mem_total_mb: num(r.mt), load_pct: num(r.l) }))

  const first = await prisma.usageHourly.findFirst({ orderBy: { bucket: 'asc' }, select: { bucket: true } })
  return { days, hours, system, metering_since: first?.bucket ?? null, types: ACTIVITY_TABLES.map(a => ({ key: a.key, label: a.label })) }
}

export async function setDbCapacity(gb: number | null) {
  return prisma.platformSettings.upsert({
    where: { id: 'singleton' },
    create: { id: 'singleton', db_capacity_gb: gb },
    update: { db_capacity_gb: gb },
    select: { db_capacity_gb: true },
  })
}
