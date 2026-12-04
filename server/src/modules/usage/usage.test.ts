import { describe, it, expect } from 'vitest'
import { periodKeys, periodStart } from './usage.service'
import { recordRequest, drainPending } from './usage.metrics'

describe('ช่วงเวลา (เวลาไทย)', () => {
  const now = new Date('2026-12-31T20:00:00Z') // = 1 ม.ค. 2027 03:00 เวลาไทย
  it('วัน: 30 วัน ลงท้ายวันนี้ตามเวลาไทย', () => {
    const k = periodKeys('day', now)
    expect(k).toHaveLength(30)
    expect(k[29]).toBe('2027-01-01')
    expect(k[0]).toBe('2026-12-03')
  })
  it('เดือน/ปี ข้ามปีถูกต้อง', () => {
    expect(periodKeys('month', now)).toHaveLength(12)
    expect(periodKeys('month', now)[11]).toBe('2027-01')
    expect(periodKeys('month', now)[0]).toBe('2026-02')
    expect(periodKeys('year', now)).toEqual(['2023', '2024', '2025', '2026', '2027'])
  })
  it('จุดเริ่มช่วงแปลงกลับเป็น UTC (เที่ยงคืนไทย)', () => {
    expect(periodStart('day', now).toISOString()).toBe('2026-12-02T17:00:00.000Z')
    expect(periodStart('year', now).toISOString()).toBe('2022-12-31T17:00:00.000Z')
  })
})

describe('การสะสม request', () => {
  it('รวมตามชั่วโมง+tenant และนับ error เฉพาะ 5xx', () => {
    drainPending()
    const t = new Date('2026-12-04T03:10:00Z')
    recordRequest('a', 200, 10, t)
    recordRequest('a', 500, 30, new Date('2026-12-04T03:59:00Z'))
    recordRequest('a', 404, 5, new Date('2026-12-04T04:00:00Z'))
    recordRequest('b', 200, 1, t)
    const out = drainPending()
    expect(out).toHaveLength(3)
    const first = out.find(x => x.tenantId === 'a' && x.bucket.toISOString() === '2026-12-04T03:00:00.000Z')!
    expect(first).toMatchObject({ requests: 2, errors: 1, durationMs: 40 })
    expect(drainPending()).toHaveLength(0)
  })
})
