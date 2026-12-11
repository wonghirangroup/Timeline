import { describe, it, expect, vi } from 'vitest'

vi.mock('../../common/utils/prisma', () => ({ prisma: {} }))

import { pickBranchByGps, GPS_MAX_ACCURACY_M } from './attendance.service'

// ~0.001° ละติจูด ≈ 111 เมตร
const HQ = { id: 'hq', lat: 13.7563, lng: 100.5018, gps_radius: 200 }
const B2 = { id: 'b2', lat: 13.8000, lng: 100.5500, gps_radius: 150 }

describe('pickBranchByGps — เช็คอินด้วยพิกัดแทนสแกน', () => {
  it('อยู่ในรัศมีสาขา → ผ่าน คืนสาขาและระยะทาง', () => {
    const r = pickBranchByGps([HQ], { lat: 13.7568, lng: 100.5018 })
    expect(r.branchId).toBe('hq')
    expect(r.distance).toBeLessThanOrEqual(200)
  })
  it('อยู่นอกรัศมี → OUTSIDE_GEOFENCE', () => {
    expect(() => pickBranchByGps([HQ], { lat: 13.7663, lng: 100.5018 })).toThrow('OUTSIDE_GEOFENCE') // ~1.1 กม.
  })
  it('สาขาไม่มีพิกัด → BRANCH_GPS_NOT_CONFIGURED (ห้ามปล่อยผ่าน)', () => {
    expect(() => pickBranchByGps([{ id: 'x', lat: null, lng: null, gps_radius: 200 }], { lat: 13.7, lng: 100.5 })).toThrow('BRANCH_GPS_NOT_CONFIGURED')
    expect(() => pickBranchByGps([{ id: 'x', lat: 0, lng: 0, gps_radius: 200 }], { lat: 0, lng: 0 })).toThrow('BRANCH_GPS_NOT_CONFIGURED')
  })
  it('พิกัดคลาดเคลื่อนเกินเกณฑ์ → GPS_LOW_ACCURACY แม้จะอยู่ในรัศมี', () => {
    expect(() => pickBranchByGps([HQ], { lat: 13.7563, lng: 100.5018, accuracy: GPS_MAX_ACCURACY_M + 1 })).toThrow('GPS_LOW_ACCURACY')
    expect(pickBranchByGps([HQ], { lat: 13.7563, lng: 100.5018, accuracy: GPS_MAX_ACCURACY_M }).branchId).toBe('hq')
  })
  it('หลายสาขา (สาขาเสริม) → เลือกสาขาที่อยู่ในรัศมี ไม่ใช่สาขาแรกเสมอ', () => {
    expect(pickBranchByGps([HQ, B2], { lat: 13.8002, lng: 100.5500 }).branchId).toBe('b2')
  })
  it('สาขาที่ไม่มีพิกัดปนกับสาขาที่มี → ใช้เฉพาะสาขาที่มีพิกัด', () => {
    expect(pickBranchByGps([{ id: 'n', lat: null, lng: null, gps_radius: 200 }, HQ], { lat: 13.7563, lng: 100.5018 }).branchId).toBe('hq')
  })
})
