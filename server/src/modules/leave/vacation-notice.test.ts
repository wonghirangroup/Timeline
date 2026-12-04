import { describe, it, expect } from 'vitest'
import { planNoticeChange, summarizeNotices } from './vacation-notice.service'

describe('summarizeNotices', () => {
  const bal = [{ year: 2027, total_days: 8, used_days: 1 }]

  it('ตั้งปีใหม่ → แสดงสิทธิ์ทั้งปีจากโควต้าจริง', () => {
    expect(summarizeNotices([{ id: 'a', year: 2027, days: 7, kind: 'ANNUAL' }, { id: 'b', year: 2027, days: 1, kind: 'ADD' }], bal))
      .toEqual([{ year: 2027, kind: 'ANNUAL', days: 8, remaining: 7 }])
  })

  it('แอดมินเพิ่มอย่างเดียว → แสดงจำนวนที่เพิ่ม', () => {
    expect(summarizeNotices([{ id: 'a', year: 2027, days: 1, kind: 'ADD' }, { id: 'b', year: 2027, days: 0.5, kind: 'ADD' }], bal))
      .toEqual([{ year: 2027, kind: 'ADD', days: 1.5, remaining: 7 }])
  })
})

describe('planNoticeChange', () => {
  it('เพิ่มวัน → สร้างรายการแจ้งใหม่', () => {
    expect(planNoticeChange([], 2)).toEqual({ create: 2, update: [], remove: [] })
  })

  it('ไม่เปลี่ยน → ไม่ทำอะไร', () => {
    expect(planNoticeChange([{ id: 'a', days: 1 }], 0)).toEqual({ create: 0, update: [], remove: [] })
  })

  it('ลดคืนบางส่วน → หักจากรายการใหม่สุด', () => {
    expect(planNoticeChange([{ id: 'new', days: 3 }, { id: 'old', days: 1 }], -1))
      .toEqual({ create: 0, update: [{ id: 'new', days: 2 }], remove: [] })
  })

  it('ลดคืนเกินรายการใหม่สุด → ลบแล้วหักรายการถัดไป', () => {
    expect(planNoticeChange([{ id: 'new', days: 1 }, { id: 'old', days: 2 }], -1.5))
      .toEqual({ create: 0, update: [{ id: 'old', days: 1.5 }], remove: ['new'] })
  })

  it('ลดมากกว่าที่ค้างแจ้ง → ลบหมด ไม่สร้างรายการติดลบ', () => {
    expect(planNoticeChange([{ id: 'a', days: 1 }], -5)).toEqual({ create: 0, update: [], remove: ['a'] })
  })
})
