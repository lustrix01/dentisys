import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, Outlet, useLocation } from 'react-router-dom';
import { AppProvider } from './context/AppContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { RuntimeConfigProvider, useRuntimeConfig } from './context/RuntimeConfigContext';
import { Layout } from './components/Layout';
import { ProtectedRoute } from './components/ProtectedRoute';
import { FeedbackCenter } from './components/FeedbackCenter';
import { ShowNamesDialog } from './components/NamePrivacyToggle';
import { peekJoinReturn } from './utils/classJoinCode';

// Faculty Page Imports
import { Dashboard as FacultyDashboard } from './pages/faculty/Dashboard';
import { GradeComputation } from './pages/faculty/GradeComputation';
import { RetentionMonitoring } from './pages/faculty/RetentionMonitoring';
import { AttendanceMonitoring } from './pages/faculty/AttendanceMonitoring';
import { Reports } from './pages/faculty/Reports';
import { EmailManagement } from './pages/faculty/EmailManagement';
import { ClassesAndRosters } from './pages/faculty/ClassesAndRosters';

import { Dashboard as DeanDashboard } from './pages/admin/Dashboard';
import { DeanReports } from './pages/admin/SystemAudit';
import { DeanAuditTrail, SuperadminAuditTrail } from './pages/admin/AuditTrail';
import { SuperadminOverview } from './pages/admin/SuperadminOverview';
import { FacultyInvitation } from './pages/admin/FacultyInvitation';
import { AcademicTerms } from './pages/admin/AcademicTerms';
import { Rooms } from './pages/admin/Rooms';
import { PeopleAndAccounts } from './pages/admin/PeopleAndAccounts';
import { FaceEnrolmentFlags } from './pages/admin/FaceEnrolmentFlags';
import { Classes } from './pages/admin/Classes';
import { GradeSubmissions } from './pages/admin/GradeSubmissions';
import { CourseCatalog } from './pages/admin/CourseCatalog';

// Class Secretary Page Imports
import { Dashboard as SecretaryDashboard } from './pages/secretary/Dashboard';
import { AttendanceList as SecretaryAttendanceList } from './pages/secretary/AttendanceList';
import { AuditTrail as SecretaryAuditTrail } from './pages/secretary/AuditTrail';
import { AuditTrail as FacultyAuditTrail } from './pages/faculty/AuditTrail';

// Student Page Imports
import { Dashboard as StudentDashboard } from './pages/student/Dashboard';
import { Attendance as StudentAttendance } from './pages/student/Attendance';
import { AttendanceLogs as StudentAttendanceLogs } from './pages/student/AttendanceLogs';
import { FaceRegistration as StudentFaceRegistration } from './pages/student/FaceRegistration';
import { Classes as StudentClasses } from './pages/student/Classes';
import { RetentionMonitoring as StudentRetentionMonitoring } from './pages/student/RetentionMonitoring';
import { Profile as StudentProfile } from './pages/student/Profile';
import { RealStudentDashboard, RealStudentProfile, StudentUnavailable } from './pages/student/RealStudentSurfaces';
import {
  isStudentPrototypeAllowed,
  canAccessAuthoritativeStudentBiometrics,
} from './pages/student/studentGates';

import { Profile as FacultyProfile } from './pages/faculty/Profile';
import { Settings as FacultySettings } from './pages/faculty/Settings';
import { Profile as DeanProfile } from './pages/admin/Profile';
import { Settings as DeanSettings } from './pages/admin/Settings';
import { Profile as SecretaryProfile } from './pages/secretary/Profile';
import { Settings as SecretarySettings } from './pages/secretary/Settings';
import { SsoLogin } from './pages/auth/SsoLogin';
import { ActivateStudent } from './pages/auth/ActivateStudent';
import { ActivateFaculty } from './pages/auth/ActivateFaculty';
import { ActivateSecretary } from './pages/auth/ActivateSecretary';
import { ForgotPassword } from './pages/auth/ForgotPassword';
import { ResetPassword } from './pages/auth/ResetPassword';
import { MfaVerify } from './pages/auth/MfaVerify';
import { MfaSetup } from './pages/auth/MfaSetup';
import { RecoveryCodes } from './pages/auth/RecoveryCodes';

