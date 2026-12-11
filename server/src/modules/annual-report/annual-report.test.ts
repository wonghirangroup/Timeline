import { describe, it, expect } from 'vitest'
import { sumLeaveByType, yearRange, emptyLeaveByType } from './annual-report.service'

describe('annual-report helpers', () => {
  it('รวมวันลาแยกประเภท รวมครึ่งวัน', () => {
    const r = sumLeaveByType([
      { leave_type: 'SICK', days: 1 },
      { leave_type: 'SICK', days: 0.5 },
      { leave_type: 'VACATION', days: 3 },
    ])
    expect(r.SICK).toBe(1.5)
    expect(r.VACATION).toBe(3)
    expect(r.PERSONAL).toBe(0)
  })

  it('ประเภทที่ไม่รู้จักนับเป็น OTHER', () => {
    expect(sumLeaveByType([{ leave_type: 'XYZ', days: 2 }]).OTHER).toBe(2)
  })

  it('ไม่มีใบลา = ศูนย์ทุกประเภท', () => {
    expect(sumLeaveByType([])).toEqual(emptyLeaveByType())
  })

  it('ขอบเขตปีเป็น 1 ม.ค. – 31 ธ.ค. (UTC)', () => {
    const { start, end } = yearRange(2026)
    expect(start.toISOString().slice(0, 10)).toBe('2026-01-01')
    expect(end.toISOString().slice(0, 10)).toBe('2026-12-31')
  })
})
