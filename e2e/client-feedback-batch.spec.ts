import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import { makeClassListPdf } from './officialClassListPdf';

async function loginAsFaculty(page: Page) {
  await page.goto('/login');
  await page.locator('input[inputmode="email"]').fill('fixture.faculty@bicol-u.edu.ph');
  await page.locator('input[type="password"]').fill('FixturePassword123!');
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL('/');
}

async function studentIdentity(page: Page) {
  await page.route('**/api/runtime-config', route => route.fulfill({
    json: {
      status: 'ok',
      environment: 'test',
      providers: {
        identity: { password: { enabled: true }, google: { enabled: false }, development_mock: { enabled: false } },
        email: { active: 'mailpit' },
        biometrics: { active: 'disabled' },
        location: { active: 'disabled' },
      },
      features: { student_auth_enabled: true, browser_attendance_prototype: false },
    },
  }));
  await page.route('**/api/auth/me', route => route.fulfill({
    json: {
      user_id: 26,
      role: 'student',
      display_name: 'Real Student',
      login_email: 'student@bicol-u.edu.ph',
      authentication_source: 'password',
      student: { student_id: 26, student_number: 'REAL-26', status: 'active' },
    },
  }));
}

test('Item 1: Roster import preview sorts unticked/flagged/error rows to top after Select all students and resets scrollTop to 0', async ({ page }) => {
  const pdf = await makeClassListPdf(page, {
    ay: '2099-2100',
    semester: '1st Semester',
    code: 'TEST101',
    section: 'A',
    title: 'Fixture Course',
    year: '4th Year',
    lectureUnits: '2.0',
    labUnits: '0.0',
    schedules: ['Mon (09:00 AM - 11:00 AM) | Lecture | Room 101'],
    students: [
      { id: '2099-0001-00001', name: 'Reyes, Ben', email: 'ben1@bicol-u.edu.ph' },
      { id: '2099-0001-00002', name: 'Cruz, Clara', email: 'clara2@bicol-u.edu.ph' },
      { id: '2099-0001-00003', name: 'Diaz, Diego', email: 'diego3@bicol-u.edu.ph' },
      { id: '2099-0001-00004', name: 'Flores, Elena', email: 'elena4@bicol-u.edu.ph' },
      { id: '2099-0001-00005', name: 'Dela Cruz, Ana Maria Santos', email: 'ana5@bicol-u.edu.ph' },
      { id: '2099-0001-00006', name: 'Lopez, Nina', email: 'No University Email' },
    ],
  });

  const targetClass = {
    id: '11', csId: 11, csName: 'TEST101 - A', courseId: 1, courseCode: 'TEST101',
    courseName: 'Fixture Course', schoolYear: '2099-2100', semester: '1ST',
    yearLevel: 4, block: 'A', schedule: '', enrolledCount: 0,
    instructorName: 'Fixture Faculty', status: 'Active',
  };
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/login') return json({ type: 'direct_login', access_token: 'fixture-token' });
    if (path === '/api/auth/me') return json({ id: 200, login_email: 'fixture.faculty@bicol-u.edu.ph', display_name: 'Fixture Faculty', role: 'faculty' });
    if (path === '/api/faculty/classes') {
      return json({
        status: 'ok',
        currentSchoolYear: '2099-2100',
        academicTerms: [{ id: 5, schoolYear: '2099-2100', semester: '1ST', startDate: '2099-06-01', endDate: '2099-10-31', classCount: 1 }],
        classes: [targetClass],
      });
    }
    if (path === '/api/faculty/courses') return json({ status: 'ok', courses: [] });
    if (path === '/api/faculty/students') return json([]);
    if (path === '/api/faculty/classes/available-students') {
      return json({
        status: 'ok',
        students: [
          { id: '101', studentId: '2099-0001-00001', name: 'Reyes, Ben', email: 'ben1@bicol-u.edu.ph', status: 'active', yearLevel: 4 },
          { id: '102', studentId: '2099-0001-00002', name: 'Cruz, Clara', email: 'clara2@bicol-u.edu.ph', status: 'active', yearLevel: 4 },
          { id: '103', studentId: '2099-0001-00003', name: 'Diaz, Diego', email: 'diego3@bicol-u.edu.ph', status: 'active', yearLevel: 4 },
          { id: '104', studentId: '2099-0001-00004', name: 'Flores, Elena', email: 'elena4@bicol-u.edu.ph', status: 'active', yearLevel: 4 },
          { id: '105', studentId: '2099-0001-00005', name: 'Dela Cruz, Ana Maria Santos', email: 'ana5@bicol-u.edu.ph', status: 'active', yearLevel: 4 },
        ],
      });
    }
    return route.fallback();
  });

  await loginAsFaculty(page);
  await page.locator('a[href="/classes"]').click();
  await page.getByRole('button', { name: 'Import class and roster', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Import Class and Roster', exact: true })).toBeVisible();

  await page.getByLabel('Class list or student roster file').setInputFiles({
    name: 'official-class-list.pdf',
    mimeType: 'application/pdf',
    buffer: pdf,
  });
  await page.getByText('Extracting and analyzing registrar student records...').waitFor({ state: 'hidden' });

  const previewTable = page.getByRole('table', { name: 'Student roster preview' });
  await expect(previewTable).toBeVisible();

  await previewTable.evaluate(el => { el.scrollTop = 240; });
  await page.getByRole('button', { name: 'Select all matched' }).click();

  const scrollTop = await previewTable.evaluate(el => el.scrollTop);
  expect(scrollTop).toBe(0);

  const rows = previewTable.getByRole('row');
  await expect(rows.nth(0)).toContainText('2099-0001-00006');
  await expect(rows.nth(1)).toContainText('2099-0001-00001');
});

