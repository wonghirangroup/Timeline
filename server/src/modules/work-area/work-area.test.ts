import { describe, it, expect } from 'vitest'
import { normalizeAreaCode } from './work-area.service'

describe('normalizeAreaCode', () => {
  it('ตัดช่องว่าง + ตัวพิมพ์ใหญ่', () => {
    expect(normalizeAreaCode(' a06 ')).toBe('A06')
    expect(normalizeAreaCode('a10 - 1')).toBe('A10-1')
    expect(normalizeAreaCode('')).toBe('')
    expect(normalizeAreaCode(undefined)).toBe('')
  })
})
