// admin/src/pages/report/annual.tsx
// รายงานประจำปี — สรุปทั้งปีต่อพนักงาน: เช็คอิน มาสาย ขาด ลาแต่ละประเภท ค่าปรับ OT
// เป็นข้อมูลดิบให้ HR เอาไปคิด KPI เอง (ระบบไม่คำนวณคะแนนให้)
// ข้อมูลรวมที่ server (GET /admin/reports/annual) ไม่ดึง record ทั้งปีมาประมวลผลที่ client
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Search } from 'lucide-react'
import { api } from '../../lib/axios'
import { useIsMobile } from '../../hooks/useIsMobile'
import InfoTooltip from '../../components/ui/InfoTooltip'
import ReportExportBar from '../../components/shared/ReportExportBar'
import Pagination from '../../components/ui/Pagination'
import MonthNav from '../../components/ui/MonthNav'
import { downloadCsv } from '../../lib/exportCsv'
import { printTable } from '../../lib/printTable'

type LeaveKey = 'SICK' | 'PERSONAL' | 'VACATION' | 'MATERNITY' | 'COMPENSATE' | 'OTHER'
interface AnnualRow {
  employee_id: string; employee_code: string; first_name: string; last_name: string; nickname: string | null
  branch_name: string
  checkin_days: number; late_count: number; late_minutes: number; absent_count: number; holiday_days: number; weekly_off_days: number; fine_total: number
  leave_total: number; leave_by_type: Record<LeaveKey, number>; ot_hours: number
}

const LEAVE_COLS: { key: LeaveKey; label: string }[] = [
  { key: 'SICK', label: 'ลาป่วย' }, { key: 'PERSONAL', label: 'ลากิจ' }, { key: 'VACATION', label: 'พักร้อน' },
  { key: 'MATERNITY', label: 'ลาคลอด' }, { key: 'COMPENSATE', label: 'ลาชดเชย' }, { key: 'OTHER', label: 'ลาอื่นๆ' },
]

const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))