test('Item 2: Student Retention Monitoring shows Midterm % on submitted periods course, dash on submitted overall course, and View exam in Actions column (desktop & mobile)', async ({ page }) => {
  await studentIdentity(page);
  await page.route('**/api/student/retention', route => route.fulfill({
    json: {
      status: 'ok',
      retention: {
        currentSchoolYear: '2026-2027',
        atRiskCount: 1,
        midtermAtRiskCount: 0,
        hasPendingGrades: false,
        records: [
          {
            enrollmentId: '101',
            classId: '11',
            className: 'DENT-4',
            courseId: '2',
            courseCode: 'DENT401',
            courseName: 'Periods Submitted Course',
            units: 3,
            isClinical: true,
            schoolYear: '2026-2027',
            semester: 'First',
            yearLevel: 4,
            isCurrent: true,
            isPast: false,
            grade: 2.8,
            percentage: 71.5,
            retentionState: 'remedial',
            gradeComponents: null,
            remedial: null,
            dateEnrolled: null,
            midtermEvaluation: {
              published: false,
              isAtRisk: false,
              complete: true,
              percentage: 74.25,
              rawPercentage: 74.25,
              grade: 2.7,
              gradedCount: 2,
              totalCount: 2,
            },
            remedialProgression: {
              stage: 'attempt_1_pending',
              attempts: [{ attemptNumber: 1, scheduledDate: '2026-10-05', outcome: 'pending', percentage: null }],
              passedAttempt: null,
            },
          },
          {
            enrollmentId: '102',
            classId: '12',
            className: 'DENT-4',
            courseId: '3',
            courseCode: 'DENT402',
            courseName: 'Overall Submitted Course',
            units: 3,
            isClinical: false,
            schoolYear: '2026-2027',
            semester: 'First',
            yearLevel: 4,
            isCurrent: true,
            isPast: false,
            grade: 1.5,
            percentage: 91.0,
            retentionState: 'cleared',
            gradeComponents: null,
            remedial: null,
            dateEnrolled: null,
            midtermEvaluation: {
              published: false,
              isAtRisk: false,
              complete: false,
              percentage: null,
            },
            remedialProgression: null,
          },
        ],
      },
    },
  }));

  // Desktop viewport
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/student/retention');

  const headers = page.locator('table thead th');
  await expect(headers).toHaveText(['Course', 'Midterm', 'Final Grade', 'Standing', 'Actions']);

  const periodsRow = page.getByRole('row').filter({ hasText: 'DENT401' });
  await expect(periodsRow.getByRole('cell').nth(1)).toContainText('74.3%');
  await expect(periodsRow.getByRole('cell').nth(4).getByRole('button', { name: 'View exam', exact: true })).toBeVisible();

  const overallRow = page.getByRole('row').filter({ hasText: 'DENT402' });
  await expect(overallRow.getByRole('cell').nth(1)).toHaveText('—');
  await expect(overallRow.getByRole('cell').nth(4)).toHaveText('—');

  // Mobile 393 viewport
  await page.setViewportSize({ width: 393, height: 852 });
  const mobileCard = page.locator('article').filter({ hasText: 'DENT401' });
  await expect(mobileCard.getByRole('button', { name: 'View exam', exact: true })).toBeVisible();
});

