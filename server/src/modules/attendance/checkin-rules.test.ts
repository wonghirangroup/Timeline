import { describe, it, expect } from 'vitest'
import { toMins } from './late'
import { isAllowedBranch, pickShiftForCheckIn, isOvernightShift, haversineMeters, resolveGeoCheckIn, isGpsRequiredButMissing, type ShiftWindow } from './checkin-rules'

// ── 1/4. สาขาหลัก/สาขารอง ────────────────────────────────────────────────────
describe('isAllowedBranch', () => {
  const emp = { branch_id: 'main', extra_branches: [{ branch_id: 'extra-1' }, { branch_id: 'extra-2' }] }
  it('สาขาหลัก = เช็คอินได้', () => {
    expect(isAllowedBranch(emp, 'main')).toBe(true)
  })
  it('สาขารองที่ผูกไว้ = เช็คอินได้', () => {
    expect(isAllowedBranch(emp, 'extra-1')).toBe(true)
    expect(isAllowedBranch(emp, 'extra-2')).toBe(true)
  })
  it('สาขาที่ไม่ได้ผูกเลย = เช็คอินไม่ได้', () => {
    expect(isAllowedBranch(emp, 'other-branch')).toBe(false)
  })
  it('ไม่มีสาขารองเลย — เช็คอินสาขาหลักได้ สาขาอื่นไม่ได้', () => {
    const solo = { branch_id: 'main', extra_branches: [] }
    expect(isAllowedBranch(solo, 'main')).toBe(true)
    expect(isAllowedBranch(solo, 'other')).toBe(false)
  })
})

// ── กะข้ามเที่ยงคืน — ตัวตรวจจับ ──────────────────────────────────────────────
describe('isOvernightShift', () => {
  it('end_time < start_time = ข้ามคืน', () => {
    expect(isOvernightShift({ start_time: '22:00', end_time: '06:00' })).toBe(true)
  })
  it('end_time > start_time = ไม่ข้ามคืน (กะปกติในวันเดียว)', () => {
    expect(isOvernightShift({ start_time: '08:00', end_time: '17:00' })).toBe(false)
  })
  it('end_time === start_time (กะ 24 ชม.) = ถือว่าข้ามคืนด้วย', () => {
    expect(isOvernightShift({ start_time: '09:00', end_time: '09:00' })).toBe(true)
  })
})