import { LandingShell } from './pages/landing/LandingShell';
import { LandingPage } from './pages/landing/LandingPage';
import { AboutPage } from './pages/landing/AboutPage';
import { FeaturesPage } from './pages/landing/FeaturesPage';
import { FaqPage } from './pages/landing/FaqPage';
import { ContactPage } from './pages/landing/ContactPage';

function RoleDashboard() {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (user.role === 'superadmin') return <Navigate to="/superadmin/overview" replace />;
  if (user.role === 'admin') return <DeanDashboard />;
  if (user.role === 'secretary') {
    const joinReturn = peekJoinReturn(); // CLS-004: back to the join link opened before sign-in
    return joinReturn ? <Navigate to={joinReturn} replace /> : <SecretaryDashboard />;
  }
  if (user.role === 'student') {
    const joinReturn = peekJoinReturn(); // CLS-004: back to the join link opened before sign-in
    return joinReturn ? <Navigate to={joinReturn} replace /> : <StudentDashboardRoute />;
  }
  return <FacultyDashboard />;
}

function StudentDashboardRoute() {
  const { user } = useAuth();
  const runtimeConfig = useRuntimeConfig();
  if (canAccessAuthoritativeStudentBiometrics(user)) return <RealStudentDashboard />;
  return isStudentPrototypeAllowed(user, runtimeConfig, 'dashboard')
    ? <StudentDashboard />
    : <StudentUnavailable title="Student Dashboard unavailable" />;
}

function SecretaryOverrideRoute() {
  const location = useLocation();
  return <Navigate to={{ pathname: '/secretary/attendance', search: location.search }} replace />;
}

function StudentProfileRoute() {
  const { user } = useAuth();
  const runtimeConfig = useRuntimeConfig();
  if (user?.role === 'secretary') return <Navigate to="/secretary/profile" replace />;
  if (canAccessAuthoritativeStudentBiometrics(user)) return <RealStudentProfile />;
  return isStudentPrototypeAllowed(user, runtimeConfig, 'academic')
    ? <StudentProfile />
    : <StudentUnavailable title="Student Profile unavailable" />;
}

function StudentFaceRegistrationRoute() {
  const { user } = useAuth();
  const runtimeConfig = useRuntimeConfig();
  if (canAccessAuthoritativeStudentBiometrics(user)) return <StudentFaceRegistration />;
  return isStudentPrototypeAllowed(user, runtimeConfig, 'face')
    ? <StudentFaceRegistration />
    : <StudentUnavailable title="Face Registration unavailable" />;
}

function StudentAttendanceRoute() {
  const { user } = useAuth();
  const runtimeConfig = useRuntimeConfig();
  if (canAccessAuthoritativeStudentBiometrics(user)) return <StudentAttendance />;
  return isStudentPrototypeAllowed(user, runtimeConfig, 'attendance')
    ? <StudentAttendance />
    : <StudentUnavailable title="Daily Attendance unavailable" />;
}

function StudentAttendanceLogsRoute() {
  const { user } = useAuth();
  const runtimeConfig = useRuntimeConfig();
  if (canAccessAuthoritativeStudentBiometrics(user)) return <StudentAttendanceLogs />;
  return isStudentPrototypeAllowed(user, runtimeConfig, 'attendance_logs')
    ? <StudentAttendanceLogs />
    : <StudentUnavailable title="Attendance Logs unavailable" />;
}

function StudentClassesRoute() {
  const { user } = useAuth();
  const runtimeConfig = useRuntimeConfig();
  if (canAccessAuthoritativeStudentBiometrics(user)) return <StudentClasses />;
  return isStudentPrototypeAllowed(user, runtimeConfig, 'academic')
    ? <StudentClasses />
    : <StudentUnavailable title="My Classes unavailable" />;
}

function StudentRetentionRoute() {
  const { user } = useAuth();
  const runtimeConfig = useRuntimeConfig();
  if (canAccessAuthoritativeStudentBiometrics(user)) return <StudentRetentionMonitoring />;
  return isStudentPrototypeAllowed(user, runtimeConfig, 'academic')
    ? <StudentRetentionMonitoring />
    : <StudentUnavailable title="Retention Monitoring unavailable" />;
}

function RoleAttendance() {
  const { user } = useAuth();
  if (user?.role === 'student') return <StudentAttendanceRoute />;
  return <AttendanceMonitoring />;
}

