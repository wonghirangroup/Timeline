// คำนวณสถานะทดลองงานฝั่งหน้าเว็บ — กติกาเดียวกับ server/hr-lifecycle/probation-notice.ts
const DAY = 86400000
const utc = (s: string) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) }

export function bangkokTodayStr(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date())
}

/** วันที่ + N เดือน (ถ้าเดือนปลายทางสั้นกว่า ใช้วันสุดท้ายของเดือน) → YYYY-MM-DD */
export function addMonthsStr(dateStr: string, months: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const t = m - 1 + months
  const yy = y + Math.floor(t / 12), mm = ((t % 12) + 12) % 12
  const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate()
  return new Date(Date.UTC(yy, mm, Math.min(d, last))).toISOString().slice(0, 10)
}

/** ข้อความเวลาที่เหลือ: "วันนี้" | "เกินกำหนด N วัน" | "N วัน" | "M เดือน D วัน" | "M เดือน" */
export function remainingText(todayStr: string, endStr: string): string {
  const left = Math.round((utc(endStr) - utc(todayStr)) / DAY)
  if (left === 0) return 'วันนี้'
  if (left < 0) return `เกินกำหนด ${-left} วัน`
  let months = 0
  while (months < 120 && addMonthsStr(todayStr, months + 1) <= endStr) months++
  const days = Math.round((utc(endStr) - utc(addMonthsStr(todayStr, months))) / DAY)
  if (months === 0) return `${days} วัน`
  return days === 0 ? `${months} เดือน` : `${months} เดือน ${days} วัน`
}

export interface ProbationInfo { label: string; tone: 'ok' | 'warn' | 'late' | 'bad'; end?: string }

/** สถานะทดลองงานของพนักงาน 1 คน — null = ไม่มีข้อมูลให้แสดง */
export function probationInfo(emp: { probation_end_date?: string | null; probation_result?: string | null; hired_at?: string | null }, policyMonths: number | null | undefined): ProbationInfo | null {
  if (emp.probation_result === 'PASS') return { label: 'ผ่านทดลองงานแล้ว', tone: 'ok' }
  if (emp.probation_result === 'FAIL') return { label: 'ไม่ผ่านทดลองงาน', tone: 'bad' }
  const explicit = emp.probation_end_date?.slice(0, 10)
  const end = explicit || (policyMonths && emp.hired_at ? addMonthsStr(emp.hired_at.slice(0, 10), policyMonths) : '')
  if (!end) return null
  const today = bangkokTodayStr()
  const text = remainingText(today, end)
  if (end < today) return { label: `ทดลองงาน ${text} — ยังไม่บันทึกผล`, tone: 'late', end }
  if (end === today) return { label: 'ครบทดลองงานวันนี้ — ยังไม่บันทึกผล', tone: 'late', end }
  return { label: `จะครบทดลองงานอีก ${text}`, tone: 'warn', end }
}