// ── 3. เข้ากะไหน คำนวณจากเวลาเช็คอิน ─────────────────────────────────────────
describe('pickShiftForCheckIn', () => {
  const notCheckedIn = () => false

  it('ไม่มีกะเลย = null', () => {
    expect(pickShiftForCheckIn([], toMins('09:00'), notCheckedIn)).toBeNull()
  })

  describe('กะเดียว 09:00-18:00 (late2=09:45, absent=10:00)', () => {
    const shift: ShiftWindow = { id: 's1', start_time: '09:00', end_time: '18:00', late_threshold_2: '09:45', absent_threshold: '10:00' }

    it('มาก่อนเวลาแต่ในหน้าต่าง 1 ชม. (08:30) = จับกะนี้ ไม่ถือว่านอกกะ', () => {
      expect(pickShiftForCheckIn([shift], toMins('08:30'), notCheckedIn)).toEqual({ shiftId: 's1', isOutsideShift: false, fromPreviousDay: false })
    })
    it('มาตรงเวลาเป๊ะ = จับกะนี้', () => {
      expect(pickShiftForCheckIn([shift], toMins('09:00'), notCheckedIn)).toEqual({ shiftId: 's1', isOutsideShift: false, fromPreviousDay: false })
    })
    it('มาสายเลยระดับ 2 แต่ยังไม่ถึง absent = ยังจับกะนี้ (ไม่ใช่นอกกะ — แค่สายมาก)', () => {
      expect(pickShiftForCheckIn([shift], toMins('09:50'), notCheckedIn)).toEqual({ shiftId: 's1', isOutsideShift: false, fromPreviousDay: false })
    })
    it('มาหลัง absent_threshold แต่ยังในช่วงยืด +4 ชม. (10:00-14:00) = ยังจับกะนี้ได้ (นับขาดแต่ไม่ปิดรับเช็คอิน)', () => {
      expect(pickShiftForCheckIn([shift], toMins('13:59'), notCheckedIn)).toEqual({ shiftId: 's1', isOutsideShift: false, fromPreviousDay: false })
    })
    it('มาก่อนหน้าต่าง 1 ชม. มากไป (07:59) = หลุดหน้าต่างหลัก ตกไป fallback (isOutsideShift=true แต่ยังจับกะเดียวที่มีอยู่)', () => {
      expect(pickShiftForCheckIn([shift], toMins('07:59'), notCheckedIn)).toEqual({ shiftId: 's1', isOutsideShift: true, fromPreviousDay: false })
    })
    it('มาเลยช่วงยืด +4 ชม.ไปแล้ว (14:01) = หลุดหน้าต่างหลัก ตกไป fallback', () => {
      expect(pickShiftForCheckIn([shift], toMins('14:01'), notCheckedIn)).toEqual({ shiftId: 's1', isOutsideShift: true, fromPreviousDay: false })
    })
    it('เช็คอินกะนี้ไปแล้ว = ไม่มีกะให้จับอีก (null)', () => {
      expect(pickShiftForCheckIn([shift], toMins('09:00'), id => id === 's1')).toBeNull()
    })
  })

  it('2 กะห่างกันมาก (08:00, 13:00) — คนละหน้าต่างชัดเจน ไม่ชนกัน', () => {
    const shifts: ShiftWindow[] = [
      { id: 'morning', start_time: '08:00', end_time: '12:00', late_threshold_2: null, absent_threshold: null },
      { id: 'noon',    start_time: '13:00', end_time: '17:00', late_threshold_2: null, absent_threshold: null },
    ]
    // 11:30 ยังอยู่ในหน้าต่างยืดของกะเช้า (08:00+4ชม.=12:00 แต่ถูก cap ด้วยกะบ่าย-1ชม.=12:00 พอดี)
    expect(pickShiftForCheckIn(shifts, toMins('11:30'), notCheckedIn)).toEqual({ shiftId: 'morning', isOutsideShift: false, fromPreviousDay: false })
    // 12:30 หลุดหน้าต่างกะเช้าแล้ว (ปิดที่ 11:59) แต่เข้าหน้าต่างกะบ่ายพอดี (เปิดล่วงหน้า 1ชม. = 12:00)
    expect(pickShiftForCheckIn(shifts, toMins('12:30'), notCheckedIn)).toEqual({ shiftId: 'noon', isOutsideShift: false, fromPreviousDay: false })
  })

  it('2 กะติดกันแน่น (08:00, 09:00 ไม่ตั้ง late/absent เลย) — หน้าต่างกะแรกปิดได้ไม่เกินเวลาเริ่มกะถัดไป -1ชม. แต่ต้องไม่ตัดลึกกว่าเวลาเริ่มของตัวเอง', () => {
    const shifts: ShiftWindow[] = [
      { id: 'a', start_time: '08:00', end_time: '12:00', late_threshold_2: null, absent_threshold: null },
      { id: 'b', start_time: '09:00', end_time: '13:00', late_threshold_2: null, absent_threshold: null },
    ]
    // ไม่ตั้ง late/absent เลย → latestBound = start_time ของกะ a เอง (08:00) — เพดาน
    // "กะ b ล่วงหน้า 1 ชม." (09:00-60=08:00) พอดีเท่ากับ latestBound เป๊ะ เลยปิดที่ 08:00
    // (ไม่ใช่ 07:59 — ต้องไม่ตัดลึกกว่าเวลาเริ่มของกะ a เอง ไม่งั้นกะ a จะรับคนที่มา
    // ตรงเวลาเป๊ะๆ ไม่ได้เลย — บั๊กที่เจอจริง feedback 2026-10-01 "เช็คอินตอน 8.00
    // ทำไมถึงเป็นกะสาย")
    expect(pickShiftForCheckIn(shifts, toMins('07:30'), notCheckedIn)).toEqual({ shiftId: 'a', isOutsideShift: false, fromPreviousDay: false })
    expect(pickShiftForCheckIn(shifts, toMins('08:00'), notCheckedIn)).toEqual({ shiftId: 'a', isOutsideShift: false, fromPreviousDay: false })
    // 08:15 หลุดหน้าต่างกะ a (ปิดที่ 08:00 พอดี เพราะไม่มี late/absent ให้ยืดออกไปอีก)
    // แต่ตกเข้าหน้าต่างกะ b พอดี (เปิดล่วงหน้าตั้งแต่ 08:00) — เคสนี้ไม่มีอะไรแก้ได้แล้ว
    // เพราะกะ a ไม่ได้ตั้ง late/absent เอาไว้ให้ยืดเลย (ต่างจากกะจริงที่ควรตั้งไว้เสมอ)
    expect(pickShiftForCheckIn(shifts, toMins('08:15'), notCheckedIn)).toEqual({ shiftId: 'b', isOutsideShift: false, fromPreviousDay: false })
  })

  it('2 กะติดกันแน่น + ตั้ง absent_threshold ของกะแรกไว้จริง (เคสจริงที่เจอ: กะเข้า 08:00 ขาด 08:31, กะสาย 09:00) — ต้องเปิดรับถึงเกณฑ์ขาดของตัวเอง ไม่ถูกตัดสั้นกว่านั้น', () => {
    const shifts: ShiftWindow[] = [
      { id: 'morning', start_time: '08:00', end_time: '17:55', late_threshold_2: '08:20', absent_threshold: '08:31' },
      { id: 'late',    start_time: '09:00', end_time: '17:00', late_threshold_2: '09:20', absent_threshold: '09:30' },
    ]
    // เช็คอินตรงเวลาเป๊ะ 08:00 ต้องได้กะเช้า (ไม่ใช่กะสาย) — นี่คือบั๊กที่เจอจริง
    expect(pickShiftForCheckIn(shifts, toMins('08:00'), notCheckedIn)).toEqual({ shiftId: 'morning', isOutsideShift: false, fromPreviousDay: false })
    // มาสาย 20 นาที (08:20) ยังอยู่ในเกณฑ์ "สาย" ของกะเช้า ไม่ใช่กะสาย
    expect(pickShiftForCheckIn(shifts, toMins('08:20'), notCheckedIn)).toEqual({ shiftId: 'morning', isOutsideShift: false, fromPreviousDay: false })
    // 08:31 เท่ากับเกณฑ์ขาดของกะเช้าพอดี ยังนับเป็นกะเช้า (ขาด) ไม่ใช่กะสาย
    expect(pickShiftForCheckIn(shifts, toMins('08:31'), notCheckedIn)).toEqual({ shiftId: 'morning', isOutsideShift: false, fromPreviousDay: false })
  })

  it('ไม่มีกะไหนตรงหน้าต่างเลย + มีหลายกะว่าง = fallback ไปกะที่เวลาเริ่มใกล้ตอนนี้ที่สุด', () => {
    const shifts: ShiftWindow[] = [
      { id: 'early', start_time: '06:00', end_time: '10:00', late_threshold_2: null, absent_threshold: null },
      { id: 'late',  start_time: '20:00', end_time: '23:00', late_threshold_2: null, absent_threshold: null },
    ]
    // 15:00 อยู่นอกหน้าต่างทั้งคู่ (กะเช้าปิดไปแล้วตั้งแต่ 10:00, กะดึกยังไม่เปิดจนถึง 19:00)
    // แต่ใกล้เวลาเริ่มกะ 20:00 กว่า (ห่าง 5 ชม. vs กะ 06:00 ห่าง 9 ชม.)
    expect(pickShiftForCheckIn(shifts, toMins('15:00'), notCheckedIn)).toEqual({ shiftId: 'late', isOutsideShift: true, fromPreviousDay: false })
  })

  it('ทุกกะเช็คอินไปหมดแล้ว = null แม้จะมีกะที่เวลาตรงหน้าต่างก็ตาม', () => {
    const shifts: ShiftWindow[] = [{ id: 's1', start_time: '09:00', end_time: '18:00', late_threshold_2: null, absent_threshold: null }]
    expect(pickShiftForCheckIn(shifts, toMins('09:00'), () => true)).toBeNull()
  })

  // ── กะข้ามเที่ยงคืน (feedback 2026-09-16 "แบบเต็ม") ──────────────────────────
  describe('กะข้ามเที่ยงคืน 22:00-06:00 (absent="01:00" = ตี 1 ของวันถัดไป)', () => {
    const overnight: ShiftWindow = { id: 'night', start_time: '22:00', end_time: '06:00', late_threshold_2: null, absent_threshold: '01:00' }

    it('เช็คอิน 21:30 ของวันนี้ (ก่อนกะเริ่ม 30 นาที) = จับเป็นกะของวันนี้ตามปกติ ไม่ใช่ fromPreviousDay', () => {
      const r = pickShiftForCheckIn([overnight], toMins('21:30'), notCheckedIn, [overnight])
      expect(r).toEqual({ shiftId: 'night', isOutsideShift: false, fromPreviousDay: false })
    })

    it('เช็คอิน 00:30 (หลังเที่ยงคืน) = จับเป็นกะข้ามคืนที่เริ่มเมื่อวาน (fromPreviousDay=true) ไม่ใช่นอกกะ', () => {
      const r = pickShiftForCheckIn([overnight], toMins('00:30'), notCheckedIn, [overnight])
      expect(r).toEqual({ shiftId: 'night', isOutsideShift: false, fromPreviousDay: true })
    })

    it('เช็คอิน 01:30 (เลย absent_threshold ที่ตั้งไว้ตี 1 แล้ว) = ยังจับกะเมื่อวานได้ (ในช่วงยืด +4ชม. เหมือนกะปกติ)', () => {
      const r = pickShiftForCheckIn([overnight], toMins('01:30'), notCheckedIn, [overnight])
      expect(r).toEqual({ shiftId: 'night', isOutsideShift: false, fromPreviousDay: true })
    })

    it('เช็คอิน 06:00 (เลยช่วงยืดของกะเมื่อวานไปแล้ว — ปิดที่ 05:00 ตี 1+4ชม.) = หลุดทั้งคู่ ตกไป fallback ของวันนี้', () => {
      const r = pickShiftForCheckIn([overnight], toMins('06:00'), notCheckedIn, [overnight])
      expect(r).toEqual({ shiftId: 'night', isOutsideShift: true, fromPreviousDay: false })
    })

    it('เช็คอินกะเมื่อวานไปแล้ว (fromPreviousDay ของ id นี้ถูก mark ว่าเช็คแล้ว) = ไม่จับซ้ำ ตกไปรอบวันนี้/fallback', () => {
      const checkedYesterday = (id: string, fromPreviousDay: boolean) => fromPreviousDay && id === 'night'
      const r = pickShiftForCheckIn([overnight], toMins('00:30'), checkedYesterday, [overnight])
      // ไม่ match กะเมื่อวาน (เช็คไปแล้ว) แล้วกะวันนี้เอง (22:00 คืนนี้) ยังไม่ถึงเวลาเปิดรับ (21:00)
      // เลยตกไป fallback ของวันนี้ (isOutsideShift=true, fromPreviousDay=false)
      expect(r).toEqual({ shiftId: 'night', isOutsideShift: true, fromPreviousDay: false })
    })
  })

  it('มีทั้งกะปกติและกะข้ามคืนในสาขาเดียวกัน — กะปกติไม่ถูกกระทบ ไม่ไปเช็ค "เมื่อวาน" ให้', () => {
    const day: ShiftWindow = { id: 'day', start_time: '08:00', end_time: '17:00', late_threshold_2: null, absent_threshold: null }
    const night: ShiftWindow = { id: 'night', start_time: '22:00', end_time: '06:00', late_threshold_2: null, absent_threshold: null }
    // 00:30 — กะปกติ (day) ไม่มีทางแมตช์ได้เลยไม่ว่ากรณีไหน มีแค่กะข้ามคืนที่ควรจับได้จากเมื่อวาน
    const r = pickShiftForCheckIn([day, night], toMins('00:30'), () => false, [night])
    expect(r).toEqual({ shiftId: 'night', isOutsideShift: false, fromPreviousDay: true })
  })
})

