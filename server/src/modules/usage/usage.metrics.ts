// server/src/modules/usage/usage.metrics.ts
// เก็บโหลดจริงของระบบสำหรับหน้า Superadmin → การใช้งานระบบ
// - นับ request ต่อ tenant ต่อชั่วโมง (สะสมในหน่วยความจำ แล้วเขียนลง DB ทุก 60 วินาที — ไม่เขียนทุก request)
// - ทุก 60 วินาทีเก็บค่าเครื่อง (RAM/โหลด/ดิสก์) โดยเก็บ "ค่าสูงสุดของชั่วโมง" ไว้ดูจุดพีค
// ล้มเหลวเงียบๆ เสมอ ห้ามกระทบคำขอจริง
import type { FastifyInstance } from 'fastify'
import os from 'os'
import { promises as fs } from 'fs'
import { prisma } from '../../common/utils/prisma'

const FLUSH_MS = 60_000
const RETENTION_DAYS = 400

interface Bucket { bucket: Date; tenantId: string; requests: number; errors: number; durationMs: number }
const pending = new Map<string, Bucket>()

export function hourBucket(d: Date): Date {
  const x = new Date(d)
  x.setUTCMinutes(0, 0, 0)
  return x
}

export function recordRequest(tenantId: string, statusCode: number, durationMs: number, now = new Date()) {
  const bucket = hourBucket(now)
  const key = `${bucket.getTime()}|${tenantId}`
  const b = pending.get(key) ?? { bucket, tenantId, requests: 0, errors: 0, durationMs: 0 }
  b.requests += 1
  if (statusCode >= 500) b.errors += 1
  b.durationMs += Math.max(0, Math.round(durationMs))
  pending.set(key, b)
}

export function drainPending(): Bucket[] {
  const out = [...pending.values()]
  pending.clear()
  return out
}

export async function readSystem() {
  const total = os.totalmem()
  let available = os.freemem()
  try {
    // MemAvailable สะท้อน RAM ที่ใช้ได้จริง (ไม่นับ cache ที่คืนได้)
    const m = /MemAvailable:\s+(\d+) kB/.exec(await fs.readFile('/proc/meminfo', 'utf8'))
    if (m) available = Number(m[1]) * 1024
  } catch { /* ไม่ใช่ Linux — ใช้ os.freemem */ }
  const mb = (n: number) => Math.round(n / 1024 / 1024)
  let diskTotal = 0, diskUsed = 0
  try {
    const st = await (fs as any).statfs('/')
    diskTotal = Number(st.blocks) * Number(st.bsize)
    diskUsed = diskTotal - Number(st.bavail) * Number(st.bsize)
  } catch { /* statfs ไม่รองรับ */ }
  return {
    mem_total_mb: mb(total),
    mem_used_mb: mb(total - available),
    cpus: os.cpus().length,
    load_pct: Math.round((os.loadavg()[0] / Math.max(1, os.cpus().length)) * 100),
    disk_total_mb: mb(diskTotal),
    disk_used_mb: mb(diskUsed),
  }
}

async function flushRequests() {
  for (const b of drainPending()) {
    await prisma.$executeRaw`
      INSERT INTO usage_hourly (bucket, tenant_id, requests, errors, duration_ms)
      VALUES (${b.bucket}, ${b.tenantId}, ${b.requests}, ${b.errors}, ${b.durationMs})
      ON DUPLICATE KEY UPDATE requests = requests + ${b.requests}, errors = errors + ${b.errors}, duration_ms = duration_ms + ${b.durationMs}`
  }
}

async function sampleSystem() {
  const s = await readSystem()
  const bucket = hourBucket(new Date())
  await prisma.$executeRaw`
    INSERT INTO system_hourly (bucket, mem_used_mb, mem_total_mb, load_pct, disk_used_mb, disk_total_mb)
    VALUES (${bucket}, ${s.mem_used_mb}, ${s.mem_total_mb}, ${s.load_pct}, ${s.disk_used_mb}, ${s.disk_total_mb})
    ON DUPLICATE KEY UPDATE
      mem_used_mb = GREATEST(mem_used_mb, ${s.mem_used_mb}), mem_total_mb = ${s.mem_total_mb},
      load_pct = GREATEST(load_pct, ${s.load_pct}), disk_used_mb = ${s.disk_used_mb}, disk_total_mb = ${s.disk_total_mb}`
}

async function purgeOld() {
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 86_400_000)
  await prisma.$executeRaw`DELETE FROM usage_hourly WHERE bucket < ${cutoff}`
  await prisma.$executeRaw`DELETE FROM system_hourly WHERE bucket < ${cutoff}`
}

export function registerUsageMetrics(app: FastifyInstance) {
  app.addHook('onResponse', async (req: any, reply) => {
    try {
      const path = String(req.url).split('?')[0]
      if (req.method === 'OPTIONS' || path === '/health' || path.startsWith('/docs')) return
      // super-admin ไม่ผูกกับ tenant ไหน — นับรวมในช่องว่าง
      const tenantId = String(req.tenantId || req.user?.tenant_id || '')
      recordRequest(tenantId, reply.statusCode, Number(reply.elapsedTime ?? reply.getResponseTime?.() ?? 0))
    } catch { /* ignore */ }
  })
}

export function startUsageMetricsJob() {
  let lastPurgeDay = ''
  const tick = async () => {
    try {
      await flushRequests()
      await sampleSystem()
      const day = new Date().toISOString().slice(0, 10)
      if (day !== lastPurgeDay) { lastPurgeDay = day; await purgeOld() }
    } catch (e: any) {
      console.error('[usage-metrics] บันทึกไม่สำเร็จ:', e?.message ?? e)
    }
  }
  setInterval(tick, FLUSH_MS).unref()
  console.log('[usage-metrics] เริ่มเก็บโหลดและค่าเครื่องทุก 60 วินาที')
}