function AuthenticatedLayout() {
  return (
    <Layout>
      <Outlet />
    </Layout>
  );
}

function RootRoute() {
  const { phase, user } = useAuth();

  if (phase === 'bootstrapping') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-sm font-semibold text-slate-500">
        Restoring secure session…
      </div>
    );
  }

  if (phase === 'authenticated' && user) {
    return (
      <Layout>
        <RoleDashboard />
      </Layout>
    );
  }

  return <LandingShell><LandingPage /></LandingShell>;
}

function App() {
  return (
    <Router>
        <AuthProvider>
          <RuntimeConfigProvider>
            <AppProvider>
              <Routes>
            {/* Public Root Route: Landing page for guests, Role Dashboard for authenticated users */}
            <Route path="/" element={<RootRoute />} />
            <Route path="/landing" element={<LandingShell><LandingPage /></LandingShell>} />
            <Route path="/about" element={<LandingShell><AboutPage /></LandingShell>} />
            <Route path="/features" element={<LandingShell><FeaturesPage /></LandingShell>} />
            <Route path="/faqs" element={<LandingShell><FaqPage /></LandingShell>} />
            <Route path="/contact" element={<LandingShell><ContactPage /></LandingShell>} />

            {/* Primary SSO Login & Dev Password Login */}
            <Route path="/login" element={<SsoLogin />} />
            <Route path="/superadmin/sign-in" element={<SsoLogin superadmin />} />
            <Route path="/login/dev" element={<Navigate to="/login" replace />} />
            <Route path="/dev-login" element={<Navigate to="/login" replace />} />
            <Route path="/2fa/verify" element={<MfaVerify />} />
            <Route path="/2fa/setup" element={<MfaSetup />} />
            <Route path="/mfa/verify" element={<Navigate to="/2fa/verify" replace />} />
            <Route path="/recovery-codes" element={<RecoveryCodes />} />

            {/* Auth routes */}
            <Route path="/signup" element={<Navigate to="/login?invitationRequired=1" replace />} />
            <Route path="/register" element={<Navigate to="/login?invitationRequired=1" replace />} />
            <Route path="/signup/student" element={<Navigate to="/login?invitationRequired=1" replace />} />
            <Route path="/activate-faculty" element={<ActivateFaculty />} />
            <Route path="/activate-student" element={<ActivateStudent />} />
            <Route path="/activate-secretary" element={<ActivateSecretary />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />

            <Route element={<ProtectedRoute />}>
              <Route element={<AuthenticatedLayout />}>
                <Route path="/dashboard" element={<RoleDashboard />} />

                <Route element={<ProtectedRoute allowedRoles={['faculty']} />}>
                  <Route path="/retention" element={<RetentionMonitoring />} />
                  <Route path="/faculty/retention" element={<RetentionMonitoring />} />
                </Route>

                <Route element={<ProtectedRoute allowedRoles={['faculty']} />}>
                  <Route path="/classes" element={<ClassesAndRosters />} />
                  <Route path="/faculty/classes" element={<ClassesAndRosters />} />
                  <Route path="/faculty/classes-rosters" element={<ClassesAndRosters />} />
                  <Route path="/students" element={<ClassesAndRosters />} />
                  <Route path="/grades" element={<GradeComputation />} />
                  <Route path="/attendance" element={<RoleAttendance />} />
                  <Route path="/reports" element={<Reports />} />
                  <Route path="/email-management" element={<EmailManagement />} />
                  <Route path="/faculty/audit-trail" element={<FacultyAuditTrail />} />
                  <Route path="/faculty/attendance-activity" element={<Navigate to="/attendance?tab=activity" replace />} />
                  <Route path="/faculty/profile" element={<FacultyProfile />} />
                  <Route path="/faculty/settings" element={<FacultySettings />} />
                </Route>

                {/* Biometric self-service also supports a Secretary's own linked
                    Student identity, including their own academic self-service. */}
                <Route element={<ProtectedRoute allowedRoles={['student', 'secretary']} />}>
                  <Route path="/student/attendance" element={<StudentAttendanceRoute />} />
                  <Route path="/student/attendance-logs" element={<StudentAttendanceLogsRoute />} />
                  <Route path="/student/face-registration" element={<StudentFaceRegistrationRoute />} />
                </Route>

                <Route element={<ProtectedRoute allowedRoles={['student', 'secretary']} />}>
                  <Route path="/student/dashboard" element={<StudentDashboardRoute />} />
                  <Route path="/student/classes" element={<StudentClassesRoute />} />
                  <Route path="/student/retention" element={<StudentRetentionRoute />} />
                  <Route path="/student/profile" element={<StudentProfileRoute />} />
                </Route>

                {/* DS19: old Dean setup links open the Superadmin page; the /superadmin guard sends a Dean home. */}
                <Route element={<ProtectedRoute allowedRoles={['admin', 'superadmin']} />}>
                  <Route path="/admin/terms" element={<Navigate to="/superadmin/terms" replace />} />
                  <Route path="/admin/rooms" element={<Navigate to="/superadmin/rooms" replace />} />
                  <Route path="/admin/classes" element={<Navigate to="/superadmin/classes" replace />} />
                  <Route path="/admin/course-catalog" element={<Navigate to="/superadmin/course-catalog" replace />} />
                  <Route path="/admin/academic-terms" element={<Navigate to="/superadmin/terms" replace />} />
                </Route>

                <Route element={<ProtectedRoute allowedRoles={['admin']} />}>
                  <Route path="/admin/people" element={<Navigate to="/" replace />} />
                  <Route path="/admin/faculty-invite" element={<FacultyInvitation />} />
                  <Route path="/admin/audit-trail" element={<DeanAuditTrail />} />
                  <Route path="/admin/faculty-approval" element={<Navigate to="/admin/faculty-invite" replace />} />
                  <Route path="/admin/retention-criteria" element={<Navigate to="/admin/reports" replace />} />
                  <Route path="/admin/reports" element={<DeanReports />} />
                  <Route path="/admin/grade-submissions" element={<GradeSubmissions />} />
                  <Route path="/admin/users" element={<Navigate to="/" replace />} />
                  <Route path="/admin/audit" element={<Navigate to="/admin/audit-trail" replace />} />
                  <Route path="/admin/profile" element={<DeanProfile />} />
                  <Route path="/admin/settings" element={<DeanSettings />} />
                  <Route path="/admin/rules" element={<Navigate to="/admin/settings" replace />} />
                </Route>

                <Route element={<ProtectedRoute allowedRoles={['superadmin']} />}>
                  <Route path="/superadmin" element={<Navigate to="/superadmin/overview" replace />} />
                  <Route path="/superadmin/overview" element={<SuperadminOverview />} />
                  <Route path="/superadmin/people" element={<PeopleAndAccounts />} />
                  <Route path="/superadmin/classes" element={<Classes />} />
                  <Route path="/superadmin/grade-submissions" element={<GradeSubmissions />} />
                  <Route path="/superadmin/course-catalog" element={<CourseCatalog />} />
                  <Route path="/superadmin/terms" element={<AcademicTerms />} />
                  <Route path="/superadmin/rooms" element={<Rooms />} />
                  <Route path="/superadmin/face-enrolments" element={<FaceEnrolmentFlags />} />
                  <Route path="/superadmin/face-flags" element={<Navigate to="/superadmin/face-enrolments" replace />} />
                  <Route path="/superadmin/audit-trail" element={<SuperadminAuditTrail />} />
                  <Route path="/superadmin/profile" element={<DeanProfile />} />
                  <Route path="/superadmin/settings" element={<DeanSettings />} />
                </Route>

                <Route element={<ProtectedRoute allowedRoles={['secretary']} />}>
                  <Route path="/secretary/start-session" element={<Navigate to="/secretary/attendance?startSession=1" replace />} />
                  <Route path="/secretary/attendance" element={<SecretaryAttendanceList />} />
                  <Route path="/secretary/override" element={<SecretaryOverrideRoute />} />
                  <Route path="/secretary/audit-trail" element={<SecretaryAuditTrail />} />
                  <Route path="/secretary/profile" element={<SecretaryProfile />} />
                  <Route path="/secretary/settings" element={<SecretarySettings />} />
                </Route>

                {/* Fallback route */}
                <Route path="*" element={<Navigate to="/" replace />} />
              </Route>
            </Route>
              </Routes>
              <FeedbackCenter />
              <ShowNamesDialog />
            </AppProvider>
          </RuntimeConfigProvider>
        </AuthProvider>
    </Router>
  );
}

export default App;