test('Items 3 & 4: Attendance Current Session hides Edit for active session, shows it for scheduled, and roll-call toolbar places filters left of bulk button', async ({ page }) => {
  let sessionStatus: 'active' | 'scheduled' = 'active';
  const manilaParts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: string) => manilaParts.find(item => item.type === type)?.value ?? '';
  const manilaToday = `${part('year')}-${part('month')}-${part('day')}`;

  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/login') return json({ type: 'direct_login', access_token: 'fixture-token' });
    if (path === '/api/auth/me') return json({ id: 200, login_email: 'fixture.faculty@bicol-u.edu.ph', display_name: 'Fixture Faculty', role: 'faculty' });
    if (path === '/api/faculty/classes') {
      return json({
        status: 'ok',
        currentSchoolYear: '2026-2027',
        classes: [{
          id: '1', csId: 1, csName: 'CLIN401 - Section A', courseId: 1, courseCode: 'CLIN401',
          courseName: 'Clinical Dentistry', schoolYear: '2026-2027', semester: '1ST',
          yearLevel: 4, block: 'A', schedule: 'MWF 8:00 AM', enrolledCount: 1,
          instructorName: 'Fixture Faculty', status: 'Active',
        }],
      });
    }
    if (path === '/api/faculty/attendance/session/update' && route.request().method() === 'POST') {
      return json({ status: 'error', code: 'ATTENDANCE_SESSION_NOT_EDITABLE', message: 'Only scheduled sessions can be edited.' }, 409);
    }
    if (path === '/api/faculty/attendance') {
      const sessionDate = sessionStatus === 'scheduled' ? '2099-10-02' : manilaToday;
      const sessionObj = {
        sessionId: '55',
        classId: '1',
        sessionCode: 'CS1-20261010-123456',
        status: sessionStatus,
        sessionDate,
        openingTime: '08:00',
        presentCutoff: '08:15',
        lateCutoff: '08:30',
        classEndTime: '11:00',
        room: 'Room 101',
        geofenceEnabled: false,
        biometricRequired: false,
      };
      return json({
        status: 'ok',
        worksheet: {
          classSection: { id: '1', name: 'CLIN401 - Section A', block: 'A', semester: '1ST', schoolYear: '2026-2027', status: 'Active' },
          course: { id: 1, code: 'CLIN401', name: 'Clinical Dentistry', units: 3 },
          date: manilaToday,
          attendanceSession: sessionObj,
          attendanceSessions: [sessionObj],
          pendingSessions: sessionStatus === 'scheduled' ? [sessionObj] : [],
          managedSessions: [sessionObj],
          roster: [{
            id: null,
            enrollmentId: '101',
            studentId: '10',
            studentNumber: '2026-0010',
            studentName: 'Alice Green',
            date: manilaToday,
            sessionCode: null,
            attendanceSessionId: null,
            status: null,
            verificationMethod: null,
            timeRecorded: null,
            overrideReason: null,
            overrideAt: null,
          }],
        },
      });
    }
    return route.fallback();
  });

  await page.setViewportSize({ width: 1280, height: 800 });
  await loginAsFaculty(page);
  await page.goto('/attendance');
  await page.getByRole('button', { name: 'View attendance', exact: true }).click();

  // Item 4: Overridden & Recorded by selects are to the left of Mark all unrecorded as present
  const overriddenSelect = page.getByLabel('Overridden', { exact: true });
  const recordedBySelect = page.getByLabel('Recorded by', { exact: true });
  const bulkButton = page.getByRole('button', { name: 'Mark all unrecorded as present', exact: true });
  await expect(overriddenSelect).toBeVisible();
  await expect(recordedBySelect).toBeVisible();
  await expect(bulkButton).toBeVisible();

  const overriddenBox = await overriddenSelect.boundingBox();
  const recordedByBox = await recordedBySelect.boundingBox();
  const bulkBox = await bulkButton.boundingBox();
  expect(overriddenBox).not.toBeNull();
  expect(recordedByBox).not.toBeNull();
  expect(bulkBox).not.toBeNull();
  expect(overriddenBox!.x + overriddenBox!.width).toBeLessThan(bulkBox!.x);
  expect(recordedByBox!.x + recordedByBox!.width).toBeLessThan(bulkBox!.x);

  // Item 3: Active session hides Edit session parameters in Current Session tab while keeping End session and Revoke
  await page.getByRole('button', { name: 'Sessions', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End session', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Revoke', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit session parameters', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Switch to scheduled session, open Upcoming Sessions -> Edit, and verify 409 guard locks modal
  sessionStatus = 'scheduled';
  await page.reload();
  await page.getByRole('button', { name: 'View attendance', exact: true }).click();
  await page.getByRole('button', { name: 'Sessions', exact: true }).click();
  await page.getByRole('button', { name: /Upcoming Sessions/i }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('checkbox', { name: /Face biometric/i }).check();
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Only scheduled sessions can be edited.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled();
});

test('Item 5: Create Assessment modal fetches GET /api/faculty/attendance/sessions?csId=... and shows live ended sessions when attendanceRecords is empty', async ({ page }) => {
  const sessionRequests: string[] = [];

  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/login') return json({ type: 'direct_login', access_token: 'fixture-token' });
    if (path === '/api/auth/me') return json({ id: 200, login_email: 'fixture.faculty@bicol-u.edu.ph', display_name: 'Fixture Faculty', role: 'faculty' });
    if (path === '/api/faculty/classes') {
      return json({
        status: 'ok',
        currentSchoolYear: '2026-2027',
        classes: [{
          id: '49', csId: 49, csName: 'DENT401 - A', courseId: 1, courseCode: 'DENT401',
          courseName: 'Operative Dentistry', schoolYear: '2026-2027', semester: '1ST',
          yearLevel: 4, block: 'A', schedule: 'MWF 8:00 AM', enrolledCount: 1,
          instructorName: 'Fixture Faculty', status: 'Active',
        }],
      });
    }
    if (path === '/api/faculty/students') return json([]);
    if (path === '/api/faculty/grading-config') {
      return json({
        status: 'ok',
        configuration: {
          schemaMode: 'overall',
          passingPercentage: 75,
          categories: [{ id: 1, name: 'Quizzes', weight: 100, period: 'Overall', isAttendance: false }],
        },
      });
    }
    if (path === '/api/faculty/assessments') return json({ status: 'ok', assessments: [] });
    if (path === '/api/faculty/attendance/sessions') {
      sessionRequests.push(url.searchParams.get('csId') ?? '');
      return json({
        status: 'ok',
        sessions: [{
          sessionId: '42',
          classId: '49',
          date: '2026-11-28',
          sessionCode: 'CS49-20261128-896681',
          status: 'ended',
          openingTime: '23:12:00',
          classEndTime: '05:27:00',
        }],
      });
    }
    return route.fallback();
  });

  await loginAsFaculty(page);
  await page.goto('/grades');
  await page.getByRole('tab', { name: 'Assessments Manager' }).click();
  await page.getByRole('button', { name: 'Add assessment', exact: true }).first().click();

  await expect.poll(() => sessionRequests).toContain('49');

  await page.getByRole('button', { name: /Transmutation/i }).click();
  const transmutationCheckbox = page.getByLabel('Enable attendance-linked transmutation');
  if (!(await transmutationCheckbox.isChecked())) {
    await transmutationCheckbox.check();
  }

  const dateSelect = page.getByLabel('Attendance Session Date (optional)');
  await expect(dateSelect).toBeVisible();
  await dateSelect.selectOption('2026-11-28');

  const codeSelect = page.getByLabel('Attendance Session Code (optional)');
  await expect(codeSelect).toBeVisible();
  await expect(codeSelect.locator('option', { hasText: 'CS49-20261128-896681' })).toHaveCount(1);
});
