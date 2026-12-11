import { describe, it, expect } from 'vitest'
import { anniversaryDate, anniversaryNotice } from './anniversary.service'

const d = (s: string) => new Date(s + 'T00:00:00Z')

describe('anniversary notice (ครบ 1 ปี)', () => {
  it('วันครบรอบ = hired_at + 1 ปีตามปฏิทิน', () => {
    expect(anniversaryDate(d('2025-12-21'), 1).toISOString().slice(0, 10)).toBe('2026-12-21')
  })
  it('ก่อนครบ 10 วัน → แจ้ง days_left = 10', () => {
    expect(anniversaryNotice(d('2025-12-21'), d('2026-12-11'))).toEqual({ years: 1, date: '2026-12-21', days_left: 10 })
  })
  it('ก่อนครบ 11 วัน → ยังไม่แจ้ง', () => {
    expect(anniversaryNotice(d('2025-12-21'), d('2026-12-10'))).toBeNull()
  })
  it('วันครบพอดี → days_left = 0', () => {
    expect(anniversaryNotice(d('2025-12-21'), d('2026-12-21'))?.days_left).toBe(0)
  })
  it('ครบแล้ว 7 วันยังแจ้ง, 8 วันเลิกแจ้ง', () => {
    expect(anniversaryNotice(d('2025-12-21'), d('2026-12-28'))?.days_left).toBe(-7)
    expect(anniversaryNotice(d('2025-12-21'), d('2026-12-29'))).toBeNull()
  })
  it('ครบรอบข้ามปีปฏิทิน: เริ่ม 5 ม.ค. 2025 → ครบ 5 ม.ค. 2026 แจ้งตั้งแต่ 26 ธ.ค. 2025', () => {
    expect(anniversaryNotice(d('2025-01-05'), d('2025-12-26'))).toEqual({ years: 1, date: '2026-01-05', days_left: 10 })
    expect(anniversaryNotice(d('2025-01-05'), d('2025-12-25'))).toBeNull()
  })
  it('ยังไม่ถึงปีแรกเลย (เริ่มงานเมื่อ 3 เดือนก่อน) → ไม่แจ้ง', () => {
    expect(anniversaryNotice(d('2026-09-11'), d('2026-12-11'))).toBeNull()
  })
  it('ไม่มี hired_at → ไม่แจ้ง', () => {
    expect(anniversaryNotice(null, d('2026-12-11'))).toBeNull()
  })
  it('เริ่มงาน 29 ก.พ. → ครบรอบปีถัดไปเป็น 1 มี.ค.', () => {
    expect(anniversaryDate(d('2024-02-29'), 1).toISOString().slice(0, 10)).toBe('2025-03-01')
  })
})
