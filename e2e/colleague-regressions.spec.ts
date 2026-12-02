import { test, expect, openSecretaryWorksheet, openAccountMenu } from './fixtures';
import type { Page } from '@playwright/test';

const course = {
  enrollmentId: '41', classId: '7', className: 'DENT-4', courseId: '2', courseCode: 'DENT401', courseName: 'Clinical Dentistry', units: 3,
  isClinical: true, semester: 'First', schoolYear: '2026-2027', yearLevel: 4, grade: null, percentage: null, retentionState: 'active',
  gradeComponents: null, remedial: null, clinicHoursCompleted: 0, dateEnrolled: null, isCurrent: true, isPast: false,
};

async function studentIdentity(page: Page) {
  await page.route('**/api/runtime-config', route => route.fulfill({ json: {
    status: 'ok', environment: 'test', providers: { identity: { password: { enabled: true }, google: { enabled: false }, development_mock: { enabled: false } }, email: { active: 'mailpit' }, biometrics: { active: 'disabled' }, location: { active: 'disabled' } },
    features: { student_auth_enabled: true, browser_attendance_prototype: false },
  } }));
  await page.route('**/api/auth/me', route => route.fulfill({ json: {
    user_id: 26, role: 'student', display_name: 'Real Student', login_email: 'student@bicol-u.edu.ph', authentication_source: 'password',
    student: { student_id: 26, student_number: 'REAL-26', status: 'active' },
  } }));
}