export default function AnnualReportPage() {
  const isMobile = useIsMobile()
  const navigate = useNavigate()
  const now = new Date()
  const [year, setYear] = useState(now.getFullYear())
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const PAGE_SIZE = 20

  const { data, isLoading, isError } = useQuery<{ year: number; rows: AnnualRow[] }>({
    queryKey: ['admin', 'annual-report', year],
    queryFn: () => api.get('/api/v1/admin/reports/annual', { params: { year } }).then(r => r.data.data),
  })

  const q = search.trim().toLowerCase()
  const rows = useMemo(() => {
    const all = data?.rows ?? []
    return q ? all.filter(r => `${r.first_name} ${r.last_name} ${r.nickname ?? ''} ${r.employee_code}`.toLowerCase().includes(q)) : all
  }, [data, q])

  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const paginated = useMemo(() => rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), [rows, page])
  useEffect(() => { setPage(1) }, [search, year])

  function exportCsv() {
    const header = ['รหัสพนักงาน', 'ชื่อ', 'นามสกุล', 'ชื่อเล่น', 'สาขา', 'เช็คอิน (วัน)', 'มาสาย (ครั้ง)', 'มาสาย (นาทีรวม)', 'ขาด (วัน)', 'หยุดนักขัตฤกษ์ (วัน)', 'หยุดประจำสัปดาห์ (วัน)',
      ...LEAVE_COLS.map(c => `${c.label} (วัน)`), 'ลารวม (วัน)', 'ค่าปรับ (บาท)', 'OT (ชม.)']
    const body = rows.map(r => [
      r.employee_code, r.first_name, r.last_name, r.nickname ?? '', r.branch_name,
      String(r.checkin_days), String(r.late_count), String(r.late_minutes), String(r.absent_count), String(r.holiday_days), String(r.weekly_off_days),
      ...LEAVE_COLS.map(c => String(r.leave_by_type[c.key] ?? 0)), String(r.leave_total), String(r.fine_total), String(r.ot_hours),
    ])
    downloadCsv([header, ...body], `รายงานประจำปี_${year + 543}.csv`)
  }

  // พิมพ์ / PDF ทุกคนตามตัวกรอง (ไม่ใช่แค่หน้าที่เห็น) — A4 แนวนอน ล็อกความกว้างคอลัมน์ให้พอดีกระดาษ
  function printPdf() {
    const ok = printTable({
      title: 'รายงานประจำปี',
      subtitle: `ปี ${year + 543}${search.trim() ? ` · ค้นหา: "${search.trim()}"` : ''}`,
      headers: ['พนักงาน', 'สาขา', 'เช็คอิน (วัน)', 'สาย (ครั้ง)', 'สาย (นาที)', 'ขาด (วัน)', 'หยุดนักขัต (วัน)', 'หยุดประจำสัปดาห์', ...LEAVE_COLS.map(c => c.label), 'ลารวม', 'ค่าปรับ (฿)', 'OT (ชม.)'],
      colWidths: ['16%', '9%', ...Array(15).fill('5%')],
      rightCols: Array.from({ length: 15 }, (_, i) => i + 2),
      orientation: 'landscape',
      fontSize: 8.5,
      rows: rows.map(r => [
        `${r.first_name} ${r.last_name}${r.nickname ? ` (${r.nickname})` : ''} · ${r.employee_code}`, r.branch_name,
        r.checkin_days, r.late_count, r.late_minutes, r.absent_count, r.holiday_days, r.weekly_off_days,
        ...LEAVE_COLS.map(c => num(r.leave_by_type[c.key] ?? 0)), num(r.leave_total), r.fine_total.toLocaleString(), num(r.ot_hours),
      ]),
    })
    if (!ok) window.alert('เบราว์เซอร์บล็อกหน้าต่างป๊อปอัป — อนุญาตป๊อปอัปแล้วลองใหม่')
  }

  const th = { padding: '10px 10px', textAlign: 'right' as const, fontSize: '0.72rem', fontWeight: 700, color: '#64748b', whiteSpace: 'nowrap' as const }
  const td = (v: number, color: string) => ({ padding: '10px 10px', textAlign: 'right' as const, fontVariantNumeric: 'tabular-nums' as const, color: v > 0 ? color : '#94a3b8', fontWeight: v > 0 ? 600 : 400 })

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="print-only" style={{ margin: 0 }}>
        <h2 style={{ margin: '0 0 2px', fontSize: '1.2rem', fontWeight: 700 }}>รายงานประจำปี</h2>
        <p style={{ margin: 0, fontSize: '0.85rem', color: '#374151' }}>ปี {year + 543} · พิมพ์เมื่อ {now.toLocaleDateString('th-TH', { day: 'numeric', month: 'long', year: 'numeric' })}</p>
      </div>
      <div className="no-print" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <MonthNav label={`ปี ${year + 543}`} onPrev={() => setYear(y => y - 1)} onNext={() => setYear(y => y + 1)} />
        <div style={{ position: 'relative', flex: 1, minWidth: 160, maxWidth: 280 }}>
          <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8', pointerEvents: 'none' }} />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="ค้นหาชื่อ / รหัส"
            style={{ width: '100%', padding: '7px 12px 7px 30px', borderRadius: 10, border: '1px solid #e5e7eb', fontSize: '0.82rem', boxSizing: 'border-box', fontFamily: 'inherit' }} />
        </div>
        <ReportExportBar onExportCsv={exportCsv} onPrint={printPdf} disabled={rows.length === 0} mobile={isMobile} />
        <InfoTooltip title="รายงานประจำปี" width={320} content={
          <ul style={{ margin: 0, paddingLeft: 16 }}>
            <li>สรุปทั้งปี 1 ม.ค. – 31 ธ.ค. ต่อพนักงาน ใช้เป็นข้อมูลประกอบการคิด KPI — ระบบไม่คำนวณคะแนนให้</li>
            <li><b>ขาด</b> นับเฉพาะวันที่เช็คอินสายเกินเกณฑ์ขาดของกะ ไม่นับวันที่ไม่ได้เช็คอินเลย</li>
            <li><b>วันลา</b> นับเฉพาะใบลาที่อนุมัติแล้ว โดยนับตามวันเริ่มลา (ลาคาบเกี่ยวข้ามปีนับในปีที่เริ่มลา)</li>
            <li><b>หยุดนักขัต</b> นับวันหยุดบริษัทที่ใช้กับพนักงานคนนั้น นับถึงวันนี้ ไม่นับก่อนวันเริ่มงาน และไม่นับวันที่มาทำงานทั้งที่เป็นวันหยุด</li>
            <li><b>หยุดประจำสัปดาห์</b> รวมวันหยุดที่จองในระบบ (อนุมัติแล้ว) และรายการ "หยุด" ที่นำเข้าจากระบบเก่า (ซึ่งเดิมถูกบันทึกเป็นลากิจ) — <b>ไม่นับรวมใน ลากิจ / ลารวม</b></li>
            <li>แสดงเฉพาะพนักงานที่ยังทำงานอยู่ ไม่รวมคนที่ลาออกหรือไม่ใช้งานแล้ว</li>
            <li>กด Export CSV เพื่อเปิดต่อใน Excel · กด พิมพ์ / PDF เพื่อพิมพ์หรือบันทึกเป็น PDF (A4 แนวนอน ทุกคนตามที่ค้นหา)</li>
          </ul>
        } />
      </div>

      {isLoading ? (
        <div style={{ background: '#fff', borderRadius: 14, border: '1px solid #e5e7eb', textAlign: 'center', padding: '50px 0', color: '#94a3b8' }}>กำลังโหลด...</div>
      ) : isError ? (
        <div style={{ background: '#fff', borderRadius: 14, border: '1px solid #fecaca', textAlign: 'center', padding: '50px 0', color: '#dc2626' }}>โหลดรายงานไม่สำเร็จ — ลองรีเฟรชหน้าอีกครั้ง</div>
      ) : rows.length === 0 ? (
        <div style={{ background: '#fff', borderRadius: 14, border: '1px solid #e5e7eb', textAlign: 'center', padding: '50px 0', color: '#94a3b8' }}>ไม่พบพนักงาน</div>
      ) : (
        <>
          <div style={{ background: '#fff', borderRadius: 14, border: '1px solid #e5e7eb', boxShadow: '0 1px 4px rgba(0,0,0,0.05)', overflow: 'hidden' }}>
            <div className="report-table-scroll" style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e5e7eb' }}>
                    <th style={{ ...th, textAlign: 'left' }}>พนักงาน</th>
                    <th style={{ ...th, textAlign: 'left' }}>สาขา</th>
                    {['เช็คอิน (วัน)', 'สาย (ครั้ง)', 'สาย (นาที)', 'ขาด (วัน)', 'หยุดนักขัต (วัน)', 'หยุดประจำสัปดาห์', ...LEAVE_COLS.map(c => c.label), 'ลารวม', 'ค่าปรับ (฿)', 'OT (ชม.)'].map(h => <th key={h} style={th}>{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {paginated.map((r, idx) => (
                    <tr key={r.employee_id} style={{ borderBottom: idx < paginated.length - 1 ? '1px solid #E6ECF4' : 'none' }}>
                      <td style={{ padding: '10px 10px', whiteSpace: 'nowrap' }}>
                        <button onClick={() => navigate(`/employee/${r.employee_id}`)}
                          style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit' }}>
                          <div style={{ fontWeight: 700, color: '#244B83', textDecoration: 'underline', textUnderlineOffset: 2 }}>
                            {r.first_name} {r.last_name}
                          </div>
                          <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{r.nickname ? `${r.nickname} · ` : ''}{r.employee_code}</div>
                        </button>
                      </td>
                      <td style={{ padding: '10px 10px', color: '#64748b', whiteSpace: 'nowrap' }}>{r.branch_name}</td>
                      <td style={td(r.checkin_days, '#16a34a')}>{r.checkin_days}</td>
                      <td style={td(r.late_count, '#d97706')}>{r.late_count}</td>
                      <td style={td(r.late_minutes, '#d97706')}>{r.late_minutes}</td>
                      <td style={td(r.absent_count, '#dc2626')}>{r.absent_count}</td>
                      <td style={td(r.holiday_days, '#0891b2')}>{r.holiday_days}</td>
                      <td style={td(r.weekly_off_days, '#0891b2')}>{r.weekly_off_days}</td>
                      {LEAVE_COLS.map(c => <td key={c.key} style={td(r.leave_by_type[c.key] ?? 0, '#374151')}>{num(r.leave_by_type[c.key] ?? 0)}</td>)}
                      <td style={td(r.leave_total, '#374151')}>{num(r.leave_total)}</td>
                      <td style={td(r.fine_total, '#dc2626')}>{r.fine_total.toLocaleString()}</td>
                      <td style={td(r.ot_hours, '#7c3aed')}>{num(r.ot_hours)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <Pagination page={page} totalPages={totalPages} onChange={setPage} totalItems={rows.length} itemLabel="คน" />
        </>
      )}
    </div>
  )
}
