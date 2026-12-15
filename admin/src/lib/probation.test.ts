import { describe, it, expect } from 'vitest'
import { addMonthsStr, remainingText, probationInfo } from './probation'

describe('probation (หน้าเว็บ)', () => {
  it('บวกเดือนแล้วปัดเป็นวันสุดท้ายของเดือน', () => {
    expect(addMonthsStr('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonthsStr('2026-11-15', 3)).toBe('2027-02-15')
  })
  it('ข้อความเวลาที่เหลือ', () => {
    expect(remainingText('2026-12-11', '2026-12-11')).toBe('วันนี้')
    expect(remainingText('2026-12-11', '2026-12-08')).toBe('เกินกำหนด 3 วัน')
    expect(remainingText('2026-12-11', '2026-12-18')).toBe('7 วัน')
    expect(remainingText('2026-12-11', '2027-01-16')).toBe('1 เดือน 5 วัน')
    expect(remainingText('2026-12-11', '2027-02-11')).toBe('2 เดือน')
  })
  it('ผลประเมินมาก่อน / ไม่มีข้อมูล → null', () => {
    expect(probationInfo({ probation_result: 'PASS' }, 3)?.tone).toBe('ok')
    expect(probationInfo({ hired_at: '2026-01-01' }, null)).toBeNull()
    expect(probationInfo({ hired_at: '2026-01-01' }, 3)?.tone).toBe('late')
  })
})
