// admin/src/App.tsx
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import './index.css'
import { useAuthStore } from './stores/authStore'
import Layout               from './components/layout/Layout'
import LoginPage            from './pages/login'
import DashboardPage        from './pages/dashboard'
import EmployeePage         from './pages/employee'
import BranchPage           from './pages/branch'
import LeavePage            from './pages/leave'
import ReportPage           from './pages/report'
import BranchReportPage     from './pages/report/branch'
import EmployeeReportPage   from './pages/report/employee'
import AnnualReportPage     from './pages/report/annual'
import HolidayReportPage    from './pages/report/holiday'
import LeaveReportPage      from './pages/report/leave'
import ExecutiveReportPage  from './pages/report/executive'
import LineMessagesReportPage from './pages/report/line-messages'
import PolicyReportPage       from './pages/report/policy'
import AttendancePage       from './pages/attendance'
import SettingsPage         from './pages/settings'
import OtPage               from './pages/ot'
import WorkAreaPage         from './pages/work-area'
import ManualPage            from './pages/manual'
import OffsitePage          from './pages/offsite'
import ShiftPage            from './pages/shift'
import AnnouncementPage     from './pages/announcement'
import ShiftSchedulePage    from './pages/shift-schedule'
import EmployeeDetailPage   from './pages/employee/detail'
import MasterDataPage       from './pages/master-data'
import ResignationsPage     from './pages/resignations'
import DocumentRequestsPage from './pages/document-requests'
import HrDocumentPrintPage  from './pages/hr-documents/print'
import HrDocumentTemplateEditorPage from './pages/hr-documents/TemplateEditor'
import MagicLoginPage       from './pages/magic-login'
import UiKitPage            from './pages/ui-kit'
import PdpaPage              from './pages/pdpa'
import TermsPage             from './pages/terms'
import AuditLogPage          from './pages/audit-log'

function AdminRoutes() {
  const token = useAuthStore(s => s.token)
  const role  = useAuthStore(s => s.role)
  const clear = useAuthStore(s => s.clear)
  if (!token) return <Navigate to="/login" replace />
  // เผื่อพลาด: บัญชี Super Admin ไม่ควรค้างอยู่ในแอปนี้ (ตอนนี้ Super Admin แยกแอปเองแล้ว)
  if (role === 'SUPER_ADMIN') { clear(); return <Navigate to="/login" replace /> }
  return (
    <Layout>
      <Routes>
        <Route path="/"              element={<Navigate to="/dashboard" replace />} />
        <Route path="/dashboard"     element={<DashboardPage />} />
        <Route path="/employee"      element={<EmployeePage />} />
        <Route path="/branch"        element={<BranchPage />} />
        <Route path="/org-structure" element={<Navigate to="/employee?tab=org" replace />} />
        <Route path="/shift"         element={<ShiftPage />} />
        <Route path="/shift-schedule" element={<Navigate to="/shift" replace />} />
        <Route path="/attendance"    element={<Navigate to="/shift" replace />} />
        <Route path="/leave"         element={<LeavePage />} />
        <Route path="/holiday"        element={<Navigate to="/leave" replace />} />
        <Route path="/leave-balance"  element={<Navigate to="/leave" replace />} />
        <Route path="/weekly-off"     element={<Navigate to="/leave" replace />} />
        <Route path="/ot"            element={<OtPage />} />
        <Route path="/work-areas"    element={<WorkAreaPage />} />
        <Route path="/manual"        element={<ManualPage />} />
        <Route path="/offsite"       element={<OffsitePage />} />
        <Route path="/report"        element={<ReportPage />} />
        {/* หมวดรายงานใหม่ (feedback 2026-09-22) — ครบทั้ง 7 หมวดแล้ว */}
        <Route path="/report/executive"     element={<ExecutiveReportPage />} />
        <Route path="/report/employee"      element={<EmployeeReportPage />} />
        <Route path="/report/annual"        element={<AnnualReportPage />} />
        <Route path="/report/branch"        element={<BranchReportPage />} />
        <Route path="/report/holiday"       element={<HolidayReportPage />} />
        <Route path="/report/leave"         element={<LeaveReportPage />} />
        <Route path="/report/line-messages" element={<LineMessagesReportPage />} />
        <Route path="/report/policy"        element={<PolicyReportPage />} />
        <Route path="/announcement"  element={<AnnouncementPage />} />
        <Route path="/employee/:id"  element={<EmployeeDetailPage />} />
        <Route path="/master-data"   element={<MasterDataPage />} />
        <Route path="/resignations"  element={<ResignationsPage />} />
        <Route path="/document-requests" element={<DocumentRequestsPage />} />
        <Route path="/hr-documents/templates/:docType" element={<HrDocumentTemplateEditorPage />} />
        <Route path="/settings"      element={<SettingsPage />} />
        <Route path="/audit-log"     element={<AuditLogPage />} />
        <Route path="/ui-kit"        element={<UiKitPage />} />
        <Route path="*"              element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </Layout>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        {/* auto-login ครั้งเดียวจากลิงก์แจ้งเตือนไลน์/ปุ่มสลับจาก LIFF — นอก Layout เหมือน /login */}
        <Route path="/magic-login" element={<MagicLoginPage />} />
        {/* เอกสารกฎหมาย (feedback 2026-09-28) — จงใจอยู่นอก Layout/ไม่บังคับ login
            เพราะเป็นเอกสารสาธารณะที่ควรอ่านได้โดยไม่ต้องมีบัญชี */}
        <Route path="/pdpa"  element={<PdpaPage />} />
        <Route path="/terms" element={<TermsPage />} />
        {/* เอกสาร HR ที่พิมพ์/พิมพ์ซ้ำ — จงใจอยู่นอก Layout (ไม่มี Sidebar/Topbar) เพื่อให้
            หน้าพิมพ์สะอาด ไม่มีอะไรติดไปตอนสั่งพิมพ์/บันทึกเป็น PDF */}
        <Route path="/hr-documents/:id/print" element={<HrDocumentPrintPage />} />
        <Route path="/*"     element={<AdminRoutes />} />
      </Routes>
    </BrowserRouter>
  )
}