test('Student pending standing stays unresolved and past-only courses never become active', async ({ page }) => {
  await studentIdentity(page);
  let records: unknown[] = [course];
  await page.route('**/api/student/retention', route => route.fulfill({ json: { status: 'ok', retention: {
    currentSchoolYear: '2026-2027', records, atRiskCount: 0, midtermAtRiskCount: 0, hasPendingGrades: true,
  } } }));
  await page.goto('/student/retention');
  await expect(page.getByText('No grade yet', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Active standing · Cleared')).toHaveCount(0);
  await page.getByRole('tab', { name: /Remedial Exams/ }).click();
  await expect(page.getByText('Remedial requirements pending', { exact: true })).toBeVisible();
  await expect(page.getByText('No remedial exams required', { exact: true })).toHaveCount(0);
  records = [{ ...course, schoolYear: '2025-2026', isCurrent: false, isPast: true }];
  await page.reload();
  await expect(page.getByText('No courses enrolled for the active term.').filter({ visible: true }).first()).toBeVisible();
  await page.getByRole('tab', { name: /Past Courses/ }).click();
  await expect(page.getByText('DENT401', { exact: true }).filter({ visible: true }).first()).toBeVisible();
});

test('Student standing reads "Grades pending", not "No grade yet", once one current subject is graded', async ({ page }) => {
  await studentIdentity(page);
  await page.route('**/api/student/retention', route => route.fulfill({ json: { status: 'ok', retention: {
    currentSchoolYear: '2026-2027', atRiskCount: 0, midtermAtRiskCount: 0, hasPendingGrades: true,
    records: [{ ...course, grade: 1.75, percentage: 88.5 }, { ...course, enrollmentId: '42', courseCode: 'DENT402' }],
  } } }));
  await page.goto('/student/retention');
  await expect(page.getByText('Grades pending', { exact: true })).toBeVisible();
  await expect(page.getByText('Active standing · Cleared')).toHaveCount(0);
});

test('Student Classes reads canonical meetings including Sunday and avoids fabricating identity/year', async ({ page }) => {
  await studentIdentity(page);
  await page.route('**/api/student/classes', route => route.fulfill({ json: { status: 'ok', currentSchoolYear: '2027-2028', classes: [{
    ...course, schoolYear: '2027-2028', lecRoom: 'Old room (Mon 08:00 AM - 09:00 AM)', meetingsRecorded: true,
    meetings: [{ component: 'Lecture', day: 'Sun', room: 'New clinic', startTime: '13:00', endTime: '14:00' }, { component: 'Lecture', day: 'Tue', room: 'Clinic 2', startTime: '09:00', endTime: '10:00' }],
  }] } }));
  await page.goto('/student/classes');
  await expect(page.getByRole('tab', { name: /Current Classes \(S\.Y\. 2027–2028\)/ })).toBeVisible();
  await expect(page.getByText(/Sun 1:00 PM - 2:00 PM · New clinic; Tue 9:00 AM - 10:00 AM · Clinic 2/)).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('Mon 08:00 AM');
  await expect(page.getByRole('main')).not.toContainText('2023-2689-70869');
});

test('Student profile route and sidebar remain within Student self-service', async ({ page }) => {
  await studentIdentity(page);
  await page.goto('/student/profile');
  await expect(page).toHaveURL('/student/profile');
  await expect(page.getByRole('heading', { level: 1, name: 'My Profile' })).toBeVisible();
  await expect(page.locator('aside').getByRole('link', { name: /profile/i })).toHaveCount(0);
  await openAccountMenu(page);
  await expect(page.getByRole('link', { name: 'My profile', exact: true }).first()).toHaveAttribute('href', '/student/profile');
});

for (const viewport of [{ name: 'desktop', width: 1440, height: 1000 }, { name: 'phone', width: 390, height: 844 }]) {
  const phone = viewport.name === 'phone';

  test(`Student profile menu opens their own profile and the sidebar has no Profile link on ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await studentIdentity(page);
    await page.goto('/student/classes');
    await expect(page.locator('aside').getByRole('link', { name: /profile/i })).toHaveCount(0);
    const header = page.locator('header').nth(phone ? 0 : 1);
    await (phone ? header.getByTitle('Profile menu') : header.getByRole('button', { name: /Real Student/ })).click();
    const menuProfile = header.getByRole('link', { name: 'My profile', exact: true });
    await expect(menuProfile).toHaveAttribute('href', '/student/profile');
    await menuProfile.click();
    await expect(page).toHaveURL('/student/profile');
    await expect(page.getByRole('heading', { level: 1, name: 'My Profile', exact: true })).toBeVisible();
  });

  test(`linked Secretary switches to Student Dashboard and back with the same account on ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await studentIdentity(page);
    let identityReads = 0;
    await page.route('**/api/auth/me', route => {
      identityReads++;
      return route.fulfill({ json: {
        user_id: 26, role: 'secretary', display_name: 'Real Student', login_email: 'student@bicol-u.edu.ph', authentication_source: 'password',
        student: { student_id: 26, student_number: 'REAL-26', status: 'active' },
      } });
    });
    await page.route('**/api/student/dashboard**', route => route.fulfill({ json: {
      status: 'ok', student: { studentId: 26, studentNumber: 'REAL-26', name: 'Real Student', status: 'active', yearLevel: 4 },
      summary: { classCount: 0, gwa: null, attendanceRate: null, clinicalHoursCompleted: 0, retentionAlerts: 0 }, classes: [],
    } }));
    await page.route('**/api/secretary/profile', route => route.fulfill({ json: { status: 'ok', profile: {
      id: '26', name: 'Real Student', firstName: 'Real', lastName: 'Student', email: 'student@bicol-u.edu.ph', title: 'Class Secretary', assignedClassName: 'DENT-4', classroomName: 'Clinic',
    } } }));
    await page.goto('/');
    if (phone) await page.locator('header').first().getByRole('button').last().click();
    const toggle = page.locator('[aria-label="Account view"]');
    await toggle.getByRole('button', { name: 'Student', exact: true }).click();
    await expect(page).toHaveURL('/student/dashboard');
    await expect(page.getByRole('main')).toContainText('Welcome, Real Student!');
    if (phone) await page.locator('header').first().getByRole('button').last().click();
    await expect(toggle.getByRole('button', { name: 'Student', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await toggle.getByRole('link', { name: 'Secretary', exact: true }).click();
    await expect(page).toHaveURL('/secretary/attendance');
    const header = page.locator('header').nth(phone ? 0 : 1);
    const openProfile = () => (phone ? header.getByTitle('Profile menu') : header.getByRole('button', { name: /Real Student/ })).click();
    const closeProfile = async () => { // with styles on, the open menu's backdrop covers its own button, so click the backdrop to close
      const backdrop = page.locator('div.fixed.inset-0.z-40 >> visible=true');
      if (await backdrop.count()) await backdrop.first().click({ position: { x: 5, y: 5 } });
    };
    await openProfile();
    await expect(header.getByRole('link', { name: 'Switch to Student view', exact: true })).toHaveCount(0);
    await expect(header.getByRole('link', { name: 'Return to Secretary view', exact: true })).toHaveCount(0);
    await expect(header.getByRole('link', { name: 'My profile', exact: true })).toBeVisible();
    if (!phone) {
      await expect(header.getByTitle('Switch to Linked Student Self-Service')).toHaveCount(0);
      await expect(header.getByTitle('Return to Secretary Dashboard')).toHaveCount(0);
    }
    await closeProfile();
    if (phone) await page.locator('header').first().getByRole('button').last().click();
    await toggle.getByRole('button', { name: 'Student', exact: true }).click();
    await expect(page).toHaveURL('/student/dashboard');
    await expect(page.getByRole('main')).toContainText('Welcome, Real Student!');
    await expect(toggle.getByRole('button', { name: 'Student', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await openProfile();
    await expect(header.getByRole('link', { name: 'My profile', exact: true })).toHaveAttribute('href', '/secretary/profile');
    await expect(header.getByRole('link', { name: 'Switch to Student view', exact: true })).toHaveCount(0);
    await expect(header.getByRole('link', { name: 'Return to Secretary view', exact: true })).toHaveCount(0);
    if (!phone) {
      await expect(header.getByTitle('Switch to Linked Student Self-Service')).toHaveCount(0);
      await expect(header.getByTitle('Return to Secretary Dashboard')).toHaveCount(0);
    }
    await closeProfile();
    if (phone) await page.locator('header').first().getByRole('button').last().click();
    await toggle.getByRole('link', { name: 'Secretary', exact: true }).click();
    await expect(page).toHaveURL('/secretary/attendance');
    expect(identityReads).toBe(1);
    await page.goto('/student/profile');
    await expect(page).toHaveURL('/secretary/profile');
    await expect(page.getByRole('main')).toContainText('student@bicol-u.edu.ph');
  });

  test(`unlinked Secretary cannot open Student academic data on ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await studentIdentity(page);
    await page.route('**/api/auth/me', route => route.fulfill({ json: {
      user_id: 300, role: 'secretary', display_name: 'Unlinked Secretary', login_email: 'secretary@bicol-u.edu.ph', authentication_source: 'password',
    } }));
    const studentRequests: string[] = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/student/')) studentRequests.push(request.url());
    });
    await page.goto('/');
    if (phone) await page.locator('header').first().getByRole('button').last().click();
    await expect(page.locator('[aria-label="Account view"]').getByRole('button', { name: 'Student', exact: true })).toBeDisabled();
    for (const [path, title] of [['dashboard', 'Student Dashboard'], ['classes', 'My Classes'], ['retention', 'Retention Monitoring']]) {
      await page.goto(`/student/${path}?studentId=26`);
      await expect(page.getByRole('main').getByRole('heading', { name: `${title} unavailable`, exact: true })).toBeVisible();
    }
    expect(studentRequests).toEqual([]);
  });
}

test('future and unclassified enrollments remain visible outside current and past classes', async ({ page }) => {
  await studentIdentity(page);
  await page.route('**/api/student/classes', route => route.fulfill({ json: {
    status: 'ok', currentSchoolYear: '2026-2027', classes: [
      { ...course, courseCode: 'FUTURE', schoolYear: '2027-2028', isCurrent: false, isPast: false },
      { ...course, enrollmentId: '42', courseCode: 'UNKNOWN', schoolYear: '', isCurrent: false, isPast: false },
    ],
  } }));
  await page.goto('/student/classes');
  await expect(page.getByRole('heading', { name: 'Other School-Year Enrollments', exact: true })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'FUTURE' })).toContainText('S.Y. 2027–2028');
  await expect(page.getByRole('row').filter({ hasText: 'UNKNOWN' })).toContainText('Unavailable');
  await expect(page.getByRole('main')).toContainText('No active classes for S.Y. 2026–2027');
  await page.getByRole('tab', { name: /Archived Classes/ }).click();
  await expect(page.getByText('No archived classes found', { exact: true })).toBeVisible();
});

test('completed cost recovery is labelled passed rather than required', async ({ page }) => {
  await studentIdentity(page);
  await page.route('**/api/student/retention', route => route.fulfill({ json: { status: 'ok', retention: {
    currentSchoolYear: '2026-2027', records: [{ ...course, grade: 2.8, remedialProgression: { stage: 'cost_recovery_passed', attempts: [], passedAttempt: null } }], atRiskCount: 0, hasPendingGrades: false,
  } } }));
  await page.goto('/student/retention');
  await page.getByRole('tab', { name: /Remedial Exams/ }).click();
  await expect(page.getByText('Cost recovery passed · Course cleared.')).toBeVisible();
  await expect(page.getByText(/Cost recovery required \(Both/)).toHaveCount(0);
});

test('Secretary missing attendance is reachable for an exact session and writes only that target', async ({ page }) => {
  await page.route('**/api/secretary/profile', route => route.fulfill({ json: { status: 'ok', profile: { assignedClassName: 'DENT-4' } } }));
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user_id: 300, role: 'secretary', display_name: 'Secretary', login_email: 'secretary@bicol-u.edu.ph' } }));
  const session = { sessionId: '900', subjectCode: 'DENT401', className: 'DENT-4', classId: '7', date: '2026-10-03', sessionCode: 'SESSION-900', startedAt: '2026-10-03T01:00:00Z', status: 'ended' };
  const missing = { id: '', attendanceSessionId: '900', studentId: '42', studentNumber: 'REAL-42', studentName: 'Missing Student', date: session.date, subjectCode: session.subjectCode, status: '' };
  let payload: unknown;
  let saved = false;
  let cancelled = false;
  const pendingRequest = { id: '77', status: 'pending', studentId: '42', sessionId: '900', requestedStatus: 'present', studentName: 'Missing Student', decidedAt: null, decisionNote: null };
  await page.route('**/api/secretary/excused-requests**', route => {
    if (route.request().method() === 'DELETE') { cancelled = true; saved = false; return route.fulfill({ json: { status: 'ok' } }); }
    return route.fulfill({ json: { status: 'ok', requests: saved ? [pendingRequest] : [] } });
  });
  await page.route('**/api/secretary/attendance**', route => {
    if (route.request().method() === 'POST') {
      payload = route.request().postDataJSON();
      saved = true;
      return route.fulfill({ status: 201, json: { status: 'ok', requestId: '77', requestedStatus: 'present' } });
    }
    const selectedSession = new URL(route.request().url()).searchParams.get('sessionId');
    const records = selectedSession === '901' ? [{ ...missing, attendanceSessionId: '901' }]
      : selectedSession === '900' ? [missing]
        : [];
    return route.fulfill({ json: { status: 'ok', sessions: [session, { ...session, sessionId: '901', sessionCode: 'SESSION-901' }], records } });
  });
  await page.goto('/secretary/override?student=REAL-42&sessionId=900&date=2026-10-03');
  await expect(page).toHaveURL(/\/secretary\/attendance\?student=REAL-42&sessionId=900&date=2026-10-03$/);
  // The deep link carries the exact session/date/student; the grid opens first, then the worksheet.
  await openSecretaryWorksheet(page);
  await expect(page.getByLabel('Switch Session')).toHaveValue('900');
  const row = page.getByRole('row').filter({ hasText: 'Missing Student' });
  await expect(row).toContainText('Not recorded');
  await row.getByRole('button', { name: 'Mark' }).click();
  await expect(page.getByText('Your class Faculty must approve this before it counts.')).toBeVisible();
  // A first mark on an unrecorded student needs no reason.
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect.poll(() => payload).toMatchObject({ studentId: '42', sessionId: 900, status: 'present' });
  expect(payload).not.toHaveProperty('reason');
  // The official record stays unrecorded; the row shows the pending request instead.
  await expect(row).toContainText('Not recorded');
  await expect(row).toContainText('Present requested');
  await page.getByLabel('Switch Session').selectOption('901');
  await expect(row).toContainText('Not recorded');
  await expect(row).not.toContainText('Present requested');
  await page.getByLabel('Switch Session').selectOption('900');
  await expect(row).toContainText('Present requested');
  // Cancel goes through an in-app confirmation and clears the chip.
  await row.getByRole('button', { name: 'Cancel Request' }).click();
  await page.getByRole('button', { name: 'Yes, cancel' }).click();
  await expect.poll(() => cancelled).toBe(true);
  await expect(row).not.toContainText('Present requested');
  await expect(row.getByRole('button', { name: 'Mark' })).toBeVisible();
  await page.getByLabel('Switch Session').selectOption('');
  await expect(page.getByText('Choose a session to manage its attendance.')).toBeVisible();
  await expect(row).toHaveCount(0);
});

test('Secretary revoked sessions are hidden by default, revealed on request and view-only', async ({ page }) => {
  await page.route('**/api/secretary/profile', route => route.fulfill({ json: { status: 'ok', profile: { assignedClassName: 'DENT-4' } } }));
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user_id: 300, role: 'secretary', display_name: 'Secretary', login_email: 'secretary@bicol-u.edu.ph' } }));
  const base = { subjectCode: 'DENT401', classId: '7', date: '2026-10-03' };
  const sessions = [
    { ...base, sessionId: '900', sessionCode: 'SESSION-900', status: 'active' },
    { ...base, sessionId: '901', sessionCode: 'SESSION-901', status: 'revoked' },
  ];
  const record = { id: '501', attendanceSessionId: '901', studentId: '42', studentNumber: 'REAL-42', studentName: 'Revoked Student', date: base.date, subjectCode: base.subjectCode, status: 'present', verificationMethod: 'biometric' };
  await page.route('**/api/secretary/attendance**', route => {
    const selected = new URL(route.request().url()).searchParams.get('sessionId');
    return route.fulfill({ json: { status: 'ok', sessions, records: selected === '901' ? [record] : [] } });
  });
  await page.goto('/secretary/attendance');
  await openSecretaryWorksheet(page, base.date);
  const picker = page.getByLabel('Switch Session');
  await expect(picker).toHaveValue('900');
  await expect(picker.locator('option', { hasText: 'SESSION-901' })).toHaveCount(0);
  const revokedSwitch = page.getByRole('group', { name: 'Revoked sessions' });
  await expect(revokedSwitch.getByRole('button', { name: 'Hide' })).toHaveAttribute('aria-pressed', 'true');
  await revokedSwitch.getByRole('button', { name: 'Show (1)' }).click();
  await expect(picker.locator('option', { hasText: 'SESSION-901' })).toContainText('(revoked)');
  await picker.selectOption('901');
  const row = page.getByRole('row').filter({ hasText: 'Revoked Student' });
  await expect(row).toContainText('present');
  await expect(page.getByText('Session revoked', { exact: true })).toBeVisible();
  await expect(page.getByText('Revoked sessions cannot be overridden.')).toBeVisible();
  await expect(row).toContainText('View-only');
  await expect(page.getByRole('button', { name: 'Override', exact: true })).toHaveCount(0);
  await revokedSwitch.getByRole('button', { name: 'Hide' }).click();
  // Hiding the revoked session returns to the active one the roll call opens on.
  await expect(picker).toHaveValue('900');
  await expect(row).toHaveCount(0);
});


test('Student Midterm Advisory flags only fully graded 2.5-or-worse midterms and says when scores are still missing', async ({ page }) => {
  await studentIdentity(page);
  await page.route('**/api/student/retention', route => route.fulfill({ json: { status: 'ok', retention: {
    currentSchoolYear: '2026-2027', records: [
      { ...course, midtermEvaluation: { complete: true, percentage: 80, grade: 2.7, isAtRisk: true, gradedCount: 3, totalCount: 3 } },
      { ...course, enrollmentId: '42', courseCode: 'NO-DATA', midtermEvaluation: { complete: false, percentage: null, grade: null, isAtRisk: false, gradedCount: 1, totalCount: 3 } },
    ], atRiskCount: 0, midtermAtRiskCount: 1, hasPendingGrades: true,
  } } }));
  await page.goto('/student/retention');
  await page.getByRole('tab', { name: /Midterm Advisory/ }).click();
  const row = page.getByRole('row').filter({ hasText: 'DENT401' });
  await expect(row).toContainText('At risk · Midterm');
  await expect(row).not.toContainText('projection');
  await expect(page.getByRole('row').filter({ hasText: 'NO-DATA' })).toHaveCount(0);
  await expect(page.getByText('Waiting for all midterm scores in NO-DATA (1 of 3 graded).', { exact: true })).toBeVisible();
  await expect(page.getByText('Remedial exams are not held at midterm.', { exact: false })).toBeVisible();
});

test('Secretary correction uses a fresh reason, preserves failures for retry, and blocks refresh while saving', async ({ page }) => {
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user_id: 300, role: 'secretary', display_name: 'Secretary', login_email: 'secretary@bicol-u.edu.ph' } }));
  await page.route('**/api/secretary/profile', route => route.fulfill({ json: { status: 'ok', profile: { assignedClassName: 'DENT-4' } } }));
  const record = { id: '501', attendanceSessionId: '900', studentId: '42', studentNumber: 'REAL-42', studentName: 'Correction Student', date: '2026-10-03', subjectCode: 'DENT401', status: 'present', overrideReason: 'A previous reason', verificationMethod: 'biometric' };
  let writing = false;
  const payloads: unknown[] = [];
  let release: (() => void) | undefined;
  await page.route('**/api/secretary/attendance**', async route => {
    if (route.request().method() === 'POST') {
      payloads.push(route.request().postDataJSON());
      if (payloads.length === 1) {
        writing = true;
        await new Promise<void>(resolve => { release = resolve; });
        writing = false;
        return route.fulfill({ status: 503, json: { status: 'error', message: 'Temporary save failure.' } });
      }
      return route.fulfill({ status: 201, json: { status: 'ok', requestId: '77', requestedStatus: 'late' } });
    }
    return route.fulfill({ json: { status: 'ok', records: [record], sessions: [{ sessionId: '900', subjectCode: 'DENT401', date: '2026-10-03', sessionCode: 'SESSION-900', status: 'active' }] } });
  });
  await page.goto('/secretary/attendance');
  await openSecretaryWorksheet(page, '2026-10-03');
  await page.getByRole('row').filter({ hasText: 'Correction Student' }).getByRole('button', { name: 'Override' }).click();
  await expect(page.locator('textarea')).toHaveValue('');
  await page.locator('textarea').fill('New verified correction reason');
  await expect(page.getByRole('button', { name: 'Send for approval' })).toBeDisabled();
  expect(payloads).toEqual([]);
  await page.getByRole('button', { name: 'Late', exact: true }).click();
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect.poll(() => writing).toBe(true);
  await expect(page.getByRole('button', { name: 'Refresh attendance worksheet', exact: true })).toBeDisabled();
  release?.();
  await expect(page.getByRole('main').getByText('Service is temporarily unavailable. Try again later.', { exact: true })).toBeVisible();
  await expect(page.locator('textarea')).toHaveValue('New verified correction reason');
  await expect(page.getByRole('button', { name: 'Send for approval' })).toBeEnabled();
  const row = page.getByRole('row').filter({ hasText: 'Correction Student' });
  await expect(row).toContainText('present');
  await expect(page.getByText('Request sent to your class Faculty for approval.', { exact: true })).toHaveCount(0);
  const expected = { studentId: '42', recordId: '501', sessionId: 900, date: '2026-10-03', status: 'late', reason: 'New verified correction reason' };
  expect(payloads).toEqual([expected]);
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByRole('main').getByText('Request sent to your class Faculty for approval.', { exact: true })).toBeVisible();
  await expect(row).toContainText('present'); // the official record is unchanged until Faculty approve
  await expect(page.getByRole('heading', { name: 'Request Attendance Change', exact: true })).toHaveCount(0);
  expect(payloads).toEqual([expected, expected]);
});

for (const boundary of [
  { action: 'override', length: 8, limit: 500 }, { action: 'override', length: 500, limit: 500 },
  { action: 'excused', length: 8, limit: 500 }, { action: 'excused', length: 500, limit: 500 },
]) {
  test(`Secretary ${boundary.action} accepts ${boundary.length} characters and rejects a short reason`, async ({ page }) => {
    await page.route('**/api/auth/me', route => route.fulfill({ json: { user_id: 300, role: 'secretary', display_name: 'Secretary', login_email: 'secretary@bicol-u.edu.ph' } }));
    await page.route('**/api/secretary/profile', route => route.fulfill({ json: { status: 'ok', profile: { assignedClassName: 'DENT-4' } } }));
    const record = { id: '501', attendanceSessionId: '900', studentId: '42', studentNumber: 'REAL-42', studentName: 'Boundary Student',
      date: '2026-10-03', subjectCode: 'DENT401', status: 'absent', verificationMethod: 'system_resolution' };
    const overrides: unknown[] = [];
    const requests: unknown[] = [];
    await page.route('**/api/secretary/attendance**', route => {
      if (route.request().method() === 'POST') {
        overrides.push(route.request().postDataJSON());
        return route.fulfill({ status: 201, json: { status: 'ok', requestId: '77', requestedStatus: 'present' } });
      }
      return route.fulfill({ json: { status: 'ok', records: [record], sessions: [{ sessionId: '900', subjectCode: 'DENT401', date: '2026-10-03', sessionCode: 'SESSION-900', status: 'active' }] } });
    });
    await page.route('**/api/secretary/excused-requests', route => {
      if (route.request().method() !== 'POST') return route.fulfill({ json: { status: 'ok', requests: [] } });
      requests.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { status: 'ok', message: 'Excused request sent to Faculty for approval.' } });
    });
    await page.goto('/secretary/attendance');
    await openSecretaryWorksheet(page, '2026-10-03');
    const row = page.getByRole('row').filter({ hasText: 'Boundary Student' });
    await row.getByRole('button', { name: 'Override', exact: true }).click();
    await page.getByRole('button', { name: boundary.action === 'excused' ? 'Excused' : 'Present', exact: true }).click();
    const reason = page.locator('textarea');
    const submit = page.getByRole('button', { name: 'Send for approval', exact: true });
    await expect(reason).toHaveAttribute('maxlength', String(boundary.limit));
    await reason.fill('1234567');
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(page.getByText('Provide a reason of 8–500 characters.', { exact: true })).toBeVisible();
    expect(overrides).toEqual([]);
    expect(requests).toEqual([]);
    const text = 'R'.repeat(boundary.length);
    await reason.fill(text);
    await submit.click();
    if (boundary.action === 'excused') {
      await expect(page.getByRole('main').getByText('Excused request sent to Faculty for approval.', { exact: true })).toBeVisible();
      expect(requests).toEqual([{ studentId: '42', recordId: '501', sessionId: 900, reason: text }]);
      expect(overrides).toEqual([]);
      await expect(row).toContainText('absent');
    } else {
      await expect(page.getByRole('main').getByText('Request sent to your class Faculty for approval.', { exact: true })).toBeVisible();
      expect(overrides).toEqual([{ studentId: '42', recordId: '501', sessionId: 900, date: '2026-10-03', status: 'present', reason: text }]);
      expect(requests).toEqual([]);
      await expect(row).toContainText('absent');
    }
  });
}

test('Student academic details remain available in Classes and Dashboard', async ({ page }) => {
  await studentIdentity(page);
  const gradedCourse = { ...course, grade: 2.8, percentage: 80.5, clinicHoursCompleted: 14, retentionState: 'remedial' };
  await page.route('**/api/student/classes', route => route.fulfill({ json: { status: 'ok', currentSchoolYear: '2026-2027', classes: [gradedCourse] } }));
  await page.route('**/api/student/dashboard**', route => route.fulfill({ json: { status: 'ok', currentSchoolYear: '2026-2027', student: { name: 'Real Student', studentNumber: 'REAL-26' }, summary: { classCount: 1, gwa: 2.8, attendanceRate: null, clinicalHoursCompleted: 14, retentionAlerts: 1 }, classes: [gradedCourse] } }));
  await page.goto('/student/classes');
  await expect(page.getByText('Grade:', { exact: true }).locator('..')).toContainText('2.8');
  await expect(page.getByText('14 hrs', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Clinical Hours', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Remedial', { exact: true })).toBeVisible();
  await expect(page.getByRole('main')).toContainText('Retention standing warning');
  await page.goto('/student/dashboard');
  await expect(page.getByText('Enrolled Classes', { exact: true })).toBeVisible();
  await expect(page.getByText('Attendance Rate', { exact: true })).toBeVisible();
  await expect(page.getByText('Retention Alerts', { exact: true })).toBeVisible();
  await expect(page.getByText('Overall Grade', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Clinical Hours', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('columnheader', { name: 'Score %', exact: true })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'DENT401' })).toContainText('80.5%');
});

test('Remedial work is separated from completed and historical courses', async ({ page }) => {
  await studentIdentity(page);
  const pending = { stage: 'attempt_1_pending', attempts: [{ attemptNumber: 1, scheduledDate: '2026-10-05', outcome: 'pending', percentage: null }], passedAttempt: null };
  const completed = { stage: 'passed', attempts: [{ attemptNumber: 1, scheduledDate: '2026-09-30', outcome: 'passed', percentage: 65 }], passedAttempt: 1 };
  await page.route('**/api/student/retention', route => route.fulfill({ json: { status: 'ok', retention: {
    currentSchoolYear: '2026-2027', records: [{ ...course, grade: 2.8, retentionState: 'remedial', remedialProgression: pending }, { ...course, enrollmentId: '42', courseCode: 'DONE', retentionState: 'cleared', remedialProgression: completed }, { ...course, enrollmentId: '43', courseCode: 'PAST', isCurrent: false, isPast: true, schoolYear: '2025-2026', remedialProgression: pending }], atRiskCount: 1, hasPendingGrades: true,
  } } }));
  await page.goto('/student/retention');
  const assignedRow = page.getByRole('row').filter({ hasText: 'DENT401' });
  await expect(assignedRow.getByRole('cell').nth(2)).toContainText('2.8');
  await expect(assignedRow.getByRole('cell').nth(3)).toContainText('Deficient');
  await expect(assignedRow.getByRole('button', { name: 'View exam', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: /Remedial Exams/ }).click();
  await expect(page.getByRole('heading', { name: 'Active Remediation', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Completed / Historical Remediation', exact: true })).toBeVisible();
  const codes = await page.getByRole('main').locator('span.font-mono').allTextContents();
  expect(codes.filter(code => ['DENT401', 'DONE', 'PAST'].includes(code.trim())).map(code => code.trim())).toEqual(['DENT401', 'DONE', 'PAST']);
  await expect(page.getByText('Passed Exam Date')).toBeVisible();
  await expect(page.getByText('Exam Date: 2026-09-30', { exact: true })).toBeVisible();
});

test('Faculty Midterm Watchlist uses the server flag and drops courses once a final grade or remedial record exists', async ({ page }) => {
  const base = { studentId: '42', classId: '77', className: 'DENT-A', subjectCode: 'DENT401', schoolYear: '2026-2027', state: 'active', gwa: null, percentage: null, midtermComplete: true, midtermAtRisk: false };
  await page.route('**/api/faculty/retention', route => route.fulfill({ json: { status: 'ok', currentSchoolYear: '2026-2027', retention: [
    { ...base, enrollmentId: '991', studentNumber: 'LOW-42', studentName: 'Failing Midterm', midtermPercentage: 60, midtermAtRisk: true },
    { ...base, enrollmentId: '992', studentId: '43', studentNumber: 'HIGH-43', studentName: 'Strong Midterm', midtermPercentage: 92 },
    { ...base, enrollmentId: '993', studentId: '44', studentNumber: 'DONE-44', studentName: 'Final Graded', midtermPercentage: 60, gwa: 2.0 },
    { ...base, enrollmentId: '994', studentId: '45', studentNumber: 'REM-45', studentName: 'Remedial Started', midtermPercentage: 60,
      remedialProgression: { stage: 'attempt_1_pending', attempts: [], passedAttempt: null } },
  ] } }));
  await page.goto('/retention');
  await page.getByRole('tab', { name: /At-Risk Students/ }).click();
  await expect(page.getByRole('heading', { name: 'At-Risk Students', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Show at-risk only/ })).toHaveAttribute('aria-pressed', 'true');
  const failing = page.getByRole('row').filter({ hasText: 'Failing Midterm' });
  await expect(failing).toBeVisible();
  await expect(failing).toContainText('At risk');
  await expect(page.getByRole('row').filter({ hasText: 'Strong Midterm' })).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: 'Final graded' })).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: 'Remedial Started' })).toHaveCount(0);
  await page.getByRole('button', { name: /Show at-risk only/ }).click();
  const strong = page.getByRole('row').filter({ hasText: 'Strong Midterm' });
  await expect(strong).toBeVisible();
  await expect(strong).not.toContainText('At risk');
  await expect(page.getByRole('row').filter({ hasText: 'Final graded' })).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: 'Remedial Started' })).toHaveCount(0);
  await page.getByRole('tab', { name: /^Retention Status\s*\d*$/ }).click();
  await expect(page.getByRole('columnheader', { name: 'Risk', exact: true })).toHaveCount(0);
});


for (const enabled of [true, false]) {
  test(`Development Classes prototype requires current runtime provenance (${enabled ? 'enabled' : 'disabled'})`, async ({ page }) => {
    await page.route('**/api/auth/me', route => route.fulfill({ json: { user_id: 101, role: 'student', display_name: 'Mock Student', login_email: 'sample@bicol-u.edu.ph', authentication_source: 'development_mock' } }));
    await page.route('**/api/runtime-config', route => route.fulfill({ json: {
      status: 'ok', environment: 'test', providers: { identity: { password: { enabled: true }, google: { enabled: false }, development_mock: { enabled } }, email: { active: 'mailpit' }, biometrics: { active: 'disabled' }, location: { active: 'disabled' } },
      features: { student_auth_enabled: true, browser_attendance_prototype: false },
    } }));
    const academicReads: string[] = [];
    await page.route('**/api/student/classes', route => { academicReads.push(route.request().url()); return route.fulfill({ status: 500, json: { message: 'Prototype must not use authoritative API' } }); });
    await page.goto('/student/classes');
    if (enabled) {
      await expect(page.getByText('Development-only Classes prototype', { exact: false })).toBeVisible();
    } else {
      await expect(page.getByRole('heading', { name: 'My Classes unavailable' })).toBeVisible();
      await expect(page.getByText('Development-only Classes prototype', { exact: false })).toHaveCount(0);
    }
    await page.route('**/api/student/retention', route => { academicReads.push(route.request().url()); return route.fulfill({ status: 500, json: { message: 'Prototype must not use authoritative API' } }); });
    await page.goto('/student/retention');
    if (enabled) {
      await expect(page.getByText('Development-only Retention prototype', { exact: false })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: 'Sample Grade' })).toBeVisible();
      await expect(page.getByText('No sample courses available.', { exact: true }).filter({ visible: true }).first()).toBeVisible();
      await expect(page.getByRole('row')).toHaveCount(2);
    } else {
      await expect(page.getByRole('heading', { name: 'Retention Monitoring unavailable' })).toBeVisible();
      await expect(page.getByText('Development-only Retention prototype', { exact: false })).toHaveCount(0);
    }
    expect(academicReads).toEqual([]);
  });
}
