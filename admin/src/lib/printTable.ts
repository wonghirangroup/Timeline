// admin/src/lib/printTable.ts
// พิมพ์ / บันทึกเป็น PDF ตารางรายการ — เปิดหน้าต่างใหม่ที่มีแค่หัวรายงาน + ตาราง แล้วสั่งพิมพ์
// ใช้กับหน้ารายการที่แบ่งหน้า (employee, คำขอลา, ยอดคงเหลือวันลา) ที่ window.print() ตรงๆ จะได้แค่หน้าที่เห็นอยู่
// ใช้ฟอนต์ระบบ (Leelawadee UI / Tahoma) เหมือน PdfExportModal กันไทยเพี้ยน

const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export interface PrintTableOptions {
  title: string
  /** บรรทัดรอง เช่น ตัวกรองที่ใช้ */
  subtitle?: string
  headers: string[]
  rows: (string | number)[][]
  /** index ของคอลัมน์ที่จัดชิดขวา (ตัวเลข) */
  rightCols?: number[]
  /** ความกว้างแต่ละคอลัมน์ (เช่น '12%') — ใส่แล้วตารางล็อกความกว้างให้พอดีหน้ากระดาษ A4 ไม่ล้นขอบ */
  colWidths?: string[]
  /** ตัวเลขติดลบ (ข้อความขึ้นต้นด้วย "-" แล้วตามด้วยตัวเลข) แสดงเป็นสีแดง */
  negativeRed?: boolean
  /** บังคับแนวกระดาษ (ค่าเริ่มต้น: คอลัมน์ > 8 = แนวนอน) */
  orientation?: 'portrait' | 'landscape'
  /** ขนาดตัวอักษรตาราง (px, ค่าเริ่มต้น 11) — ตารางกว้างมากลดลงได้ให้พอดี A4 */
  fontSize?: number
}

/** @returns false ถ้าเบราว์เซอร์บล็อกหน้าต่างป๊อปอัป */
export function printTable(opt: PrintTableOptions): boolean {
  const win = window.open('', '_blank')
  if (!win) return false
  const right = new Set(opt.rightCols ?? [])
  const wide = (opt.orientation ?? (opt.headers.length > 8 ? 'landscape' : 'portrait')) === 'landscape'
  const printed = new Date().toLocaleDateString('th-TH', { day: 'numeric', month: 'long', year: 'numeric' })
  const fs = opt.fontSize ?? 11
  const pad = fs < 10 ? '3px 3px' : '4px 6px'
  const fixed = !!opt.colWidths && opt.colWidths.length === opt.headers.length
  const cols = fixed ? `<colgroup>${opt.colWidths!.map(w => `<col style="width:${esc(w)}">`).join('')}</colgroup>` : ''
  const cellClass = (i: number, c: unknown) =>
    [right.has(i) ? 'r' : '', opt.negativeRed && typeof c === 'string' && /^-\d/.test(c.trim()) ? 'neg' : ''].filter(Boolean).join(' ')
  const head = opt.headers.map((h, i) => `<th class="${right.has(i) ? 'r' : ''}">${esc(h)}</th>`).join('')
  const body = opt.rows.map(r => `<tr>${r.map((c, i) => `<td class="${cellClass(i, c)}">${esc(c)}</td>`).join('')}</tr>`).join('')
  win.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>${esc(opt.title)}</title>
<style>
  @page { size: A4 ${wide ? 'landscape' : 'portrait'}; margin: 12mm; }
  * { box-sizing: border-box; }
  html, body { width: 100%; }
  body { font-family: 'Leelawadee UI', 'Tahoma', 'Noto Sans Thai', sans-serif; color: #111827; font-size: ${fs}px; margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  h1 { font-size: 16px; margin: 0 0 2px; }
  .sub { color: #4b5563; margin: 0 0 10px; font-size: 11px; }
  table { width: 100%; border-collapse: collapse; ${fixed ? 'table-layout: fixed;' : ''} }
  th, td { border: 1px solid #d1d5db; padding: ${pad}; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
  th { background: #f3f4f6; font-weight: 700; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  .r { text-align: right; font-variant-numeric: tabular-nums; }
  .neg { color: #dc2626; font-weight: 700; }
</style></head><body>
<h1>${esc(opt.title)}</h1>
<p class="sub">${opt.subtitle ? esc(opt.subtitle) + ' · ' : ''}${opt.rows.length} รายการ · พิมพ์เมื่อ ${esc(printed)}</p>
<table>${cols}<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
<script>window.onload = function () { setTimeout(function () { window.print() }, 300) }</script>
</body></html>`)
  win.document.close()
  return true
}
