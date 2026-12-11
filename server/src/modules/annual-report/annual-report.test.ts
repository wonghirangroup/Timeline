import { describe, it, expect } from 'vitest'
import { sumLeaveByType, yearRange, emptyLeaveByType, countHolidayDaysOff, isWeeklyOffLeave, weeklyOffDateKey } from './annual-report.service'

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

  it('แยกใบลา [หยุด] (วันหยุดประจำสัปดาห์ที่นำเข้า) ออกจากลากิจ', () => {
    expect(isWeeklyOffLeave({ leave_type: 'PERSONAL', reason: '[หยุด]' })).toBe(true)
    expect(isWeeklyOffLeave({ leave_type: 'PERSONAL', reason: '[ลากิจ]' })).toBe(false)
    expect(isWeeklyOffLeave({ leave_type: 'SICK', reason: '[หยุด]' })).toBe(false)
    expect(isWeeklyOffLeave({ leave_type: 'PERSONAL', reason: null })).toBe(false)
  })

  it('คำนวณวันที่ของวันหยุดประจำสัปดาห์จาก week_start (จันทร์)', () => {
    const mon = new Date('2026-12-07T00:00:00Z')
    expect(weeklyOffDateKey(mon, 1)).toBe('2026-12-07') // จันทร์
    expect(weeklyOffDateKey(mon, 3)).toBe('2026-12-09') // พุธ
    expect(weeklyOffDateKey(mon, 0)).toBe('2026-12-13') // อาทิตย์ท้ายสัปดาห์
  })

  describe('countHolidayDaysOff', () => {
    const h = (d: string, extra: object = {}) => ({ date: new Date(`${d}T00:00:00Z`), target_branches: null, target_departments: null, employee_includes: null, employee_excludes: null, ...extra })
    const emp = { id: 'e1', branch_id: 'b1', department: null, hired_at: null as Date | null }

    it('นับวันหยุดที่ถึงแล้ว ไม่นับวันในอนาคต', () => {
      expect(countHolidayDaysOff([h('2026-01-01'), h('2026-12-31')], emp, new Set(), '2026-12-11')).toBe(1)
    })
    it('ไม่นับวันที่มาทำงานในวันหยุด', () => {
      expect(countHolidayDaysOff([h('2026-01-01'), h('2026-04-13')], emp, new Set(['2026-04-13']), '2026-12-11')).toBe(1)
    })
    it('ไม่นับก่อนวันเริ่มงาน', () => {
      const e = { ...emp, hired_at: new Date('2026-03-01T00:00:00Z') }
      expect(countHolidayDaysOff([h('2026-01-01'), h('2026-04-13')], e, new Set(), '2026-12-11')).toBe(1)
    })
    it('เคารพสาขาเป้าหมาย/exclude', () => {
      expect(countHolidayDaysOff([h('2026-01-01', { target_branches: ['b2'] })], emp, new Set(), '2026-12-11')).toBe(0)
      expect(countHolidayDaysOff([h('2026-01-01', { employee_excludes: ['e1'] })], emp, new Set(), '2026-12-11')).toBe(0)
    })
  })
})
