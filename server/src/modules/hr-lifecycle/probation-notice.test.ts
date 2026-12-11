import { describe, it, expect } from 'vitest'
import { addMonthsUTC, policyProbationEnd, probationRemainingText } from './probation-notice'

const d = (s: string) => new Date(s + 'T00:00:00Z')
const iso = (x: Date) => x.toISOString().slice(0, 10)

describe('probation policy dates', () => {
  it('เริ่มงาน + 3 เดือน', () => expect(iso(policyProbationEnd(d('2026-10-15'), 3))).toBe('2027-01-15'))
  it('วันสิ้นเดือน: 31 ม.ค. + 1 เดือน = 28 ก.พ. (ไม่ล้นไป มี.ค.)', () => {
    expect(iso(addMonthsUTC(d('2027-01-31'), 1))).toBe('2027-02-28')
    expect(iso(addMonthsUTC(d('2028-01-31'), 1))).toBe('2028-02-29')
  })
  it('ข้ามปี', () => expect(iso(addMonthsUTC(d('2026-11-30'), 4))).toBe('2027-03-30'))
})

describe('probationRemainingText', () => {
  it('วันนี้', () => expect(probationRemainingText(d('2026-12-11'), d('2026-12-11'))).toBe('วันนี้'))
  it('เหลือไม่ถึงเดือน → วัน', () => expect(probationRemainingText(d('2026-12-11'), d('2026-12-20'))).toBe('9 วัน'))
  it('เดือนกับวัน', () => expect(probationRemainingText(d('2026-12-11'), d('2027-01-16'))).toBe('1 เดือน 5 วัน'))
  it('ครบเดือนพอดี', () => expect(probationRemainingText(d('2026-12-11'), d('2027-01-11'))).toBe('1 เดือน'))
  it('เกินกำหนด', () => expect(probationRemainingText(d('2026-12-11'), d('2026-12-08'))).toBe('เกินกำหนด 3 วัน'))
  it('ข้ามเดือนสั้น (ก.พ.)', () => expect(probationRemainingText(d('2027-01-31'), d('2027-03-02'))).toBe('1 เดือน 2 วัน'))
})