// ── 5. เช็คอินนอกพื้นที่ — WARN เตือนแต่ผ่าน / BLOCK ปฏิเสธ ──────────────────
describe('resolveGeoCheckIn', () => {
  it('อยู่ในรัศมี = ผ่านปกติ ไม่มี flag', () => {
    expect(resolveGeoCheckIn(50, 100, 'WARN')).toEqual({ blocked: false, isOutsideArea: false })
    expect(resolveGeoCheckIn(50, 100, 'BLOCK')).toEqual({ blocked: false, isOutsideArea: false })
  })
  it('อยู่ขอบรัศมีพอดี (dist === radius) = ยังถือว่าอยู่ในพื้นที่', () => {
    expect(resolveGeoCheckIn(100, 100, 'WARN')).toEqual({ blocked: false, isOutsideArea: false })
  })
  it('เกินรัศมี โหมด WARN = เช็คอินผ่าน แค่ flag นอกพื้นที่', () => {
    expect(resolveGeoCheckIn(150, 100, 'WARN')).toEqual({ blocked: false, isOutsideArea: true })
  })
  it('เกินรัศมี โหมด BLOCK = ปฏิเสธเลย ไม่ flag (เพราะไม่ผ่านตั้งแต่ต้น)', () => {
    expect(resolveGeoCheckIn(150, 100, 'BLOCK')).toEqual({ blocked: true, isOutsideArea: false })
  })
})

describe('haversineMeters', () => {
  it('จุดเดียวกัน = ระยะ 0', () => {
    expect(haversineMeters(13.7563, 100.5018, 13.7563, 100.5018)).toBe(0)
  })
  it('ขยับละติจูด 0.001 องศา ≈ 111 เมตร', () => {
    const d = haversineMeters(13.7563, 100.5018, 13.7573, 100.5018)
    expect(d).toBeGreaterThan(105)
    expect(d).toBeLessThan(115)
  })
})

describe('isGpsRequiredButMissing', () => {
  const block = { lat: '13.7', lng: '100.5', geo_mode: 'BLOCK' as const }
  it('BLOCK + ปักพิกัด + ไม่มี GPS → ต้องปฏิเสธ', () => {
    expect(isGpsRequiredButMissing(block, {})).toBe(true)
    expect(isGpsRequiredButMissing(block, { gps_lat: 13.7 })).toBe(true)
    expect(isGpsRequiredButMissing(block, { gps_lat: null, gps_lng: null })).toBe(true)
  })
  it('มี GPS ครบ → ไม่บล็อกที่ขั้นนี้ (ไปตรวจรัศมีต่อ)', () => {
    expect(isGpsRequiredButMissing(block, { gps_lat: 13.7, gps_lng: 100.5 })).toBe(false)
    expect(isGpsRequiredButMissing(block, { gps_lat: 0, gps_lng: 0 })).toBe(false)
  })
  it('WARN ผ่านเหมือนเดิมแม้ไม่มี GPS', () => {
    expect(isGpsRequiredButMissing({ ...block, geo_mode: 'WARN' }, {})).toBe(false)
  })
  it('สาขาไม่ได้ปักพิกัด → ไม่บล็อก', () => {
    expect(isGpsRequiredButMissing({ lat: null, lng: null, geo_mode: 'BLOCK' }, {})).toBe(false)
  })
  it('เปิด require_location_for_scan → ไม่มีพิกัดต้องปฏิเสธแม้ WARN/สาขายังไม่ปักพิกัด', () => {
    const b = { lat: null, lng: null, geo_mode: 'WARN' as const, require_location_for_scan: true }
    expect(isGpsRequiredButMissing(b, {})).toBe(true)
    expect(isGpsRequiredButMissing(b, { gps_lat: 13.7, gps_lng: 100.5 })).toBe(false)
  })
})
