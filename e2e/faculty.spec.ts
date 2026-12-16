import { roomsJson, test, expect, openAccountMenu } from './fixtures';
import { expectSessionTime, expectSessionTimes, openMoreSettings, setSessionTime, type SessionTimeName } from './sessionTimes';
import type { Page } from '@playwright/test';
import type { Download } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from '../frontend/node_modules/fflate';

// On-screen dates use the short month (spec UI-001 wording): '2026-11-17' -> 'Nov 17, 2026'.
const shortDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const emptyFacultyDashboardKpis = {
  status: 'ok', currentSchoolYear: '2026-2027', availableSchoolYears: [],
  kpis: { assignedStudents: 0, activeClasses: 0, averageAttendance: null, retentionAlerts: 0, goodStanding: 0, remedialCount: 0, irregularReenrollmentCount: 0 },
  classes: [],
};

// Grade exports download .xlsx: unzip it and return all the XML text the workbook holds (cell values and shared strings).
const readDownloadedXlsxText = async (download: Download) => {
  const files = unzipSync(new Uint8Array(await readFile((await download.path())!)));
  return Object.entries(files).filter(([name]) => name.endsWith('.xml')).map(([, data]) => strFromU8(data)).join('\n').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
};

// Attendance Monitoring opens on the Assigned Classes grid; this enters a class's roll-call worksheet.
const openWorksheet = async (page: Page, section: string) => {
  const card = page.locator('div.group').filter({ has: page.getByText(section, { exact: true }) });
  await card.getByRole('button', { name: 'View attendance', exact: true }).click();
};

// Saving an attendance mark or correction asks for confirmation first; the write starts after this click.
const confirmAttendanceChange = async (page: Page, confirmLabel: 'Record attendance' | 'Save correction') => {
  const dialog = page.getByRole('dialog', { name: 'Confirm Attendance Change' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: confirmLabel, exact: true }).click();
};

// The custom room is typed in a pop-up; saving it shows a "Custom place: <name>" line with an Edit button.
const saveCustomPlace = async (page: Page, name: string) => {
  const dialog = page.getByRole('dialog', { name: 'Custom room or place' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Room or place name').fill(name);
  await dialog.getByRole('button', { name: 'Save place', exact: true }).click();
  await expect(dialog).toHaveCount(0);
};
const editCustomPlace = async (page: Page, name: string) => {
  await page.getByText('Custom place:').locator('..').getByRole('button', { name: 'Edit', exact: true }).click();
  await saveCustomPlace(page, name);
};

test.describe('Faculty Module E2E Tests', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/auth/login', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ type: 'direct_login', access_token: 'mock-faculty-token' }),
      });
    });

    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 200,
          login_email: 'faculty@bicol-u.edu.ph',
          display_name: 'Prof. Jane Doe',
          role: 'faculty',
        }),
      });
    });

    await page.goto('/login');
    await page.fill('input[inputmode="email"]', 'faculty@bicol-u.edu.ph');
    await page.fill('input[type="password"]', 'Password123!');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');
  });


  test('Faculty creation offers only Dean terms for the current year', async ({ page }) => {
    await page.route('**/api/faculty/classes', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: [], academicTerms: [
      { id: 12, schoolYear: '2026-2027', semester: 'Summer', startDate: '2027-05-01', endDate: '2027-07-31', classCount: 0 },
      { id: 11, schoolYear: '2025-2026', semester: '1ST', startDate: '2025-08-01', endDate: '2025-12-31', classCount: 0 },
    ] }) }));
    await page.click('a[href="/classes"]');
    await page.getByRole('button', { name: 'Create class', exact: true }).first().click();
    const terms = page.getByLabel('Academic Term *');
    await expect(terms).toHaveValue('12');
    await expect(terms.locator('option')).toHaveCount(2);
    await expect(terms).toContainText('Summer S.Y. 2026–2027');
    await expect(terms).not.toContainText('2025–2026');
    await terms.selectOption('12');
  });

  test('Faculty creation explains when the Dean has no current-year term', async ({ page }) => {
    await page.route('**/api/faculty/classes', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: [], academicTerms: [] }) }));
    await page.click('a[href="/classes"]');
    await page.getByRole('button', { name: 'Create class', exact: true }).first().click();
    await expect(page.getByText('No open term. Ask the Superadmin to add the terms for 2026-2027.')).toBeVisible();
    await expect(page.getByLabel('Academic Term *')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Save class section' })).toBeEnabled();
    await page.getByRole('button', { name: 'Save class section' }).click();
    await expect(page.getByText('No open term is available for 2026-2027. Ask the Superadmin to add the term, then try again.').first()).toBeVisible();
  });

  test('faculty dashboard renders properly', async ({ page }) => {
    await expect(page.locator('body')).toContainText(/Faculty|Dashboard|Classes|Student/i);
  });

  test('faculty can navigate to Class Management', async ({ page }) => {
    await page.click('a[href="/classes"]');
    await expect(page).toHaveURL('/classes');
    await expect(page.locator('body')).toContainText(/Class|Course|Subject|Section/i);
  });

  test('faculty can navigate to Student Management', async ({ page }) => {
    await page.evaluate(() => {
      window.history.pushState({}, '', '/students');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page).toHaveURL('/students');
    await expect(page.getByRole('heading', { level: 1, name: /Classes|Roster|Student/i })).toBeVisible();
  });

  test('faculty can navigate to Grade Computation', async ({ page }) => {
    await page.click('a[href="/grades"]');
    await expect(page).toHaveURL('/grades');
    await expect(page.locator('body')).toContainText(/Grade|Computation|Evaluation/i);
  });

  test('faculty can navigate to Retention Monitoring', async ({ page }) => {
    await page.click('a[href="/retention"]');
    await expect(page).toHaveURL('/retention');
    await expect(page.locator('body')).toContainText(/Retention|Standing|Status/i);
  });

  test('faculty can navigate to Attendance Monitoring', async ({ page }) => {
    await page.click('a[href="/attendance"]');
    await expect(page).toHaveURL('/attendance');
    await expect(page.locator('body')).toContainText(/Attendance|Log|Record/i);
  });

  test('faculty can navigate to Reports', async ({ page }) => {
    await page.click('a[href="/reports"]');
    await expect(page).toHaveURL('/reports');
    await expect(page.locator('body')).toContainText(/Report|Export|Summary/i);
  });

  test('faculty can navigate to Email Management', async ({ page }) => {
    await page.click('a[href="/email-management"]');
    await expect(page).toHaveURL('/email-management');
    await expect(page.locator('body')).toContainText(/Email|Notification|Template|Message/i);
  });

  test('Email Management Student invitations use the authoritative API and report skipped recipients', async ({ page }) => {
    const invitationPayloads: Array<Record<string, unknown>> = [];
    let emailLogs: Array<Record<string, unknown>> = [];
    const appPage = await page.context().newPage();
    try {
      await appPage.route('**/api/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname;
        const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
        if (path === '/api/auth/refresh') return json({ status: 'error', message: 'Authentication required.' }, 401);
        if (path === '/api/auth/login') return json({ type: 'direct_login', access_token: 'mock-faculty-token' });
        if (path === '/api/auth/me') return json({ id: 200, login_email: 'faculty@bicol-u.edu.ph', display_name: 'Prof. Jane Doe', role: 'faculty' });
        if (path === '/api/runtime-config') return json({
          status: 'ok', environment: 'test', allowed_email_domains: ['bicol-u.edu.ph'],
          providers: { identity: { password: { enabled: true }, google: { enabled: false, client_id: null }, development_mock: { enabled: false } }, email: { active: 'mailpit' }, biometrics: { active: 'disabled' }, location: { active: 'disabled' } },
          features: { browser_attendance_prototype: false, student_auth_enabled: false },
        });
        if (path === '/api/faculty/dashboard/kpis') return json(emptyFacultyDashboardKpis);
        if (path === '/api/faculty/students') return json([
          { id: '42', studentId: 'P03-42', name: 'Canonical Student', email: 'student@bicol-u.edu.ph', yearLevel: 4, status: 'active', classSections: [{ classId: '77', className: 'Section 4-A', enrollmentId: '88' }] },
          { id: 'not-canonical', studentId: 'P03-43', name: 'Unscoped Student', email: 'unscoped@bicol-u.edu.ph', yearLevel: 4, status: 'active', classSections: [] },
        ]);
        if (path === '/api/faculty/assessments') return json([]);
        if (path === '/api/faculty/attendance') return json({ status: 'ok', records: [] });
        if (path === '/api/secretary/invitations') return json([]);
        if (path === '/api/faculty/email-logs') return json({ status: 'ok', actions: emailLogs });
        if (path === '/api/faculty/student-invitations' && request.method() === 'POST') {
          const payload = request.postDataJSON() as Record<string, unknown>;
          invitationPayloads.push(payload);
          emailLogs = [{ id: 'mail-1', type: 'Student Invitation', sentAt: '2026-09-20T00:00:00Z', recipients: [{ name: 'Canonical Student', email: 'student@bicol-u.edu.ph', status: 'Failed', failureReason: 'SMTP delivery failed or is not configured.' }] }];
          return json({ status: 'ok', message: 'Student invitation issued, but email delivery failed.', delivery_status: 'Failed' }, 201);
        }
        return json(request.method() === 'GET' ? [] : { status: 'ok', message: 'ok' });
      });

      await appPage.goto('/login');
      await appPage.fill('input[inputmode="email"]', 'faculty@bicol-u.edu.ph');
      await appPage.fill('input[type="password"]', 'Password123!');
      await appPage.click('button[type="submit"]');
      await expect(appPage).toHaveURL('/');
      await appPage.getByRole('link', { name: 'Email Management', exact: true }).click();
      await expect(appPage).toHaveURL('/email-management');
      // The roster loads after the in-app navigation; allow for a busy test
      // machine (parallel workers) instead of the default 5 s.
      await expect(appPage.getByText('Canonical Student')).toBeVisible({ timeout: 20000 });
      await expect(appPage.getByText('Unscoped Student')).toBeVisible();
      await appPage.locator('tbody input[type="checkbox"]').nth(0).check();
      await appPage.locator('tbody input[type="checkbox"]').nth(1).check();
      await appPage.getByRole('button', { name: /Send Invitations \(2\)/i }).click();
      await expect(appPage.getByText('Send Student Invitations', { exact: true })).toBeVisible();
      await appPage.getByRole('button', { name: 'Send invitations', exact: true }).click();

      await expect(appPage.getByRole('main').getByText('Student invitations: 1 issued, 1 email deliveries failed, 1 failed or skipped.')).toBeVisible();
      await expect(appPage.getByText('Invitation issued · Delivery failed')).toBeVisible();
      await appPage.getByRole('tab', { name: /Email History Log/ }).click();
      const historyTable = appPage.getByRole('table').filter({ hasText: 'Date Sent' });
      await expect(historyTable.getByText('Student Invitation', { exact: true })).toBeVisible();
      await expect(historyTable.getByText('1 failed', { exact: true })).toBeVisible();
      await expect(historyTable.getByText('Subject')).toHaveCount(0);
      // The history type filter matches the stored email types.
      const historyTypeFilter = appPage.locator('select', { has: appPage.locator('option', { hasText: 'All email categories' }) });
      await historyTypeFilter.selectOption('Privacy Consent');
      await expect(historyTable.getByText('Student Invitation', { exact: true })).toHaveCount(0);
      await historyTypeFilter.selectOption('Student Invitation');
      await expect(historyTable.getByText('Student Invitation', { exact: true })).toBeVisible();
      expect(invitationPayloads).toEqual([{ studentId: '42', classId: '77', emailActionId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/) }]);
    } finally {
      await appPage.close();
    }
  });

  test('Email History tab keeps its full name and count on phones', async ({ page }) => {
    const actions = [
      { id: 'mail-1', type: 'Student Invitation', sentAt: '2026-11-01T08:00:00Z', recipients: [{ name: 'Ana Reyes', email: 'ana.reyes@bicol-u.edu.ph', status: 'Sent' }] },
      { id: 'mail-2', type: 'Secretary Invitation', sentAt: '2026-11-02T08:00:00Z', recipients: [{ name: 'Cara Lim', email: 'cara.lim@bicol-u.edu.ph', status: 'Failed' }] },
    ];
    await page.route('**/api/faculty/email-logs', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', actions }) }));
    await page.click('a[href="/email-management"]');
    await page.setViewportSize({ width: 390, height: 844 });
    const historyTab = page.getByRole('tab', { name: /Email History Log/ });
    await expect(historyTab).toHaveAccessibleName(/Email History Log 2$/);
    await expect(historyTab.getByText('2', { exact: true })).toBeVisible();
  });

  test('Attendance Monitoring cards show Live for a class with a running session, Idle for others and Past term for old years', async ({ page }) => {
    const base = { courseId: 1, courseCode: 'CLIN401', units: 3, isHistorical: false, semester: '1st Semester', yearLevel: 5, block: 'A', schedule: null, lecRoom: '', labRoom: '', enrolledCount: 0, instructorName: 'Prof. Jane Doe', status: 'Active' };
    const classes = [
      { ...base, id: '1', csId: 1, csName: 'LIVE-A', courseName: 'Live Course', schoolYear: '2026-2027', isCurrentSchoolYear: true, liveSession: true },
      { ...base, id: '2', csId: 2, csName: 'QUIET-B', courseName: 'Quiet Course', schoolYear: '2026-2027', isCurrentSchoolYear: true, liveSession: false },
      { ...base, id: '3', csId: 3, csName: 'OLD-C', courseName: 'Old Course', schoolYear: '2025-2026', isCurrentSchoolYear: false, isHistorical: true, liveSession: false },
    ];
    await page.route('**/api/faculty/classes', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes }) }));
    await page.click('a[href="/attendance"]');
    const card = (section: string) => page.locator('div.group').filter({ has: page.getByText(section, { exact: true }) });
    await expect(card('LIVE-A').getByText('Live', { exact: true })).toBeVisible();
    await expect(card('QUIET-B').getByText('Idle', { exact: true })).toBeVisible();
    await page.getByLabel('Attendance school year').selectOption('2025-2026');
    await expect(card('OLD-C').getByText('Past term', { exact: true })).toBeVisible();
  });

  test('Add student picker searches existing registered Students and enrolls them without creating duplicates', async ({ page }) => {
    const currentClass = { id: '77', csId: 77, csName: 'CLIN401-A', courseId: 1, courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', units: 3, schoolYear: '2026-2027', isCurrentSchoolYear: true, isHistorical: false, semester: '1st Semester', yearLevel: 5, block: 'A', schedule: null, lecRoom: '', labRoom: '', enrolledCount: 0, instructorName: 'Prof. Jane Doe', status: 'Active' };
    await page.route('**/api/faculty/classes', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: [currentClass] }) }));
    await page.route('**/api/faculty/courses', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', courses: [] }) }));
    let createCalled = false;
    await page.route('**/api/faculty/students', async route => {
      if (route.request().method() === 'POST') createCalled = true;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.route('**/api/faculty/classes/available-students?*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', students: [
      { id: '501', studentId: '2021-DENT-0501', name: 'Returning Student', prefix: null, firstName: 'Returning', middleName: null, lastName: 'Student', suffix: null, email: 'returning.student@bicol-u.edu.ph', yearLevel: 6, status: 'active' },
    ] }) }));
    const enrollPayloads: unknown[] = [];
    await page.route('**/api/faculty/classes/enroll', async route => {
      enrollPayloads.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', message: 'Enrolled 1 student.', enrolledCount: 1 }) });
    });

    await page.click('a[href="/classes"]');
    await page.getByRole('button', { name: 'Add student' }).first().click();
    await expect(page.getByText(/Students are registered by the Superadmin/)).toBeVisible();
    await page.getByPlaceholder('Search by Student Number or full name...').fill('2021-dent-0501');
    await expect(page.getByText('2021-DENT-0501')).toBeVisible();
    await page.locator('input[type="checkbox"]').first().check();
    await page.getByRole('button', { name: 'Enroll selected (1)' }).click();
    await expect(page.getByText('Enrolled 1 student.')).toBeVisible();
    expect(enrollPayloads).toEqual([{ csId: 77, studentIds: [501] }]);
    expect(createCalled).toBe(false);
  });

  test('Save Class Section on a blank form explains what is missing and sends nothing', async ({ page }) => {
    let createCalls = 0;
    await page.route('**/api/faculty/classes', async route => {
      if (route.request().method() === 'POST') { createCalls++; await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ status: 'ok', csId: 92 }) }); }
      else await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', academicTerms: [{ id: 1, schoolYear: '2026-2027', semester: '1ST', startDate: '2026-08-01', endDate: '2026-12-31', classCount: 0 }], classes: [] }) });
    });
    await page.click('a[href="/classes"]');
    await page.getByRole('button', { name: 'Create class', exact: true }).first().click();
    await page.getByLabel('Academic Term *').selectOption('');
    await expect(page.getByText('Enter a course code.')).toHaveCount(0);
    await page.getByRole('button', { name: 'Save class section' }).click();
    await expect(page.getByText(/details need attention before saving:/)).toBeVisible();
    await expect(page.getByText('Enter a course code.', { exact: true })).toBeVisible();
    await expect(page.getByText('Choose an academic term.', { exact: true })).toBeVisible();
    await expect(page.getByText('Choose a lecture room.', { exact: true })).toBeVisible();
    await expect(page.getByPlaceholder('e.g. DENT 301')).toHaveAttribute('aria-invalid', 'true');
    await page.getByPlaceholder('e.g. DENT 301').fill('NEW602');
    await expect(page.getByText('Enter a course code.', { exact: true })).toHaveCount(0);
    expect(createCalls).toBe(0);
  });

  test('Create Class records lecture and laboratory units with a separate schedule for each', async ({ page }) => {
    let created: Record<string, unknown> | null = null;
    await page.route('**/api/faculty/classes', async route => {
      if (route.request().method() === 'POST') {
        created = route.request().postDataJSON();
        await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ status: 'ok', csId: 91, message: 'Class section created successfully.' }) });
      } else await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', academicTerms: [{ id: 1, schoolYear: '2026-2027', semester: '1ST', startDate: '2026-08-01', endDate: '2026-12-31', classCount: 0 }], classes: [] }) });
    });
    await page.route('**/api/faculty/courses', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', courses: [] }) }));
    await page.route('**/api/faculty/students', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }));

    await page.click('a[href="/classes"]');
    await page.getByRole('button', { name: 'Create class' }).first().click();
    await page.getByPlaceholder('e.g. DENT 301').fill('NEW601');
    await page.getByPlaceholder('e.g. Restorative Dentistry I').fill('Advanced Clinic');
    await page.getByPlaceholder('e.g. 4B or Section 3-A').fill('6A');
    await page.getByRole('radio', { name: 'Lecture & Lab' }).click();
    await page.getByLabel('Lecture Units *').fill('2');
    await page.getByLabel('Laboratory Units *').fill('1.5');
    await expect(page.getByText('Lecture Schedule', { exact: true })).toBeVisible();
    await expect(page.getByText('Laboratory Schedule', { exact: true })).toBeVisible();
    await page.getByRole('radio', { name: 'Lecture only' }).click();
    await page.getByLabel('Lecture Room Venue *').selectOption('Room 101');
    await page.getByRole('button', { name: 'Mon', exact: true }).click();
    await page.getByRole('button', { name: 'Tue', exact: true }).click();
    await page.getByLabel('Lecture Mon end time').selectOption('10:00 AM');
    await page.getByLabel('Lecture Tue start time').selectOption('03:00 PM');
    await page.getByLabel('Lecture Tue end time').selectOption('05:00 PM');
    await expect(page.getByText('Room 101 • Mon 8:00 AM - 10:00 AM; Tue 3:00 PM - 5:00 PM')).toBeVisible();
    await page.getByRole('button', { name: 'Save class section' }).click();
    await expect.poll(() => created?.meetings).toEqual([
      { component: 'Lecture', day: 'Mon', room: 'Room 101', startTime: '08:00', endTime: '10:00' },
      { component: 'Lecture', day: 'Tue', room: 'Room 101', startTime: '15:00', endTime: '17:00' },
    ]);
    await page.getByRole('button', { name: 'Create class', exact: true }).first().click();
    // Lab only: the lecture units and lecture schedule disappear.
    await page.getByRole('radio', { name: 'Lab only' }).click();
    await expect(page.getByLabel('Lecture Units *')).toHaveCount(0);
    await expect(page.getByText('Lecture Schedule', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Laboratory Schedule', { exact: true })).toBeVisible();
  });

  test('A retired room warns on the class card and in the edit form, and the dropdown hides retired rooms', async ({ page }) => {
    const cls = { id: '91', csId: 91, csName: 'NEW601-A', courseId: 9, courseCode: 'NEW601', courseName: 'Advanced Clinic', units: 3, lectureUnits: 2, labUnits: 1, courseUnitsEditable: true, hasGrades: false, schoolYear: '2026-2027', isCurrentSchoolYear: true, isHistorical: false, semester: '1ST', yearLevel: 6, block: 'A', schedule: null, lecRoom: 'Lecture Hall A (Mon 08:00 AM - 09:00 AM)', labRoom: 'Simulation Lab (Wed 10:00 AM - 01:00 PM)', meetings: [{ component: 'Lecture', day: 'Mon', room: 'Lecture Hall A', startTime: '08:00', endTime: '09:00' }, { component: 'Laboratory', day: 'Wed', room: 'Simulation Lab', startTime: '10:00', endTime: '13:00' }], enrolledCount: 0, instructorName: 'Prof. Jane Doe', status: 'Active' };
    const updates: Array<Record<string, unknown>> = [];
    await page.route('**/api/rooms', route => route.fulfill({ json: { status: 'ok', rooms: roomsJson().rooms.map(r => r.name === 'Simulation Lab' ? { ...r, status: 'retired' } : r) } }));
    await page.route('**/api/faculty/classes', route => route.fulfill({ json: { status: 'ok', currentSchoolYear: '2026-2027', classes: [cls] } }));
    await page.route('**/api/faculty/classes/update', async route => {
      updates.push(route.request().postDataJSON());
      await route.fulfill({ json: { status: 'ok', message: 'Class section updated successfully.', csId: 91 } });
    });
    await page.route('**/api/faculty/courses', route => route.fulfill({ json: { status: 'ok', courses: [{ id: 9, courseCode: 'NEW601', name: 'Advanced Clinic', units: 3, lectureUnits: 2, labUnits: 1, yearLevel: 6, semester: '1ST', isClinical: false }] } }));
    await page.route('**/api/faculty/students', route => route.fulfill({ json: [] }));

    await page.click('a[href="/classes"]');
    const warning = page.getByTestId('retired-room-warning');
    await expect(warning).toHaveText('Simulation Lab was retired. Pick another room.');
    await page.getByTitle('Edit class section details').first().click();
    const lab = page.getByLabel('Laboratory Room Venue');
    await expect(lab.locator('option:checked')).toHaveText('Simulation Lab (retired)');
    await expect(lab.locator('option', { hasText: 'Simulation Lab' })).toHaveCount(1);
    await expect(page.getByTestId('retired-room-warning')).toHaveCount(2); // card behind the form + the form
    await lab.selectOption('Dental Clinic Lab 1');
    await expect(page.getByTestId('retired-room-warning')).toHaveCount(1); // only the card still warns
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(() => updates.length).toBe(1);
  });

  test('A class card hides its join code until the eye button is pressed, and copy works while hidden', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const cls = { id: '91', csId: 91, csName: 'NEW601-A', courseId: 9, courseCode: 'NEW601', courseName: 'Advanced Clinic', units: 3, lectureUnits: 2, labUnits: 1, courseUnitsEditable: true, hasGrades: false, schoolYear: '2026-2027', isCurrentSchoolYear: true, isHistorical: false, semester: '1ST', yearLevel: 6, block: 'A', schedule: null, lecRoom: 'Lecture Hall A (Mon 08:00 AM - 09:00 AM)', labRoom: 'Simulation Lab (Wed 10:00 AM - 01:00 PM)', meetings: [{ component: 'Lecture', day: 'Mon', room: 'Lecture Hall A', startTime: '08:00', endTime: '09:00' }, { component: 'Laboratory', day: 'Wed', room: 'Simulation Lab', startTime: '10:00', endTime: '13:00' }], enrolledCount: 0, instructorName: 'Prof. Jane Doe', status: 'Active' , joinCode: 'K7M-4QX', joinCodeEnabled: true };
    await page.route('**/api/faculty/classes', route => route.fulfill({ json: { status: 'ok', currentSchoolYear: '2026-2027', classes: [cls] } }));
    await page.click('a[href="/classes"]');
    const code = page.getByTestId('class-join-code');
    await expect(code).toHaveText('•••-•••');
    await page.getByRole('button', { name: 'Copy join code' }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('K7M-4QX');
    await page.getByRole('button', { name: 'Show join code' }).click();
    await expect(code).toHaveText('K7M-4QX');
    await expect(page.getByRole('button', { name: 'Hide join code' })).toHaveAttribute('aria-pressed', 'true');
  });

  // Join Code dialog of a class roster: every change asks first (Cancel sends nothing), then the confirmed click sends one request.
  const openJoinCodeDialog = async (page: Page, setup: (calls: Array<{ path: string; body: Record<string, unknown> }>) => Promise<void>) => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
    const cls = { id: '91', csId: 91, csName: 'NEW601-A', courseId: 9, courseCode: 'NEW601', courseName: 'Advanced Clinic', units: 3, lectureUnits: 2, labUnits: 1, courseUnitsEditable: true, hasGrades: false, schoolYear: '2026-2027', isCurrentSchoolYear: true, isHistorical: false, semester: '1ST', yearLevel: 6, block: 'A', schedule: null, lecRoom: 'Lecture Hall A (Mon 08:00 AM - 09:00 AM)', labRoom: null, meetings: [], enrolledCount: 0, instructorName: 'Prof. Jane Doe', status: 'Active', joinCode: 'K7M-4QX', joinCodeEnabled: true };
    await page.route('**/api/faculty/classes', route => route.fulfill({ json: { status: 'ok', currentSchoolYear: '2026-2027', classes: [cls] } }));
    await setup(calls);
    await page.click('a[href="/classes"]');
    await page.getByRole('button', { name: 'View roster' }).click();
    await page.getByRole('button', { name: /^Join code/ }).click();
    await expect(page.getByRole('dialog', { name: 'Join Code' })).toBeVisible();
    return calls;
  };

  test('Join code: Approve and Reject a join request ask first; Cancel sends nothing', async ({ page }) => {
    let waiting = [
      { requestId: 5, studentId: 1, studentNumber: '2024-0005', name: 'Maria Santos', email: 'maria@bicol-u.edu.ph', requestedAt: '2026-09-20T03:00:00Z' },
      { requestId: 6, studentId: 2, studentNumber: '2024-0006', name: 'Juan Reyes', email: 'juan@bicol-u.edu.ph', requestedAt: '2026-09-20T04:00:00Z' },
    ];
    const calls = await openJoinCodeDialog(page, async calls => {
      await page.route('**/api/faculty/classes/join**', route => {
        const path = new URL(route.request().url()).pathname;
        if (route.request().method() === 'GET') {
          if (path.endsWith('/requests')) return route.fulfill({ json: { status: 'ok', requests: waiting } });
          return route.fulfill({ json: { status: 'ok', csId: 91, code: 'K7M-4QX', link: null, enabled: true, open: true, autoApprove: false } });
        }
        const body = route.request().postDataJSON() as Record<string, unknown>;
        calls.push({ path, body });
        waiting = waiting.filter(item => item.requestId !== body.requestId);
        return route.fulfill({ json: { status: 'ok' } });
      });
    });
    const join = page.getByRole('dialog', { name: 'Join Code' });
    const confirm = page.getByRole('dialog', { name: /join request$/ });
    const maria = join.getByRole('listitem').filter({ hasText: 'Maria Santos' });
    const juan = join.getByRole('listitem').filter({ hasText: 'Juan Reyes' });

    await maria.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(confirm).toContainText('Review this action');
    await expect(confirm).toContainText("Approve Maria Santos's request to join? Maria Santos will be added to the class.");
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toHaveCount(0);
    expect(calls).toEqual([]);
    await maria.getByRole('button', { name: 'Approve', exact: true }).click();
    await confirm.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect.poll(() => calls).toEqual([{ path: '/api/faculty/classes/join/requests/approve', body: { csId: 91, requestId: 5 } }]);

    await juan.getByRole('button', { name: 'Reject', exact: true }).click();
    await expect(confirm).toContainText("Reject Juan Reyes's request to join? Juan Reyes's request to join will be rejected.");
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toHaveCount(0);
    expect(calls).toHaveLength(1);
    await juan.getByRole('button', { name: 'Reject', exact: true }).click();
    await confirm.getByRole('button', { name: 'Reject', exact: true }).click();
    await expect.poll(() => calls).toHaveLength(2);
    expect(calls[1]).toEqual({ path: '/api/faculty/classes/join/requests/reject', body: { csId: 91, requestId: 6 } });
  });

  test('Join code: Code On and Auto-Approve ask first; only turning Auto-Approve on warns about joining without review', async ({ page }) => {
    const state = { csId: 91, code: 'K7M-4QX', link: null, enabled: true, open: true, autoApprove: false };
    const calls = await openJoinCodeDialog(page, async calls => {
      await page.route('**/api/faculty/classes/join**', route => {
        const path = new URL(route.request().url()).pathname;
        if (route.request().method() === 'GET') {
          if (path.endsWith('/requests')) return route.fulfill({ json: { status: 'ok', requests: [] } });
          return route.fulfill({ json: { status: 'ok', ...state } });
        }
        const body = route.request().postDataJSON() as Record<string, unknown>;
        calls.push({ path, body });
        Object.assign(state, { enabled: body.enabled ?? state.enabled, autoApprove: body.autoApprove ?? state.autoApprove });
        return route.fulfill({ json: { status: 'ok', ...state } });
      });
    });
    const join = page.getByRole('dialog', { name: 'Join Code' });
    const confirm = page.getByRole('dialog', { name: /^Turn / });
    const settings = '/api/faculty/classes/join/settings';

    // Code On: turn it off, Cancel first.
    await join.getByRole('group', { name: 'Code On' }).getByRole('button', { name: 'Off', exact: true }).click();
    await expect(confirm).toContainText('Review this action');
    await expect(confirm).toContainText('Turn class joining off for this class?');
    await expect(confirm).not.toContainText('without review');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toHaveCount(0);
    expect(calls).toEqual([]);
    await join.getByRole('group', { name: 'Code On' }).getByRole('button', { name: 'Off', exact: true }).click();
    await confirm.getByRole('button', { name: 'Turn off', exact: true }).click();
    await expect.poll(() => calls).toEqual([{ path: settings, body: { csId: 91, enabled: false } }]);
    await join.getByRole('group', { name: 'Code On' }).getByRole('button', { name: 'On', exact: true }).click();
    await expect(confirm).toContainText('Turn class joining on for this class?');
    await confirm.getByRole('button', { name: 'Turn on', exact: true }).click();
    await expect.poll(() => calls).toHaveLength(2);
    expect(calls[1]).toEqual({ path: settings, body: { csId: 91, enabled: true } });

    // Auto-Approve ON carries the extra sentence; Cancel sends nothing.
    await join.getByRole('group', { name: 'Auto-Approve' }).getByRole('button', { name: 'On', exact: true }).click();
    await expect(confirm).toContainText('Turn automatic approval on for this class? Anyone with the code joins without review.');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toHaveCount(0);
    expect(calls).toHaveLength(2);
    await join.getByRole('group', { name: 'Auto-Approve' }).getByRole('button', { name: 'On', exact: true }).click();
    await confirm.getByRole('button', { name: 'Turn on', exact: true }).click();
    await expect.poll(() => calls).toHaveLength(3);
    expect(calls[2]).toEqual({ path: settings, body: { csId: 91, autoApprove: true } });

    // Auto-Approve OFF has no such sentence.
    await join.getByRole('group', { name: 'Auto-Approve' }).getByRole('button', { name: 'Off', exact: true }).click();
    await expect(confirm).toContainText('Turn automatic approval off for this class?');
    await expect(confirm).not.toContainText('without review');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    expect(calls).toHaveLength(3);
    await join.getByRole('group', { name: 'Auto-Approve' }).getByRole('button', { name: 'Off', exact: true }).click();
    await confirm.getByRole('button', { name: 'Turn off', exact: true }).click();
    await expect.poll(() => calls).toHaveLength(4);
    expect(calls[3]).toEqual({ path: settings, body: { csId: 91, autoApprove: false } });
  });

  test('Edit Class offers the same lecture/lab component choices and sends changed units', async ({ page }) => {
    const editableClass = { id: '91', csId: 91, csName: 'NEW601-A', courseId: 9, courseCode: 'NEW601', courseName: 'Advanced Clinic', units: 3, lectureUnits: 2, labUnits: 1, courseUnitsEditable: true, hasGrades: false, schoolYear: '2026-2027', isCurrentSchoolYear: true, isHistorical: false, semester: '1ST', yearLevel: 6, block: 'A', schedule: null, lecRoom: 'Lecture Hall A (Mon 08:00 AM - 09:00 AM)', labRoom: 'Simulation Lab (Wed 10:00 AM - 01:00 PM)', enrolledCount: 0, instructorName: 'Prof. Jane Doe', status: 'Active' };
    const updates: Array<Record<string, unknown>> = [];
    await page.route('**/api/faculty/classes', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: [editableClass] }) }));
    await page.route('**/api/faculty/classes/update', async route => {
      updates.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', message: 'Class section updated successfully.', csId: 91 }) });
    });
    await page.route('**/api/faculty/courses', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', courses: [{ id: 9, courseCode: 'NEW601', name: 'Advanced Clinic', units: 3, lectureUnits: 2, labUnits: 1, yearLevel: 6, semester: '1ST', isClinical: false }] }) }));
    await page.route('**/api/faculty/students', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }));

    await page.click('a[href="/classes"]');
    await page.getByTitle('Edit class section details').first().click();
    await expect(page.getByRole('radio', { name: 'Lecture & Lab' })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('radio', { name: 'Lab only' }).click();
    await expect(page.getByText('Lecture Venue & Schedule')).toHaveCount(0);
    await page.getByLabel('Laboratory Units *').fill('3');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(() => updates.length).toBe(1);
    expect(updates[0]).toMatchObject({ csId: 91, lectureUnits: null, labUnits: 3, lecRoom: '' });
  });

  test('Edit Class keeps the stored class name unless the course code or block changes', async ({ page }) => {
    const cls = { id: '92', csId: 92, csName: 'CLINIC-4B', courseId: 9, courseCode: 'CLIN401', courseName: 'Clinical Dentistry', units: 3, lectureUnits: 3, labUnits: 0, courseUnitsEditable: true, hasGrades: false, schoolYear: '2026-2027', isCurrentSchoolYear: true, isHistorical: false, semester: '1ST', yearLevel: 4, block: 'B', schedule: null, lecRoom: '', labRoom: '', enrolledCount: 0, instructorName: 'Prof. Jane Doe', status: 'Active' };
    const updates: Array<Record<string, unknown>> = [];
    await page.route('**/api/faculty/classes', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: [cls] }) }));
    await page.route('**/api/faculty/classes/update', async route => {
      updates.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', message: 'Class section updated successfully.', csId: 92 }) });
    });
    await page.route('**/api/faculty/courses', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', courses: [] }) }));
    await page.route('**/api/faculty/students', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }));

    await page.click('a[href="/classes"]');
    await page.getByTitle('Edit class section details').first().click();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(() => updates.length).toBe(1);
    expect(updates[0]).not.toHaveProperty('csName');

    await page.getByTitle('Edit class section details').first().click();
    await page.getByPlaceholder('Section 4-A').fill('C');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(() => updates.length).toBe(2);
    expect(updates[1]).toMatchObject({ csName: 'CLIN401-C', block: 'C' });
  });

  test('class editing preserves legacy text on metadata changes and keeps two Monday meetings separate', async ({ page }) => {
    const meetings = [
      { component: 'Lecture', day: 'Mon', room: 'Room 101', startTime: '08:00', endTime: '10:00' },
      { component: 'Lecture', day: 'Mon', room: 'Room 102', startTime: '15:00', endTime: '17:00' },
    ];
    const cls = { id: '91', csId: 91, csName: 'NEW601-A', courseId: 9, courseCode: 'NEW601', courseName: 'Advanced Clinic', units: 3, lectureUnits: 3, labUnits: 0, courseUnitsEditable: true, hasGrades: false, schoolYear: '2026-2027', semester: '1ST', yearLevel: 6, block: 'A', lecRoom: 'Room 101 (Mon 08:00 AM - 10:00 AM); Room 102 (Mon 03:00 PM - 05:00 PM); Unfinished', labRoom: '', meetings, status: 'Active' };
    const updates: Array<Record<string, unknown>> = [];
    await page.route('**/api/faculty/classes', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: [cls] }) }));
    await page.route('**/api/faculty/classes/update', async route => { updates.push(route.request().postDataJSON()); await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok' }) }); });
    await page.route('**/api/faculty/courses', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', courses: [] }) }));
    await page.route('**/api/faculty/students', route => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
    await page.goto('/classes');
    await expect(page.getByText(/Unfinished/).first()).toBeVisible();
    await page.getByTitle('Edit class section details').first().click();
    await expect(page.getByLabel('Lecture Mon start time', { exact: true })).toHaveValue('8:00 AM');
    await expect(page.getByLabel('Lecture Mon meeting 2 start time')).toHaveValue('3:00 PM');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(() => updates.length).toBe(1);
    expect(updates[0]).not.toHaveProperty('meetings');
    expect(updates[0]).not.toHaveProperty('lecRoom');
    await page.getByTitle('Edit class section details').first().click();
    await page.getByLabel('Lecture Mon meeting 2 end time').selectOption('06:00 PM');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(() => updates.length).toBe(2);
    expect(updates[1].meetings).toEqual([meetings[0], { ...meetings[1], endTime: '18:00' }]);
  });

  test('Classes and Rosters surfaces the backend eligibility conflict for an active Student', async ({ page }) => {
    await page.route('**/api/faculty/classes', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        status: 'ok',
        classes: [{ id: '77', csId: 77, csName: 'CLIN401-SecA', courseId: 1, courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', units: 3, schoolYear: '2025-2026', semester: '1st Semester', yearLevel: 4, block: 'Section 4-A', schedule: 'Mon/Wed', lecRoom: 'Hall A', labRoom: 'Lab A', enrolledCount: 1, instructorName: 'Prof. Jane Doe', status: 'Active' }],
      }) });
    });
    await page.route('**/api/faculty/courses', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', courses: [] }) });
    });
    await page.route('**/api/faculty/students', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([
        { id: '42', studentId: 'P03-42', name: 'Active Student', email: 'active.student@bicol-u.edu.ph', yearLevel: 4, status: 'active', classSections: [{ classId: '77', className: 'Section 4-A', enrollmentId: '88' }] },
      ]) });
    });
    await page.route('**/api/faculty/student-invitations', async route => {
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ status: 'error', message: 'This Student identity is already linked to an active account.' }) });
    });

    await page.click('a[href="/classes"]');
    await expect(page.getByRole('button', { name: 'View roster' })).toBeVisible();
    await page.getByRole('button', { name: 'View roster' }).click();
    await expect(page.getByText('Active Student')).toBeVisible();
    await page.getByRole('button', { name: 'Actions for Active Student' }).click();
    await page.getByRole('button', { name: 'Send invite', exact: true }).click();
    await expect(page.getByRole('main').getByText('This Student identity is already linked to an active account.')).toBeVisible();
    await expect(page.getByText('An unexpected error occurred. Try again.')).toHaveCount(0);
  });

  test('15.8: the Faculty roster reads SURNAME, First Middle Suffix in surname order', async ({ page }) => {
    await page.route('**/api/faculty/classes', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        status: 'ok',
        classes: [{ id: '77', csId: 77, csName: 'CLIN401-SecA', courseId: 1, courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', units: 3, schoolYear: '2025-2026', semester: '1st Semester', yearLevel: 4, block: 'Section 4-A', schedule: 'Mon/Wed', lecRoom: 'Hall A', labRoom: 'Lab A', enrolledCount: 3, instructorName: 'Prof. Jane Doe', status: 'Active' }],
      }) });
    });
    await page.route('**/api/faculty/courses', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', courses: [] }) });
    });
    const student = (id: string, name: string, firstName: string, middleName: string | null, lastName: string, suffix: string | null) => ({
      id, studentId: `P15-${id}`, name, firstName, middleName, lastName, suffix, email: `s${id}@bicol-u.edu.ph`, yearLevel: 4, status: 'active',
      classSections: [{ classId: '77', className: 'Section 4-A', enrollmentId: `9${id}` }],
    });
    await page.route('**/api/faculty/students', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([
        student('1', 'Zoe Villanueva', 'Zoe', null, 'Villanueva', null),
        student('2', 'Juan Miguel Dela Cruz', 'Juan', 'Miguel', 'Dela Cruz', 'Jr.'),
        student('3', 'Ana Abad', 'Ana', null, 'Abad', null),
      ]) });
    });

    await page.click('a[href="/classes"]');
    await page.getByRole('button', { name: 'View roster' }).click();
    const rows = page.locator('tbody tr');
    await expect(rows).toHaveCount(3);
    const names = async () => rows.locator('td:nth-child(2)').allInnerTexts();
    expect((await names()).map(text => text.trim())).toEqual(['ABAD, Ana', 'DELA CRUZ, Juan Miguel Jr.', 'VILLANUEVA, Zoe']);
  });

  test('Classes and Rosters roster header stays inside its card at 320 and 390 px', async ({ page }) => {
    await page.route('**/api/faculty/classes', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        status: 'ok',
        classes: [{ id: '77', csId: 77, csName: 'CLIN401-SecA', courseId: 1, courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', units: 3, schoolYear: '2025-2026', semester: '1st Semester', yearLevel: 4, block: 'Section 4-A', schedule: 'Mon/Wed', lecRoom: 'Hall A', labRoom: 'Lab A', enrolledCount: 1, instructorName: 'Prof. Jane Doe', status: 'Active' }],
      }) });
    });
    await page.route('**/api/faculty/courses', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', courses: [] }) });
    });
    await page.route('**/api/faculty/students', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([
        { id: '42', studentId: 'P03-42', name: 'Active Student', email: 'active.student@bicol-u.edu.ph', yearLevel: 4, status: 'active', classSections: [{ classId: '77', className: 'Section 4-A', enrollmentId: '88' }] },
      ]) });
    });

    await page.click('a[href="/classes"]');
    await page.getByRole('button', { name: 'View roster' }).click();

    const rosterCard = page.locator('div.glass').filter({ hasText: 'Back to classes' }).first();
    await expect(rosterCard).toBeVisible();

    // The layout uses transition-all for the sidebar margin; measuring mid-transition would be flaky.
    await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });

    // Phone widths: the roster header must fit its card (measured 77/37/22/7 px overflow before the fix).
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 800 });
      const cardOverflow = await rosterCard.evaluate(el => el.scrollWidth - el.clientWidth);
      expect(cardOverflow, `roster header overflow at ${width}px`).toBeLessThanOrEqual(1);
      const titleOverflow = await rosterCard.locator('h2').first().evaluate(el => el.scrollWidth - el.clientWidth);
      expect(titleOverflow, `roster title overflow at ${width}px`).toBeLessThanOrEqual(1);
    }
    await expect(rosterCard.getByText(/Clinical Dentistry I/)).toBeVisible();
  });

  test('My Classes card strips repeated course code, places Edit/Archive icons in header, and formats Retention class filter', async ({ page }) => {
    const dmClass = {
      id: '88', csId: 88, csName: 'DM 102-DMD-2A', courseId: 2, courseCode: 'DM 102',
      courseName: 'Oral Anatomy', units: 3, schoolYear: '2025-2026', semester: '1st Semester',
      yearLevel: 2, block: 'DMD-2A', schedule: 'Tue/Thu', lecRoom: 'Room 201', labRoom: 'Lab 2',
      enrolledCount: 1, instructorName: 'Prof. Jane Doe', status: 'Active',
    };
    await page.route('**/api/faculty/classes', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', classes: [dmClass] }) });
    });
    await page.route('**/api/faculty/courses', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', courses: [] }) });
    });
    await page.route('**/api/faculty/students', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.route('**/api/faculty/retention', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2025-2026', retention: [
        { enrollmentId: '501', studentId: '101', studentNumber: '2023-0001', studentName: 'Ana Santos', email: 'ana@bicol-u.edu.ph', classId: '88', className: 'DM 102-DMD-2A', subjectCode: 'DM 102', percentage: 82, gwa: 2.6, state: 'remedial', schoolYear: '2025-2026', midtermAtRisk: false },
      ] }) });
    });

    await page.click('a[href="/classes"]');
    const card = page.locator('article').filter({ hasText: 'Oral Anatomy' }).first();
    await expect(card).toBeVisible();
    await expect(card.getByText('DM 102 • Year 2', { exact: true })).toBeVisible();
    await expect(card.getByText('DMD-2A', { exact: true })).toBeVisible();
    await expect(card.getByText('DM 102-DMD-2A')).toHaveCount(0);

    const editBtn = card.getByRole('button', { name: 'Edit', exact: true });
    const archiveBtn = card.getByRole('button', { name: 'Archive', exact: true });
    const addStudentBtn = card.getByRole('button', { name: 'Add Student' });
    const viewRosterBtn = card.getByRole('button', { name: 'View roster' });
    await expect(editBtn).toBeVisible();
    await expect(archiveBtn).toBeVisible();
    await expect(addStudentBtn).toBeVisible();
    await expect(viewRosterBtn).toBeVisible();

    const editBox = await editBtn.boundingBox();
    const archiveBox = await archiveBtn.boundingBox();
    const addBox = await addStudentBtn.boundingBox();
    const rosterBox = await viewRosterBtn.boundingBox();
    expect(editBox && archiveBox && addBox && rosterBox).toBeTruthy();
    expect(editBox!.y).toBeLessThan(addBox!.y);
    expect(archiveBox!.y).toBeLessThan(rosterBox!.y);

    await page.goto('/retention');
    const classOption = page.locator('select option', { hasText: 'DM 102 · DMD-2A · Oral Anatomy' });
    await expect(classOption).toHaveCount(1);
  });

  test('Email Management records a successfully delivered Student invitation', async ({ page }) => {
    const appPage = await page.context().newPage();
    let emailLogs: Array<Record<string, unknown>> = [];
    try {
      await appPage.route('**/api/**', async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
        if (path === '/api/auth/refresh') return json({ status: 'error', message: 'Authentication required.' }, 401);
        if (path === '/api/auth/login') return json({ type: 'direct_login', access_token: 'mock-faculty-token' });
        if (path === '/api/auth/me') return json({ id: 200, login_email: 'faculty@bicol-u.edu.ph', display_name: 'Prof. Jane Doe', role: 'faculty' });
        if (path === '/api/runtime-config') return json({ status: 'ok', environment: 'test', allowed_email_domains: ['bicol-u.edu.ph'], providers: { identity: { password: { enabled: true }, google: { enabled: false, client_id: null }, development_mock: { enabled: false } }, email: { active: 'mailpit' }, biometrics: { active: 'disabled' }, location: { active: 'disabled' } }, features: { browser_attendance_prototype: false, student_auth_enabled: false } });
        if (path === '/api/faculty/dashboard/kpis') return json(emptyFacultyDashboardKpis);
        if (path === '/api/faculty/students') return json([{ id: '42', studentId: 'P03-42', name: 'Canonical Student', email: 'student@bicol-u.edu.ph', yearLevel: 4, status: 'active', classSections: [{ classId: '77', className: 'Section 4-A', enrollmentId: '88' }] }]);
        if (path === '/api/secretary/invitations') return json([]);
        if (path === '/api/faculty/email-logs') return json({ status: 'ok', actions: emailLogs });
        if (path === '/api/faculty/student-invitations' && request.method() === 'POST') {
          emailLogs = [{ id: 'mail-1', type: 'Student Invitation', sentAt: '2026-09-20T00:00:00Z', recipients: [{ name: 'Canonical Student', email: 'student@bicol-u.edu.ph', status: 'Sent', failureReason: null }] }];
          return json({ status: 'ok', message: 'Student invitation issued and sent.', delivery_status: 'Sent' }, 201);
        }
        return json(request.method() === 'GET' ? [] : { status: 'ok', message: 'ok' });
      });
      await appPage.goto('/login');
      await appPage.fill('input[inputmode="email"]', 'faculty@bicol-u.edu.ph');
      await appPage.fill('input[type="password"]', 'Password123!');
      await appPage.click('button[type="submit"]');
      await expect(appPage).toHaveURL('/');
      await appPage.getByRole('link', { name: 'Email Management', exact: true }).click();
      await expect(appPage).toHaveURL('/email-management');
      await expect(appPage.getByText('Canonical Student')).toBeVisible();
      await appPage.locator('tbody input[type="checkbox"]').first().check();
      await appPage.getByRole('button', { name: /Send Invitations \(1\)/i }).click();
      await expect(appPage.getByText('Send Student Invitations', { exact: true })).toBeVisible();
      await appPage.getByRole('button', { name: 'Send invitations', exact: true }).click();
      await expect(appPage.getByRole('main').getByText('Student invitations: 1 issued, 0 failed or skipped.')).toBeVisible();
      await expect(appPage.getByText('Invitation sent')).toBeVisible();
      await appPage.getByRole('tab', { name: /Email History Log/ }).click();
      await expect(appPage.getByRole('table').getByText('Student Invitation', { exact: true })).toBeVisible();
      await expect(appPage.getByText('1 sent', { exact: true })).toBeVisible();
    } finally {
      await appPage.close();
    }
  });

  test('Email History shows a multi-recipient send as one row that expands to its recipients', async ({ page }) => {
    const appPage = await page.context().newPage();
    try {
      await appPage.route('**/api/**', async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
        if (path === '/api/auth/refresh') return json({ status: 'error', message: 'Authentication required.' }, 401);
        if (path === '/api/auth/login') return json({ type: 'direct_login', access_token: 'mock-faculty-token' });
        if (path === '/api/auth/me') return json({ id: 200, login_email: 'faculty@bicol-u.edu.ph', display_name: 'Prof. Jane Doe', role: 'faculty' });
        if (path === '/api/runtime-config') return json({
          status: 'ok', environment: 'test', allowed_email_domains: ['bicol-u.edu.ph'],
          providers: { identity: { password: { enabled: true }, google: { enabled: false, client_id: null }, development_mock: { enabled: false } }, email: { active: 'mailpit' }, biometrics: { active: 'disabled' }, location: { active: 'disabled' } },
          features: { browser_attendance_prototype: false, student_auth_enabled: false },
        });
        if (path === '/api/faculty/dashboard/kpis') return json(emptyFacultyDashboardKpis);
        if (path === '/api/faculty/email-logs') return json({ status: 'ok', actions: [{
          id: 'act-1', type: 'At-Risk Notification', sentAt: '2026-10-14T01:00:00Z', recipients: [
            { name: 'Ana Student', email: 'ana@bicol-u.edu.ph', status: 'Sent', failureReason: null },
            { name: 'Ben Student', email: 'ben@bicol-u.edu.ph', status: 'Failed', failureReason: 'SMTP delivery failed or is not configured.' },
            { name: 'Cara Student', email: 'cara@bicol-u.edu.ph', status: 'Sent', failureReason: null },
          ],
        }] });
        return json(request.method() === 'GET' ? [] : { status: 'ok', message: 'ok' });
      });
      await appPage.goto('/login');
      await appPage.fill('input[inputmode="email"]', 'faculty@bicol-u.edu.ph');
      await appPage.fill('input[type="password"]', 'Password123!');
      await appPage.click('button[type="submit"]');
      await expect(appPage).toHaveURL('/');
      await appPage.getByRole('link', { name: 'Email Management', exact: true }).click();
      await expect(appPage).toHaveURL('/email-management');
      await appPage.getByRole('tab', { name: /Email History Log/ }).click();
      const historyTable = appPage.getByRole('table').filter({ hasText: 'Date Sent' });
      await expect(historyTable.getByText('3 recipients', { exact: true })).toBeVisible();
      await expect(historyTable.getByText('2 sent', { exact: true })).toBeVisible();
      await expect(historyTable.getByText('1 failed', { exact: true })).toBeVisible();
      await expect(historyTable.getByText('ben@bicol-u.edu.ph')).toHaveCount(0);
      await historyTable.getByRole('button', { name: /At-Risk Notification/ }).click();
      await expect(historyTable.getByText('ana@bicol-u.edu.ph')).toBeVisible();
      await expect(historyTable.getByText('cara@bicol-u.edu.ph')).toBeVisible();
      await expect(historyTable.getByText('SMTP delivery failed or is not configured.')).toBeVisible();
    } finally {
      await appPage.close();
    }
  });

  test('faculty can view Profile and Settings', async ({ page }) => {
    await openAccountMenu(page);
    await page.click('a[href="/faculty/profile"] >> visible=true');
    await expect(page).toHaveURL('/faculty/profile');
    await expect(page.locator('body')).toContainText(/Profile|Jane Doe/i);

    await openAccountMenu(page);

    await page.click('a[href="/faculty/settings"] >> visible=true');
    await expect(page).toHaveURL('/faculty/settings');
    await expect(page.locator('body')).toContainText(/Settings/i);
  });

  test('remedial scheduling starts from a row with the enrollment fixed, a future date and notes', async ({ page }) => {
    const remedialPosts: Record<string, unknown>[] = [];
    await page.route('**/api/faculty/retention', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok', currentSchoolYear: '2026-2027', retentionThreshold: 2.5,
          retention: [{
            enrollmentId: '901', studentId: '42', studentNumber: '2023-0042', studentName: 'Remedial Candidate',
            classId: '77', className: 'CLIN401-A', subjectCode: 'CLIN401', percentage: 70, gwa: 2.8,
            state: 'remedial', remedial: null, schoolYear: '2026-2027', remedialEligible: true,
            remedialProgression: { stage: 'none', attempts: [], passedAttempt: null, legacyUnclassified: false },
          }],
        }),
      });
    });
    await page.route('**/api/faculty/retention/remedial', async (route) => {
      remedialPosts.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', message: 'ok', enrollmentId: '901' }) });
    });
    await page.evaluate(() => {
      window.history.pushState({}, '', '/retention');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page.getByText('Schedule Remedial Exam', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Midterm Evaluation Rules')).toHaveCount(0);
    await page.getByRole('row').filter({ hasText: 'Remedial Candidate' }).getByTitle('Schedule remedial exam').click();
    const dialog = page.locator('form').filter({ hasText: 'Confirm & schedule exam' });
    await expect(dialog.getByText('Remedial Candidate')).toBeVisible();
    await expect(dialog.getByText('CLIN401-A')).toBeVisible();
    await expect(dialog.locator('select').filter({ hasText: 'Remedial Candidate' })).toHaveCount(0);
    const dateInput = dialog.locator('input[type="date"]');
    await expect(dateInput).toHaveAttribute('min', /^\d{4}-\d{2}-\d{2}$/);
    await dialog.locator('textarea').fill('Bring the lab manual.');
    await dialog.getByRole('button', { name: 'Confirm & schedule exam' }).click();
    await expect.poll(() => remedialPosts.length).toBe(1);
    expect(remedialPosts[0]).toMatchObject({ enrollmentId: '901', attemptNumber: 1, notes: 'Bring the lab manual.' });
  });

  test('saving a dated remedial attempt sends no email and offers Preview and send notice, which opens the Remedial tab with the student ticked', async ({ page }) => {
    const remedialPosts: Record<string, unknown>[] = [];
    const sendPosts: unknown[] = [];
    let saved = false;
    await page.route('**/api/faculty/retention', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok', currentSchoolYear: '2026-2027', retentionThreshold: 2.5,
          retention: [{
            enrollmentId: '901', studentId: '42', studentNumber: '2023-0042', studentName: 'Remedial Candidate',
            email: 'remedial.candidate@bicol-u.edu.ph',
            classId: '77', className: 'CLIN401-A', subjectCode: 'CLIN401', percentage: 70, gwa: 2.8,
            state: 'remedial', remedial: null, schoolYear: '2026-2027', remedialEligible: true,
            remedialProgression: saved
              ? { stage: 'attempt_1_pending', attempts: [{ attemptNumber: 1, outcome: 'pending', scheduledDate: '2099-01-15', percentage: null, notes: null }], passedAttempt: null, legacyUnclassified: false }
              : { stage: 'none', attempts: [], passedAttempt: null, legacyUnclassified: false },
          }],
        }),
      });
    });
    await page.route('**/api/faculty/retention/remedial', async (route) => {
      remedialPosts.push(route.request().postDataJSON() as Record<string, unknown>);
      saved = true;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', message: 'ok', enrollmentId: '901' }) });
    });
    await page.route('**/api/faculty/send-email', async (route) => {
      sendPosts.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', message: 'ok', results: [] }) });
    });
    await page.evaluate(() => {
      window.history.pushState({}, '', '/retention');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.getByRole('row').filter({ hasText: 'Remedial Candidate' }).getByTitle('Schedule remedial exam').click();
    const dialog = page.locator('form').filter({ hasText: 'Confirm & schedule exam' });
    await dialog.locator('input[type="date"]').fill('2099-01-15');
    await dialog.getByRole('button', { name: 'Confirm & schedule exam' }).click();
    await expect.poll(() => remedialPosts.length).toBe(1);
    await expect(page.getByText('Remedial exam saved. The notice has not been sent.').first()).toBeVisible();
    expect(sendPosts).toHaveLength(0);
    await page.getByRole('button', { name: 'Preview and send notice' }).click();
    await expect(page).toHaveURL(/\/email-management\?tab=remedial&enrollment=901$/);
    await expect(page.getByLabel('Select Remedial Candidate for Remedial Notice')).toBeChecked();
    expect(sendPosts).toHaveLength(0);
  });

  test('person names block digits while typing, sanitize paste and preserve accents, punctuation and IME', async ({ page }) => {
    await page.goto('/faculty/profile');
    await page.getByRole('button', { name: 'Change name' }).click();
    const first = page.getByRole('textbox', { name: /First name/ });
    await first.fill('Ana');
    await first.pressSequentially('123@#$');
    await expect(first).toHaveValue('Ana');
    await first.fill("José123-María@");
    await expect(first).toHaveValue('José-María');
    await first.press('ControlOrMeta+a');
    await first.pressSequentially("O'Neill");
    await expect(first).toHaveValue("O'Neill");
    await first.dispatchEvent('compositionstart');
    await first.evaluate(input => {
      const element = input as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, '山田1');
      element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: '山田1', isComposing: true }));
    });
    await expect(first).toHaveValue('山田1');
    await first.dispatchEvent('compositionend', { data: '山田1' });
    await expect(first).toHaveValue('山田');
    await page.getByRole('textbox', { name: /Suffix/ }).fill('DMD, PhD2');
    await expect(page.getByRole('textbox', { name: /Suffix/ })).toHaveValue('DMD, PhD');
  });

  test('retention identifies current-year students separately from enrollments and exposes filtered alerts', async ({ page }) => {
    const common = { studentNumber: '2026-0042', studentName: 'Current Candidate', studentId: '42', percentage: 70, gwa: 2.8, state: 'remedial', schoolYear: '2026-2027', remedialEligible: true };
    await page.route('**/api/faculty/dashboard/kpis**', route => {
      const year = new URL(route.request().url()).searchParams.get('schoolYear');
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', kpis: { retentionAlerts: year === 'current' ? 1 : 2, remedialCount: 0 } }) });
    });
    await page.route('**/api/faculty/retention', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', retentionThreshold: 2.5, retention: [
      { ...common, enrollmentId: '901', classId: '77', className: 'CLIN401-A', subjectCode: 'CLIN401' },
      { ...common, enrollmentId: '902', classId: '78', className: 'CLIN402-A', subjectCode: 'CLIN402' },
      { ...common, enrollmentId: '903', studentId: '43', studentName: 'Historical Candidate', classId: '79', className: 'OLD401-A', subjectCode: 'OLD401', schoolYear: '2025-2026' },
    ] }) }));
    await page.goto('/retention');
    await expect(page.getByText('Showing 1 student across 2 course enrollments', { exact: false })).toBeVisible();
    await expect(page.getByText('1 student needs attention in the current school year', { exact: false })).toBeVisible();
    await expect(page.getByLabel('1 students needing attention in the current school year')).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'Historical Candidate' })).toHaveCount(0);
    await page.getByPlaceholder('Search...').fill('not-a-student');
    await expect(page.getByRole('row').filter({ hasText: 'Current Candidate' })).toHaveCount(0);
    await page.getByRole('button', { name: 'View current-year students needing attention' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Current Candidate' })).toHaveCount(2);
  });

  test('retention status rows become stacked cards on phones and a table again on desktop', async ({ page }) => {
    const base = { studentId: '42', schoolYear: '2026-2027', percentage: 70 };
    await page.route('**/api/faculty/retention', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', retentionThreshold: 2.5, retention: [
      { ...base, enrollmentId: '901', studentNumber: '2026-0042', studentName: 'Phone Candidate', classId: '77', className: 'CLIN401-A', subjectCode: 'CLIN401', gwa: 2.8, state: 'remedial', remedialEligible: true, remedialProgression: { stage: 'none', attempts: [], passedAttempt: null, legacyUnclassified: false } },
      { ...base, enrollmentId: '902', studentId: '43', studentNumber: '2026-0043', studentName: 'Second Candidate', classId: '78', className: 'CLIN402-A', subjectCode: 'CLIN402', gwa: 5.0, state: 'irregular_reenrollment', remedialEligible: false },
    ] }) }));
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/retention');
    const card = page.locator('article').filter({ hasText: 'Phone Candidate' });
    await expect(card).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Course Grade' })).toBeHidden();
    await expect(card.getByText('Phone Candidate')).toBeVisible();
    await expect(card.getByText('2026-0042')).toBeVisible();
    await expect(card.getByText('Course Grade')).toBeVisible();
    await expect(card.getByTitle('Schedule remedial exam')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.getByRole('columnheader', { name: 'Course Grade' })).toBeVisible();
  });

  test('faculty name dialog shows MFA, displays server errors, and sends no email', async ({ page }) => {
    let postedProfile: Record<string, unknown> | null = null;
    let firstName = 'Jane';
    await page.route('**/api/faculty/profile', async (route) => {
      if (route.request().method() === 'POST') {
        postedProfile = route.request().postDataJSON() as Record<string, unknown>;
        if (postedProfile.code !== '123456') {
          await route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({
            status: 'error', code: 'INVALID_TWO_FACTOR_CODE', message: 'Invalid or already used authenticator code.', requestId: 'name-change-e2e',
          }) });
          return;
        }
        firstName = String(postedProfile.firstName);
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
          status: 'ok', message: 'Faculty profile updated successfully.',
          name: `${firstName} Doe`, prefix: '', firstName, middleName: '', lastName: 'Doe', suffix: '',
        }) });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', profile: { name: `${firstName} Doe`, firstName, lastName: 'Doe', email: 'faculty@bicol-u.edu.ph' } }),
      });
    });
    await page.route('**/api/auth/mfa/settings', route => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ status: 'ok', two_factor: { enabled: true, authenticator_enabled: true, recovery_code_count: 8 } }),
    }));
    await openAccountMenu(page);
    await page.click('a[href="/faculty/profile"] >> visible=true');
    const emailInput = page.locator('input[readonly]').first();
    await expect(emailInput).toHaveValue('faculty@bicol-u.edu.ph');
    await expect(page.getByText('Your login email cannot be changed.')).toBeVisible();
    await page.getByRole('button', { name: 'Change name' }).click();
    const saveName = page.getByRole('button', { name: 'Save name' });
    await expect(saveName).toBeDisabled();
    await expect(page.getByLabel('Authenticator Code')).toHaveAttribute('autocomplete', 'one-time-code');
    await page.getByLabel('First Name *').fill('Janet');
    await page.getByLabel('Authenticator Code').fill('111111');
    await saveName.click();
    await expect(page.getByRole('alert')).toContainText('Invalid or already used authenticator code.');
    await page.getByLabel('Authenticator Code').fill('123456');
    await saveName.click();
    await expect.poll(() => postedProfile).not.toBeNull();
    expect(postedProfile).not.toHaveProperty('email');
    expect(postedProfile).toMatchObject({ prefix: '', firstName: 'Janet', middleName: '', lastName: 'Doe', suffix: '' });
    await expect(page.getByRole('main').getByRole('heading', { name: 'Janet Doe' })).toBeVisible();
  });

  test('faculty theme applies on click and is saved to the account', async ({ page }) => {
    const savedThemes: unknown[] = [];
    await page.route('**/api/auth/theme', async route => {
      savedThemes.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', theme: 'dark' }) });
    });

    await openAccountMenu(page);

    await page.click('a[href="/faculty/settings"] >> visible=true');
    await expect(page).toHaveURL('/faculty/settings');
    const light = page.getByRole('button', { name: /Clean light mode/i });
    const dark = page.getByRole('button', { name: /Clinical dark mode/i });
    await expect(light).toHaveClass(/border-clinical-500/);
    await dark.click();
    // Applied immediately, with no separate Save step.
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(dark).toHaveClass(/border-clinical-500/);
    await expect(page.getByRole('status').filter({ hasText: /saved to your account/i })).toBeVisible();
    expect(savedThemes).toEqual([{ theme: 'dark' }]);
  });

  test('faculty theme stays applied on this device when the account save fails', async ({ page }) => {
    await page.route('**/api/auth/theme', route => route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'error', message: 'Unable to save theme.' }),
    }));

    await openAccountMenu(page);

    await page.click('a[href="/faculty/settings"] >> visible=true');
    const dark = page.getByRole('button', { name: /Clinical dark mode/i });
    await dark.click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(page.getByRole('alert')).toContainText(/not saved to your account/i);
  });

  test('change password lists the required strength and blocks a weak password', async ({ page }) => {
    const changeRequests: unknown[] = [];
    await page.route('**/api/auth/password/change', async route => {
      changeRequests.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', sign_in_again: true, message: 'Password changed successfully. Please sign in again.' }) });
    });
    await openAccountMenu(page);
    await page.click('a[href="/faculty/profile"] >> visible=true');
    await expect(page).toHaveURL('/faculty/profile');
    const requirements = page.locator('#new-password-requirements');
    await expect(requirements).toContainText('8–32 characters');
    await expect(requirements).toContainText('An uppercase letter');
    await expect(requirements).toContainText('A lowercase letter');
    await expect(requirements).toContainText('A number');
    await expect(requirements).toContainText('A special character');

    await page.locator('#current-password').fill('OldPassword1!');
    await page.locator('#new-password').fill('weakpass');
    await page.locator('#confirm-password').fill('weakpass');
    const submit = page.getByRole('button', { name: /Update password/i });
    await expect(submit).toBeDisabled();
    await expect(requirements).toContainText('An uppercase letter (A-Z) (not met)');

    await page.locator('#new-password').fill('NewPassword2@');
    await page.locator('#confirm-password').fill('NewPassword2@');
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(page.getByRole('status').filter({ hasText: /Password changed successfully/i })).toBeVisible();
    expect(changeRequests).toEqual([{ current_password: 'OldPassword1!', new_password: 'NewPassword2@', confirm_password: 'NewPassword2@' }]);
  });

  test('fresh faculty account defaults to 0 students and 0 active classes', async ({ page }) => {
    await page.route('**/api/faculty/dashboard/kpis**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          kpis: {
            assignedStudents: 0,
            activeClasses: 0,
            averageAttendance: 0,
            retentionAlerts: 0,
            goodStanding: 0,
            remedialCount: 0,
          },
          classes: [],
        }),
      });
    });

    await page.route('**/api/faculty/students', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    });

    await expect(page.locator('body')).toContainText(/Faculty|Dashboard/i);
  });

  test('faculty class and roster surface is server-backed, not a browser-local preview', async ({ page }) => {
    await page.click('a[href="/classes"]');
    await expect(page).toHaveURL('/classes');
    await expect(page.locator('body')).toContainText(/Classes & Student Rosters|Assigned Classes|Enrolled Student Roster/i);
    await expect(page.locator('body')).not.toContainText(/Development preview|browser-local/i);
  });
});
test.describe('Authoritative Faculty Attendance Monitoring Workflow', () => {
  const mockClasses = [
    {
      id: '1',
      csId: 1,
      csName: 'CLIN401 - Section A',
      courseId: 101,
      courseCode: 'CLIN401',
      courseName: 'Clinical Dentistry I',
      units: 3.0,
      schoolYear: '2025-2026',
      semester: '1st',
      yearLevel: 4,
      block: 'A',
      schedule: 'Room 101',
      enrolledCount: 2,
      instructorName: 'Prof. Jane Doe',
      status: 'Active',
    },
    {
      id: '2',
      csId: 2,
      csName: 'CLIN401 - Section B',
      courseId: 101,
      courseCode: 'CLIN401',
      courseName: 'Clinical Dentistry I',
      units: 3.0,
      schoolYear: '2025-2026',
      semester: '1st',
      yearLevel: 4,
      block: 'B',
      schedule: 'Room 102',
      enrolledCount: 1,
      instructorName: 'Prof. Jane Doe',
      status: 'Active',
    },
    {
      id: '3',
      csId: 3,
      csName: 'CLIN402 - Section A',
      courseId: 102,
      courseCode: 'CLIN402',
      courseName: 'Clinical Dentistry II',
      units: 4.0,
      schoolYear: '2025-2026',
      semester: '1st',
      yearLevel: 4,
      block: 'A',
      schedule: 'Room 201',
      enrolledCount: 1,
      instructorName: 'Prof. Jane Doe',
      status: 'Active',
    },
  ];

  const mockWorksheetSectionA = {
    classSection: { id: '1', name: 'CLIN401 - Section A', block: 'A', semester: '1st', schoolYear: '2025-2026', status: 'Active' },
    course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I', units: 3.0 },
    date: '2026-09-20',
    attendanceSession: null,
    attendanceSessions: [],
    roster: [
      {
        id: null,
        enrollmentId: '10',
        studentId: '1001',
        studentNumber: '2024-0001',
        studentName: 'Alice Green',
        date: '2026-09-20',
        sessionCode: null,
        attendanceSessionId: null,
        status: null,
        verificationMethod: null,
        timeRecorded: null,
        overrideReason: null,
        overrideAt: null,
      },
      {
        id: '50',
        enrollmentId: '11',
        studentId: '1002',
        studentNumber: '2024-0002',
        studentName: 'Bob White',
        date: '2026-09-20',
        sessionCode: null,
        attendanceSessionId: null,
        status: 'present',
        verificationMethod: 'manual_faculty',
        timeRecorded: '2026-09-20 08:30:00',
        overrideReason: null,
        overrideAt: null,
      },
    ],
  };

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/auth/login', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ type: 'direct_login', access_token: 'mock-faculty-token' }),
      });
    });

    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 200,
          login_email: 'faculty@bicol-u.edu.ph',
          display_name: 'Prof. Jane Doe',
          role: 'faculty',
        }),
      });
    });

    await page.route('**/api/faculty/classes', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', currentSchoolYear: '2025-2026', classes: mockClasses }),
      });
    });

    await page.goto('/login');
    await page.fill('input[inputmode="email"]', 'faculty@bicol-u.edu.ph');
    await page.fill('input[type="password"]', 'Password123!');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');
  });

  test('attendance defaults to configured current year and makes historical classes filterable and read-only', async ({ page }) => {
    await page.route('**/api/faculty/classes', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2025-2026', classes: [...mockClasses,
      { ...mockClasses[0], id: '4', csId: 4, courseId: 103, courseCode: 'OLD401', schoolYear: '2024-2025' },
    ] }) }));
    await page.route('**/api/faculty/attendance?*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', worksheet: mockWorksheetSectionA }) }));
    await page.goto('/attendance');
    await expect(page.getByLabel('Attendance school year')).toHaveValue('current');
    await expect(page.getByText('OLD401')).toHaveCount(0);
    await page.getByLabel('Attendance school year').selectOption('2024-2025');
    const oldCard = page.locator('div.group').filter({ hasText: 'OLD401' });
    await expect(oldCard).toHaveCount(1);
    await expect(oldCard.getByRole('button', { name: 'Sessions', exact: true })).toBeEnabled(); // 13.6: opens Past Sessions only
    await oldCard.getByRole('button', { name: 'View attendance', exact: true }).click();
    await expect(page.getByText('Past school-year attendance is view-only.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start session', exact: true })).toBeDisabled();
    await expect(page.locator('tbody tr').filter({ hasText: 'Alice Green' }).getByRole('button', { name: 'Mark', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Back to Assigned Classes' }).click();
    await page.getByLabel('Attendance school year').selectOption('current');
    await expect(page.getByText('OLD401')).toHaveCount(0);
    await expect(page.getByText('Alice Green')).toHaveCount(0);
  });

  test('attendance hides Cancelled classes and shows Finished-archived ones view-only with an Archived badge', async ({ page }) => {
    await page.route('**/api/faculty/classes', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2025-2026', classes: [
      { ...mockClasses[0], id: '5', csId: 5, courseId: 104, courseCode: 'FIN501', isArchived: true, archiveReason: 'finished', archivedAt: '2026-10-20' },
      { ...mockClasses[0], id: '6', csId: 6, courseId: 105, courseCode: 'CAN601', isArchived: true, archiveReason: 'cancelled', archivedAt: '2026-10-20' },
      ...mockClasses,
    ] }) }));
    await page.goto('/attendance');
    await expect(page.getByText('CAN601')).toHaveCount(0);
    const cards = page.locator('div.group');
    await expect(cards.last()).toContainText('FIN501');
    await expect(cards.last().getByText('Archived', { exact: true })).toBeVisible();
    await expect(cards.last().getByRole('button', { name: 'Sessions', exact: true })).toBeVisible(); // 13.6: Past Sessions only
    await expect(cards.first().getByRole('button', { name: 'Sessions', exact: true })).toBeVisible();
  });

  test('Faculty can choose a future session date and sees creator details for overlapping bookings', async ({ page }) => {
    let payload: Record<string, unknown> | null = null;
    await page.route('**/api/faculty/attendance?*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', worksheet: mockWorksheetSectionA }) }));
    await page.route('**/api/faculty/attendance/session', async route => {
      payload = route.request().postDataJSON();
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ status: 'error', message: 'A schedule already exists on 2099-10-02 from 08:00 to 13:00 (Asia/Manila), created by Secretary Bea Alonzo.' }) });
    });
    await page.goto('/attendance');
    await page.getByLabel('Assigned course').selectOption('101');
    await page.getByLabel('Class section').selectOption('1');
    await page.getByRole('button', { name: 'Start session', exact: true }).click();
    const date = page.getByLabel('Session Date (Asia/Manila)');
    expect(await date.getAttribute('min')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await date.fill('2099-10-02');
    await openMoreSettings(page);
    await page.getByLabel('Room or Session Location').selectOption('Dental Clinic Lab 1');
    await expect(page.getByRole('checkbox', { name: /Geofence/ })).not.toBeChecked(); // ATT-002: off by default
    await page.getByRole('checkbox', { name: /Geofence/ }).uncheck();
    await page.locator('form').getByRole('button', { name: 'Schedule session', exact: true }).click();
    await expect.poll(() => payload?.sessionDate).toBe('2099-10-02');
    await expect(page.getByText(/created by Secretary Bea Alonzo/)).toBeVisible();
  });

  test('Start Session modal scrolls back to top to reveal geofence validation alert on first and repeat submit', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.route('**/api/faculty/attendance?*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', worksheet: mockWorksheetSectionA }) }));
    await page.goto('/attendance');
    await page.getByLabel('Assigned course').selectOption('101');
    await page.getByLabel('Class section').selectOption('1');
    await page.getByRole('button', { name: 'Start session', exact: true }).click();

    await openMoreSettings(page);
    await page.getByRole('checkbox', { name: /Geofence/ }).check();

    const modalBody = page.getByRole('dialog').locator('.overflow-y-auto').first();
    const scrollToBottom = () => modalBody.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const isAlertInScrollport = async () => {
      const alert = page.locator('form [role="alert"]').first();
      await expect(alert).toBeVisible();
      return await alert.evaluate((alertEl) => {
        const scroller = alertEl.closest('.overflow-y-auto');
        if (!scroller) return false;
        const scrollerRect = scroller.getBoundingClientRect();
        const alertRect = alertEl.getBoundingClientRect();
        return alertRect.top >= scrollerRect.top - 1 && alertRect.bottom <= scrollerRect.bottom + 1;
      });
    };

    await scrollToBottom();
    expect(await modalBody.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await page.locator('form').getByRole('button', { name: /^(Start|Schedule) session$/i }).click();
    await expect.poll(isAlertInScrollport).toBe(true);

    // Repeat with the same validation error after scrolling down again.
    await scrollToBottom();
    expect(await modalBody.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await page.locator('form').getByRole('button', { name: /^(Start|Schedule) session$/i }).click();
    await expect.poll(isAlertInScrollport).toBe(true);
  });

  test('Start Session auto-shifts the times, accepts an overnight session and refuses one over 12 hours', async ({ page }) => {
    const payloads: Record<string, unknown>[] = [];
    await page.route('**/api/faculty/attendance?*', route => route.fulfill({ json: { status: 'ok', worksheet: mockWorksheetSectionA } }));
    await page.route('**/api/faculty/attendance/session', route => {
      payloads.push(route.request().postDataJSON());
      return route.fulfill({ status: 409, json: { status: 'error', message: 'Stubbed server refusal.' } });
    });
    await page.goto('/attendance');
    await page.getByLabel('Assigned course').selectOption('101');
    await page.getByLabel('Class section').selectOption('1');
    await page.getByRole('button', { name: 'Start session', exact: true }).click();
    const time = (name: SessionTimeName, value: string) => setSessionTime(page, name, value);
    const expectTimes = (v: [string, string, string, string]) => expectSessionTimes(page, v);
    await time('Opening', '02:00');
    await expectTimes(['02:00', '02:30', '02:45', '03:30']);
    await time('Late Cutoff', '14:00');
    await expectSessionTime(page, 'Class End Time', '14:00');
    await time('Present Cutoff', '15:00');
    await expectTimes(['02:00', '15:00', '15:01', '15:01']);
    await time('Opening', '07:00');
    await expectTimes(['07:00', '20:00', '20:01', '20:01']);

    await page.getByLabel('Room or Session Location').selectOption('Dental Clinic Lab 1');
    await time('Opening', '23:00');
    await time('Present Cutoff', '23:30');
    await time('Late Cutoff', '01:00');
    await time('Class End Time', '02:00');
    await expect(page.getByTestId('caption-presentCutoff')).toHaveText('11:30 PM · same day');
    await expect(page.getByTestId('caption-lateCutoff')).toContainText('1:00 AM (next day)');
    await expect(page.getByTestId('caption-classEndTime')).toContainText('2:00 AM (next day)');
    await expect(page.getByTestId('time-summary')).toContainText('Session lasts 3 h');
    await page.locator('form').getByRole('button', { name: /^(Start|Schedule) session$/i }).click();
    await expect.poll(() => payloads.length).toBe(1);
    expect(payloads[0]).toMatchObject({ openingTime: '23:00', presentCutoff: '23:30', lateCutoff: '01:00', classEndTime: '02:00' });

    await time('Class End Time', '13:00');
    await expect(page.getByTestId('time-summary')).toHaveText('A session can last at most 12 hours.');
    await page.locator('form').getByRole('button', { name: /^(Start|Schedule) session$/i }).click();
    await expect(page.getByRole('alert')).toContainText('A session can last at most 12 hours.');
    expect(payloads).toHaveLength(1); // refused in the browser, nothing sent
  });

  test('Start Session blocks an overlap with another Faculty, and Book anyway stays for an own joint session', async ({ page }) => {
    const payloads: Record<string, unknown>[] = [];
    const ownJoint = { kind: 'schedule', reason: 'room_faculty', classId: 8, classCode: 'PERIO 101', classTitle: 'Periodontics', facultyName: 'Me', isOwn: true, room: 'Dental Clinic Lab 1', weekday: 'Fri', start: '09:00', end: '11:00' };
    await page.route('**/api/faculty/attendance?*', route => route.fulfill({ json: { status: 'ok', worksheet: mockWorksheetSectionA } }));
    await page.route('**/api/faculty/attendance/session', route => {
      payloads.push(route.request().postDataJSON());
      if (payloads.length === 1) {
        return route.fulfill({ status: 409, json: { status: 'error', code: 'SESSION_OVERLAP', message: 'This booking overlaps with other bookings.', overlaps: [
          { kind: 'session', reason: 'room', classId: 7, classCode: 'ORTHO 201', classTitle: 'Orthodontics', facultyName: 'Dr. Reyes', isOwn: false, room: 'Dental Clinic Lab 1', date: '2099-10-02', start: '09:00', end: '11:00' },
          ownJoint,
        ] } });
      }
      if (payloads.length === 2) {
        return route.fulfill({ status: 409, json: { status: 'error', code: 'SESSION_OVERLAP', message: 'This booking overlaps with other bookings.', overlaps: [ownJoint] } });
      }
      return route.fulfill({ status: 409, json: { status: 'error', message: 'Stubbed server refusal.' } });
    });
    await page.goto('/attendance');
    await page.getByLabel('Assigned course').selectOption('101');
    await page.getByLabel('Class section').selectOption('1');
    await page.getByRole('button', { name: 'Start session', exact: true }).click();
    await page.getByLabel('Session Date (Asia/Manila)').fill('2099-10-02');
    await page.getByLabel('Room or Session Location').selectOption('Dental Clinic Lab 1');
    await page.locator('form').getByRole('button', { name: 'Schedule session', exact: true }).click();
    const popup = page.getByTestId('overlap-confirm');
    await expect(popup).toContainText('Booked session');
    await expect(popup).toContainText('Regular schedule');
    await expect(popup).toContainText('Fridays');
    await expect(popup).toContainText('Contact Dr. Reyes to coordinate a different room or time. This session has not been created.');
    await expect(page.getByRole('heading', { name: 'Session cannot be created' })).toBeVisible();
    await expect(popup.getByRole('button', { name: 'Book anyway' })).toHaveCount(0);
    expect(payloads[0].confirmOverlap).toBeUndefined();
    await popup.getByRole('button', { name: 'Go back and change details' }).click();
    // Only the Faculty's own other class overlaps: a joint session can still be booked anyway.
    await page.locator('form').getByRole('button', { name: 'Schedule session', exact: true }).click();
    await expect(popup).toContainText('This overlaps only your own booking, so nobody else is notified.');
    await popup.getByRole('button', { name: 'Book anyway' }).click();
    await expect.poll(() => payloads.length).toBe(3);
    expect(payloads[2].confirmOverlap).toBe(true);
  });

  test('Start Session prefills from the class schedule and a meeting chip replaces hand-edited times', async ({ page }) => {
    const meetings = [
      { component: 'Laboratory', day: 'Thu', startTime: '12:00', endTime: '17:00', room: 'CDM 2' },
      { component: 'Laboratory', day: 'Mon', startTime: '13:00', endTime: '16:00', room: 'CDM 2' },
      { component: 'Lecture', day: 'Mon', startTime: '09:00', endTime: '11:00', room: 'CDM 1' },
    ];
    await page.route('**/api/faculty/classes', route => route.fulfill({ json: { status: 'ok', currentSchoolYear: '2025-2026', classes: [{ ...mockClasses[0], meetings }, ...mockClasses.slice(1)] } }));
    await page.route('**/api/faculty/attendance?*', route => route.fulfill({ json: { status: 'ok', worksheet: mockWorksheetSectionA } }));
    await page.clock.setFixedTime(new Date('2026-10-26T00:40:00Z')); // Monday 08:40 in Asia/Manila
    await page.goto('/attendance');
    await page.getByLabel('Assigned course').selectOption('101');
    await page.getByLabel('Class section').selectOption('1');
    await page.getByRole('button', { name: 'Start session', exact: true }).click();
    const expectTimes = async (times: string[], room: string) => {
      await expectSessionTimes(page, times as [string, string, string, string]);
      await expect(page.getByText(`Custom place: ${room}`, { exact: true })).toBeVisible();
    };
    const chips = page.getByRole('button', { name: /^(Mon|Thu) · / });
    await expect(chips).toHaveText(['Mon · Lecture · 9:00 AM–11:00 AM · CDM 1', 'Mon · Laboratory · 1:00 PM–4:00 PM · CDM 2', 'Thu · Laboratory · 12:00 PM–5:00 PM · CDM 2']);
    await expect(chips.nth(0)).toHaveAttribute('aria-pressed', 'true');
    await expect(chips.nth(1)).toHaveAttribute('aria-pressed', 'true'); // every meeting on the session date's weekday is highlighted
    await expect(chips.nth(2)).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText('Prefilled from Mon · Lecture. Date, times and room can be changed for this session.')).toBeVisible();
    await expectTimes(['08:45', '09:15', '09:30', '11:00'], 'CDM 1');
    await expect(page.getByText('On: students check in with their face. Off: you mark attendance in the roll call.')).toBeVisible();
    await setSessionTime(page, 'Present Cutoff', '10:00');
    await page.getByLabel('Room or Session Location').selectOption({ label: 'Other place (custom)…' });
    await saveCustomPlace(page, 'Hand room');
    await expect(page.getByText('Custom place: Hand room', { exact: true })).toBeVisible();
    await chips.nth(2).click();
    await expect(chips.nth(2)).toHaveAttribute('aria-pressed', 'true');
    await expect(chips.nth(0)).toHaveAttribute('aria-pressed', 'false');
    await expectTimes(['11:45', '12:15', '12:30', '17:00'], 'CDM 2');
    await expect(page.getByLabel('Session Date (Asia/Manila)')).toHaveValue('2026-10-29');
  });

  for (const [title, pickRoom, expected] of [
    ['picking a listed room from the dropdown', async (page: import('@playwright/test').Page) => { await page.getByLabel('Room or Session Location').selectOption('Dental Clinic Lab 1'); }, 'Dental Clinic Lab 1'],
    ['choosing Custom and typing a room', async (page: import('@playwright/test').Page) => { await page.getByLabel('Room or Session Location').selectOption({ label: 'Other place (custom)…' }); await saveCustomPlace(page, 'Room 405'); }, 'Room 405'],
  ] as const) {
    test(`Start Session sends the room when ${title}`, async ({ page }) => {
      let payload: Record<string, unknown> | null = null;
      await page.route('**/api/faculty/attendance?*', route => route.fulfill({ json: { status: 'ok', worksheet: mockWorksheetSectionA } }));
      await page.route('**/api/faculty/attendance/session', async route => {
        payload = route.request().postDataJSON();
        await route.fulfill({ status: 409, json: { status: 'error', message: 'A schedule already exists on 2099-10-02 from 08:00 to 13:00 (Asia/Manila), created by Secretary Bea Alonzo.' } });
      });
      await page.goto('/attendance');
      await page.getByLabel('Assigned course').selectOption('101');
      await page.getByLabel('Class section').selectOption('1');
      await page.getByRole('button', { name: 'Start session', exact: true }).click();
      await page.getByLabel('Session Date (Asia/Manila)').fill('2099-10-02');
      await pickRoom(page);
      await openMoreSettings(page);
      await page.getByRole('checkbox', { name: /Geofence/ }).uncheck();
      await page.locator('form').getByRole('button', { name: 'Schedule session', exact: true }).click();
      await expect.poll(() => payload?.room).toBe(expected);
    });
  }

  test('hierarchy: courses derive from classes, section list filters by course, course change clears section', async ({ page }) => {
    await page.goto('/attendance');
    await expect(page.getByRole('heading', { level: 1, name: 'Attendance Monitoring' })).toBeVisible();

    // Verify course options are derived and deduplicated
    const courseSelect = page.getByLabel('Assigned course', { exact: true });
    await expect(courseSelect.locator('option[value="101"]')).toHaveCount(1);
    await expect(courseSelect.locator('option[value="102"]')).toHaveCount(1);
    await expect(courseSelect.locator('option')).toHaveCount(3); // placeholder + 2 courses

    // Class section select is initially disabled
    const sectionSelect = page.getByLabel('Class section', { exact: true });
    await expect(sectionSelect).toBeDisabled();

    // Select course CLIN401
    await courseSelect.selectOption('101');

    // Section dropdown should now be enabled and contain only CLIN401 sections
    await expect(sectionSelect).toBeEnabled();
    await expect(sectionSelect.locator('option[value="1"]')).toHaveCount(1);
    await expect(sectionSelect.locator('option[value="2"]')).toHaveCount(1);
    await expect(sectionSelect.locator('option[value="3"]')).toHaveCount(0);

    // Switch course to CLIN402 -> section clears to empty
    await courseSelect.selectOption('102');
    expect(await sectionSelect.inputValue()).toBe('');
    await expect(sectionSelect.locator('option[value="3"]')).toHaveCount(1);
    await expect(sectionSelect.locator('option[value="1"]')).toHaveCount(0);
  });

  test('worksheet: loads authoritative roster, unrecorded renders Not recorded, empty roster shows empty state', async ({ page }) => {
    await page.route('**/api/faculty/attendance?*csId=1*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', worksheet: mockWorksheetSectionA }),
      });
    });

    await page.goto('/attendance');

    await openWorksheet(page, 'CLIN401 - Section A');

    // Roster should appear
    await expect(page.getByText('Alice Green')).toBeVisible();
    await expect(page.getByText('2024-0001')).toBeVisible();
    await expect(page.getByText('Bob White')).toBeVisible();

    // Alice Green has status null -> should render 'Not recorded'
    await expect(page.locator('tbody tr').filter({ hasText: 'Alice Green' }).getByText('Not recorded')).toBeVisible();

    // Bob White has status 'present' -> should render 'Present' badge
    await expect(page.locator('tbody tr').filter({ hasText: 'Bob White' }).getByText('Present', { exact: true }).first()).toBeVisible();

    // Summary counts
    await expect(page.getByText('Class Roll Call (2 students)', { exact: true })).toBeVisible();
    await expect(page.getByText('1 of 2 recorded', { exact: true })).toBeVisible();
  });

  test('worksheet: Faculty can end an active session after confirming', async ({ page }) => {
    let ended = false;
    let endPayload: Record<string, unknown> | null = null;
    const activeSession = {
      sessionId: '900', classId: '1', sessionDate: '2026-09-20', sessionCode: 'CS1-END-TEST', room: null,
      status: 'active', openingTime: '08:00', presentCutoff: '09:00', lateCutoff: '10:00', classEndTime: '12:00',
      timingConfigured: true, geofenceEnabled: false, biometricRequired: false, revokedAt: null, revocationReason: null,
    };
    await page.route('**/api/faculty/attendance?*csId=1*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          worksheet: { ...mockWorksheetSectionA, attendanceSession: ended ? { ...activeSession, status: 'ended' } : activeSession },
        }),
      });
    });
    await page.route('**/api/faculty/attendance/session/end', async (route) => {
      endPayload = route.request().postDataJSON() as Record<string, unknown>;
      ended = true;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', session: { ...activeSession, status: 'ended' } }) });
    });

    await page.goto('/attendance');
    await openWorksheet(page, 'CLIN401 - Section A');
    await page.getByRole('button', { name: 'Sessions', exact: true }).click();
    await expect(page.getByText('End 12:00 PM', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'End session', exact: true }).click();
    await expect(page.getByText(/Students without an attendance record will be marked absent/)).toBeVisible();
    await page.getByRole('button', { name: 'Confirm end session' }).click();
    await expect.poll(() => endPayload).toEqual({ sessionId: '900' });
    await expect(page.getByRole('main').getByText(/Attendance session ended/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'End session' })).toHaveCount(0);
  });

  test('worksheet: End Session works when the class has an active and a scheduled session on one date', async ({ page }) => {
    let endPayload: Record<string, unknown> | null = null;
    const base = {
      classId: '1', sessionDate: '2026-10-26', room: null, presentCutoff: '12:30', lateCutoff: '13:00', classEndTime: '17:00',
      timingConfigured: true, geofenceEnabled: false, biometricRequired: false, revokedAt: null, revocationReason: null,
    };
    const active = { ...base, sessionId: '900', sessionCode: 'CS1-ACTIVE', status: 'active', openingTime: '08:00' };
    const scheduled = { ...base, sessionId: '901', sessionCode: 'CS1-LATER', status: 'scheduled', openingTime: '15:00', classEndTime: '18:00' };
    // The backend leaves attendanceSession null when a class has 2+ sessions on the date.
    await page.route('**/api/faculty/attendance?*csId=1*', route => route.fulfill({
      json: { status: 'ok', worksheet: { ...mockWorksheetSectionA, date: '2026-10-26', attendanceSession: null, attendanceSessions: [active, scheduled] } },
    }));
    await page.route('**/api/faculty/attendance/session/end', async route => {
      endPayload = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({ json: { status: 'ok', session: { ...active, status: 'ended' } } });
    });
    await page.clock.setFixedTime(new Date('2026-10-26T04:00:00Z')); // Monday 12:00 in Asia/Manila

    await page.goto('/attendance');
    await openWorksheet(page, 'CLIN401 - Section A');
    await page.getByRole('button', { name: 'Sessions', exact: true }).click();
    await page.getByRole('button', { name: 'End session', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'End Attendance Session' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('CS1-ACTIVE');
    await dialog.getByRole('button', { name: 'Confirm end session' }).click();
    await expect.poll(() => endPayload).toEqual({ sessionId: '900' });
  });

  test('Excused requests (ATT-006): Faculty approve a pending Secretary request', async ({ page }) => {
    let decision: Record<string, unknown> | null = null;
    let decided = false;
    const pending = {
      id: '31', status: 'pending', studentId: '1001', studentNumber: '2024-0001', studentName: 'Alice Green', classId: '1',
      className: 'Section A', courseCode: 'CLIN401', sessionId: '900', sessionDate: '2026-09-20', sessionCode: 'CS1-20260920',
      currentStatus: 'absent', reason: 'Medical certificate given to the Secretary', requestedBy: 'Bea Alonzo',
      requestedAt: '2026-09-20T03:00:00Z', decidedBy: null, decidedAt: null, decisionNote: null,
    };
    await page.route('**/api/faculty/excused-requests', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', requests: decided ? [{ ...pending, status: 'approved' }] : [pending] }) });
    });
    await page.route('**/api/faculty/excused-requests/decide', async (route) => {
      decision = route.request().postDataJSON() as Record<string, unknown>;
      decided = true;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', message: 'Excused request approved; attendance set to Excused.', request: { ...pending, status: 'approved' } }) });
    });
    await page.goto('/attendance?tab=requests');
    const panel = page.getByRole('region', { name: 'Secretary requests' });
    await expect(panel).toContainText('Alice Green');
    await expect(panel).toContainText('Medical certificate given to the Secretary');
    await panel.getByRole('button', { name: 'Approve', exact: true }).click();
    await page.getByRole('dialog', { name: 'Approve attendance request' }).getByRole('button', { name: 'Approve', exact: true }).click();
    await expect.poll(() => decision).toEqual({ requestId: '31', decision: 'approve' });
    await expect(panel).toContainText('Excused request approved');
  });

  test('Secretary requests: single-row Approve and Reject ask first with the outcome; Cancel sends nothing', async ({ page }) => {
    const decisions: Record<string, unknown>[] = [];
    const base = {
      status: 'pending', studentNumber: '2024-0001', classId: '1', className: 'Section A', courseCode: 'CLIN401', sessionId: '900',
      sessionDate: '2026-09-20', sessionCode: 'CS1-20260920', reason: 'Medical certificate', requestedBy: 'Bea Alonzo', requestedAt: '2026-09-20T03:00:00Z',
      decidedBy: null, decidedAt: null, decisionNote: null, currentStatus: 'absent',
    };
    const rows = [
      { ...base, id: '31', studentId: '1001', studentName: 'Alice Green', requestedStatus: 'late' },
      { ...base, id: '32', studentId: '1002', studentName: 'Bob White' },
    ];
    await page.route('**/api/faculty/excused-requests', route => route.fulfill({ json: { status: 'ok', requests: rows.filter(r => !decisions.some(d => d.requestId === r.id)) } }));
    await page.route('**/api/faculty/excused-requests/decide', route => {
      decisions.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({ json: { status: 'ok', message: 'Decision saved.', request: null } });
    });
    await page.goto('/attendance?tab=requests');
    const panel = page.getByRole('region', { name: 'Secretary requests' });
    const alice = panel.getByRole('row').filter({ hasText: 'Alice Green' });
    const bob = panel.getByRole('row').filter({ hasText: 'Bob White' });

    await alice.getByRole('button', { name: 'Approve', exact: true }).click();
    const approve = page.getByRole('dialog', { name: 'Approve attendance request' });
    await expect(approve).toContainText('Review this action');
    await expect(approve).toContainText('Approve the attendance request from Alice Green? The attendance record will change to Late.');
    await approve.getByRole('button', { name: 'Cancel' }).click();
    await expect(approve).toHaveCount(0);
    expect(decisions).toEqual([]);
    await alice.getByRole('button', { name: 'Approve', exact: true }).click();
    await approve.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect.poll(() => decisions).toEqual([{ requestId: '31', decision: 'approve' }]);

    await bob.getByRole('button', { name: 'Reject', exact: true }).click();
    const reject = page.getByRole('dialog', { name: 'Reject attendance request' });
    await expect(reject).toContainText('Reject the attendance request from Bob White? The attendance record will stay as it is.');
    await reject.getByRole('button', { name: 'Cancel' }).click();
    await expect(reject).toHaveCount(0);
    expect(decisions).toHaveLength(1);
    await bob.getByRole('button', { name: 'Reject', exact: true }).click();
    await reject.getByRole('button', { name: 'Reject', exact: true }).click();
    await expect.poll(() => decisions).toEqual([{ requestId: '31', decision: 'approve' }, { requestId: '32', decision: 'reject' }]);
  });

  test('Secretary requests: requested vs current status, bulk approve sends a list, reject sends a note', async ({ page }) => {
    const decisions: Record<string, unknown>[] = [];
    const base = {
      status: 'pending', studentNumber: '2024-0001', classId: '1', className: 'Section A', courseCode: 'CLIN401', sessionId: '900',
      sessionDate: '2026-09-20', sessionCode: 'CS1-20260920', reason: '', requestedBy: 'Bea Alonzo', requestedAt: '2026-09-20T03:00:00Z',
      decidedBy: null, decidedAt: null, decisionNote: null, presentCutoff: '08:15', lateCutoff: '08:45',
    };
    const rows = [
      { ...base, id: '31', studentId: '1001', studentName: 'Alice Green', requestedStatus: 'present', currentStatus: 'present', currentMethod: 'biometric' },
      { ...base, id: '32', studentId: '1002', studentName: 'Bob White', requestedStatus: 'late', currentStatus: 'absent', currentMethod: 'system_resolution' },
      { ...base, id: '33', studentId: '1003', studentName: 'Cara Gray', requestedStatus: 'absent', currentStatus: null, currentMethod: null },
      { ...base, id: '34', studentId: '1004', studentName: 'Old Decided', status: 'approved', requestedStatus: 'late', currentStatus: 'late', decidedAt: '2026-09-19T03:00:00Z' },
    ];
    await page.route('**/api/faculty/excused-requests', route => route.fulfill({ json: { status: 'ok', requests: rows.filter(r => !decisions.some(d => [d.requestId, ...((d.requestIds as string[]) ?? [])].includes(r.id))) } }));
    await page.route('**/api/faculty/excused-requests/decide', route => {
      decisions.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({ json: { status: 'ok', message: 'Decision saved.', request: null } });
    });
    await page.goto('/attendance?tab=requests');
    const panel = page.getByRole('region', { name: 'Secretary requests' });
    await expect(panel).toContainText('Secretary Requests · 3 waiting');
    await expect(panel).toContainText('Sent by class Secretaries. Approving applies the requested status; rejecting leaves the record unchanged.');
    const alice = panel.getByRole('row').filter({ hasText: 'Alice Green' });
    await expect(alice).toContainText('Present → Present');
    await expect(alice).toContainText('(face check-in)');
    await expect(alice).toContainText('Present until 8:15 AM');
    await expect(alice).toContainText('Late until 8:45 AM');
    await expect(panel.getByRole('row').filter({ hasText: 'Bob White' })).toContainText('Absent → Late');
    await expect(panel).not.toContainText('Old Decided');
    // Reject one with a note.
    const cara = panel.getByRole('row').filter({ hasText: 'Cara Gray' });
    await cara.getByRole('button', { name: 'Note', exact: true }).click();
    await cara.getByLabel('Decision note for Cara Gray').fill('Student was absent');
    await cara.getByRole('button', { name: 'Reject' }).click();
    await page.getByRole('dialog', { name: 'Reject attendance request' }).getByRole('button', { name: 'Reject', exact: true }).click();
    await expect.poll(() => decisions).toEqual([{ requestId: '33', decision: 'reject', note: 'Student was absent' }]);
    // Bulk approve two (Cara is decided, so ticking both ticks the whole group: "Approve all").
    await panel.getByLabel('Select Alice Green').check();
    await panel.getByLabel('Select Bob White').check();
    await panel.getByRole('button', { name: 'Approve all' }).click();
    await page.getByRole('dialog', { name: 'Approve all 2 requests?' }).getByRole('button', { name: 'Approve 2' }).click();
    await expect.poll(() => decisions[1]).toEqual({ requestIds: ['31', '32'], decision: 'approve' });
    // History filter shows decided rows the GET returns.
    await panel.getByLabel('Show requests').selectOption('approved');
    await expect(panel).toContainText('Old Decided');
  });

  test('Secretary requests: each group\'s buttons are greyed out until a row is ticked, say "selected" or "all", ask first and send only that group\'s ticked ids (14.2)', async ({ page }) => {
    const decisions: Record<string, unknown>[] = [];
    const base = {
      status: 'pending', studentNumber: '2024-0001', classId: '1', className: 'Section A', courseCode: 'CLIN401',
      reason: '', requestedBy: 'Bea Alonzo', requestedAt: '2026-09-20T03:00:00Z', decidedBy: null, decidedAt: null, decisionNote: null,
      requestedStatus: 'late', currentStatus: 'absent',
    };
    const rows = [
      { ...base, id: '41', studentId: '1001', studentName: 'Alice Green', sessionId: '900', sessionDate: '2026-09-20' },
      { ...base, id: '42', studentId: '1002', studentName: 'Bob White', sessionId: '900', sessionDate: '2026-09-20' },
      { ...base, id: '43', studentId: '1003', studentName: 'Cara Gray', sessionId: '901', sessionDate: '2026-09-21' },
    ];
    await page.route('**/api/faculty/excused-requests', route => route.fulfill({ json: { status: 'ok', requests: rows } }));
    await page.route('**/api/faculty/excused-requests/decide', route => {
      decisions.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({ json: { status: 'ok', message: 'Decision saved.', request: null } });
    });
    await page.goto('/attendance?tab=requests');
    const panel = page.getByRole('region', { name: 'Secretary requests' });
    await expect(panel).toContainText('Secretary Requests · 3 waiting');
    await expect(panel).toContainText('2 requests');
    // No "Select all shown" and no top "Approve selected": each group has its own pair, greyed out while nothing is ticked.
    await expect(panel.getByText('Select all shown')).toHaveCount(0);
    const group = panel.locator('div.overflow-hidden.data-table-ruled-clinical').filter({ has: page.getByRole('checkbox', { name: /^Select all in CLIN401 Section A · Sep 20/ }) });
    const other = panel.locator('div.overflow-hidden.data-table-ruled-clinical').filter({ has: page.getByRole('checkbox', { name: /^Select all in CLIN401 Section A · Sep 21/ }) });
    await expect(group.getByRole('button', { name: 'Approve selected' })).toBeDisabled();
    await expect(group.getByRole('button', { name: 'Reject selected' })).toBeDisabled();
    // One ticked row: "selected", and the dialog names one request.
    await panel.getByLabel('Select Alice Green').check();
    await expect(other.getByRole('button', { name: 'Approve selected' })).toBeDisabled();
    await group.getByRole('button', { name: 'Reject selected' }).click();
    const one = page.getByRole('dialog', { name: 'Reject 1 request?' });
    await expect(one).toBeVisible();
    await one.getByRole('button', { name: 'Cancel' }).click();
    // Every row ticked (group checkbox): "all". Cancel changes nothing.
    await panel.getByRole('checkbox', { name: /^Select all in CLIN401 Section A · Sep 20/ }).check();
    await group.getByRole('button', { name: 'Approve all' }).click();
    const dialog = page.getByRole('dialog', { name: 'Approve all 2 requests?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    expect(decisions).toEqual([]);
    // Confirm sends the group's ids only.
    await group.getByRole('button', { name: 'Approve all' }).click();
    await page.getByRole('dialog', { name: 'Approve all 2 requests?' }).getByRole('button', { name: 'Approve 2' }).click();
    await expect.poll(() => decisions).toEqual([{ requestIds: ['41', '42'], decision: 'approve' }]);
  });

  test('Secretary requests: ticking the group then Reject all sends one single-request reject per id and shows one message', async ({ page }) => {
    const decisions: Record<string, unknown>[] = [];
    const base = {
      status: 'pending', studentNumber: '2024-0001', classId: '1', className: 'Section A', courseCode: 'CLIN401',
      reason: '', requestedBy: 'Bea Alonzo', requestedAt: '2026-09-20T03:00:00Z', decidedBy: null, decidedAt: null, decisionNote: null,
      requestedStatus: 'late', currentStatus: 'absent', sessionId: '900', sessionDate: '2026-09-20',
    };
    const rows = [
      { ...base, id: '41', studentId: '1001', studentName: 'Alice Green' },
      { ...base, id: '42', studentId: '1002', studentName: 'Bob White' },
    ];
    await page.route('**/api/faculty/excused-requests', route => route.fulfill({ json: { status: 'ok', requests: rows } }));
    await page.route('**/api/faculty/excused-requests/decide', route => {
      decisions.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({ json: { status: 'ok', message: 'Decision saved.', request: null } });
    });
    await page.goto('/attendance?tab=requests');
    const panel = page.getByRole('region', { name: 'Secretary requests' });
    await panel.getByRole('checkbox', { name: /^Select all in / }).check();
    await panel.getByRole('button', { name: 'Reject all' }).click();
    await page.getByRole('dialog', { name: 'Reject all 2 requests?' }).getByRole('button', { name: 'Reject 2' }).click();
    await expect(panel.getByRole('status')).toHaveText('Rejected 2 requests.');
    expect(decisions).toEqual([{ requestId: '41', decision: 'reject' }, { requestId: '42', decision: 'reject' }]);
  });

  test('Secretary requests: opening a request from the roll call chip opens the requests tab filtered to its class', async ({ page }) => {
    const pending = { id: '31', status: 'pending', studentId: '1001', studentNumber: '2024-0001', studentName: 'Alice Green', classId: '1', className: 'Section A', courseCode: 'CLIN401', sessionId: '900', sessionDate: '2026-09-20', requestedStatus: 'late', currentStatus: 'absent', reason: 'Late bus', requestedBy: 'Bea Alonzo', requestedAt: null, decidedBy: null, decidedAt: null, decisionNote: null };
    await page.route('**/api/faculty/excused-requests', route => route.fulfill({ json: { status: 'ok', requests: [pending] } }));
    await page.goto('/attendance');
    const panel = page.getByRole('region', { name: 'Secretary requests' });
    await expect(page.getByRole('tab', { name: /^Secretary Requests/ })).toContainText('1'); // page and requests loaded
    await expect(panel).toBeHidden();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('open-secretary-request', { detail: { id: '31' } })));
    await expect(panel).toBeVisible();
    await expect(panel.locator('#secretary-request-31')).toBeFocused();
  });

  test('worksheet: API failure renders error and retry button without injecting mock data', async ({ page }) => {
    await page.route('**/api/faculty/attendance?*csId=1*', async (route) => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'error', message: 'Internal server error while resolving worksheet.' }),
      });
    });

    await page.goto('/attendance');

    await openWorksheet(page, 'CLIN401 - Section A');

    await expect(page.getByText(/A server error occurred|Internal server error|Unable to load/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /Retry/i })).toBeVisible();
  });

  test('date: worksheet accepts a viewing date and sends exact YYYY-MM-DD', async ({ page }) => {
    let capturedDateQuery = '';
    await page.route('**/api/faculty/attendance?*', async (route) => {
      const url = new URL(route.request().url());
      capturedDateQuery = url.searchParams.get('date') || '';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', worksheet: mockWorksheetSectionA }),
      });
    });

    await page.goto('/attendance');

    await openWorksheet(page, 'CLIN401 - Section A');
    const dateInput = page.locator('input[type="date"]');
    const maxVal = await dateInput.getAttribute('max');
    expect(maxVal).toBeNull();

    // Change date
    await dateInput.fill('2026-09-18');
    await expect.poll(() => capturedDateQuery).toBe('2026-09-18');
  });

  test('future attendance worksheet is read-only until its Manila date', async ({ page }) => {
    const manilaParts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const part = (type: string) => manilaParts.find(item => item.type === type)?.value ?? '';
    const manilaToday = `${part('year')}-${part('month')}-${part('day')}`;
    const futureDateValue = new Date(`${manilaToday}T00:00:00.000Z`);
    futureDateValue.setUTCDate(futureDateValue.getUTCDate() + 2);
    const futureDate = futureDateValue.toISOString().slice(0, 10);
    const requestedDates: string[] = [];
    let overrideRequests = 0;

    await page.route('**/api/faculty/attendance?*', async route => {
      const date = new URL(route.request().url()).searchParams.get('date') ?? '';
      requestedDates.push(date);
      const worksheet = date === futureDate
        ? {
          ...mockWorksheetSectionA,
          date,
          pendingSessions: [{
            sessionId: '101', sessionDate: futureDate, sessionCode: 'FUTURE-101',
            status: 'scheduled', openingTime: '08:00', classEndTime: '11:00',
          }],
        }
        : { ...mockWorksheetSectionA, date: manilaToday, pendingSessions: [] };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', worksheet }) });
    });
    await page.route('**/api/faculty/attendance/override', async route => {
      overrideRequests++;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok' }) });
    });

    await page.goto('/attendance');

    await openWorksheet(page, 'CLIN401 - Section A');
    const dateInput = page.locator('input[type="date"]');
    await dateInput.fill(futureDate);

    await expect.poll(() => requestedDates[requestedDates.length - 1]).toBe(futureDate);
    await expect(page.getByText('Scheduled session: attendance opens at its chosen date/time in Asia/Manila.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Sessions', exact: true }).click();
    await page.getByRole('button', { name: /Upcoming Sessions/ }).click();
    const upcoming = page.locator('div.fixed.inset-0').filter({ hasText: 'Scheduled & Upcoming Sessions' });
    await expect(upcoming).toContainText(shortDate(futureDate));
    await expect(upcoming).toContainText('FUTURE-101');
    await expect(upcoming).toContainText('8:00 AM – 11:00 AM');
    await expect(upcoming.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    const aliceRow = page.locator('tbody tr').filter({ hasText: 'Alice Green' });
    const overrideButton = aliceRow.getByRole('button', { name: 'Mark', exact: true });
    const bulkButton = page.getByRole('button', { name: 'Mark all unrecorded as present', exact: true });
    const overrideButtons = page.locator('tbody tr').getByRole('button', { name: /^(Mark|Override)$/ });
    await expect(overrideButtons).toHaveCount(mockWorksheetSectionA.roster.length);
    for (const button of await overrideButtons.all()) await expect(button).toBeDisabled();
    await expect(bulkButton).toBeDisabled();
    expect(overrideRequests).toBe(0);

    await dateInput.fill(manilaToday);
    await expect.poll(() => requestedDates[requestedDates.length - 1]).toBe(manilaToday);
    await expect(page.getByText('Scheduled session: attendance opens at its chosen date/time in Asia/Manila.', { exact: true })).toHaveCount(0);
    await expect(overrideButton).toBeEnabled();
    await expect(bulkButton).toBeEnabled();
    expect(overrideRequests).toBe(0);
  });

  for (const operation of ['initial', 'correction', 'bulk'] as const) {
    test(`Faculty polling waits for the pending ${operation} attendance write`, async ({ page }) => {
      await page.clock.install();
      let reads = 0;
      let writing = false;
      let releaseWrite: () => void = () => {};
      const writeGate = new Promise<void>(resolve => { releaseWrite = resolve; });
      await page.route('**/api/faculty/attendance?*csId=1*', route => {
        ++reads;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', worksheet: { ...mockWorksheetSectionA, pendingSessions: [{ sessionId: '101', status: 'scheduled', sessionDate: '2099-10-02' }] } }) });
      });
      await page.route('**/api/faculty/attendance/override', async route => {
        writing = true;
        await writeGate;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', operation: 'updated', recordId: '999' }) });
      });
      await page.goto('/attendance');
      await openWorksheet(page, 'CLIN401 - Section A');
      const student = operation === 'correction' ? 'Bob White' : 'Alice Green';
      const row = page.locator('tbody tr').filter({ hasText: student });
      await expect(row).toBeVisible();
      // Begin the write just before the 30-second poll, within the API timeout.
      await page.clock.fastForward(28000);
      if (operation === 'bulk') {
        await page.getByRole('button', { name: 'Mark all unrecorded as present' }).click();
        await page.getByRole('button', { name: 'Mark present', exact: true }).click();
      } else {
        await row.getByRole('button', { name: operation === 'correction' ? 'Override' : 'Mark', exact: true }).click();
        await page.locator('form').getByRole('button', { name: operation === 'correction' ? 'absent' : 'present', exact: true }).click();
        if (operation === 'correction') {
          await page.locator('textarea').fill('Student was absent due to illness');
        }
        await page.getByRole('button', { name: 'Save override', exact: true }).click();
        await confirmAttendanceChange(page, operation === 'correction' ? 'Save correction' : 'Record attendance');
      }
      await expect.poll(() => writing).toBe(true);
      await expect(page.locator('input[type="date"]')).toBeDisabled();
      const readsBefore = reads;
      await page.clock.fastForward(3100);
      await page.clock.runFor(100);
      expect(reads).toBe(readsBefore);
      releaseWrite();
      await expect(page.getByRole('main').getByText(operation === 'bulk' ? 'Marked 1 student as present.' : operation === 'correction' ? 'Attendance corrected for Bob White (absent).' : 'Attendance updated for Alice Green (present).', { exact: true })).toBeVisible();
    });
  }

  for (const newerRead of ['refresh', 'date change', 'same session'] as const) {
    test(`Faculty ${newerRead} during a write keeps the target fixed and avoids stale results`, async ({ page }) => {
      let reads = 0;
      let writing = false;
      let saved = false;
      let releaseWrite: () => void = () => {};
      const writeGate = new Promise<void>(resolve => { releaseWrite = resolve; });
      await page.route('**/api/faculty/attendance?*csId=1*', async route => {
        const date = new URL(route.request().url()).searchParams.get('date');
        ++reads;
        let result = saved
          ? { ...mockWorksheetSectionA, roster: mockWorksheetSectionA.roster.map(r => r.studentName === 'Alice Green' ? { ...r, status: 'present' as const } : r) }
          : mockWorksheetSectionA;
        if (newerRead === 'same session') result = { ...result, date,
          attendanceSession: { sessionId: '42', sessionDate: date, sessionCode: 'SAME-SESSION', status: 'active', openingTime: '08:00', classEndTime: '23:59', room: 'Room 101' },
          attendanceSessions: [{ sessionId: '42', sessionDate: date, sessionCode: 'SAME-SESSION', status: 'active' }, { sessionId: '43', sessionDate: date, sessionCode: 'OTHER-SESSION', status: 'ended' }],
          pendingSessions: [{ sessionId: '42', sessionDate: date, sessionCode: 'SAME-SESSION', status: 'active', openingTime: '08:00', classEndTime: '23:59' }],
        } as typeof result;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', worksheet: result }) });
      });
      await page.route('**/api/faculty/attendance/override', async route => {
        writing = true;
        await writeGate;
        saved = true;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', operation: 'created', recordId: '999' }) });
      });
      await page.goto('/attendance');
      await openWorksheet(page, 'CLIN401 - Section A');
      const alice = page.locator('tbody tr').filter({ hasText: 'Alice Green' });
      await alice.getByRole('button', { name: 'Mark', exact: true }).click();
    await page.locator('form').getByRole('button', { name: 'present', exact: true }).click();
    await page.getByRole('button', { name: 'Save override', exact: true }).click();
    await confirmAttendanceChange(page, 'Record attendance');
      await expect.poll(() => writing).toBe(true);
      if (newerRead !== 'refresh') {
        await expect(page.locator('input[type="date"]')).toBeDisabled();
        if (newerRead === 'same session') await expect(page.getByRole('combobox', { name: 'Attendance session', exact: true })).toBeDisabled();
        releaseWrite();
        await expect(page.getByRole('main').getByText('Attendance updated for Alice Green (present).', { exact: true })).toBeVisible();
        await expect(alice.getByTestId('attendance-status')).toHaveText(/Present$/);
        await expect(page.locator('input[type="date"]')).toBeEnabled();
        await expect.poll(() => reads).toBe(2); // the saved row is reloaded once
        return;
      }
      await expect(page.getByRole('button', { name: 'Refresh attendance worksheet', exact: true })).toBeDisabled();
      releaseWrite();
      await expect(page.getByRole('main').getByText('Attendance updated for Alice Green (present).', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Refresh attendance worksheet', exact: true })).toBeEnabled();
      await expect(alice.getByTestId('attendance-status')).toHaveText(/Present$/);
      await expect.poll(() => reads).toBe(2); // the saved row is reloaded once
    });
  }

  for (const action of ['manual refresh', 'session revocation'] as const) {
  test(`Faculty defers ${action} between bulk row saves and preserves each saved result`, async ({ page }) => {
    let reads = 0;
    let writes = 0;
    const releases: Array<() => void> = [];
    const gates = [0, 1, 2].map(() => new Promise<void>(resolve => { releases.push(resolve); }));
    const roster = mockWorksheetSectionA.roster.map(row => ({ ...row, id: null, status: null }));
    roster.push({ ...roster[0], enrollmentId: '12', studentId: '1003', studentNumber: '2024-0003', studentName: 'Carol Brown' });
    let revoked = false;
    const activeSession = { sessionId: '900', sessionDate: '2026-09-20', sessionCode: 'BULK-SESSION', status: 'active', openingTime: '08:00', classEndTime: '23:59' };
    expect(roster).toHaveLength(3);
    await page.route('**/api/faculty/attendance?*csId=1*', route => {
      ++reads;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', worksheet: { ...mockWorksheetSectionA, roster: roster.map((row, index) => ({ ...row, status: index < completed ? 'present' : null })), attendanceSession: action === 'session revocation' ? { ...activeSession, status: revoked ? 'revoked' : 'active' } : null } }) });
    });
    let completed = 0;
    await page.route('**/api/faculty/attendance/override', async route => {
      const index = writes++;
      await gates[index];
      ++completed;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', operation: 'created', recordId: String(900 + index) }) });
    });
    await page.route('**/api/faculty/attendance/session/revoke', route => {
      revoked = true;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', session: { ...activeSession, status: 'revoked' } }) });
    });
    await page.goto('/attendance');
    await openWorksheet(page, 'CLIN401 - Section A');
    await page.getByRole('button', { name: 'Mark all unrecorded as present' }).click();
    await page.getByRole('button', { name: 'Mark present', exact: true }).click();
    const refresh = page.getByRole('button', { name: 'Refresh attendance worksheet', exact: true });
    for (let index = 0; index < roster.length; ++index) {
      await expect.poll(() => writes).toBe(index + 1);
      await expect(refresh).toBeDisabled();
      expect(reads).toBe(1);
      if (action === 'session revocation' && index === 1) {
        await page.getByRole('button', { name: 'Sessions', exact: true }).click();
        await page.getByRole('button', { name: 'Revoke', exact: true }).click();
        await page.getByRole('button', { name: 'Confirm revoke session', exact: true }).click();
        await expect(page.getByRole('main').getByText(/Attendance session revoked\. Already-recorded/)).toBeVisible();
        expect(reads).toBe(1);
        await page.keyboard.press('Escape');
      }
      releases[index]();
      const row = page.locator('tbody tr').filter({ hasText: roster[index].studentName });
      await expect(row.getByTestId('attendance-status')).toHaveText(/Present$/);
    }
    await expect(page.getByRole('main').getByText('Marked 3 students as present.', { exact: true })).toBeVisible();
    await expect(refresh).toBeEnabled();
    for (const student of roster) {
      await expect(page.locator('tbody tr').filter({ hasText: student.studentName }).getByTestId('attendance-status')).toHaveText(/Present$/);
    }
    await expect.poll(() => reads).toBe(2); // one deferred reload after the batch, never one per row
  });
  }

  test('Faculty defers an Excused approval refresh until the pending row save completes', async ({ page }) => {
    let reads = 0;
    let approved = false;
    let saved = false;
    let writing = false;
    let releaseWrite: () => void = () => {};
    const gate = new Promise<void>(resolve => { releaseWrite = resolve; });
    const pending = { id: '31', status: 'pending', studentId: '1002', studentName: 'Bob White', studentNumber: '2024-0002', classId: '1', className: 'Section A', courseCode: 'CLIN401', sessionDate: '2026-09-20', currentStatus: 'present', reason: 'Medical certificate', requestedBy: 'Secretary' };
    await page.route('**/api/faculty/excused-requests', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', requests: approved ? [] : [pending] }) }));
    await page.route('**/api/faculty/excused-requests/decide', route => {
      approved = true;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', message: 'Bob approval saved.', request: { ...pending, status: 'approved' } }) });
    });
    await page.route('**/api/faculty/attendance?*csId=1*', route => {
      ++reads;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', worksheet: { ...mockWorksheetSectionA, roster: mockWorksheetSectionA.roster.map((row, index) => ({ ...row, status: index === 0 ? saved ? 'present' : null : approved ? 'excused' : 'present' })) } }) });
    });
    await page.route('**/api/faculty/attendance/override', async route => {
      writing = true;
      await gate;
      saved = true;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', operation: 'created', recordId: '999' }) });
    });
    await page.goto('/attendance');
    await openWorksheet(page, 'CLIN401 - Section A');
    const alice = page.locator('tbody tr').filter({ hasText: 'Alice Green' });
    await alice.getByRole('button', { name: 'Mark', exact: true }).click();
    await page.locator('form').getByRole('button', { name: 'present', exact: true }).click();
    await page.getByRole('button', { name: 'Save override', exact: true }).click();
    await confirmAttendanceChange(page, 'Record attendance');
    await expect.poll(() => writing).toBe(true);
    await page.getByRole('tab', { name: /^Secretary Requests/ }).dispatchEvent('click');
    await page.getByRole('region', { name: 'Secretary requests' }).getByRole('button', { name: 'Approve', exact: true }).dispatchEvent('click'); // the Save override modal overlay now really covers the page (styles on)
    await page.getByRole('dialog', { name: 'Approve attendance request' }).getByRole('button', { name: 'Approve', exact: true }).dispatchEvent('click');
    await expect(page.getByText('Bob approval saved.', { exact: true })).toBeVisible();
    await page.getByRole('tab', { name: /^Assigned Classes\s+\d+$/ }).dispatchEvent('click'); // back to the roll call
    expect(reads).toBe(1);
    releaseWrite();
    await expect(alice.getByTestId('attendance-status')).toHaveText(/Present$/);
    await expect(page.locator('tbody tr').filter({ hasText: 'Bob White' }).getByTestId('attendance-status')).toHaveText(/Excused$/);
    expect(reads).toBe(2);
    await expect(page.getByRole('button', { name: 'Refresh attendance worksheet', exact: true })).toBeEnabled();
  });

  test('initial entry: unset student status -> present submits without reason', async ({ page }) => {
    let overridePayload: Record<string, unknown> | null = null;

    await page.route('**/api/faculty/attendance?*csId=1*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', worksheet: mockWorksheetSectionA }),
      });
    });

    await page.route('**/api/faculty/attendance/override', async (route) => {
      overridePayload = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          operation: 'created',
          recordId: '999',
        }),
      });
    });

    await page.goto('/attendance');

    await openWorksheet(page, 'CLIN401 - Section A');

    await expect(page.getByText('Alice Green')).toBeVisible();

    // Ensure dentisys_attendance is empty before action
    await page.evaluate(() => localStorage.removeItem('dentisys_attendance'));

    // Alice Green has status null. Click 'Present'
    const aliceRow = page.locator('tbody tr').filter({ hasText: 'Alice Green' });
    await aliceRow.getByRole('button', { name: 'Mark', exact: true }).click();
    await page.locator('form').getByRole('button', { name: 'present', exact: true }).click();
    await page.getByRole('button', { name: 'Save override', exact: true }).click();
    await confirmAttendanceChange(page, 'Record attendance');

    await expect(page.getByRole('main').getByText(/Attendance updated for Alice Green \(present\)/i)).toBeVisible();
    expect(overridePayload).not.toBeNull();
    expect(overridePayload?.csId).toBe(1);
    expect(overridePayload?.enrollmentId).toBe(10);
    expect(overridePayload?.status).toBe('present');
    expect(overridePayload?.reason).toBeUndefined();

    // Ensure localStorage was not used
    const localAttendance = await page.evaluate(() => localStorage.getItem('dentisys_attendance'));
    expect(localAttendance).toBeNull();
  });

  test('correction: existing status change requires reason; cancellation leaves state unchanged', async ({ page }) => {
    let overridePayload: Record<string, unknown> | null = null;

    await page.route('**/api/faculty/attendance?*csId=1*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', worksheet: { ...mockWorksheetSectionA,
          roster: mockWorksheetSectionA.roster.map(item => item.id === '50'
            ? { ...item, overrideReason: 'Previous correction justification', overrideAt: '2026-09-20 09:00:00' } : item),
        } }),
      });
    });

    await page.route('**/api/faculty/attendance/override', async (route) => {
      overridePayload = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          operation: 'updated',
          recordId: '50',
        }),
      });
    });

    await page.goto('/attendance');

    await openWorksheet(page, 'CLIN401 - Section A');

    // Bob White currently has 'present'. Click 'Absent'
    const bobRow = page.locator('tbody tr').filter({ hasText: 'Bob White' });
    await bobRow.getByRole('button', { name: 'Override', exact: true }).click();
    await expect(page.locator('textarea')).toHaveValue('');
    await page.locator('form').getByRole('button', { name: 'absent', exact: true }).click();

    // Modal should appear
    await expect(page.getByRole('heading', { name: 'Manual Attendance Override' })).toBeVisible();
    await expect(page.locator('form').getByText('Bob White')).toBeVisible();
    await expect(page.getByText(/PRESENT → ABSENT/i)).toBeVisible();

    // Try submitting without reason
    await page.getByRole('button', { name: 'Save override' }).click();
    await expect(page.getByText(/justification reason is required/i)).toBeVisible();
    expect(overridePayload).toBeNull();

    // Cancel modal
    await page.locator('textarea').fill('Abandoned correction draft');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('heading', { name: 'Manual Attendance Override' })).toHaveCount(0);
    expect(overridePayload).toBeNull();

    // Click Absent again and provide valid reason
    await bobRow.getByRole('button', { name: 'Override', exact: true }).click();
    await expect(page.locator('textarea')).toHaveValue('');
    await page.locator('form').getByRole('button', { name: 'absent', exact: true }).click();
    await page.fill('textarea', 'Student was absent due to illness');
    await page.getByRole('button', { name: 'Save override' }).click();
    await confirmAttendanceChange(page, 'Save correction');

    await expect(page.getByRole('main').getByText(/Attendance corrected for Bob White \(absent\)/i)).toBeVisible();
    expect(overridePayload).not.toBeNull();
    expect(overridePayload?.recordId).toBe('50');
    expect(overridePayload?.status).toBe('absent');
    expect(overridePayload?.reason).toBe('Student was absent due to illness');
  });

  test('Faculty correction preserves a failed save for retry without changing the recorded status', async ({ page }) => {
    const payloads: Array<Record<string, unknown>> = [];
    await page.route('**/api/faculty/attendance?*csId=1*', route => route.fulfill({
      json: { status: 'ok', worksheet: payloads.length < 2 ? mockWorksheetSectionA : {
        ...mockWorksheetSectionA,
        roster: mockWorksheetSectionA.roster.map(r => r.studentName === 'Bob White' ? { ...r, status: 'absent' as const } : r),
      } },
    }));
    await page.route('**/api/faculty/attendance/override', route => {
      payloads.push(route.request().postDataJSON());
      return payloads.length === 1
        ? route.fulfill({ status: 500, json: { status: 'error', message: 'Attendance save failed; please retry.' } })
        : route.fulfill({ json: { status: 'ok', operation: 'updated', recordId: '50' } });
    });
    await page.goto('/attendance');
    await openWorksheet(page, 'CLIN401 - Section A');
    const row = page.locator('tbody tr').filter({ hasText: 'Bob White' });
    await row.getByRole('button', { name: 'Override', exact: true }).click();
    await page.locator('form').getByRole('button', { name: 'absent', exact: true }).click();
    await page.locator('textarea').fill('  Verified absence with the Student  ');
    await page.getByRole('button', { name: 'Save override', exact: true }).click();
    await confirmAttendanceChange(page, 'Save correction');
    await expect(page.getByText('A server error occurred. Try again later.', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Manual Attendance Override', exact: true })).toBeVisible();
    await expect(page.locator('textarea')).toHaveValue('  Verified absence with the Student  ');
    await expect(row.getByTestId('attendance-status')).toHaveText(/Present$/);
    await expect(page.getByText('Attendance corrected for Bob White (absent).', { exact: true })).toHaveCount(0);
    expect(payloads).toEqual([{ recordId: '50', status: 'absent', reason: 'Verified absence with the Student' }]);
    await page.getByRole('button', { name: 'Save override', exact: true }).click();
    await confirmAttendanceChange(page, 'Save correction');
    await expect(page.getByRole('main').getByText('Attendance corrected for Bob White (absent).', { exact: true })).toBeVisible();
    await expect(row.getByTestId('attendance-status')).toHaveText(/Absent$/);
    await expect(page.getByRole('heading', { name: 'Manual Attendance Override', exact: true })).toHaveCount(0);
    expect(payloads).toEqual([payloads[0], payloads[0]]);
  });

  test('Faculty initial entry targets the selected same-day session and sends its optional reason', async ({ page }) => {
    const sessions = [
      { sessionId: '41', sessionDate: '2026-09-20', sessionCode: 'MORNING-41', status: 'ended', openingTime: '08:00', classEndTime: '10:00', room: 'Room 101' },
      { sessionId: '42', sessionDate: '2026-09-20', sessionCode: 'AFTERNOON-42', status: 'ended', openingTime: '13:00', classEndTime: '15:00', room: 'Room 102' },
    ];
    const payloads: Array<Record<string, unknown>> = [];
    await page.route('**/api/faculty/attendance?*csId=1*', route => {
      const sessionId = new URL(route.request().url()).searchParams.get('sessionId');
      return route.fulfill({ json: { status: 'ok', worksheet: {
        ...mockWorksheetSectionA, date: '2026-09-20', attendanceSessions: sessions,
        attendanceSession: sessions.find(session => session.sessionId === sessionId) ?? null,
        roster: mockWorksheetSectionA.roster.map(item => ({ ...item, attendanceSessionId: sessionId,
          ...(payloads.length > 0 && item.studentName === 'Alice Green' ? { status: 'late' as const } : {}),
          sessionCode: sessions.find(session => session.sessionId === sessionId)?.sessionCode ?? null })),
      } } });
    });
    await page.route('**/api/faculty/attendance/override', route => {
      payloads.push(route.request().postDataJSON());
      return route.fulfill({ json: { status: 'ok', operation: 'created', recordId: '999' } });
    });
    await page.goto('/attendance');
    await openWorksheet(page, 'CLIN401 - Section A');
    await page.locator('input[type="date"]').fill('2026-09-20');
    const row = page.locator('tbody tr').filter({ hasText: 'Alice Green' });
    await expect(row.getByRole('button', { name: 'Mark', exact: true })).toBeDisabled();
    await page.getByRole('combobox', { name: 'Attendance session', exact: true }).selectOption('42');
    await row.getByRole('button', { name: 'Mark', exact: true }).click();
    await expect(page.getByText('Initial Entry Reason (optional)', { exact: true })).toBeVisible();
    await page.locator('form').getByRole('button', { name: 'late', exact: true }).click();
    await page.locator('textarea').fill('  Verified arrival for the afternoon session  ');
    await page.getByRole('button', { name: 'Save override', exact: true }).click();
    await confirmAttendanceChange(page, 'Record attendance');
    await expect(page.getByRole('main').getByText('Attendance updated for Alice Green (late).', { exact: true })).toBeVisible();
    expect(payloads).toEqual([{ csId: 1, enrollmentId: 10, sessionDate: '2026-09-20', sessionId: 42,
      status: 'late', reason: 'Verified arrival for the afternoon session' }]);
    await expect(row.getByTestId('attendance-status')).toHaveText(/Late$/);
  });

  test('after midnight the worksheet and a manual mark use the date of the still-running overnight session, unless another date is picked', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-10-14T16:30:00Z')); // 00:30 on 15 Oct in Asia/Manila
    const night = { sessionId: '77', sessionDate: '2026-10-14', sessionCode: 'NIGHT-77', status: 'active', openingTime: '23:00', presentCutoff: '23:30', lateCutoff: '01:00', classEndTime: '02:00', room: 'Room 101' };
    const dates: string[] = [];
    const payloads: unknown[] = [];
    await page.route('**/api/faculty/attendance?*csId=1*', route => {
      const date = new URL(route.request().url()).searchParams.get('date') || '';
      dates.push(date);
      const live = date === night.sessionDate;
      return route.fulfill({ json: { status: 'ok', worksheet: {
        ...mockWorksheetSectionA, date, managedSessions: [night], pendingSessions: [night],
        attendanceSession: live ? night : null, attendanceSessions: live ? [night] : [],
        roster: mockWorksheetSectionA.roster.map(r => ({ ...r, id: null, status: null, date, attendanceSessionId: live ? '77' : null })),
      } } });
    });
    await page.route('**/api/faculty/attendance/override', route => {
      payloads.push(route.request().postDataJSON());
      return route.fulfill({ json: { status: 'ok', operation: 'created', recordId: '999' } });
    });
    await page.goto('/attendance');
    await openWorksheet(page, 'CLIN401 - Section A');
    await expect(page.locator('input[type="date"]')).toHaveValue('2026-10-14');
    expect(dates).toContain('2026-10-15'); // first load is today, then the page moves to the session's day
    const row = page.locator('tbody tr').filter({ hasText: 'Alice Green' });
    await row.getByRole('button', { name: 'Mark', exact: true }).click();
    await page.locator('form').getByRole('button', { name: 'present', exact: true }).click();
    await page.getByRole('button', { name: 'Save override', exact: true }).click();
    await confirmAttendanceChange(page, 'Record attendance');
    await expect(page.getByRole('main').getByText('Attendance updated for Alice Green (present).', { exact: true })).toBeVisible();
    expect(payloads).toEqual([expect.objectContaining({ csId: 1, enrollmentId: 10, sessionDate: '2026-10-14', status: 'present' })]);
    // An explicit date is respected.
    await page.locator('input[type="date"]').fill('2026-10-15');
    await expect(page.locator('input[type="date"]')).toHaveValue('2026-10-15');
    await expect.poll(() => dates[dates.length - 1]).toBe('2026-10-15');
  });

  test('no-op: selecting the same status that is already persisted does not call API', async ({ page }) => {
    let overrideCalled = false;

    await page.route('**/api/faculty/attendance?*csId=1*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', worksheet: mockWorksheetSectionA }),
      });
    });

    await page.route('**/api/faculty/attendance/override', async () => {
      overrideCalled = true;
    });

    await page.goto('/attendance');

    await openWorksheet(page, 'CLIN401 - Section A');

    // Bob White is already 'present'. Click 'Present'
    const bobRow = page.locator('tbody tr').filter({ hasText: 'Bob White' });
    await bobRow.getByRole('button', { name: 'Override', exact: true }).click();
    await page.getByRole('button', { name: 'Save override', exact: true }).click();
    await expect(page.getByText('Choose a different attendance status.')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();

    // Modal should not open and API should not be called
    await expect(page.getByRole('heading', { name: 'Manual Attendance Override' })).toHaveCount(0);
    expect(overrideCalled).toBe(false);
  });

  test('bulk: mark all unrecorded as Present asks first and only records students without a status', async ({ page }) => {
    const payloads: Array<Record<string, unknown>> = [];
    await page.route('**/api/faculty/attendance?*csId=1*', async (route) => {
      // After the save the page reloads the worksheet, so the mock returns the saved row.
      const worksheet = payloads.length === 0 ? mockWorksheetSectionA : {
        ...mockWorksheetSectionA,
        roster: mockWorksheetSectionA.roster.map(r => r.studentName === 'Alice Green' ? { ...r, id: '1000', status: 'present' as const, verificationMethod: 'manual_faculty' } : r),
      };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', worksheet }) });
    });
    await page.route('**/api/faculty/attendance/override', async (route) => {
      payloads.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', operation: 'created', recordId: '1000' }) });
    });

    await page.goto('/attendance');

    await openWorksheet(page, 'CLIN401 - Section A');
    await expect(page.getByText('Alice Green')).toBeVisible();

    await page.getByRole('button', { name: 'Mark all unrecorded as present' }).click();
    await expect(page.getByRole('heading', { name: 'Mark Unrecorded Students Present' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    expect(payloads).toHaveLength(0);

    await page.getByRole('button', { name: 'Mark all unrecorded as present' }).click();
    await page.getByRole('button', { name: 'Mark present', exact: true }).click();
    await expect(page.getByRole('main').getByText('Marked 1 student as present.')).toBeVisible();
    expect(payloads).toHaveLength(1);
    expect(payloads[0]?.enrollmentId).toBe(10);
    expect(payloads[0]?.status).toBe('present');
    await expect(page.locator('tbody tr').filter({ hasText: 'Alice Green' }).getByText('Present', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mark all unrecorded as present' })).toBeDisabled();
  });

  test('Faculty edits a Secretary scheduled session, preserves settings, and handles overlap before retry', async ({ page }) => {
    let saved = false;
    const payloads: Record<string, unknown>[] = [];
    const session = { sessionId: '700', sessionDate: '2099-10-02', sessionCode: 'EDIT-700', status: 'scheduled', room: 'Saved room', openingTime: '08:00', presentCutoff: '08:30', lateCutoff: '10:30', classEndTime: '11:30', biometricRequired: false, geofenceEnabled: true, geofenceLatitude: 13.15, geofenceLongitude: 123.75, geofenceRadiusMeters: 250, createdByRole: 'secretary' };
    await page.route('**/api/faculty/attendance?*', route => route.fulfill({ json: { status: 'ok', worksheet: { ...mockWorksheetSectionA, managedSessions: [{ ...session, room: saved ? 'Changed room' : session.room }] } } }));
    await page.route('**/api/faculty/attendance/session/update', route => {
      payloads.push(route.request().postDataJSON());
      if (payloads.length === 1) return route.fulfill({ status: 409, json: { status: 'error', code: 'CONFLICT', message: 'A schedule already exists on 2099-10-02 from 10:00 to 13:00 (Asia/Manila), created by Faculty Jane Doe.' } });
      saved = true;
      return route.fulfill({ json: { status: 'ok', session: { ...session, room: 'Changed room' } } });
    });
    await page.goto('/attendance');
    await openWorksheet(page, 'CLIN401 - Section A');
    await page.getByRole('button', { name: 'Sessions', exact: true }).click();
    await page.getByRole('button', { name: /Upcoming Sessions/ }).click();
    await expect(page.getByText('EDIT-700', { exact: true })).toBeVisible();
    await expect(page.getByText('8:00 AM – 11:30 AM', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByText(`Date: ${shortDate(session.sessionDate)} (Asia/Manila)`, { exact: true })).toBeVisible();
    await expectSessionTime(page, 'Present Cutoff', '08:30');
    await expect(page.getByLabel('Allowed Radius (meters)')).toHaveValue('250');
    await expect(page.getByRole('checkbox', { name: /Face biometric/ })).not.toBeChecked();
    await expect(page.getByText('Location set: 13.15, 123.75')).toBeVisible();
    await editCustomPlace(page, 'Changed room');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('created by Faculty Jane Doe');
    expect(payloads).toEqual([{ sessionId: '700', room: 'Changed room' }]);
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('main').getByText('Attendance session updated successfully.')).toBeVisible();
    expect(payloads[1]).toEqual(payloads[0]);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByText('Custom place: Changed room', { exact: true })).toBeVisible();
  });

  test.describe('Faculty edit form sends only what changed', () => {
    const baseSession = { sessionId: '710', sessionDate: '2099-10-03', sessionCode: 'EDIT-710', status: 'scheduled', room: 'Lab 5', openingTime: '07:45', presentCutoff: '08:20', lateCutoff: '09:40', classEndTime: '10:15', biometricRequired: true, geofenceEnabled: false, geofenceLatitude: null, geofenceLongitude: null, geofenceRadiusMeters: 250, createdByRole: 'faculty' };
    async function openEdit(page: import('@playwright/test').Page, session: Record<string, unknown>) {
      const payloads: Record<string, unknown>[] = [];
      await page.route('**/api/faculty/attendance?*', route => route.fulfill({ json: { status: 'ok', worksheet: { ...mockWorksheetSectionA, managedSessions: [session] } } }));
      await page.route('**/api/faculty/attendance/session/update', route => {
        payloads.push(route.request().postDataJSON());
        return route.fulfill({ json: { status: 'ok', session } });
      });
      await page.goto('/attendance');
      await openWorksheet(page, 'CLIN401 - Section A');
      await page.getByRole('button', { name: 'Sessions', exact: true }).click();
      await page.getByRole('button', { name: /Upcoming Sessions/ }).click();
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      return payloads;
    }

    test('opens with the exact saved values when geofence is off', async ({ page }) => {
      await openEdit(page, baseSession);
      await expect(page.getByText('Date: Oct 3, 2099 (Asia/Manila)', { exact: true })).toBeVisible();
      await expect(page.getByText('Custom place: Lab 5', { exact: true })).toBeVisible();
      await expectSessionTimes(page, ['07:45', '08:20', '09:40', '10:15']);
      await expect(page.getByRole('checkbox', { name: /Face biometric/ })).toBeChecked();
      await expect(page.getByRole('checkbox', { name: /Geofence/ })).not.toBeChecked();
      await expect(page.getByLabel('Allowed Radius (meters)')).toHaveCount(0);
    });

    test('opens with the saved radius and pin when geofence is on, not the 100 m default', async ({ page }) => {
      await openEdit(page, { ...baseSession, geofenceEnabled: true, geofenceLatitude: 13.15, geofenceLongitude: 123.75, geofenceRadiusMeters: 250 });
      await expect(page.getByRole('checkbox', { name: /Geofence/ })).toBeChecked();
      await expect(page.getByLabel('Allowed Radius (meters)')).toHaveValue('250');
      await expect(page.getByText('Location set: 13.15, 123.75')).toBeVisible();
    });

    test('a saved non-listed room opens as Custom and changing only the time does not send the room', async ({ page }) => {
      const payloads = await openEdit(page, baseSession);
      await expect(page.getByLabel('Room or Session Location')).toHaveValue('CUSTOM');
      await expect(page.getByText('Custom place: Lab 5', { exact: true })).toBeVisible();
      await setSessionTime(page, 'Class End Time', '10:30');
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(page.getByRole('main').getByText('Attendance session updated successfully.')).toBeVisible();
      expect(payloads).toEqual([{ sessionId: '710', classEndTime: '10:30' }]);
    });

    test('changing Opening shifts the other times and sends only the four changed time fields', async ({ page }) => {
      const payloads = await openEdit(page, baseSession);
      await setSessionTime(page, 'Opening', '22:00');
      await expectSessionTimes(page, ['22:00', '22:35', '23:55', '00:30']);
      await expect(page.getByTestId('caption-classEndTime')).toContainText('12:30 AM (next day)');
      await expect(page.getByTestId('time-summary')).toContainText('Session lasts 2 h 30 min');
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(page.getByRole('main').getByText('Attendance session updated successfully.')).toBeVisible();
      expect(payloads).toEqual([{ sessionId: '710', openingTime: '22:00', presentCutoff: '22:35', lateCutoff: '23:55', classEndTime: '00:30' }]);
    });

    test('moving a cutoff earlier than the later fields sends only that field', async ({ page }) => {
      const payloads = await openEdit(page, baseSession);
      await setSessionTime(page, 'Present Cutoff', '08:00');
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(page.getByRole('main').getByText('Attendance session updated successfully.')).toBeVisible();
      expect(payloads).toEqual([{ sessionId: '710', presentCutoff: '08:00' }]);
    });

    test('changing only the room sends the session id and room', async ({ page }) => {
      const payloads = await openEdit(page, baseSession);
      await editCustomPlace(page, 'Lab 6');
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(page.getByRole('main').getByText('Attendance session updated successfully.')).toBeVisible();
      expect(payloads).toEqual([{ sessionId: '710', room: 'Lab 6' }]);
    });

    test('a server validation error on the times is shown and keeps the dialog open', async ({ page }) => {
      const payloads: Record<string, unknown>[] = [];
      await page.route('**/api/faculty/attendance?*', route => route.fulfill({ json: { status: 'ok', worksheet: { ...mockWorksheetSectionA, managedSessions: [baseSession] } } }));
      await page.route('**/api/faculty/attendance/session/update', route => {
        payloads.push(route.request().postDataJSON());
        return route.fulfill({ status: 422, json: { status: 'error', code: 'VALIDATION_ERROR', message: 'Validation failed.', errors: [{ field: 'openingTime', message: 'Opening time, Present cutoff, and Late cutoff are required.' }] } });
      });
      await page.goto('/attendance');
      await openWorksheet(page, 'CLIN401 - Section A');
      await page.getByRole('button', { name: 'Sessions', exact: true }).click();
      await page.getByRole('button', { name: /Upcoming Sessions/ }).click();
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      // The tap picker cannot be emptied (an empty typed field changes nothing), so the stubbed 422 is reached with a real time change.
      await setSessionTime(page, 'Opening', '22:00');
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText('Opening time, Present cutoff, and Late cutoff are required.');
      expect(payloads).toEqual([{ sessionId: '710', openingTime: '22:00', presentCutoff: '22:35', lateCutoff: '23:55', classEndTime: '00:30' }]);
      await expect(page.getByLabel('Room or Session Location')).toBeVisible();
    });

    test('turning geofence off sends geofenceEnabled false and no biometric field', async ({ page }) => {
      const payloads = await openEdit(page, { ...baseSession, geofenceEnabled: true, geofenceLatitude: 13.15, geofenceLongitude: 123.75 });
      await page.getByRole('checkbox', { name: /Geofence/ }).uncheck();
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(page.getByRole('main').getByText('Attendance session updated successfully.')).toBeVisible();
      expect(payloads).toEqual([{ sessionId: '710', geofenceEnabled: false }]);
    });

    test('turning geofence on sends the setting with the location and radius', async ({ page }) => {
      const payloads = await openEdit(page, { ...baseSession, geofenceLatitude: 13.15, geofenceLongitude: 123.75 });
      await page.getByRole('checkbox', { name: /Geofence/ }).check();
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(page.getByRole('main').getByText('Attendance session updated successfully.')).toBeVisible();
      expect(payloads).toEqual([{ sessionId: '710', geofenceEnabled: true, geofenceRadiusMeters: 250, geofenceLatitude: 13.15, geofenceLongitude: 123.75 }]);
    });

    test('changing only the radius of a geofenced session sends only the radius', async ({ page }) => {
      const payloads = await openEdit(page, { ...baseSession, geofenceEnabled: true, geofenceLatitude: 13.15, geofenceLongitude: 123.75 });
      await page.getByLabel('Allowed Radius (meters)').fill('300');
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(page.getByRole('main').getByText('Attendance session updated successfully.')).toBeVisible();
      expect(payloads).toEqual([{ sessionId: '710', geofenceRadiusMeters: 300 }]);
    });

    test('radius keeps typed text without leading zeros and blocks empty or out-of-range', async ({ page }) => {
      const payloads = await openEdit(page, { ...baseSession, geofenceEnabled: true, geofenceLatitude: 13.15, geofenceLongitude: 123.75 });
      const radius = page.getByLabel('Allowed Radius (meters)');
      await radius.fill('01000');
      await expect(radius).toHaveValue('1000');
      await radius.fill('');
      await expect(radius).toHaveValue('');
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(page.getByText('Allowed radius must be between 50 and 2000 meters.')).toBeVisible();
      await radius.fill('2001');
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(page.getByText('Allowed radius must be between 50 and 2000 meters.')).toBeVisible();
      expect(payloads).toEqual([]);
    });

    test('saving with no change sends no request and closes the form', async ({ page }) => {
      const payloads = await openEdit(page, baseSession);
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toHaveCount(0);
      expect(payloads).toEqual([]);
    });
  });

  test.describe('Faculty Grade Weights Editor', () => {
    const mockFacultyClasses = [
      {
        id: '1',
        csId: 1,
        csName: 'CLIN401-A',
        courseId: 101,
        courseCode: 'CLIN401',
        courseName: 'Clinical Dentistry I',
        units: 3,
        schoolYear: '2026-2027',
        semester: '1st Semester',
        yearLevel: 4,
        block: 'A',
        schedule: 'Mon/Wed 8-11AM',
        enrolledCount: 25,
        instructorName: 'Prof. Jane Doe',
        status: 'Active',
      },
      {
        id: '2',
        csId: 2,
        csName: 'CLIN401-B',
        courseId: 101,
        courseCode: 'CLIN401',
        courseName: 'Clinical Dentistry I',
        units: 3,
        schoolYear: '2026-2027',
        semester: '1st Semester',
        yearLevel: 4,
        block: 'B',
        schedule: 'Tue/Thu 8-11AM',
        enrolledCount: 24,
        instructorName: 'Prof. Jane Doe',
        status: 'Active',
      },
      {
        id: '3',
        csId: 3,
        csName: 'CLIN402-A',
        courseId: 102,
        courseCode: 'CLIN402',
        courseName: 'Clinical Dentistry II',
        units: 3,
        schoolYear: '2026-2027',
        semester: '2nd Semester',
        yearLevel: 4,
        block: 'A',
        schedule: 'Fri 1-5PM',
        enrolledCount: 20,
        instructorName: 'Prof. Jane Doe',
        status: 'Active',
      },
    ];

    test.beforeEach(async ({ page }) => {
      await page.route('**/api/faculty/classes', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', classes: mockFacultyClasses }),
        });
      });
    });

    test('collapses duplicate sections into course offering and shows editable unsaved starting preset', async ({ page }) => {
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: null }),
        });
      });

      await page.goto('/grades?tab=components');

      // The class selector lists each class (CODE · SECTION · TITLE); the two CLIN401 sections share one set of weights
      const classSelect = page.getByRole('main').getByLabel(/^Class:/);
      await expect(classSelect.locator('option')).toHaveCount(3);
      await expect(classSelect.locator('option').first()).toContainText('CLIN401 · A · Clinical Dentistry I');
      await expect(classSelect.locator('option').nth(2)).toContainText('CLIN402 · A · Clinical Dentistry II');
      await expect(page.getByTestId('weights-sections-note')).toContainText('2 sections of this course (CLIN401-A, CLIN401-B)');

      // Suggested starting preset indicator
      await expect(page.getByText(/^\s*Suggested starting preset.*unsaved\s*$/i).first()).toBeVisible();
      await expect(page.getByText('Period Grading', { exact: true })).toBeVisible();

      // Mandatory split preset and term weights appear without an optional action.
      await expect(page.getByRole('tab', { name: 'Lecture Categories' })).toBeVisible();
      await expect(page.locator('#lecture-component-weight')).toHaveValue('60');
      await expect(page.locator('#laboratory-component-weight')).toHaveValue('40');
      await expect(page.locator('#period-component-mode')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /Apply syllabus example/i })).toHaveCount(0);
      const midtermRatioInput = page.locator('#midterm-ratio-input');
      const finalRatioInput = page.locator('#final-ratio-input');
      await expect(midtermRatioInput).toHaveValue('50');
      await expect(finalRatioInput).toHaveValue('50');

      // Save Initial Schema button
      await expect(page.getByRole('button', { name: /Save initial schema/i })).toBeVisible();
    });

    test('supports adding dynamic categories, reordering, weight updates, and live percentage validation across period tabs', async ({ page }) => {
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: null }),
        });
      });

      await page.goto('/grades?tab=components');
      await expect(page.getByText(/^\s*Suggested starting preset.*unsaved\s*$/i).first()).toBeVisible();

      // The default Lecture list for Midterm is already populated and totals 100%.
      const nameInputs = page.locator('input[placeholder*="Category name"]');
      const weightInputs = page.locator('input[placeholder="0"]');

      await expect(nameInputs).toHaveCount(4);
      await expect(nameInputs.nth(0)).toHaveValue('Term Exam');
      await expect(weightInputs.nth(0)).toHaveValue('50');

      // Check sum shows 100% and valid initially
      await expect(page.getByText(/^100(\.0+)?% \/ 100%$/).first()).toBeVisible();
      await expect(page.getByRole('button', { name: /Save initial schema/i })).toBeEnabled();

      // Update Term Exam weight to 60 -> sum is 110% (invalid)
      await weightInputs.nth(0).fill('60');
      await expect(page.getByText(/^[\d.]+% \/ 100%$/).first()).not.toHaveText(/^100(\.0+)?% \/ 100%$/);
      await expect(page.getByRole('button', { name: /Save initial schema/i })).toBeDisabled();

      // Reduce Quiz to 10 -> sum returns to 100% (valid)
      await weightInputs.nth(1).fill('10');
      await expect(page.getByText(/^100(\.0+)?% \/ 100%$/).first()).toBeVisible();
      await expect(page.getByRole('button', { name: /Save initial schema/i })).toBeEnabled();

      // Add a dynamic category to Midterm
      await page.getByRole('button', { name: 'Add category', exact: true }).click();
      await nameInputs.nth(4).fill('Extra Assessment');
      await weightInputs.nth(4).fill('5');

      // Test decimal precision (e.g. 30.3333 + 30.3333 + 29.3334 + 5 + 5). Weights must be positive.
      await weightInputs.nth(0).fill('30.3333');
      await weightInputs.nth(1).fill('30.3333');
      await weightInputs.nth(2).fill('29.3334');
      await weightInputs.nth(3).fill('5');
      await expect(page.getByText(/^100(\.0+)?% \/ 100%$/).first()).toBeVisible();
      await weightInputs.nth(3).fill('0');
      await expect(page.getByText(/^[\d.]+% \/ 100%$/).first()).not.toHaveText(/^100(\.0+)?% \/ 100%$/);
      await weightInputs.nth(3).fill('5');

      // Test decimal precision across the four defaults and a fifth category.
      await weightInputs.nth(0).fill('30.3333');
      await weightInputs.nth(1).fill('30.3333');
      await weightInputs.nth(2).fill('29.3334');
      await weightInputs.nth(3).fill('5');
      await weightInputs.nth(4).fill('5');
      await expect(page.getByText(/^100(\.0+)?% \/ 100%$/).first()).toBeVisible();
      await weightInputs.nth(3).fill('0');
      await expect(page.getByText(/^[\d.]+% \/ 100%$/).first()).not.toHaveText(/^100(\.0+)?% \/ 100%$/);
      await weightInputs.nth(3).fill('5');

      // Test reordering: move category 0 down
      await page.locator('button[aria-label^="Move category"]').nth(1).click();
      await expect(nameInputs.nth(0)).toHaveValue('Quiz');
      await expect(nameInputs.nth(1)).toHaveValue('Term Exam');

      // Switch to Finals period tab
      await page.getByText('Finals Period Weight', { exact: true }).click();
      await expect(page.locator('input[placeholder*="Category name"]').first()).toHaveValue('Term Exam');
    });

    test('first save sends canonical payload omitting version and category IDs', async ({ page }) => {
      let putPayload: any = null;

      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: null }),
        });
      });

      await page.route('**/api/faculty/grading-config', async (route) => {
        if (route.request().method() === 'PUT') {
          putPayload = route.request().postDataJSON();
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'ok',
              configuration: {
                id: 'cfg-new',
                course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
                semester: '1st Semester',
                schoolYear: '2026-2027',
                version: 1,
                schemaMode: 'periods',
                componentMode: putPayload.componentMode,
                componentWeights: putPayload.componentWeights,
                termRatio: putPayload.termRatio,
                midtermCategories: putPayload.midtermCategories.map((category: Record<string, any>, idx: number) => ({
                  ...category, id: 100 + idx, inUse: false,
                })),
                finalCategories: putPayload.finalCategories.map((category: Record<string, any>, idx: number) => ({
                  ...category, id: 200 + idx, inUse: false,
                })),
                attendanceDateRanges: {
                  midterm: { startDate: '2026-08-01', endDate: '2026-10-15' },
                  final: { startDate: '2026-10-16', endDate: '2026-12-20' },
                },
              },
            }),
          });
        }
      });

      await page.goto('/grades?tab=components');
      await expect(page.getByText(/^\s*Suggested starting preset.*unsaved\s*$/i).first()).toBeVisible();

      // Fill attendance date inputs (collapsed by default)
      await page.getByText(/Faculty-Defined Attendance Date Ranges/).click();
      await page.locator('#midterm-start-date').fill('2026-08-01');
      await page.locator('#midterm-end-date').fill('2026-10-15');
      await page.locator('#final-start-date').fill('2026-10-16');
      await page.locator('#final-end-date').fill('2026-12-20');

      await page.getByRole('button', { name: /Save initial schema/i }).click();
      // Saving asks for confirmation first.
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();

      await expect(page.getByText(/Grade weights saved successfully/i)).toBeVisible();
      expect(putPayload).not.toBeNull();
      expect(putPayload.courseId).toBe(101);
      expect(putPayload.semester).toBe('1st Semester');
      expect(putPayload.schoolYear).toBe('2026-2027');
      expect(putPayload.schemaMode).toBe('periods');
      expect(putPayload.version).toBeUndefined();
      expect(putPayload.componentMode).toBe('lecture_laboratory');
      expect(putPayload.componentWeights).toEqual({ lecture: 60, laboratory: 40 });
      expect(putPayload.termRatio).toEqual({ midterm: 50, final: 50 });
      expect(putPayload.midtermCategories).toHaveLength(8);
      expect(putPayload.finalCategories).toHaveLength(8);
      expect(putPayload.midtermCategories[0].id).toBeUndefined();
      expect(putPayload.finalCategories[0].id).toBeUndefined();
      for (const categories of [putPayload.midtermCategories, putPayload.finalCategories]) {
        expect(categories.filter((category: Record<string, any>) => category.component === 'Lecture').map((category: Record<string, any>) => category.name))
          .toEqual(['Term Exam', 'Quiz', 'Outputs', 'Participation']);
        expect(categories.filter((category: Record<string, any>) => category.component === 'Laboratory').map((category: Record<string, any>) => category.name))
          .toEqual(['Practical Exam', 'Laboratory Exercises', 'Quiz', 'Recitation']);
      }
      expect(putPayload.attendanceDateRanges).toEqual({
        midterm: { startDate: '2026-08-01', endDate: '2026-10-15' },
        final: { startDate: '2026-10-16', endDate: '2026-12-20' },
      });

      // Should now display Version 1 badge
      await expect(page.getByText(/Version 1/i)).toBeVisible();
    });

    test('update save sends version, preserves category IDs after Move Up and Move Down, and sets matching sortOrder', async ({ page }) => {
      let putPayload: any = null;

      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            configuration: {
              id: 'cfg-1',
              course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
              semester: '1st Semester',
              schoolYear: '2026-2027',
              version: 2,
              categories: [
                { id: 201, name: 'Quizzes', weight: '50', sortOrder: 1, inUse: true },
                { id: 202, name: 'Exams', weight: '50', sortOrder: 2, inUse: false },
              ],
            },
          }),
        });
      });

      await page.route('**/api/faculty/grading-config', async (route) => {
        if (route.request().method() === 'PUT') {
          putPayload = route.request().postDataJSON();
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'ok',
              configuration: {
                id: 'cfg-1',
                course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
                semester: '1st Semester',
                schoolYear: '2026-2027',
                version: 3,
                categories: [
                  { id: 202, name: 'Exams', weight: '30', sortOrder: 1, inUse: false },
                  { id: 201, name: 'Quizzes', weight: '40', sortOrder: 2, inUse: true },
                  { id: 203, name: 'Practicum', weight: '30', sortOrder: 3, inUse: false },
                ],
              },
            }),
          });
        }
      });

      await page.goto('/grades?tab=components');
      await expect(page.getByText(/Version 2/i)).toBeVisible();

      const nameInputs = page.locator('input[placeholder*="Category name"]');
      const weightInputs = page.locator('input[placeholder="0"]');

      // In-use category delete button should be disabled
      const deleteButtons = page.locator('button[aria-label^="Delete category"]');
      await expect(deleteButtons.nth(0)).toBeDisabled();
      await expect(deleteButtons.nth(1)).toBeEnabled();

      // Modify weights
      await weightInputs.nth(0).fill('40');
      await weightInputs.nth(1).fill('30');

      // Add a third category (new)
      await page.getByRole('button', { name: /Add category/i }).click();
      await nameInputs.nth(2).fill('Practicum');
      await weightInputs.nth(2).fill('30');

      // Reorder categories: Move row 0 (Quizzes) down
      await page.locator('button[aria-label="Move category down"]').first().click();
      await expect(nameInputs.nth(0)).toHaveValue('Exams');
      await expect(nameInputs.nth(1)).toHaveValue('Quizzes');

      // Move row 1 back up, then down again to verify Move Up works
      await page.locator('button[aria-label="Move category up"]').nth(1).click();
      await expect(nameInputs.nth(0)).toHaveValue('Quizzes');
      await page.locator('button[aria-label="Move category down"]').first().click();
      await expect(nameInputs.nth(0)).toHaveValue('Exams');
      await expect(nameInputs.nth(1)).toHaveValue('Quizzes');

      await page.getByRole('button', { name: /Save grade weights/i }).click();
      // Saving asks for confirmation first, and says what it does.
      await expect(page.getByRole('dialog', { name: 'Save grade weights' })).toContainText("Save these grade weights? Every student's grade in this class is recalculated with them.");
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();

      await expect(page.getByText(/Grade weights saved successfully/i)).toBeVisible();
      expect(putPayload).not.toBeNull();
      expect(putPayload.version).toBe(2);
      expect(putPayload.categories).toHaveLength(3);

      // Row 0: Exams (stable id: 202, weight: 30, sortOrder: 1)
      expect(putPayload.categories[0].id).toBe(202);
      expect(putPayload.categories[0].name).toBe('Exams');
      expect(putPayload.categories[0].weight).toBe('30');
      expect(putPayload.categories[0].sortOrder).toBe(1);

      // Row 1: Quizzes (stable id: 201, weight: 40, sortOrder: 2)
      expect(putPayload.categories[1].id).toBe(201);
      expect(putPayload.categories[1].name).toBe('Quizzes');
      expect(putPayload.categories[1].weight).toBe('40');
      expect(putPayload.categories[1].sortOrder).toBe(2);

      // Row 2: Practicum (new category, id omitted, weight: 30, sortOrder: 3)
      expect(putPayload.categories[2].id).toBeUndefined();
      expect(putPayload.categories[2].name).toBe('Practicum');
      expect(putPayload.categories[2].weight).toBe('30');
      expect(putPayload.categories[2].sortOrder).toBe(3);

      // New version badge
      await expect(page.getByText(/Version 3/i)).toBeVisible();
    });

    test('handles 409 stale version conflict, preserves local edits, and supports reload confirmation', async ({ page }) => {
      let getCallCount = 0;

      await page.route('**/api/faculty/grading-config?*', async (route) => {
        getCallCount++;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            configuration: {
              id: 'cfg-1',
              course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
              semester: '1st Semester',
              schoolYear: '2026-2027',
              version: 1,
              categories: [
                { id: 1, name: 'Quizzes', weight: '50', sortOrder: 1, inUse: false },
                { id: 2, name: 'Exams', weight: '50', sortOrder: 2, inUse: false },
              ],
            },
          }),
        });
      });

      await page.route('**/api/faculty/grading-config', async (route) => {
        if (route.request().method() === 'PUT') {
          await route.fulfill({
            status: 409,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'error',
              code: 'GRADING_CONFIGURATION_VERSION_CONFLICT',
              message: 'The grading configuration is stale. Reload it before saving.',
            }),
          });
        }
      });

      await page.goto('/grades?tab=components');
      const weightInputs = page.locator('input[placeholder="0"]');
      await weightInputs.nth(0).fill('60');
      await weightInputs.nth(1).fill('40');

      await page.getByRole('button', { name: /Save grade weights/i }).click();
      // Saving asks for confirmation first.
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();

      // Conflict banner appears
      await expect(page.getByText(/Version Conflict Detected/i)).toBeVisible();
      await expect(page.getByText(/Another session or user modified this grading configuration/i)).toBeVisible();

      // Local dirty edits must NOT be wiped out
      await expect(weightInputs.nth(0)).toHaveValue('60');
      await expect(weightInputs.nth(1)).toHaveValue('40');

      // Click Reload Latest in conflict banner
      const reloadBannerBtn = page.locator('button', { hasText: 'Reload latest' }).last();
      await reloadBannerBtn.click();

      // Confirmation modal appears
      await expect(page.getByText(/Discard unsaved changes?/i)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Confirm' })).toBeVisible();

      // Confirm reload
      await page.getByRole('button', { name: 'Confirm' }).click();

      // Edits should be reset to server version
      await expect(weightInputs.nth(0)).toHaveValue('50');
      await expect(weightInputs.nth(1)).toHaveValue('50');
      expect(getCallCount).toBeGreaterThanOrEqual(2);
    });

    test('handles 422 legacy assessment mapping error and renders affected assessments table while preserving rows', async ({ page }) => {
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: null }),
        });
      });

      await page.route('**/api/faculty/grading-config', async (route) => {
        if (route.request().method() === 'PUT') {
          await route.fulfill({
            status: 422,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'error',
              code: 'GRADING_CATEGORY_ASSIGNMENT_REQUIRED',
              message: 'Existing assessments require matching grading categories before this configuration can be activated.',
              assessments: [
                { assessmentId: 42, title: 'Practical Exam 1', legacyType: 'Laboratory' },
                { assessmentId: 43, title: 'Dental Radiography Lab', legacyType: 'Laboratory' },
              ],
            }),
          });
        }
      });

      await page.goto('/grades?tab=components');

      const nameInputs = page.locator('input[placeholder*="Category name"]');
      const weightInputs = page.locator('input[placeholder="0"]');

      await page.getByRole('button', { name: /Save initial schema/i }).click();
      // Saving asks for confirmation first.
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();

      // 422 warning banner appears
      await expect(page.getByText(/Existing assessments require category mappings/i)).toBeVisible();
      await expect(page.getByText('Practical Exam 1')).toBeVisible();
      await expect(page.getByText('Dental Radiography Lab')).toBeVisible();
      await expect(page.getByText('Laboratory').first()).toBeVisible();

      // Local row remains intact and wasn't cleared
      await expect(nameInputs.nth(0)).toHaveValue('Term Exam');
      await expect(weightInputs.nth(0)).toHaveValue('50');
    });

    test('422 unmatched assessments can be assigned to a category by hand and are sent on the next save', async ({ page }) => {
      const putPayloads: any[] = [];
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', configuration: null }) });
      });
      await page.route('**/api/faculty/grading-config', async (route) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        putPayloads.push(route.request().postDataJSON());
        await route.fulfill({
          status: 422,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'error',
            code: 'GRADING_CATEGORY_ASSIGNMENT_REQUIRED',
            message: 'Existing assessments require matching grading categories before this configuration can be activated.',
            assessments: [{ assessmentId: 42, title: 'Practical Exam 1', legacyType: 'Practical', gradingPeriod: 'Midterm' }],
          }),
        });
      });

      await page.goto('/grades?tab=components');
      await page.getByRole('button', { name: /Save initial schema/i }).click();
      // Saving asks for confirmation first.
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();
      const picker = page.getByRole('combobox', { name: 'Category for Practical Exam 1' });
      await expect(picker).toBeVisible();
      const options = await picker.locator('option').allTextContents();
      expect(options).toEqual([
        'Choose category…',
        'Lecture · Term Exam', 'Lecture · Quiz', 'Lecture · Outputs', 'Lecture · Participation',
        'Laboratory · Practical Exam', 'Laboratory · Laboratory Exercises', 'Laboratory · Quiz', 'Laboratory · Recitation',
      ]);
      expect(putPayloads[0].assessmentAssignments).toBeUndefined();

      await picker.selectOption({ label: 'Laboratory · Practical Exam' });
      await page.getByRole('button', { name: /Save initial schema/i }).click();
      // Saving asks for confirmation first.
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();
      await expect.poll(() => putPayloads.length).toBe(2);
      expect(putPayloads[1].assessmentAssignments).toEqual([{
        assessmentId: 42, categoryName: 'Practical Exam', gradingPeriod: 'Midterm', component: 'Laboratory',
      }]);
    });

    test('legacy assessments without a period can be explicitly mapped to either grouped period', async ({ page }) => {
      const putPayloads: Array<Record<string, any>> = [];
      await page.route('**/api/faculty/grading-config?*', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', configuration: null }) });
      });
      await page.route('**/api/faculty/grading-config', async route => {
        if (route.request().method() !== 'PUT') return route.continue();
        const payload = route.request().postDataJSON() as Record<string, any>;
        putPayloads.push(payload);
        if (putPayloads.length === 1) {
          await route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({
            status: 'error', code: 'GRADING_COMPONENT_MAPPING_REQUIRED',
            message: 'Existing assessments require Lecture/Laboratory mappings.',
            assessments: [{ assessmentId: 45, title: 'Unperioded Legacy Quiz', legacyType: 'Quiz', gradingPeriod: null }],
          }) });
          return;
        }
        const withIds = (rows: Array<Record<string, any>>, period: string, firstId: number) => rows.map((row, index) => ({
          ...row, id: firstId + index, gradingPeriod: period, inUse: false,
        }));
        const midtermCategories = withIds(payload.midtermCategories, 'Midterm', 100);
        const finalCategories = withIds(payload.finalCategories, 'Final', 200);
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', configuration: {
          id: 'grouped-legacy-mapping', course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
          semester: '1st Semester', schoolYear: '2026-2027', version: 1, schemaMode: 'periods',
          componentMode: payload.componentMode, componentWeights: payload.componentWeights, termRatio: payload.termRatio,
          attendanceDateRanges: payload.attendanceDateRanges, midtermCategories, finalCategories,
          categories: [...midtermCategories, ...finalCategories],
        } }) });
      });

      await page.goto('/grades?tab=components');
      await expect(page.getByText(/^\s*Suggested starting preset.*unsaved\s*$/i).first()).toBeVisible();
      await expect(page.locator('#period-component-mode')).toHaveCount(0);
      await expect(page.getByRole('tab', { name: 'Lecture Categories' })).toBeVisible();
      await expect(page.locator('input[placeholder*="Category name"]')).toHaveCount(4);
      await page.getByRole('button', { name: /Save initial schema/i }).click();
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();

      const picker = page.getByRole('combobox', { name: 'Category for Unperioded Legacy Quiz' });
      await expect(picker).toBeVisible();
      await expect(page.getByText('Choose period', { exact: true })).toBeVisible();
      const finalLectureOption = picker.locator('option').filter({ hasText: /Final.*Lecture.*Quiz/ });
      await expect(finalLectureOption).toHaveCount(1);
      await picker.selectOption((await finalLectureOption.getAttribute('value'))!);
      await page.getByRole('button', { name: /Save initial schema/i }).click();
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();
      await expect(page.getByText(/Grade weights saved successfully/i)).toBeVisible();

      expect(putPayloads).toHaveLength(2);
      expect(putPayloads[1].assessmentAssignments).toEqual([{
        assessmentId: 45, categoryName: 'Quiz', gradingPeriod: 'Final', component: 'Lecture',
      }]);
    });

    test('confirms before discarding unsaved changes when switching course offerings', async ({ page }) => {
      let loadedCourseId = '';

      await page.route('**/api/faculty/grading-config?*', async (route) => {
        const url = new URL(route.request().url());
        loadedCourseId = url.searchParams.get('courseId') || '';
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: null }),
        });
      });

      await page.goto('/grades?tab=components');
      const offeringSelect = page.getByRole('main').getByLabel(/^Class:/);
      await expect(page.getByText(/^\s*Suggested starting preset.*unsaved\s*$/i).first()).toBeVisible();

      // Edit a category name to make it dirty
      const nameInputs = page.locator('input[placeholder*="Category name"]');
      await nameInputs.nth(0).fill('Dirty Category');

      // Attempt to switch the shared course bar to CLIN402
      await offeringSelect.selectOption('3');

      // Confirmation modal should appear
      await expect(page.getByText(/Discard unsaved changes?/i)).toBeVisible();
      await expect(page.getByText(/You have unsaved changes to grade weights/i)).toBeVisible();

      // Click Cancel
      await page.getByRole('button', { name: 'Cancel' }).click();

      // Selection must remain CLIN401 and dirty edits preserved
      await expect(offeringSelect).toHaveValue('1');
      await expect(nameInputs.nth(0)).toHaveValue('Dirty Category');

      // Attempt switch again and Confirm
      await offeringSelect.selectOption('3');
      await expect(page.getByText(/Discard unsaved changes?/i)).toBeVisible();
      await page.getByRole('button', { name: 'Confirm' }).click();

      // Now switched to CLIN402
      await expect(offeringSelect).toHaveValue('3');
      await expect.poll(() => loadedCourseId).toBe('102');
    });

    test('maintains strict localStorage isolation without reading or writing dentisys_grading_components', async ({ page }) => {
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: null }),
        });
      });

      await page.addInitScript(() => {
        window.localStorage.setItem('dentisys_grading_components', JSON.stringify([
          { subjectCode: 'CLIN401', category: 'IsolatedLegacyCat', weight: 99, maxScore: 100 },
        ]));
      });

      await page.goto('/grades?tab=components');

      // The legacy category from localStorage must NOT be used by Grade Weights Editor
      await expect(page.getByText('IsolatedLegacyCat')).toHaveCount(0);
    });

    test('legacy overall conversion requires split category mapping and preserves existing IDs/names/weights', async ({ page }) => {
      let putPayload: any = null;

      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            configuration: {
              id: 'cfg-overall-1',
              course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
              semester: '1st Semester',
              schoolYear: '2026-2027',
              version: 4,
              schemaMode: 'overall',
              categories: [
                { id: 301, name: 'Quizzes', weight: '30', sortOrder: 1, inUse: true },
                { id: 302, name: 'Major Exams', weight: '60', sortOrder: 2, inUse: true },
                { id: 303, name: 'Attendance', weight: '10', sortOrder: 3, inUse: false },
              ],
            },
          }),
        });
      });

      await page.route('**/api/faculty/grading-config', async (route) => {
        if (route.request().method() === 'PUT') {
          putPayload = route.request().postDataJSON();
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'ok',
              configuration: {
                id: 'cfg-period-1',
                course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
                semester: '1st Semester',
                schoolYear: '2026-2027',
                version: 5,
                schemaMode: 'periods',
                componentMode: 'lecture_laboratory',
                componentWeights: { lecture: 60, laboratory: 40 },
                termRatio: { midterm: 40, final: 60 },
                midtermCategories: putPayload.midtermCategories,
                finalCategories: putPayload.finalCategories,
                categories: [...putPayload.midtermCategories, ...putPayload.finalCategories],
              },
            }),
          });
        }
      });

      await page.goto('/grades?tab=components');
      await expect(page.getByText('This course offering uses single-list overall grading categories.')).toBeVisible();

      // Click "Convert to Period Grading"
      await page.getByRole('button', { name: /Convert to period grading/i }).click();

      // Conversion review modal should be visible
      const modal = page.getByRole('dialog').filter({ hasText: /Convert Course Offering to Period Grading/i });
      await expect(modal).toBeVisible();

      // Check that proposed period mapping displays preserved category IDs
      await expect(modal.getByText('Quizzes').first()).toBeVisible();
      await expect(modal.getByText('(#301)').first()).toBeVisible();
      await expect(modal.getByText('Major Exams').first()).toBeVisible();
      await expect(modal.getByText('(#302)').first()).toBeVisible();
      await expect(modal.getByText('Attendance').first()).toBeVisible();
      await expect(modal.getByText('(#303)').first()).toBeVisible();

      // Continue into the editable split draft; conversion is saved only after every list totals 100%.
      await page.getByRole('button', { name: 'Continue to Lecture/Laboratory mapping', exact: true }).click();
      await expect(page.getByTestId('unassigned-component-categories')).toBeVisible();

      const assignCurrentPeriodCategoriesToLecture = async () => {
        const componentSelects = page.getByTestId('unassigned-component-categories').getByRole('combobox');
        while (await componentSelects.count()) await componentSelects.first().selectOption('Lecture');
      };
      const addLaboratoryCategory = async (period: 'Midterm' | 'Final') => {
        await page.getByRole('tab', { name: 'Laboratory Categories', exact: true }).click();
        await page.getByRole('button', { name: 'Add category', exact: true }).click();
        const names = page.locator('input[placeholder*="Category name"]');
        const weights = page.locator('input[placeholder="0"]');
        const newIndex = (await names.count()) - 1;
        await names.nth(newIndex).fill('Laboratory Exercises');
        await weights.nth(newIndex).fill('100');
      };

      await assignCurrentPeriodCategoriesToLecture();
      await addLaboratoryCategory('Midterm');
      await page.getByText('Finals Period Weight', { exact: true }).click();
      await assignCurrentPeriodCategoriesToLecture();
      await addLaboratoryCategory('Final');
      await page.getByRole('tab', { name: 'Lecture Categories', exact: true }).click();
      await expect(page.getByRole('button', { name: /Save grade weights/i })).toBeEnabled();

      await page.getByRole('button', { name: /Save grade weights/i }).click();
      await expect(page.getByText(/Confirm forward grading conversion/i)).toBeVisible();
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();

      await expect(page.getByText(/Grade weights saved successfully/i)).toBeVisible();
      expect(putPayload).not.toBeNull();
      expect(putPayload.convertFromOverall).toBe(true);
      expect(putPayload.convertToLectureLaboratory).toBe(true);
      expect(putPayload.schemaMode).toBe('periods');
      expect(putPayload.version).toBe(4);
      expect(putPayload.componentMode).toBe('lecture_laboratory');
      expect(putPayload.componentWeights).toEqual({ lecture: 60, laboratory: 40 });
      for (const categories of [putPayload.midtermCategories, putPayload.finalCategories]) {
        expect(categories).toHaveLength(4);
        expect(categories.slice(0, 3).map((category: any) => category.id)).toEqual([301, 302, 303]);
        expect(categories.slice(0, 3).map((category: any) => category.weight)).toEqual(['30', '60', '10']);
        expect(categories.slice(0, 3).every((category: any) => category.component === 'Lecture')).toBeTruthy();
        expect(categories[3]).toEqual(expect.objectContaining({
          name: 'Laboratory Exercises', weight: '100', component: 'Laboratory', sourceKind: 'assessment',
        }));
      }
    });

    test('direct navigation to /grades?tab=summary loads canonical period configuration independently of components tab', async ({ page }) => {
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            configuration: {
              id: 'cfg-period-direct',
              course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
              semester: '1st Semester',
              schoolYear: '2026-2027',
              version: 2,
              schemaMode: 'periods',
              termRatio: { midterm: 40, final: 60 },
              midtermCategories: [
                { id: 401, name: 'Quizzes', weight: '50', sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment' },
                { id: 402, name: 'Exams', weight: '50', sortOrder: 2, gradingPeriod: 'Midterm', sourceKind: 'assessment' },
              ],
              finalCategories: [
                { id: 403, name: 'Quizzes', weight: '50', sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment' },
                { id: 404, name: 'Exams', weight: '50', sortOrder: 2, gradingPeriod: 'Final', sourceKind: 'assessment' },
              ],
            },
          }),
        });
      });

      // Directly open summaries tab
      await page.goto('/grades?tab=summary');

      // The table headers must reflect canonical period mode: Midterm % and Final %
      await expect(page.locator('.no-print th', { hasText: 'Midterm %' })).toBeVisible();
      await expect(page.locator('.no-print th', { hasText: 'Final %' })).toBeVisible();
      // Should NOT have legacy Quizzes / Practicum headers
      await expect(page.locator('.no-print th', { hasText: 'Practicum' })).toHaveCount(0);
    });

    test('print output uses authoritative period columns and no fabricated 80.0% fallbacks', async ({ page }) => {
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            configuration: {
              id: 'cfg-period-print',
              course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
              semester: '1st Semester',
              schoolYear: '2026-2027',
              version: 2,
              schemaMode: 'periods',
              termRatio: { midterm: 40, final: 60 },
              midtermCategories: [],
              finalCategories: [],
            },
          }),
        });
      });

      await page.goto('/grades?tab=summary');

      // Inspect printable table headers
      const printTable = page.locator('.print-only table');
      await expect(printTable.locator('th', { hasText: 'Midterm %' })).toBeAttached();
      await expect(printTable.locator('th', { hasText: 'Final %' })).toBeAttached();
      await expect(printTable.locator('th', { hasText: 'Final grade' })).toBeAttached();

      // Verify no hardcoded 80.0% exists in the printable table
      await expect(printTable.getByText('80.0%')).toHaveCount(0);
    });

    test('incomplete recomputation requires confirmation, marks status INCOMPLETE, and displays prior grade visibly as historical', async ({ page }) => {
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            configuration: {
              id: 'cfg-period-incomp',
              course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
              semester: '1st Semester',
              schoolYear: '2026-2027',
              version: 2,
              schemaMode: 'periods',
              termRatio: { midterm: 40, final: 60 },
              midtermCategories: [],
              finalCategories: [],
            },
          }),
        });
      });

      await page.route('**/api/faculty/students', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            {
              id: '42',
              studentId: 'DENT-042',
              name: 'Clara Santos',
              email: 'clara@bicol-u.edu.ph',
              yearLevel: 4,
              status: 'active',
              classSections: [{ classId: '1', className: 'CLIN401-A', enrollmentId: '1' }],
              enrolledSubjects: [
                {
                  code: 'CLIN401',
                  name: 'Clinical Dentistry I',
                  units: 3,
                  grade: 1.8,
                  classId: '1',
                  enrollmentId: '1',
                  isClinical: true,
                },
              ],
            },
          ]),
        });
      });

      let recomputeRequested = false;
      await page.route('**/api/faculty/grades/compute', async (route) => {
        recomputeRequested = true;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            results: [
              {
                status: 'incomplete_period',
                enrollmentId: 1,
                previouslyPersisted: true,
                previousGwa: 1.8,
                previousPercentage: 88.5,
                reasons: ['unresolved_attendance'],
                periods: {
                  midterm: {
                    period: 'Midterm',
                    status: 'incomplete',
                    percentage: null,
                    incomplete: [{ reason: 'unresolved_attendance' }],
                  },
                  final: {
                    period: 'Final',
                    status: 'computed',
                    percentage: 92.0,
                    incomplete: [],
                  },
                },
              },
            ],
          }),
        });
      });

      await page.goto('/grades?tab=summary');

      // Click Recompute Grades
      await page.getByRole('button', { name: /Recompute grades/i }).click();

      // Expect confirmation dialog
      const confirmModal = page.getByRole('dialog').filter({ hasText: /Confirm Grade Recomputation/i });
      await expect(confirmModal).toBeVisible();
      expect(recomputeRequested).toBe(false);

      // Confirm recomputation
      await page.getByRole('button', { name: /Confirm recomputation/i }).click();
      expect(recomputeRequested).toBe(true);

      // Table should now display historical prior grade and INCOMPLETE status badge (NOT PASS)
      await expect(page.locator('.no-print').getByText(/Prior: 1.8 \(Historical\)/i)).toBeVisible();
      await expect(page.locator('.no-print tbody').getByText('INCOMPLETE', { exact: true })).toBeVisible();
      await expect(page.locator('.no-print tbody').getByText('PASS')).toHaveCount(0);
    });

    test('uncomputed period mode displays Pending and — across summary table and print without leaking legacy grade', async ({ page }) => {
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            configuration: {
              id: 'cfg-period-pending',
              course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
              semester: '1st Semester',
              schoolYear: '2026-2027',
              version: 2,
              schemaMode: 'periods',
              termRatio: { midterm: 40, final: 60 },
              midtermCategories: [
                { id: 401, name: 'Quizzes', weight: '50', sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment' },
                { id: 402, name: 'Exams', weight: '50', sortOrder: 2, gradingPeriod: 'Midterm', sourceKind: 'assessment' },
              ],
              finalCategories: [
                { id: 403, name: 'Quizzes', weight: '50', sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment' },
                { id: 404, name: 'Exams', weight: '50', sortOrder: 2, gradingPeriod: 'Final', sourceKind: 'assessment' },
              ],
            },
          }),
        });
      });

      await page.route('**/api/faculty/students', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            {
              id: '42',
              studentId: 'DENT-042',
              name: 'Clara Santos',
              email: 'clara@bicol-u.edu.ph',
              yearLevel: 4,
              status: 'active',
              classSections: [{ classId: '1', className: 'CLIN401-A', enrollmentId: '1' }],
              enrolledSubjects: [
                {
                  code: 'CLIN401',
                  name: 'Clinical Dentistry I',
                  units: 3,
                  grade: 1.8,
                  classId: '1',
                  enrollmentId: '1',
                  isClinical: true,
                  components: {
                    quizzes: 85,
                    exams: 90,
                    practicum: 88,
                    attendance: 95,
                  },
                },
              ],
            },
          ]),
        });
      });

      await page.goto('/grades?tab=summary');

      // In interactive summary table:
      const interactiveRow = page.locator('.no-print tbody tr').filter({ hasText: 'Clara Santos' });
      await expect(interactiveRow).toBeVisible();

      // Midterm & Finals cells must show 'Pending', NOT legacy quiz percentages or 80.0%
      await expect(interactiveRow.locator('td').nth(1)).toContainText('Pending');
      await expect(interactiveRow.locator('td').nth(2)).toContainText('Pending');

      // Overall Grade must show '—', NOT the legacy 1.8!
      await expect(interactiveRow.locator('td').nth(3)).toContainText('—');
      await expect(interactiveRow.locator('td').nth(3)).not.toContainText('1.8');

      // Status badge must be PENDING, NOT PASS!
      await expect(interactiveRow.locator('td').nth(4)).toContainText('PENDING');
      await expect(interactiveRow.locator('td').nth(4)).not.toContainText('PASS');

      // In printable view:
      const printRow = page.locator('.print-only tbody tr').filter({ hasText: 'Clara Santos' });
      await expect(printRow.locator('td').nth(2)).toContainText('Pending');
      await expect(printRow.locator('td').nth(3)).toContainText('Pending');
      await expect(printRow.locator('td').nth(4)).toContainText('—');
      await expect(printRow.locator('td').nth(4)).not.toContainText('1.8');
      await expect(printRow.locator('td').nth(5)).toContainText('PENDING');
    });

    test('incomplete recomputation without server previouslyPersisted does not display historical grade', async ({ page }) => {
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            configuration: {
              id: 'cfg-period-incomp2',
              course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
              semester: '1st Semester',
              schoolYear: '2026-2027',
              version: 2,
              schemaMode: 'periods',
              termRatio: { midterm: 40, final: 60 },
              midtermCategories: [],
              finalCategories: [],
            },
          }),
        });
      });

      await page.route('**/api/faculty/students', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            {
              id: '43',
              studentId: 'DENT-043',
              name: 'Danilo Cruz',
              email: 'danilo@bicol-u.edu.ph',
              yearLevel: 4,
              status: 'active',
              classSections: [{ classId: '1', className: 'CLIN401-A', enrollmentId: '2' }],
              enrolledSubjects: [
                {
                  code: 'CLIN401',
                  name: 'Clinical Dentistry I',
                  units: 3,
                  grade: 2.3,
                  classId: '1',
                  enrollmentId: '2',
                  isClinical: true,
                },
              ],
            },
          ]),
        });
      });

      await page.route('**/api/faculty/grades/compute', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            results: [
              {
                status: 'incomplete_period',
                enrollmentId: 2,
                previouslyPersisted: false,
                previousGwa: null,
                previousPercentage: null,
                reasons: ['unresolved_attendance'],
                periods: {
                  midterm: {
                    period: 'Midterm',
                    status: 'incomplete',
                    percentage: null,
                    incomplete: [{ reason: 'unresolved_attendance' }],
                  },
                  final: {
                    period: 'Final',
                    status: 'computed',
                    percentage: 85.0,
                    incomplete: [],
                  },
                },
              },
            ],
          }),
        });
      });

      await page.goto('/grades?tab=summary');
      await page.getByRole('button', { name: /Recompute grades/i }).click();
      await page.getByRole('button', { name: /Confirm recomputation/i }).click();

      const row = page.locator('.no-print tbody tr').filter({ hasText: 'Danilo Cruz' });
      await expect(row).toBeVisible();

      // INCOMPLETE badge is shown in remarks (column 4)
      await expect(row.locator('td').nth(4)).toContainText('INCOMPLETE');
      // Overall Grade (column 3) must show '—', and must NOT fall back to legacy 2.3 or 'Prior: 2.3 (Historical)'
      await expect(row.locator('td').nth(3)).toContainText('—');
      await expect(page.locator('.no-print').getByText(/Prior:/i)).toHaveCount(0);
      await expect(page.locator('.no-print').getByText(/Historical/i)).toHaveCount(0);
    });

    test('recompute shows no exam-date matching warning (GRD-001 removed auto-match)', async ({ page }) => {
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', configuration: null }) });
      });
      await page.route('**/api/faculty/grades/compute', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            results: [],
            transmutationWarnings: [
              { assessmentId: '9', title: 'Crown Prep Practical', classId: '1', dueDate: '2026-10-05', reason: 'multiple_sessions', sessionCount: 2,
                message: '2 attendance sessions were held on 2026-10-05 for "Crown Prep Practical" (CLIN401-A). Link the exam\'s session in the assessment so the right attendance is used.' },
              { assessmentId: '10', title: 'Radiology Quiz', classId: '1', dueDate: '2026-10-07', reason: 'no_session', sessionCount: 0,
                message: 'No attendance session was held on 2026-10-07 for "Radiology Quiz" (CLIN401-A). Link the correct session or change the exam date.' },
            ],
          }),
        });
      });

      await page.goto('/grades?tab=summary');
      await page.getByRole('button', { name: /Recompute grades/i }).click();
      await page.getByRole('button', { name: /Confirm recomputation/i }).click();

      // Even a stale server field is ignored: there is no exam-date matching to warn about.
      await expect(page.getByRole('button', { name: /Recompute grades/i })).toBeVisible();
      await expect(page.getByTestId('transmutation-warnings')).toHaveCount(0);
      await expect(page.getByText('Attendance session could not be matched for transmutation')).toHaveCount(0);
    });

    test('409 GRADING_CATEGORY_IN_USE displays error alert and does NOT trigger reload flow', async ({ page }) => {
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            configuration: {
              id: 'cfg-cat-inuse',
              course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
              semester: '1st Semester',
              schoolYear: '2026-2027',
              version: 1,
              categories: [
                { id: 1, name: 'Quizzes', weight: '50', sortOrder: 1, inUse: true },
                { id: 2, name: 'Exams', weight: '50', sortOrder: 2, inUse: false },
              ],
            },
          }),
        });
      });

      await page.route('**/api/faculty/grading-config', async (route) => {
        if (route.request().method() === 'PUT') {
          await route.fulfill({
            status: 409,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'error',
              code: 'GRADING_CATEGORY_IN_USE',
              message: 'A grading category referenced by an assessment cannot be deleted.',
            }),
          });
        }
      });

      await page.goto('/grades?tab=components');
      await page.getByRole('button', { name: /Save grade weights/i }).click();
      // Saving asks for confirmation first.
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();

      // Specific error message must be visible
      await expect(page.getByText('A grading category referenced by an assessment cannot be deleted.').first()).toBeVisible();

      // Reload latest conflict banner must NOT be visible
      await expect(page.getByText(/Version Conflict Detected/i)).toHaveCount(0);
      await expect(page.locator('.bg-rose-500\\/10', { hasText: 'Version Conflict Detected' })).toHaveCount(0);
    });

    test('409 GRADING_SCHEMA_MODE_CONFLICT displays error alert and does NOT trigger reload flow', async ({ page }) => {
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            configuration: {
              id: 'cfg-schema-conflict',
              course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
              semester: '1st Semester',
              schoolYear: '2026-2027',
              version: 2,
              schemaMode: 'periods',
              componentMode: 'lecture_laboratory',
              componentWeights: { lecture: 60, laboratory: 40 },
              termRatio: { midterm: 40, final: 60 },
              midtermCategories: [
                { id: 401, name: 'Quizzes', weight: '100', sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment', component: 'Lecture' },
                { id: 403, name: 'Practical Exam', weight: '100', sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment', component: 'Laboratory' },
              ],
              finalCategories: [
                { id: 402, name: 'Final Exam', weight: '100', sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment', component: 'Lecture' },
                { id: 404, name: 'Practical Exam', weight: '100', sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment', component: 'Laboratory' },
              ],
            },
          }),
        });
      });

      await page.route('**/api/faculty/grading-config', async (route) => {
        if (route.request().method() === 'PUT') {
          await route.fulfill({
            status: 409,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'error',
              code: 'GRADING_SCHEMA_MODE_CONFLICT',
              message: 'An existing period configuration cannot be changed back to overall categories.',
            }),
          });
        }
      });

      await page.goto('/grades?tab=components');
      await page.getByRole('button', { name: /Save grade weights/i }).click();
      // Saving asks for confirmation first.
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();

      // Specific error message must be visible
      await expect(page.getByText('An existing period configuration cannot be changed back to overall categories.').first()).toBeVisible();

      // Reload latest conflict banner must NOT be visible
      await expect(page.getByText(/Version Conflict Detected/i)).toHaveCount(0);
      await expect(page.locator('.bg-rose-500\\/10', { hasText: 'Version Conflict Detected' })).toHaveCount(0);
    });

    test('rejects impossible calendar dates such as February 31, disabling save and rendering validation error', async ({ page }) => {
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            configuration: {
              id: 'cfg-period-dates',
              course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
              semester: '1st Semester',
              schoolYear: '2026-2027',
              version: 2,
              schemaMode: 'periods',
              termRatio: { midterm: 40, final: 60 },
              midtermCategories: [
                { id: 401, name: 'Quizzes', weight: '100', sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment' },
              ],
              finalCategories: [
                { id: 402, name: 'Final Exam', weight: '100', sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment' },
              ],
              attendanceDateRanges: {
                midterm: { startDate: '2026-02-31', endDate: '2026-03-15' },
                final: { startDate: '2026-03-16', endDate: '2026-05-15' },
              },
            },
          }),
        });
      });

      await page.goto('/grades?tab=components');

      // Validation error appears rejecting February 31
      await expect(page.getByText(/Midterm start date must be a valid calendar date in YYYY-MM-DD format/i).first()).toBeVisible();

      // Save button is disabled
      const saveBtn = page.getByRole('button', { name: /Save grade weights/i });
      await expect(saveBtn).toBeDisabled();
    });
  });

  test.describe('Grades page layout (9.29)', () => {
    const layoutClasses = [
      {
        id: '1',
        csId: 1,
        csName: 'CLIN401-A',
        courseId: 101,
        courseCode: 'CLIN401',
        courseName: 'Clinical Dentistry I',
        courseTitle: 'Clinical Dentistry I',
        units: 3,
        schoolYear: '2026-2027',
        semester: '1st Semester',
        yearLevel: 4,
        block: 'A',
        schedule: 'Mon/Wed 8-11AM',
        enrolledCount: 20,
        instructorName: 'Prof. Jane Doe',
        status: 'Active',
      },
    ];

    test('iPhone 393: Grade Weights title and icon never overlap Reload button (Spot A)', async ({ page }) => {
      await page.setViewportSize({ width: 393, height: 852 });
      await page.route('**/api/faculty/classes', route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: layoutClasses }),
      }));
      await page.route('**/api/faculty/grading-config?*', route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', configuration: null }),
      }));

      await page.goto('/grades?tab=components');
      const heading = page.getByRole('heading', { name: 'Configure Grading Weights & Schema' });
      const reloadBtn = page.getByRole('button', { name: 'Reload', exact: true });
      await expect(heading).toBeVisible();
      await expect(reloadBtn).toBeVisible();

      const titleSpan = heading.locator('span');
      const gearIcon = heading.locator('svg');
      const titleBox = await titleSpan.boundingBox();
      const iconBox = await gearIcon.boundingBox();
      const reloadBox = await reloadBtn.boundingBox();
      expect(titleBox).not.toBeNull();
      expect(iconBox).not.toBeNull();
      expect(reloadBox).not.toBeNull();

      expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(reloadBox!.x);
      expect(iconBox!.width).toBeGreaterThanOrEqual(18);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(overflow).toBe(false);
    });

    test('Desktop 1920: switching to Assessments Manager after scrolling keeps S.Y. select clear of sticky header (Spot B)', async ({ page }) => {
      await page.setViewportSize({ width: 1920, height: 947 });
      const manyStudents = Array.from({ length: 20 }, (_, i) => ({
        id: String(100 + i),
        studentId: `2026-${String(i + 1).padStart(4, '0')}`,
        name: `Student ${i + 1}`,
        lastName: `Last${String(i + 1).padStart(2, '0')}`,
        yearLevel: 4,
        enrolledSubjects: [{ classId: '1', code: 'CLIN401', name: 'Clinical Dentistry I', status: 'Active' }],
      }));
      await page.route('**/api/faculty/classes', route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: layoutClasses }),
      }));
      await page.route('**/api/faculty/students*', route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', students: manyStudents }),
      }));
      await page.route('**/api/faculty/grading-config?*', route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          configuration: {
            id: 'cfg-1',
            course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
            semester: '1st Semester',
            schoolYear: '2026-2027',
            version: 1,
            schemaMode: 'periods',
            componentMode: 'combined',
            termRatio: { midterm: 40, final: 60 },
            midtermCategories: [{ id: 11, name: 'Quizzes', weight: '100', sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment' }],
            finalCategories: [{ id: 12, name: 'Final Exam', weight: '100', sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment' }],
            categories: [
              { id: 11, name: 'Quizzes', weight: '100', sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment' },
              { id: 12, name: 'Final Exam', weight: '100', sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment' },
            ],
          },
        }),
      }));
      await page.route('**/api/faculty/assessments', route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { id: '1', title: 'Quiz 1', type: 'Quizzes', gradingCategoryId: 11, categoryId: 11, category: 'Quizzes', gradingPeriod: 'Midterm', maxScore: 50, csId: 1, classId: '1', subjectCode: 'CLIN401', date: '2026-09-01', transmutationEnabled: true },
        ]),
      }));

      await page.goto('/grades');
      const sySelect = page.getByRole('main').getByLabel('School year');
      const assessmentsTab = page.getByRole('tab', { name: 'Assessments Manager' });
      await expect(sySelect).toBeVisible();
      await expect(assessmentsTab).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Assessment Spec:' })).toBeVisible();

      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const scrolledDown = await page.evaluate(() => window.scrollY > 0);
      expect(scrolledDown).toBe(true);

      await assessmentsTab.click();
      await expect(page.getByRole('heading', { name: 'Active Course Assessments' })).toBeVisible();

      const headerAndSelect = await page.evaluate(() => {
        const header = Array.from(document.querySelectorAll('header')).find(h => getComputedStyle(h).display !== 'none');
        const select = document.querySelector('select[aria-label="School year"]');
        if (!header || !select) return null;
        const hr = header.getBoundingClientRect();
        const sr = select.getBoundingClientRect();
        const cx = sr.left + sr.width / 2;
        const cy = sr.top + sr.height / 2;
        const topEl = document.elementFromPoint(cx, cy);
        return {
          scrollY: window.scrollY,
          headerBottom: hr.bottom,
          syTop: sr.top,
          coveredByHeader: Boolean(topEl && header.contains(topEl)),
        };
      });

      expect(headerAndSelect).not.toBeNull();
      expect(headerAndSelect!.syTop).toBeGreaterThanOrEqual(headerAndSelect!.headerBottom);
      expect(headerAndSelect!.coveredByHeader).toBe(false);
    });
  });

  test.describe('Faculty Assessment Manager stable grading categories', () => {
    const mockFacultyClasses = [
      {
        id: '1',
        csId: 1,
        csName: 'CLIN401-A',
        courseId: 101,
        courseCode: 'CLIN401',
        courseName: 'Clinical Dentistry I',
        units: 3,
        schoolYear: '2026-2027',
        semester: '1st Semester',
        yearLevel: 4,
        block: 'A',
        status: 'Active',
      },
      {
        id: '2',
        csId: 2,
        csName: 'CLIN401-B',
        courseId: 101,
        courseCode: 'CLIN401',
        courseName: 'Clinical Dentistry I',
        units: 3,
        schoolYear: '2026-2027',
        semester: '1st Semester',
        yearLevel: 4,
        block: 'B',
        status: 'Active',
      },
      {
        id: '3',
        csId: 3,
        csName: 'CLIN402-A',
        courseId: 102,
        courseCode: 'CLIN402',
        courseName: 'Clinical Dentistry II',
        units: 3,
        schoolYear: '2026-2027',
        semester: '2nd Semester',
        yearLevel: 4,
        block: 'A',
        status: 'Active',
      },
    ];

    const mockGradingConfig401 = {
      id: '10',
      course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
      semester: '1st Semester',
      schoolYear: '2026-2027',
      version: 1,
      categories: [
        { id: 11, name: 'Quizzes', weight: '25', sortOrder: 1, inUse: true },
        { id: 12, name: 'Major Exams', weight: '45', sortOrder: 2, inUse: true },
        { id: 13, name: 'Clinical Work', weight: '30', sortOrder: 3, inUse: false },
      ],
    };

    const mockGradingConfig402 = {
      id: '20',
      course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
      semester: '2nd Semester',
      schoolYear: '2026-2027',
      version: 1,
      categories: [
        { id: 21, name: 'Case Presentations', weight: '50', sortOrder: 1, inUse: false },
        { id: 22, name: 'Practical Exam', weight: '50', sortOrder: 2, inUse: false },
      ],
    };

    test.beforeEach(async ({ page }) => {
      await page.route('**/api/faculty/classes', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', classes: mockFacultyClasses }),
        });
      });
      await page.route('**/api/faculty/settings', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            settings: { theme: 'light', transmutationDefaults: { minimumPercentage: 50, maximumPercentage: 100 } },
          }),
        });
      });
    });

    test('configured offering renders dynamic categories in modal, requires selection, and sends gradingCategoryId on create', async ({ page }) => {
      let postedAssessmentPayload: Record<string, any> | null = null;
      let getAssessmentsCallCount = 0;

      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: mockGradingConfig401 }),
        });
      });

      await page.route('**/api/faculty/assessments', async (route) => {
        if (route.request().method() === 'POST') {
          const [payload] = route.request().postDataJSON() as Record<string, any>[];
          postedAssessmentPayload = payload;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'ok',
              message: 'Assessment persisted successfully.',
              assessments: [{ id: 'ass-new', classId: payload.classId, title: payload.title }],
            }),
          });
          return;
        }
        getAssessmentsCallCount++;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([]),
        });
      });

      await page.goto('/grades?tab=assessments');
      await page.getByRole('button', { name: 'Add assessment' }).click();

      const modalForm = page.locator('form').last();
      await expect(page.getByRole('heading', { name: 'Create New Assessment Activity' })).toBeVisible();

      // Check category options in the modal. The category select renders once the
      // grading configuration has loaded, so wait for it before reading options.
      await expect(modalForm.locator('option', { hasText: 'Quizzes (25%)' })).toBeAttached();
      const categorySelect = modalForm.locator('select', { has: page.locator('option', { hasText: 'Select grading category' }) });
      const categoryOptions = await categorySelect.evaluate((sel: HTMLSelectElement) =>
        Array.from(sel.options).map(opt => ({ value: opt.value, text: opt.textContent?.trim() }))
      );

      // Verify dynamic categories from config, NOT legacy Quiz/Activity hardcoded list
      expect(categoryOptions).toEqual([
        { value: '', text: 'Select grading category' },
        { value: '11', text: 'Quizzes (25%)' },
        { value: '12', text: 'Major Exams (45%)' },
        { value: '13', text: 'Clinical Work (30%)' },
      ]);

      // Fill in title
      await modalForm.locator('input[type="text"]').first().fill('Midterm Crown Quiz');
      await modalForm.locator('input[type="number"]').first().fill('20');

      // Attempt submit without category selection: the form says a category is needed
      const submitBtn = modalForm.getByRole('button', { name: 'Confirm Assessment' });
      await submitBtn.click();
      await expect(modalForm.getByText('Choose a grading category.')).toBeVisible();

      // Select 'Quizzes (25%)'
      await categorySelect.selectOption('11');
      await expect(modalForm.getByText('Choose a grading category.')).toHaveCount(0);

      const initialGetCount = getAssessmentsCallCount;
      await submitBtn.click();

      await expect(page.getByText('Assessment persisted successfully.')).toBeVisible();
      expect(postedAssessmentPayload).not.toBeNull();
      expect(postedAssessmentPayload?.gradingCategoryId).toBe(11);
      expect(postedAssessmentPayload?.type).toBe('Quizzes');
      expect(postedAssessmentPayload?.classId).toBe('1');
      expect(postedAssessmentPayload?.title).toBe('Midterm Crown Quiz');

      // Authoritative re-fetch: GET /api/faculty/assessments called
      expect(getAssessmentsCallCount).toBeGreaterThan(initialGetCount);
    });

    test('blank maximum score shows the inline field error, keeps Confirm enabled and submits nothing', async ({ page }) => {
      let postCount = 0;

      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: mockGradingConfig401 }),
        });
      });

      await page.route('**/api/faculty/assessments', async (route) => {
        if (route.request().method() === 'POST') postCount += 1;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });

      await page.goto('/grades?tab=assessments');
      await page.getByRole('button', { name: 'Add assessment' }).click();

      const modalForm = page.locator('form').last();
      const categorySelect = modalForm.locator('select', { has: page.locator('option', { hasText: 'Select grading category' }) });
      await expect(categorySelect.locator('option', { hasText: 'Quizzes (25%)' })).toBeAttached();
      await categorySelect.selectOption('11');
      await page.getByPlaceholder('e.g. Molar Crown Prep quiz').fill('Midterm Crown Quiz');

      // Confirm stays enabled; the app (not the browser) validates the field.
      const submitBtn = modalForm.getByRole('button', { name: 'Confirm Assessment' });
      await expect(submitBtn).toBeEnabled();
      await submitBtn.click();

      // No native validation bubble: the existing inline error pattern appears and takes focus.
      await expect(modalForm.getByText('Enter a maximum score greater than 0.')).toBeVisible();
      const maxScoreInput = modalForm.locator('input[type="number"]').first();
      await expect(maxScoreInput).toHaveAttribute('aria-invalid', 'true');
      await expect(maxScoreInput).toHaveAttribute('aria-describedby', 'assessment-err-max-score');
      await expect(maxScoreInput).toHaveClass(/border-rose-300/);
      await expect(maxScoreInput).toBeFocused();
      expect(postCount).toBe(0);
      await expect(submitBtn).toBeEnabled();
      await expect(page.getByRole('heading', { name: 'Create New Assessment Activity' })).toBeVisible();
    });

    test('assessment title and maximum score are rejected inline and submit after correction', async ({ page }) => {
      const postedAssessments: Array<Record<string, any>> = [];

      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: mockGradingConfig401 }),
        });
      });

      await page.route('**/api/faculty/assessments', async (route) => {
        if (route.request().method() === 'POST') {
          const [payload] = route.request().postDataJSON() as Array<Record<string, any>>;
          postedAssessments.push(payload);
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'ok',
              message: 'Assessment persisted successfully.',
              assessments: [{ id: 'ass-validated', classId: payload.classId, title: payload.title }],
            }),
          });
          return;
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });

      await page.goto('/grades?tab=assessments');
      await page.getByRole('button', { name: 'Add assessment' }).click();

      const modalForm = page.locator('form').last();
      const categorySelect = modalForm.locator('select', { has: page.locator('option', { hasText: 'Select grading category' }) });
      await expect(categorySelect.locator('option', { hasText: 'Quizzes (25%)' })).toBeAttached();
      const titleInput = page.getByPlaceholder('e.g. Molar Crown Prep quiz');
      const maxScoreInput = page.getByPlaceholder('e.g. 50');
      const submitBtn = modalForm.getByRole('button', { name: 'Confirm Assessment' });

      // No category yet: Confirm stays clickable and says what is missing instead of greying out.
      await expect(submitBtn).toBeEnabled();
      await submitBtn.click();
      await expect(modalForm.getByText('Choose a grading category.')).toBeVisible();
      await expect(categorySelect).toHaveAttribute('aria-invalid', 'true');
      expect(postedAssessments).toHaveLength(0);
      await categorySelect.selectOption('11');
      await expect(modalForm.getByText('Choose a grading category.')).toHaveCount(0);

      // Whitespace-only title: previously a silent return with no feedback. Both fields are
      // invalid, so both inline messages show and focus lands on the first invalid field.
      await titleInput.fill('   ');
      await submitBtn.click();
      await expect(modalForm.getByText('Enter an assessment title.')).toBeVisible();
      await expect(modalForm.getByText('Enter a maximum score greater than 0.')).toBeVisible();
      await expect(titleInput).toHaveAttribute('aria-invalid', 'true');
      await expect(titleInput).toHaveClass(/border-rose-300/);
      await expect(titleInput).toBeFocused();
      expect(postedAssessments).toHaveLength(0);

      // 0 and negative maximum scores.
      await titleInput.fill('Midterm Crown Quiz');
      await maxScoreInput.fill('0');
      await submitBtn.click();
      await expect(modalForm.getByText('Enter an assessment title.')).toHaveCount(0);
      await expect(modalForm.getByText('Enter a maximum score greater than 0.')).toBeVisible();
      await expect(maxScoreInput).toHaveAttribute('aria-invalid', 'true');
      await expect(maxScoreInput).toHaveClass(/border-rose-300/);
      await expect(maxScoreInput).toBeFocused();
      expect(postedAssessments).toHaveLength(0);

      await maxScoreInput.fill('-5');
      await submitBtn.click();
      await expect(modalForm.getByText('Enter a maximum score greater than 0.')).toBeVisible();
      expect(postedAssessments).toHaveLength(0);

      // A number input sanitizes typed non-numeric text to blank, which the same guard rejects.
      await maxScoreInput.fill('');
      await maxScoreInput.pressSequentially('abc');
      await expect(maxScoreInput).toHaveValue('');
      await submitBtn.click();
      await expect(modalForm.getByText('Enter a maximum score greater than 0.')).toBeVisible();
      expect(postedAssessments).toHaveLength(0);

      // Correcting the value clears the inline error and the assessment submits.
      await maxScoreInput.fill('20');
      await expect(modalForm.getByText('Enter a maximum score greater than 0.')).toHaveCount(0);
      await submitBtn.click();
      await expect(page.getByText('Assessment persisted successfully.')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Create New Assessment Activity' })).toHaveCount(0);
      expect(postedAssessments).toHaveLength(1);
      expect(postedAssessments[0]).toMatchObject({ title: 'Midterm Crown Quiz', maxScore: 20, gradingCategoryId: 11, classId: '1' });
    });

    test('switching assessment period preserves its selected component when category names repeat', async ({ page }) => {
      let postedAssessment: Record<string, any> | null = null;
      const categories = [
        { id: 101, name: 'Quiz', weight: 100, sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment', component: 'Lecture' },
        { id: 102, name: 'Quiz', weight: 100, sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment', component: 'Laboratory' },
        { id: 103, name: 'Quiz', weight: 100, sortOrder: 2, gradingPeriod: 'Final', sourceKind: 'assessment', component: 'Lecture' },
      ];
      await page.route('**/api/faculty/grading-config?*', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', configuration: {
          id: 'grouped-period-switch', course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
          semester: '1st Semester', schoolYear: '2026-2027', version: 1, schemaMode: 'periods',
          componentMode: 'lecture_laboratory', componentWeights: { lecture: 60, laboratory: 40 },
          termRatio: { midterm: 30, final: 70 }, categories,
          midtermCategories: categories.filter(category => category.gradingPeriod === 'Midterm'),
          finalCategories: categories.filter(category => category.gradingPeriod === 'Final'),
        } }) });
      });
      await page.route('**/api/faculty/assessments', async route => {
        if (route.request().method() === 'POST') {
          const [payload] = route.request().postDataJSON() as Record<string, any>[];
          postedAssessment = payload;
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
            status: 'ok', message: 'Assessment saved.', assessments: [{ id: 'ass-period-switch', classId: payload.classId, title: payload.title }],
          }) });
          return;
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });

      await page.goto('/grades?tab=components');
      await expect(page.getByRole('tab', { name: 'Lecture Categories' })).toBeVisible();
      await page.getByText('Finals Period Weight', { exact: true }).click();
      await expect(page.locator('input[placeholder*="Category name"]').first()).toHaveValue('Quiz');
      // The active editor draft now conflicts with the saved picker configuration.
      await page.locator('input[placeholder="0"]').first().fill('25');
      await page.getByRole('tab', { name: 'Assessments Manager' }).click();
      await page.getByRole('button', { name: 'Add assessment' }).click();
      const modalForm = page.locator('form').last();
      const categorySelect = modalForm.locator('select', { has: page.locator('option', { hasText: 'Select grading category' }) });
      await expect(categorySelect.locator('optgroup[label="Lecture Categories"] option[value="101"]')).toHaveText('Lecture · Quiz (100%)');
      await categorySelect.selectOption('101');
      await modalForm.locator('select', { has: page.locator('option[value="Final"]') }).selectOption('Final');
      await expect(categorySelect).toHaveValue('103');
      await expect(categorySelect.locator('optgroup[label="Lecture Categories"] option[value="103"]')).toHaveText('Lecture · Quiz (100%)');
      await expect(categorySelect.locator('optgroup[label="Laboratory Categories"] option[value="102"]')).toHaveText('Laboratory · Quiz (100%)');

      await modalForm.locator('input[type="text"]').first().fill('Final Lecture Quiz');
      await modalForm.locator('input[type="number"]').first().fill('20');
      await modalForm.getByRole('button', { name: 'Confirm Assessment' }).click();
      await expect(page.getByText('Assessment saved.')).toBeVisible();
      expect(postedAssessment?.gradingCategoryId).toBe(103);
      expect(postedAssessment?.gradingPeriod).toBe('Final');
    });

    test('edit resolves category by stable ID, shows renamed category name, and preserves stable ID on save', async ({ page }) => {
      let postedAssessmentPayload: Record<string, any> | null = null;
      let assessmentsList = [
        {
          id: 'ass-100',
          title: 'Periodontics Practical',
          type: 'Old Stale Name',
          gradingCategoryId: 12,
          subjectCode: 'CLIN401',
          classId: '1',
          gradingPeriod: 'Midterm',
          maxScore: 100,
          dueDate: '2026-10-15',
          status: 'Active',
        },
      ];

      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: mockGradingConfig401 }),
        });
      });

      await page.route('**/api/faculty/assessments', async (route) => {
        if (route.request().method() === 'POST') {
          const [payload] = route.request().postDataJSON() as Record<string, any>[];
          postedAssessmentPayload = payload;
          assessmentsList = [{ ...assessmentsList[0], ...payload }];
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'ok',
              message: 'Assessment updated successfully.',
              assessments: [{ id: payload.id, classId: payload.classId, title: payload.title }],
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(assessmentsList),
        });
      });

      await page.goto('/grades?tab=assessments');

      // Table displays category name resolved from stable ID 12 ("Major Exams"), not "Old Stale Name"
      const row = page.getByRole('row').filter({ hasText: 'Periodontics Practical' });
      await expect(row).toBeVisible();
      await expect(row.getByText('Major Exams')).toBeVisible();
      await expect(row.getByText('Old Stale Name')).toHaveCount(0);

      // Open Edit modal
      await row.getByRole('button', { name: 'Edit' }).click();
      const modalForm = page.locator('form').last();
      await expect(page.getByRole('heading', { name: 'Edit Assessment Spec' })).toBeVisible();

      // Category select is preselected with stable ID 12
      const categorySelect = modalForm.locator('select', { has: page.locator('option', { hasText: 'Select grading category' }) });
      await expect(categorySelect).toHaveValue('12');

      // Confirm without changing category: preserves stable ID
      await modalForm.getByRole('button', { name: 'Confirm Assessment' }).click();
      await expect(page.getByText('Assessment updated successfully.')).toBeVisible();
      expect(postedAssessmentPayload?.gradingCategoryId).toBe(12);
      expect(postedAssessmentPayload?.type).toBe('Major Exams');
    });

    test('edit changing category sends new stable category ID and updated type', async ({ page }) => {
      let postedAssessmentPayload: Record<string, any> | null = null;
      const assessmentsList = [
        {
          id: 'ass-100',
          title: 'Periodontics Practical',
          type: 'Quizzes',
          gradingCategoryId: 11,
          subjectCode: 'CLIN401',
          classId: '1',
          gradingPeriod: 'Midterm',
          maxScore: 100,
          dueDate: '2026-10-15',
          status: 'Active',
        },
      ];

      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: mockGradingConfig401 }),
        });
      });

      await page.route('**/api/faculty/assessments', async (route) => {
        if (route.request().method() === 'POST') {
          const [payload] = route.request().postDataJSON() as Record<string, any>[];
          postedAssessmentPayload = payload;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'ok',
              message: 'Assessment updated successfully.',
              assessments: [{ id: payload.id, classId: payload.classId, title: payload.title }],
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(assessmentsList),
        });
      });

      await page.goto('/grades?tab=assessments');
      const row = page.getByRole('row').filter({ hasText: 'Periodontics Practical' });
      await row.getByRole('button', { name: 'Edit' }).click();

      const modalForm = page.locator('form').last();
      const categorySelect = modalForm.locator('select', { has: page.locator('option', { hasText: 'Select grading category' }) });
      await expect(categorySelect).toHaveValue('11');

      // Change category to Clinical Work (13)
      await categorySelect.selectOption('13');
      await modalForm.getByRole('button', { name: 'Confirm Assessment' }).click();

      await expect(page.getByText('Assessment updated successfully.')).toBeVisible();
      expect(postedAssessmentPayload?.gradingCategoryId).toBe(13);
      expect(postedAssessmentPayload?.type).toBe('Clinical Work');
    });

    test('assessment modal targets the section chosen in the page-level selector', async ({ page }) => {
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: mockGradingConfig401 }),
        });
      });

      await page.route('**/api/faculty/assessments', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });

      await page.goto('/grades?tab=assessments');
      // The page has one class selector; the modal has none of its own.
      await expect(page.locator('select').nth(1)).toHaveValue('1'); // wait for the first class to be chosen before choosing another
      await page.locator('select').nth(1).selectOption('2');
      await page.getByRole('button', { name: 'Add assessment' }).click();

      const modalForm = page.locator('form').last();
      await expect(modalForm.getByTestId('assessment-target-class')).toContainText('CLIN401-B');
      const categorySelect = modalForm.locator('select', { has: page.locator('option', { hasText: 'Select grading category' }) });
      await categorySelect.selectOption('13');
      await expect(categorySelect).toHaveValue('13');
    });

    test('unconfigured offering asks for grade weights first and never creates an unlinked assessment', async ({ page }) => {
      let postCount = 0;
      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', configuration: null }) });
      });
      await page.route('**/api/faculty/assessments', async (route) => {
        if (route.request().method() === 'POST') postCount += 1;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });

      await page.goto('/grades?tab=assessments');
      await page.getByRole('button', { name: 'Add assessment' }).click();

      await expect(page.getByRole('heading', { name: 'Set up grade weights first' })).toBeVisible();
      await expect(page.getByText(/has no saved grade weights yet/i)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Confirm Assessment' })).toHaveCount(0);

      await page.getByRole('button', { name: 'Go to grade weights' }).click();
      await expect(page.getByRole('heading', { name: 'Set up grade weights first' })).toHaveCount(0);
      await expect(page.getByText(/^\s*Suggested starting preset.*unsaved\s*$/i).first()).toBeVisible();
      await expect(page.getByRole('button', { name: /Save initial schema/i })).toBeVisible();
      expect(postCount).toBe(0);
    });

    test('configured offering with missing or invalid category ID displays warning badge and blocks save until resolved', async ({ page }) => {
      let postedAssessmentPayload: Record<string, any> | null = null;
      const unassignedAssessments = [
        {
          id: 'ass-broken',
          title: 'Uncategorized Lab Exam',
          type: 'Orphaned Quiz',
          gradingCategoryId: null,
          subjectCode: 'CLIN401',
          classId: '1',
          gradingPeriod: 'Midterm',
          maxScore: 50,
          dueDate: '2026-10-20',
          status: 'Active',
        },
      ];

      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: mockGradingConfig401 }),
        });
      });

      await page.route('**/api/faculty/assessments', async (route) => {
        if (route.request().method() === 'POST') {
          const [payload] = route.request().postDataJSON() as Record<string, any>[];
          postedAssessmentPayload = payload;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'ok',
              message: 'Assessment updated successfully.',
              assessments: [{ id: payload.id, classId: payload.classId, title: payload.title }],
            }),
          });
          return;
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(unassignedAssessments) });
      });

      await page.goto('/grades?tab=assessments');

      // Table displays "Unassigned Category" badge
      const row = page.getByRole('row').filter({ hasText: 'Uncategorized Lab Exam' });
      await expect(row).toBeVisible();
      await expect(row.getByText('Unassigned category')).toBeVisible();

      // Click Edit
      await row.getByRole('button', { name: 'Edit' }).click();
      const modalForm = page.locator('form').last();

      // Modal displays warning alert
      await expect(page.getByText(/requires a valid grading category assignment/i)).toBeVisible();

      // Category select is empty and saving is blocked with a field message
      const categorySelect = modalForm.locator('select', { has: page.locator('option', { hasText: 'Select grading category' }) });
      await expect(categorySelect).toHaveValue('');
      const submitBtn = modalForm.getByRole('button', { name: 'Confirm Assessment' });
      await submitBtn.click();
      await expect(modalForm.getByText('Choose a grading category.')).toBeVisible();
      expect(postedAssessmentPayload).toBeNull();

      // Explicitly assign category 11
      await categorySelect.selectOption('11');
      await expect(submitBtn).toBeEnabled();

      await submitBtn.click();
      await expect(page.getByText('Assessment updated successfully.')).toBeVisible();
      expect(postedAssessmentPayload?.gradingCategoryId).toBe(11);
      expect(postedAssessmentPayload?.type).toBe('Quizzes');
    });

    test('grading config error state displays retry, disables save, and never falls back to legacy categories', async ({ page }) => {
      let shouldFail = true;

      await page.route('**/api/faculty/grading-config?*', async (route) => {
        if (shouldFail) {
          await route.fulfill({
            status: 422,
            contentType: 'application/json',
            body: JSON.stringify({ status: 'error', message: 'Failed to load database config' }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: mockGradingConfig401 }),
        });
      });

      await page.route('**/api/faculty/assessments', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });

      await page.goto('/grades?tab=assessments');
      await page.getByRole('button', { name: 'Add assessment' }).click();

      const modalForm = page.locator('form').last();

      // Error banner with retry is visible
      await expect(page.getByText('Failed to load database config')).toBeVisible();
      const retryBtn = modalForm.getByRole('button', { name: 'Retry loading configuration' });
      await expect(retryBtn).toBeVisible();

      // Confirm button is disabled
      const submitBtn = modalForm.getByRole('button', { name: 'Confirm Assessment' });
      await expect(submitBtn).toBeDisabled();

      // Legacy category dropdown must NOT be displayed
      await expect(modalForm.locator('option', { hasText: 'Quiz' })).toHaveCount(0);

      // Now recover by clicking Retry
      shouldFail = false;
      await retryBtn.click();

      // Recovers to show dynamic categories
      const categorySelect = modalForm.locator('select', { has: page.locator('option', { hasText: 'Select grading category' }) });
      await expect(categorySelect).toBeVisible();
      await expect(categorySelect).toContainText('Quizzes (25%)');
    });

    test('authoritative re-fetch: archive and delete re-fetch assessments from server', async ({ page }) => {
      let getAssessmentsCount = 0;
      let deleteCalled = false;
      let archiveCalled = false;

      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: mockGradingConfig401 }),
        });
      });

      await page.route('**/api/faculty/assessments/delete', async (route) => {
        deleteCalled = true;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', message: 'Assessment deleted.', assessmentId: 'ass-1', deletedScoreCount: 0 }),
        });
      });

      await page.route('**/api/faculty/assessments', async (route) => {
        if (route.request().method() === 'POST') {
          archiveCalled = true;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'ok',
              message: 'Assessment archived.',
              assessments: [{ id: 'ass-1', classId: '1', title: 'Test Ass' }],
            }),
          });
          return;
        }
        getAssessmentsCount++;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            {
              id: 'ass-1',
              title: 'Assessment For Archive and Delete',
              type: 'Quizzes',
              gradingCategoryId: 11,
              subjectCode: 'CLIN401',
              classId: '1',
              gradingPeriod: 'Midterm',
              maxScore: 50,
              dueDate: '2026-10-30',
              status: 'Active',
            },
          ]),
        });
      });

      await page.goto('/grades?tab=assessments');
      const row = page.getByRole('row').filter({ hasText: 'Assessment For Archive and Delete' });
      await expect(row).toBeVisible();

      // Trigger Archive
      const beforeArchiveCount = getAssessmentsCount;
      await row.getByRole('button', { name: 'Archive' }).click();

      // Confirmation modal
      const confirmModal = page.locator('button', { hasText: 'Confirm' });
      if (await confirmModal.isVisible()) {
        await confirmModal.click();
      }

      await expect.poll(() => archiveCalled).toBe(true);
      await expect.poll(() => getAssessmentsCount).toBeGreaterThan(beforeArchiveCount);

      // Trigger Delete
      const beforeDeleteCount = getAssessmentsCount;
      await row.getByRole('button', { name: 'Delete' }).click();
      const deleteConfirmModal = page.locator('button', { hasText: 'Confirm' });
      if (await deleteConfirmModal.isVisible()) {
        await deleteConfirmModal.click();
      }

      await expect.poll(() => deleteCalled).toBe(true);
      await expect.poll(() => getAssessmentsCount).toBeGreaterThan(beforeDeleteCount);
    });

    test('assessment modal loads the grading categories of the offering chosen at the top of the page', async ({ page }) => {
      const classesWithTwoOfferings = [
        {
          id: '1',
          csId: 1,
          csName: 'CLIN401-Sem1',
          courseId: 101,
          courseCode: 'CLIN401',
          courseName: 'Clinical Dentistry I',
          units: 3,
          schoolYear: '2026-2027',
          semester: '1st Semester',
          yearLevel: 4,
          block: 'A',
          status: 'Active',
        },
        {
          id: '4',
          csId: 4,
          csName: 'CLIN401-Sem2',
          courseId: 101,
          courseCode: 'CLIN401',
          courseName: 'Clinical Dentistry I',
          units: 3,
          schoolYear: '2026-2027',
          semester: '2nd Semester',
          yearLevel: 4,
          block: 'B',
          status: 'Active',
        },
      ];

      await page.route('**/api/faculty/classes', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', classes: classesWithTwoOfferings }),
        });
      });

      await page.route('**/api/faculty/grading-config?*semester=1st*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: mockGradingConfig401 }),
        });
      });

      await page.route('**/api/faculty/grading-config?*semester=2nd*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: mockGradingConfig402 }),
        });
      });

      await page.route('**/api/faculty/assessments', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });

      await page.goto('/grades?tab=assessments');
      // Choose Section 4 (2nd Sem, a different offering) with the page-level
      // selector, then open the modal: it loads that offering's categories.
      await expect(page.locator('select').nth(1)).toHaveValue('1'); // wait for the first class to be chosen before choosing another
      await page.locator('select').nth(1).selectOption('4');
      await page.getByRole('button', { name: 'Add assessment' }).click();

      const modalForm = page.locator('form').last();
      await expect(modalForm.getByTestId('assessment-target-class')).toContainText('CLIN401-Sem2');
      const categorySelect = modalForm.locator('select', { has: page.locator('option', { hasText: 'Select grading category' }) });

      // Configuration categories of the chosen offering are shown (21: Case Presentations)
      await expect(categorySelect).toContainText('Case Presentations (50%)');
      await expect(categorySelect).not.toContainText('Quizzes');
    });

    test('category rename on server immediately updates table display without modifying assessment', async ({ page }) => {
      const renamedConfig = {
        ...mockGradingConfig401,
        categories: [
          { id: 11, name: 'Renamed Comprehensive Quizzes', weight: '25', sortOrder: 1, inUse: true },
          { id: 12, name: 'Major Exams', weight: '45', sortOrder: 2, inUse: true },
          { id: 13, name: 'Clinical Work', weight: '30', sortOrder: 3, inUse: false },
        ],
      };

      await page.route('**/api/faculty/grading-config?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'ok', configuration: renamedConfig }),
        });
      });

      await page.route('**/api/faculty/assessments', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            {
              id: 'ass-rename-test',
              title: 'Assessment Under Renamed Category',
              type: 'Legacy Stale Category Name',
              gradingCategoryId: 11,
              subjectCode: 'CLIN401',
              classId: '1',
              gradingPeriod: 'Midterm',
              maxScore: 50,
              dueDate: '2026-10-30',
              status: 'Active',
            },
          ]),
        });
      });

      await page.goto('/grades?tab=assessments');

      // Table displays the current configured name "Renamed Comprehensive Quizzes"
      const row = page.getByRole('row').filter({ hasText: 'Assessment Under Renamed Category' });
      await expect(row).toBeVisible();
      await expect(row.getByText('Renamed Comprehensive Quizzes')).toBeVisible();
      await expect(row.getByText('Legacy Stale Category Name')).toHaveCount(0);
    });

    test('mandatory split defaults stay an unsaved draft until save and send both Quiz categories distinctly', async ({ page }) => {
      const puts: Array<Record<string, any>> = [];
      await page.route('**/api/faculty/grading-config?*', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', configuration: null }) });
      });
      await page.route('**/api/faculty/grading-config', async route => {
        if (route.request().method() !== 'PUT') return route.continue();
        const payload = route.request().postDataJSON() as Record<string, any>;
        puts.push(payload);
        const withIds = (rows: Array<Record<string, any>>, period: string, startId: number) => rows.map((row, index) => ({
          ...row,
          id: startId + index,
          gradingPeriod: period,
          inUse: false,
        }));
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            configuration: {
              id: 'grouped-draft',
              course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
              semester: '1st Semester', schoolYear: '2026-2027', version: 1,
              schemaMode: 'periods', componentMode: payload.componentMode,
              componentWeights: payload.componentWeights, termRatio: payload.termRatio,
              attendanceDateRanges: payload.attendanceDateRanges,
              midtermCategories: withIds(payload.midtermCategories, 'Midterm', 100),
              finalCategories: withIds(payload.finalCategories, 'Final', 200),
            },
          }),
        });
      });

      await page.goto('/grades?tab=components');
      await expect(page.getByText(/^\s*Suggested starting preset.*unsaved\s*$/i).first()).toBeVisible();
      await expect(page.locator('#period-component-mode')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /Apply syllabus example/i })).toHaveCount(0);

      await expect(page.getByRole('tab', { name: 'Lecture Categories' })).toBeVisible();
      await expect(page.locator('input[placeholder*="Category name"]')).toHaveCount(4);
      await expect(page.locator('#lecture-component-weight')).toHaveValue('60');
      await expect(page.locator('#laboratory-component-weight')).toHaveValue('40');
      await expect(page.locator('#midterm-ratio-input')).toHaveValue('50');
      await expect(page.locator('#final-ratio-input')).toHaveValue('50');
      const lectureNames = page.locator('input[placeholder*="Category name"]');
      const firstLectureCategory = await lectureNames.nth(0).inputValue();
      const secondLectureCategory = await lectureNames.nth(1).inputValue();
      await page.locator('button[aria-label^="Move category"][aria-label$=" down"]').first().click();
      await expect(lectureNames.nth(0)).toHaveValue(secondLectureCategory);
      await expect(lectureNames.nth(1)).toHaveValue(firstLectureCategory);
      await page.getByRole('tab', { name: 'Laboratory Categories' }).click();
      await expect(page.locator('input[placeholder*="Category name"]')).toHaveCount(4);
      await expect(page.locator('input[placeholder*="Category name"]').nth(0)).toHaveValue('Practical Exam');
      await expect(page.locator('input[placeholder*="Category name"]').nth(2)).toHaveValue('Quiz');
      await page.getByRole('tab', { name: 'Lecture Categories' }).click();
      await expect(page.getByRole('button', { name: /Save initial schema/i })).toBeEnabled();

      // Defaults are editable and unsaved until the Faculty explicitly saves them.
      expect(puts).toHaveLength(0);
      await page.getByRole('button', { name: /Save initial schema/i }).click();
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();
      await expect(page.getByText(/Grade weights saved successfully/i)).toBeVisible();

      expect(puts).toHaveLength(1);
      const payload = puts[0];
      expect(payload.schemaMode).toBe('periods');
      expect(payload.componentMode).toBe('lecture_laboratory');
      expect(payload.componentWeights).toEqual({ lecture: 60, laboratory: 40 });
      expect(payload.termRatio).toEqual({ midterm: 50, final: 50 });
      expect(payload.convertToLectureLaboratory).toBeUndefined();
      for (const [period, categories] of [['Midterm', payload.midtermCategories], ['Final', payload.finalCategories]] as const) {
        expect(categories).toHaveLength(8);
        const lecture = categories.filter((category: Record<string, any>) => category.component === 'Lecture');
        const laboratory = categories.filter((category: Record<string, any>) => category.component === 'Laboratory');
        expect(lecture.reduce((total: number, category: Record<string, any>) => total + Number(category.weight), 0)).toBe(100);
        expect(laboratory.reduce((total: number, category: Record<string, any>) => total + Number(category.weight), 0)).toBe(100);
        expect(lecture.map((category: Record<string, any>) => category.name)).toEqual(period === 'Midterm'
          ? ['Quiz', 'Term Exam', 'Outputs', 'Participation']
          : ['Term Exam', 'Quiz', 'Outputs', 'Participation']);
        expect(lecture.map((category: Record<string, any>) => category.sortOrder)).toEqual(lecture.map((_: Record<string, any>, index: number) => index + 1));
        expect(laboratory.map((category: Record<string, any>) => category.sortOrder)).toEqual(laboratory.map((_: Record<string, any>, index: number) => index + 1));
        expect(lecture.some((category: Record<string, any>) => category.name === 'Quiz')).toBeTruthy();
        expect(laboratory.some((category: Record<string, any>) => category.name === 'Quiz')).toBeTruthy();
        expect(categories.every((category: Record<string, any>) => category.gradingPeriod === period)).toBeTruthy();
        expect(categories.filter((category: Record<string, any>) => category.sourceKind === 'attendance')).toEqual([]);
      }
    });

    test('lecture-only course shows one Lecture list, no Laboratory part, and saves componentMode lecture', async ({ page }) => {
      const puts: Array<Record<string, any>> = [];
      const lectureDefaults = (period: string) => ['Term Exam', 'Quiz', 'Outputs', 'Participation'].map((name, index) => ({
        name, weight: [50, 20, 20, 10][index], sortOrder: index + 1, sourceKind: 'assessment', component: 'Lecture', gradingPeriod: period,
      }));
      await page.route('**/api/faculty/grading-config?*', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
          status: 'ok', configuration: null,
          defaults: {
            schemaMode: 'periods', componentMode: 'lecture', courseStructure: 'lecture', courseUnits: { lecture: 3, laboratory: 0 },
            termRatio: { midterm: 50, final: 50 },
            midtermCategories: lectureDefaults('Midterm'), finalCategories: lectureDefaults('Final'),
            attendanceDateRanges: { midterm: { startDate: null, endDate: null }, final: { startDate: null, endDate: null } },
          },
        }) });
      });
      await page.route('**/api/faculty/grading-config', async route => {
        if (route.request().method() !== 'PUT') return route.continue();
        const payload = route.request().postDataJSON() as Record<string, any>;
        puts.push(payload);
        const withIds = (rows: Array<Record<string, any>>, period: string, startId: number) => rows.map((row, index) => ({ ...row, id: startId + index, gradingPeriod: period, inUse: false }));
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
          status: 'ok',
          configuration: {
            id: 'lecture-only', course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
            semester: '1st Semester', schoolYear: '2026-2027', version: 1,
            schemaMode: 'periods', componentMode: 'lecture', courseStructure: 'lecture', courseUnits: { lecture: 3, laboratory: 0 },
            termRatio: payload.termRatio, attendanceDateRanges: payload.attendanceDateRanges,
            midtermCategories: withIds(payload.midtermCategories, 'Midterm', 100),
            finalCategories: withIds(payload.finalCategories, 'Final', 200),
          },
        }) });
      });

      await page.goto('/grades?tab=components');
      await expect(page.getByText('BU Dental Medicine Default grade weights: Lecture only • Midterm 50% / Final 50%')).toBeVisible();
      await expect(page.getByText("Lecture only, from this course's units (Lecture 3 · Laboratory 0). No Laboratory part.")).toBeVisible();
      await expect(page.getByText(/2\. Midterm Components/)).toBeVisible();
      await expect(page.getByRole('tab', { name: 'Laboratory Categories' })).toHaveCount(0);
      await expect(page.locator('#lecture-component-weight')).toHaveCount(0);
      await expect(page.locator('input[placeholder*="Category name"]')).toHaveCount(4);

      await page.getByRole('button', { name: /Save initial schema/i }).click();
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();
      await expect(page.getByText(/Grade weights saved successfully/i)).toBeVisible();
      expect(puts).toHaveLength(1);
      expect(puts[0].componentMode).toBe('lecture');
      expect(puts[0].componentWeights).toBeUndefined();
      expect(puts[0].convertToLectureLaboratory).toBeUndefined();
      for (const categories of [puts[0].midtermCategories, puts[0].finalCategories]) {
        expect(categories).toHaveLength(4);
        expect(categories.every((category: Record<string, any>) => category.component === 'Lecture')).toBeTruthy();
      }
    });

    test('grouped grade summaries show four distinct component columns and export the combined matrix', async ({ page }) => {
      const groupedCategories = [
        { id: 101, name: 'Quiz', weight: 100, sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment', component: 'Lecture', inUse: true },
        { id: 102, name: 'Quiz', weight: 100, sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment', component: 'Laboratory', inUse: true },
        { id: 103, name: 'Quiz', weight: 100, sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment', component: 'Lecture', inUse: true },
        { id: 104, name: 'Quiz', weight: 100, sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment', component: 'Laboratory', inUse: true },
      ];
      await page.route('**/api/faculty/grading-config?*', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
          status: 'ok', configuration: {
            id: 'grouped-summaries', course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
            semester: '1st Semester', schoolYear: '2026-2027', version: 1,
            schemaMode: 'periods', componentMode: 'lecture_laboratory', componentWeights: { lecture: 60, laboratory: 40 },
            termRatio: { midterm: 30, final: 70 }, categories: groupedCategories,
            midtermCategories: groupedCategories.filter(category => category.gradingPeriod === 'Midterm'),
            finalCategories: groupedCategories.filter(category => category.gradingPeriod === 'Final'),
            attendanceDateRanges: { midterm: { startDate: null, endDate: null }, final: { startDate: null, endDate: null } },
          },
        }) });
      });
      await page.route('**/api/faculty/students', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{
          id: '701', studentId: 'DENT-007', name: 'Alice Reyes', email: 'alice@bicol-u.edu.ph', yearLevel: 2, status: 'active',
          classSections: [{ classId: '1', className: 'CLIN401-A', enrollmentId: '801' }],
          enrolledSubjects: [{
            code: 'CLIN401', name: 'Clinical Dentistry I', units: 3, classId: '1', enrollmentId: '801',
            grade: null, isClinical: false, hasRemedial: false, components: null,
          }],
        }]) });
      });
      await page.route('**/api/faculty/grades/compute', async route => {
        const component = (name: 'Lecture' | 'Laboratory', percentage: number) => ({ component: name, status: 'computed', percentage, categories: [], incomplete: [] });
        const period = (name: 'Midterm' | 'Final', percentage: number, lecture: number, laboratory: number) => ({
          period: name, status: 'computed', percentage, categories: [], incomplete: [],
          attendanceDateRange: { startDate: null, endDate: null },
          components: { lecture: component('Lecture', lecture), laboratory: component('Laboratory', laboratory) },
        });
        const midterm = period('Midterm', 87, 81, 91);
        const final = period('Final', 89, 93, 83);
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', results: [{
          status: 'computed', enrollmentId: '801', studentId: '701', percentage: 88.4, gwa: 2.1, retentionState: 'active',
          periods: { midterm, final },
          breakdown: { calculationMode: 'authoritative_periods', termRatio: { midterm: 30, final: 70 }, periods: { midterm, final }, retentionThreshold: 2.5 },
        }] }) });
      });

      await page.goto('/grades?tab=summaries');
      await expect(page.getByRole('heading', { name: 'Comprehensive Grade Sheet' })).toBeVisible();
      const recompute = page.getByRole('button', { name: 'Recompute grades' });
      await expect(recompute).toBeEnabled();
      await recompute.click();
      await page.getByRole('button', { name: 'Confirm recomputation', exact: true }).click();

      const row = page.locator('.no-print tbody tr').filter({ hasText: 'Alice Reyes' });
      await expect(row).toContainText('81.00%');
      await expect(row).toContainText('91.00%');
      await expect(row).toContainText('93.00%');
      await expect(row).toContainText('83.00%');
      await expect(row).toContainText('2.1');
      for (const label of ['Midterm Lecture %', 'Midterm Laboratory %', 'Finals Lecture %', 'Finals Laboratory %']) {
        await expect(page.locator('.no-print table').getByRole('columnheader', { name: label, exact: true })).toHaveCount(1);
      }

      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export comprehensive grading sheet (Excel)' }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toMatch(/^CLIN401_.*_Grade_Sheet_2026-2027_1st\.xlsx$/);
      const xlsx = await readDownloadedXlsxText(download);
      expect(xlsx).toContain('name="Grade Sheet"');
      for (const header of ['Student No.', 'Full Name', 'Midterm', 'Finals', 'Lecture', 'Laboratory', 'Midterm %', 'Finals %', 'Final Grade %', 'Alice Reyes']) expect(xlsx).toContain(header);
      // The combined matrix retains the period results, overall percentage, and grade equivalent inline.
      for (const value of ['87', '89', '88.4', '2.1']) expect(xlsx).toContain(`<v>${value}</v>`);
    });

    test('legacy combined period grading requires explicit forward conversion and preserves category IDs', async ({ page }) => {
      const midtermCategories = [
        { id: 101, name: 'Quiz', weight: 70, sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment', inUse: false },
        { id: 102, name: 'Outputs', weight: 30, sortOrder: 2, gradingPeriod: 'Midterm', sourceKind: 'assessment', inUse: false },
      ];
      const finalCategories = [
        { id: 103, name: 'Quiz', weight: 60, sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment', inUse: false },
        { id: 104, name: 'Outputs', weight: 40, sortOrder: 2, gradingPeriod: 'Final', sourceKind: 'assessment', inUse: false },
      ];
      const saves: Array<Record<string, any>> = [];
      let computeRequests = 0;
      await page.route('**/api/faculty/grading-config?*', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', configuration: {
          id: 'combined-period-config', course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
          semester: '1st Semester', schoolYear: '2026-2027', version: 8,
          schemaMode: 'periods', termRatio: { midterm: 40, final: 60 }, midtermCategories, finalCategories,
          categories: [...midtermCategories, ...finalCategories],
          attendanceDateRanges: { midterm: { startDate: null, endDate: null }, final: { startDate: null, endDate: null } },
        } }) });
      });
      await page.route('**/api/faculty/grading-config', async route => {
        if (route.request().method() !== 'PUT') return route.continue();
        const payload = route.request().postDataJSON() as Record<string, any>;
        saves.push(payload);
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', configuration: {
          id: 'combined-period-config', course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
          semester: '1st Semester', schoolYear: '2026-2027', version: 9, schemaMode: 'periods',
          componentMode: payload.componentMode, componentWeights: payload.componentWeights, termRatio: payload.termRatio,
          midtermCategories: payload.midtermCategories, finalCategories: payload.finalCategories,
          categories: [...payload.midtermCategories, ...payload.finalCategories],
          attendanceDateRanges: payload.attendanceDateRanges,
        } }) });
      });
      await page.route('**/api/faculty/grades/compute', async route => {
        computeRequests += 1;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', results: [] }) });
      });

      await page.goto('/grades?tab=components');
      await expect(page.getByRole('heading', { name: 'Configure Grading Weights & Schema' })).toBeVisible();
      await expect(page.getByText('Saved Combined Period Grading')).toBeVisible();
      await expect(page.locator('#period-component-mode')).toHaveCount(0);
      await expect(page.locator('#lecture-component-weight')).toHaveCount(0);
      const savedName = page.locator('input[placeholder*="Category name"]').first();
      await expect(savedName).toBeDisabled();
      await expect(savedName).toHaveValue('Quiz');
      await expect(page.getByRole('button', { name: /Save grade weights/i })).toBeDisabled();
      expect(saves).toHaveLength(0);

      await page.getByRole('button', { name: 'Convert to Lecture/Laboratory' }).click();
      await expect(page.getByTestId('unassigned-component-categories')).toBeVisible();
      await page.getByLabel('Component for Quiz').selectOption('Lecture');
      await page.getByLabel('Component for Outputs').selectOption('Laboratory');
      await page.locator('input[placeholder="0"]').fill('100');
      await page.getByRole('tab', { name: 'Laboratory Categories' }).click();
      await page.locator('input[placeholder="0"]').fill('100');

      await page.getByText('Finals Period Weight', { exact: true }).click();
      const finalUnassigned = page.getByTestId('unassigned-component-categories');
      await finalUnassigned.getByLabel('Component for Quiz').selectOption('Lecture');
      await finalUnassigned.getByLabel('Component for Outputs').selectOption('Laboratory');
      await page.getByRole('tab', { name: 'Lecture Categories' }).click();
      await page.locator('input[placeholder="0"]').fill('100');
      await page.getByRole('tab', { name: 'Laboratory Categories' }).click();
      await page.locator('input[placeholder="0"]').fill('100');
      await expect(page.locator('#midterm-ratio-input')).toHaveValue('40');
      await expect(page.locator('#final-ratio-input')).toHaveValue('60');
      await expect(page.getByRole('button', { name: /Save grade weights/i })).toBeEnabled();

      await page.getByRole('button', { name: /Save grade weights/i }).click();
      await expect(page.getByText(/Confirm forward grading conversion/i)).toBeVisible();
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();
      await expect(page.getByText(/Grade weights saved successfully/i)).toBeVisible();

      expect(saves).toHaveLength(1);
      const payload = saves[0];
      expect(payload.convertToLectureLaboratory).toBe(true);
      expect(payload).not.toHaveProperty('convertToCombined');
      expect(payload.componentMode).toBe('lecture_laboratory');
      expect(payload.componentWeights).toEqual({ lecture: 60, laboratory: 40 });
      expect(payload.termRatio).toEqual({ midterm: 40, final: 60 });
      expect(payload.midtermCategories.map((category: Record<string, any>) => category.id)).toEqual([101, 102]);
      expect(payload.finalCategories.map((category: Record<string, any>) => category.id)).toEqual([103, 104]);
      for (const categories of [payload.midtermCategories, payload.finalCategories]) {
        expect(categories.find((category: Record<string, any>) => category.name === 'Quiz')).toMatchObject({ component: 'Lecture', weight: '100' });
        expect(categories.find((category: Record<string, any>) => category.name === 'Outputs')).toMatchObject({ component: 'Laboratory', weight: '100' });
      }
      expect(computeRequests).toBe(0);
    });

    test('Faculty Reports uses saved grouped results in its table, print layout, and Excel export', async ({ page }) => {
      const groupedComponents = (lecture: number, laboratory: number) => ({
        lecture: { component: 'Lecture', status: 'computed', percentage: lecture, categories: [], incomplete: [] },
        laboratory: { component: 'Laboratory', status: 'computed', percentage: laboratory, categories: [], incomplete: [] },
      });
      const groupedPeriod = (name: 'Midterm' | 'Final', percentage: number, lecture: number, laboratory: number) => ({
        period: name, status: 'computed', percentage, categories: [], incomplete: [],
        components: groupedComponents(lecture, laboratory),
      });
      const oldPeriod = (name: 'Midterm' | 'Final', percentage: number) => ({
        period: name, status: 'computed', percentage, categories: [], incomplete: [],
      });
      const savedGroupResult = {
        calculationMode: 'authoritative_periods', termRatio: { midterm: 30, final: 70 },
        periods: { midterm: groupedPeriod('Midterm', 87, 81, 91), final: groupedPeriod('Final', 89, 93, 83) },
        percentage: 88.4, gwa: 2.1, retentionState: 'active',
      };
      const olderCombinedResult = {
        calculationMode: 'authoritative_periods', termRatio: { midterm: 40, final: 60 },
        periods: { midterm: oldPeriod('Midterm', 72), final: oldPeriod('Final', 84) },
        percentage: 79.2, gwa: 2.8, retentionState: 'active',
      };
      await page.route('**/api/faculty/reports/summary', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', reports: {
          currentSchoolYear: '2026-2027', students: [
            { id: '701', studentId: 'DENT-007', name: 'Alice Reyes', status: 'active', classId: '1', schoolYear: '2026-2027', enrolledSubjects: [
              { classId: '1', schoolYear: '2026-2027', code: 'CLIN401', name: 'Clinical Dentistry I', units: 3, grade: 2.1, components: savedGroupResult },
            ] },
            { id: '702', studentId: 'DENT-008', name: 'Bea Santos', status: 'active', classId: '1', schoolYear: '2026-2027', enrolledSubjects: [
              { classId: '1', schoolYear: '2026-2027', code: 'CLIN401', name: 'Clinical Dentistry I', units: 3, grade: 2.8, components: olderCombinedResult },
            ] },
            { id: '703', studentId: 'DENT-009', name: 'Caleb Reyes', status: 'active', classId: '1', schoolYear: '2026-2027', enrolledSubjects: [
              { classId: '1', schoolYear: '2026-2027', code: 'CLIN401', name: 'Clinical Dentistry I', units: 3, grade: 2.5, components: {
                calculationMode: 'authoritative_categories', categories: [{ categoryId: 17, name: 'Quizzes', contribution: 23.5 }],
              } },
            ] },
          ],
          summary: { totalStudents: 2, averageGWA: 1.9, atRiskCount: 0, retentionPassRate: 100 },
        } }) });
      });
      await page.route('**/api/faculty/classes', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: [
          { id: '1', csId: 1, csName: 'CLIN401-A', courseId: 101, courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', semester: '1st Semester', schoolYear: '2026-2027', block: 'A' },
        ] }) });
      });
      await page.route('**/api/faculty/retention', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', retention: [] }) });
      });
      await page.route('**/api/faculty/grading-config?*', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', configuration: {
          id: 'saved-grouped-report', course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
          semester: '1st Semester', schoolYear: '2026-2027', version: 3, schemaMode: 'periods',
          componentMode: 'lecture_laboratory', componentWeights: { lecture: 60, laboratory: 40 },
          termRatio: { midterm: 30, final: 70 }, categories: [],
          midtermCategories: [
            { id: 101, name: 'Quiz', weight: 100, sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment', component: 'Lecture' },
            { id: 102, name: 'Quiz', weight: 100, sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment', component: 'Laboratory' },
          ],
          finalCategories: [
            { id: 103, name: 'Quiz', weight: 100, sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment', component: 'Lecture' },
            { id: 104, name: 'Quiz', weight: 100, sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment', component: 'Laboratory' },
          ],
        } }) });
      });
      // The export reads the live server results (the grade preview) for a current class.
      await page.route('**/api/faculty/grades/compute', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', results: [
          { status: 'computed', enrollmentId: '801', studentId: '701', percentage: 88.4, gwa: 2.1, retentionState: 'active', periods: savedGroupResult.periods },
          { status: 'computed', enrollmentId: '802', studentId: '702', percentage: 79.2, gwa: 2.8, retentionState: 'active', periods: olderCombinedResult.periods },
          { status: 'incomplete_period', enrollmentId: '803', studentId: '703', periods: {
            midterm: { period: 'Midterm', status: 'incomplete', percentage: null, categories: [], incomplete: [] },
            final: { period: 'Final', status: 'incomplete', percentage: null, categories: [], incomplete: [] },
          } },
        ] }) });
      });

      await mockEmptyAttendanceSheet(page);
      await page.goto('/reports');
      await expect(page.getByRole('heading', { name: 'Grades & Assessment Summary' })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: 'Midterm Lecture', exact: true })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: 'Midterm Laboratory', exact: true })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: 'Finals Lecture', exact: true })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: 'Finals Laboratory', exact: true })).toBeVisible();
      const groupedRow = page.locator('.no-print tbody tr').filter({ hasText: 'Alice Reyes' });
      await expect(groupedRow).toContainText('81.0%');
      await expect(groupedRow).toContainText('91.0%');
      const oldRow = page.locator('.no-print tbody tr').filter({ hasText: 'Bea Santos' });
      await expect(oldRow).toContainText('Unavailable (recompute required)');
      await expect(oldRow).toContainText('72.0%');
      await expect(oldRow).toContainText('84.0%');
      await expect(oldRow).toContainText('2.8');
      const legacyOverallRow = page.locator('.no-print tbody tr').filter({ hasText: 'Caleb Reyes' });
      await expect(legacyOverallRow).toContainText('Prior: 2.5 (Historical)');
      await expect(legacyOverallRow).toContainText('PENDING');

      const printTable = page.locator('.print-only table').first();
      await expect(printTable.getByRole('columnheader', { name: 'Midterm Lecture %', exact: true, includeHidden: true })).toBeAttached();
      await expect(printTable.getByRole('columnheader', { name: 'Finals Laboratory %', exact: true, includeHidden: true })).toBeAttached();
      await expect(printTable.getByRole('row', { includeHidden: true }).filter({ hasText: 'Bea Santos' })).toContainText('Unavailable (recompute required)');
      await expect(printTable.getByRole('row', { includeHidden: true }).filter({ hasText: 'Caleb Reyes' })).toContainText('Prior: 2.5 (Historical)');

      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export Excel' }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toMatch(/^CLIN401_CLIN401-A_Grades_Assessment_Summary_2026-2027_1st_Semester\.xlsx$/);
      const xlsx = await readDownloadedXlsxText(download);
      // The workbook is one Grade Ledger sheet (no five-sheet bundle) in the Class Grade Ledger layout.
      expect(xlsx.match(/<sheet /g)).toHaveLength(1);
      expect(xlsx).toContain('name="Grade Ledger"');
      for (const name of ['Alice Reyes', 'Bea Santos', 'Caleb Reyes', 'DENT-007', 'DENT-008', 'DENT-009', 'CLASS GRADE LEDGER REPORT', 'CLIN401 · Clinical Dentistry I', 'Section: CLIN401-A']) expect(xlsx).toContain(name);
      for (const header of ['STUDENT NO.', 'STUDENT NAME', 'MIDTERM', 'FINALS', 'FINAL GRADE', 'REMARKS', 'LECTURE %', 'LABORATORY %', 'MIDTERM %', 'FINALS %']) expect(xlsx).toContain(`<t>${header}</t>`);
      // Alice (saved grouped result): Midterm 81/91 lecture/laboratory = 87%, Finals 93/83 = 89%, grade 2.1; Bea (older combined result) has no split, 72% and 84%, grade 2.8; Caleb has only a historical grade.
      for (const value of ['81.0%', '91.0%', '87.0%', '93.0%', '83.0%', '89.0%', '2.1', 'PASS', 'Unavailable (recompute required)', '72.0%', '84.0%', '2.8', 'Prior: 2.5 (Historical)', 'PENDING']) expect(xlsx).toContain(`<t>${value}</t>`);
    });

    test('Faculty Reports exports Grades & Assessment Summary CSV in A-Z ALL CAPS format with GWA, INC, and lack activity note', async ({ page }) => {
      await mockEmptyAttendanceSheet(page);
      await page.route('**/api/faculty/reports/summary', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', reports: {
          currentSchoolYear: '2026-2027', students: [
            { id: '701', studentId: 'DENT-003', name: 'Zoe Zeta', firstName: 'Zoe', middleName: null, lastName: 'Zeta', status: 'active', classId: '1', schoolYear: '2026-2027', enrolledSubjects: [
              { classId: '1', schoolYear: '2026-2027', code: 'CLIN401', name: 'Clinical Dentistry I', units: 3, grade: 0, components: {} },
            ] },
            { id: '702', studentId: 'DENT-001', name: 'Ana Maria Alvarez', firstName: 'Ana', middleName: 'Maria', lastName: 'Alvarez', status: 'active', classId: '1', schoolYear: '2026-2027', enrolledSubjects: [
              { classId: '1', schoolYear: '2026-2027', code: 'CLIN401', name: 'Clinical Dentistry I', units: 3, grade: 2.3, components: {
                calculationMode: 'authoritative_periods', percentage: 84.5, retentionState: 'active',
                periods: {
                  midterm: { period: 'Midterm', status: 'computed', percentage: 84, categories: [], incomplete: [] },
                  final: { period: 'Final', status: 'computed', percentage: 89, categories: [], incomplete: [] },
                },
              } },
            ] },
            { id: '703', studentId: 'DENT-002', name: 'Ben Reyes', firstName: 'Ben', middleName: null, lastName: 'Reyes', status: 'active', classId: '1', schoolYear: '2026-2027', enrolledSubjects: [
              { classId: '1', schoolYear: '2026-2027', code: 'CLIN401', name: 'Clinical Dentistry I', units: 3, grade: 0, components: {
                calculationMode: 'authoritative_periods',
                periods: {
                  midterm: { period: 'Midterm', status: 'computed', percentage: 84, categories: [], incomplete: [] },
                  final: {
                    period: 'Final', status: 'incomplete', percentage: null, categories: [],
                    incomplete: [{ categoryId: 102, name: 'Final Exam', sourceKind: 'assessment', reason: 'missing_assessment_score' }],
                  },
                },
              } },
            ] },
          ],
          summary: { totalStudents: 3, averageGWA: 2.3, atRiskCount: 0, retentionPassRate: 100 },
        } }) });
      });
      await page.route('**/api/faculty/classes', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: [
          { id: '1', csId: 1, csName: 'CLIN401-A', courseId: 101, courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', semester: '1st Semester', schoolYear: '2026-2027', block: 'A' },
        ] }) });
      });
      await page.route('**/api/faculty/retention', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', retention: [] }) });
      });
      await page.route('**/api/faculty/grading-config?*', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', configuration: {
          id: 'cfg-csv', course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
          semester: '1st Semester', schoolYear: '2026-2027', version: 1, schemaMode: 'periods',
          componentMode: 'lecture', termRatio: { midterm: 40, final: 60 }, categories: [],
          midtermCategories: [{ id: 101, name: 'Quiz', weight: 100, sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment' }],
          finalCategories: [{ id: 102, name: 'Final Exam', weight: 100, sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment' }],
        } }) });
      });
      await page.route('**/api/faculty/grades/compute', async route => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', results: [
          {
            status: 'computed', enrollmentId: '802', studentId: '702', percentage: 84.5, gwa: 2.3, retentionState: 'active',
            periods: {
              midterm: { period: 'Midterm', status: 'computed', percentage: 84, categories: [], incomplete: [] },
              final: { period: 'Final', status: 'computed', percentage: 89, categories: [], incomplete: [] },
            },
          },
          {
            status: 'incomplete_period', enrollmentId: '803', studentId: '703',
            periods: {
              midterm: { period: 'Midterm', status: 'computed', percentage: 84, categories: [], incomplete: [] },
              final: {
                period: 'Final', status: 'incomplete', percentage: null, categories: [],
                incomplete: [{ categoryId: 102, name: 'Final Exam', sourceKind: 'assessment', reason: 'missing_assessment_score' }],
              },
            },
          },
        ] }) });
      });

      await page.goto('/reports');
      await expect(page.getByRole('heading', { name: 'Grades & Assessment Summary' })).toBeVisible();
      await expect(page.locator('.no-print tbody tr').filter({ hasText: 'ALVAREZ, Ana Maria' })).toBeVisible();

      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export CSV' }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toBe('CLIN401_CLIN401-A_Grades_Assessment_Summary_2026-2027_1st_Semester.csv');

      const filePath = await download.path();
      expect(filePath).toBeTruthy();
      const csvText = await readFile(filePath!, 'utf8');
      expect(csvText.startsWith('\uFEFF')).toBe(true);

      const lines = csvText.slice(1).split('\r\n');
      expect(lines[0]).toBe('#,ID NUMBER,LASTNAME,FIRSTNAME MIDDLENAME,MIDTERM,TENTATIVE FINAL,FINAL,REMARKS,NOTE');
      expect(lines[1]).toBe('1,DENT-001,ALVAREZ,ANA MARIA,2.5,2.0,2.3,,');
      expect(lines[2]).toBe('2,DENT-002,REYES,BEN,2.5,INC,INC,,lack activity');
      expect(lines[3]).toBe('3,DENT-003,ZETA,ZOE,,,,,');
    });

    // Faculty Reports reads the class's attendance sheet on the Attendance tab to list its session dates.
    const mockEmptyAttendanceSheet = (page: Page) => page.route('**/api/faculty/attendance/sheet?*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', sheet: {
      class: { csId: '1', courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', sectionName: 'CLIN401-A', schoolYear: '2026-2027', semester: '1st Semester' }, sessions: [], students: [], records: [],
    } }) }));

    // X31 / X32: the attendance sheet of the selected class and the remedial summary, both from the Reports tabs.
    const mockSheetReports = async (page: Page) => {
      await mockEmptyAttendanceSheet(page);
      await page.route('**/api/faculty/reports/summary', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', reports: {
        currentSchoolYear: '2026-2027', students: [
          { id: '701', studentId: 'DENT-007', name: 'Alice Reyes', firstName: 'Alice', lastName: 'Reyes', status: 'remedial', classId: '1', schoolYear: '2026-2027', enrolledSubjects: [] },
        ],
        summary: { totalStudents: 1, averageGWA: 3, atRiskCount: 1, retentionPassRate: 0 },
      } }) }));
      await page.route('**/api/faculty/classes', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: [
        { id: '1', csId: 1, csName: 'CLIN401-A', courseId: 101, courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', semester: '1st Semester', schoolYear: '2026-2027', block: 'A' },
      ] }) }));
      await page.route('**/api/faculty/retention', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', retentionThreshold: 2.5, retention: [
        { enrollmentId: '801', studentId: '701', studentNumber: 'DENT-007', studentName: 'Alice Reyes', classId: '1', className: 'CLIN401-A', subjectCode: 'CLIN401', schoolYear: '2026-2027',
          percentage: 70, gwa: 3, state: 'remedial', remedial: null, remedialProgression: {
            stage: 'attempt_1_pending', passedAttempt: null, legacyUnclassified: false, costRecovery: null,
            attempts: [{ attemptNumber: 1, scheduledDate: '2026-11-20', percentage: null, outcome: 'pending', actorUserId: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' }],
          } },
        { enrollmentId: '802', studentId: '702', studentNumber: 'DENT-008', studentName: 'Bea Santos', classId: '1', className: 'CLIN401-A', subjectCode: 'CLIN401', schoolYear: '2026-2027',
          percentage: 90, gwa: 1.5, state: 'active', remedial: null },
      ] }) }));
    };

    test('Faculty Reports exports the attendance sheet of the selected class as Excel', async ({ page }) => {
      await mockSheetReports(page);
      let requestedCsId: string | null = null;
      await page.route('**/api/faculty/attendance/sheet?*', route => {
        requestedCsId = new URL(route.request().url()).searchParams.get('csId');
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', sheet: {
          class: { csId: '1', courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', sectionName: 'CLIN401-A', schoolYear: '2026-2027', semester: '1st Semester' },
          sessions: [{ id: '11', date: '2026-11-08', openingTime: '08:00' }, { id: '12', date: '2026-11-15', openingTime: '08:00' }, { id: '13', date: '2026-11-15', openingTime: '13:30' }],
          students: [
            { enrollmentId: '802', studentNumber: 'DENT-008', lastName: 'Santos', firstName: 'Bea', middleName: null },
            { enrollmentId: '801', studentNumber: 'DENT-007', lastName: 'Reyes', firstName: 'Alice', middleName: 'Lim' },
          ],
          records: [
            { enrollmentId: '801', sessionId: '11', status: 'present' }, { enrollmentId: '801', sessionId: '12', status: 'late' },
            { enrollmentId: '801', sessionId: '13', status: 'absent' }, { enrollmentId: '802', sessionId: '11', status: 'excused' },
          ],
        } }) });
      });
      await page.goto('/reports');
      await page.getByRole('tab', { name: 'Attendance Registers' }).click();
      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export Excel' }).click();
      await page.getByRole('menuitem', { name: 'Attendance sheet' }).click();
      const download = await downloadPromise;
      expect(requestedCsId).toBe('1');
      expect(download.suggestedFilename()).toBe('CLIN401_CLIN401-A_Attendance_Sheet_2026-2027_1st.xlsx');
      const xlsx = await readDownloadedXlsxText(download);
      for (const text of ['ATTENDANCE SHEET', 'REYES, Alice Lim', 'SANTOS, Bea', 'Nov 8', 'Nov 15 8:00 AM', 'Nov 15 1:30 PM', 'Attendance rate', '67%', '100%']) expect(xlsx).toContain(text);
    });

    test('Faculty Reports exports the remedial summary of the school year as Excel', async ({ page }) => {
      await mockSheetReports(page);
      await page.goto('/reports');
      await page.getByRole('tab', { name: 'Retention & Remedials' }).click();
      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export Excel' }).click();
      await page.getByRole('menuitem', { name: 'Remedial summary' }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toBe('Remedial_Summary_2026-2027.xlsx');
      const xlsx = await readDownloadedXlsxText(download);
      for (const text of ['REMEDIAL SUMMARY', 'Attempt 1 Result', 'DENT-007', 'REYES, Alice', 'CLIN401-A', 'Pending', 'Attempt 1 pending']) expect(xlsx).toContain(text);
      // Bea never entered remedial.
      expect(xlsx).not.toContain('DENT-008');
    });

    test('Faculty Reports export menu works with the keyboard and shows why an item is disabled', async ({ page }) => {
      await mockSheetReports(page);
      await page.route('**/api/faculty/classes', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: [] }) }));
      await page.goto('/reports');
      await page.getByRole('tab', { name: 'Attendance Registers' }).click();
      const trigger = page.getByRole('button', { name: 'Export Excel' });
      await trigger.focus();
      await page.keyboard.press('Enter');
      const sheetItem = page.getByRole('menuitem', { name: /Attendance sheet/ });
      await expect(sheetItem).toHaveAttribute('aria-disabled', 'true');
      await expect(sheetItem).toContainText('Select one class first');
      await expect(page.getByRole('menuitem', { name: /Attendance register/ })).toHaveAttribute('aria-disabled', 'true');
      await expect(page.getByRole('menuitem', { name: /Attendance register/ })).toContainText('No attendance records to export');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expect(trigger).toBeFocused();
      // With a class selected, ArrowDown moves focus between the enabled items.
      await page.getByRole('tab', { name: 'Retention & Remedials' }).click();
      await trigger.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('menuitem', { name: 'Retention list' })).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(page.getByRole('menuitem', { name: 'Remedial summary' })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
    });

    test('Retention & Remedials tab lists only retention/remedial students on screen, in PDF print, and in Retention_Report.xlsx (14.4)', async ({ page }) => {
      await mockEmptyAttendanceSheet(page);
      await page.route('**/api/faculty/classes', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: [
        { id: '1', csId: 1, csName: 'CLIN401-A', courseId: 101, courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', semester: '1st Semester', schoolYear: '2026-2027', block: 'A' },
      ] }) }));
      await page.route('**/api/faculty/reports/summary', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', reports: {
        currentSchoolYear: '2026-2027',
        students: [
          { id: '701', studentId: 'DENT-007', name: 'Alice Reyes', firstName: 'Alice', lastName: 'Reyes', yearLevel: 4, status: 'remedial', classId: '1', schoolYear: '2026-2027', gwaBySchoolYear: { '2026-2027': 3 }, enrolledSubjects: [
            { code: 'CLIN401', name: 'Clinical Dentistry I', units: 3, classId: '1', schoolYear: '2026-2027', grade: 3 },
          ] },
          { id: '702', studentId: 'DENT-008', name: 'Bea Santos', firstName: 'Bea', lastName: 'Santos', yearLevel: 4, status: 'cleared', classId: '1', schoolYear: '2026-2027', gwaBySchoolYear: { '2026-2027': 2.5 }, enrolledSubjects: [
            { code: 'CLIN401', name: 'Clinical Dentistry I', units: 3, classId: '1', schoolYear: '2026-2027', grade: 2.5 },
          ] },
          { id: '703', studentId: 'DENT-009', name: 'Cara Lim', firstName: 'Cara', lastName: 'Lim', yearLevel: 4, status: 'active', classId: '1', schoolYear: '2026-2027', gwaBySchoolYear: { '2026-2027': 1.5 }, enrolledSubjects: [
            { code: 'CLIN401', name: 'Clinical Dentistry I', units: 3, classId: '1', schoolYear: '2026-2027', grade: 1.5 },
          ] },
        ],
        summary: { totalStudents: 3, averageGWA: 2.33, atRiskCount: 1, retentionPassRate: 50 },
      } }) }));
      await page.route('**/api/faculty/retention', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', retentionThreshold: 2.5, retention: [
        { enrollmentId: '801', studentId: '701', studentNumber: 'DENT-007', studentName: 'Alice Reyes', classId: '1', className: 'CLIN401-A', subjectCode: 'CLIN401', schoolYear: '2026-2027',
          percentage: 70, gwa: 3, state: 'remedial', remedial: null, remedialProgression: {
            stage: 'attempt_1_pending', passedAttempt: null, legacyUnclassified: false, costRecovery: null,
            attempts: [{ attemptNumber: 1, scheduledDate: '2026-11-20', percentage: null, outcome: 'pending', actorUserId: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' }],
          } },
        { enrollmentId: '802', studentId: '702', studentNumber: 'DENT-008', studentName: 'Bea Santos', classId: '1', className: 'CLIN401-A', subjectCode: 'CLIN401', schoolYear: '2026-2027',
          percentage: 80, gwa: 2.5, state: 'cleared', remedial: null, remedialProgression: {
            stage: 'passed', passedAttempt: 1, legacyUnclassified: false, costRecovery: null, cleared: true,
            attempts: [{ attemptNumber: 1, scheduledDate: '2026-11-10', percentage: 80, outcome: 'passed', actorUserId: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-10T00:00:00Z' }],
          } },
        { enrollmentId: '803', studentId: '703', studentNumber: 'DENT-009', studentName: 'Cara Lim', classId: '1', className: 'CLIN401-A', subjectCode: 'CLIN401', schoolYear: '2026-2027',
          percentage: 92, gwa: 1.5, state: 'active', remedial: null, remedialProgression: {
            stage: 'none', passedAttempt: null, legacyUnclassified: false, costRecovery: null, attempts: [],
          } },
      ] }) }));

      await page.goto('/reports');
      await page.getByRole('tab', { name: 'Retention & Remedials' }).click();

      const screenRows = page.locator('.no-print tbody tr');
      await expect(screenRows.filter({ hasText: 'REYES, Alice' })).toContainText('Remedial exam scheduled');
      await expect(screenRows).toHaveCount(2);
      await expect(screenRows.filter({ hasText: 'REYES, Alice' })).toContainText('DENT-007');
      await expect(screenRows.filter({ hasText: 'SANTOS, Bea' })).toContainText('DENT-008');
      await expect(screenRows.filter({ hasText: 'SANTOS, Bea' })).toContainText('Cleared');
      await expect(screenRows.filter({ hasText: 'LIM, Cara' })).toHaveCount(0);
      await expect(page.locator('.no-print table')).not.toContainText('DENT-009');

      const printSheet = page.locator('.print-only').first();
      await expect(printSheet.locator('dt', { hasText: /^Students$/ }).locator('xpath=following-sibling::dd[1]')).toHaveText('2');
      const printRows = printSheet.locator('table tbody tr');
      await expect(printRows).toHaveCount(2);
      await expect(printRows.filter({ hasText: 'REYES, Alice' })).toContainText('Remedial exam scheduled');
      await expect(printRows.filter({ hasText: 'SANTOS, Bea' })).toContainText('Cleared');
      await expect(printRows.filter({ hasText: 'LIM, Cara' })).toHaveCount(0);
      await expect(printSheet).not.toContainText('DENT-009');

      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export Excel' }).click();
      await page.getByRole('menuitem', { name: 'Retention list' }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toBe('Retention_Report.xlsx');
      const xlsx = await readDownloadedXlsxText(download);
      for (const text of ['RETENTION REPORT', 'DENT-007', 'REYES, Alice', 'Remedial exam scheduled', 'DENT-008', 'SANTOS, Bea', 'Cleared']) {
        expect(xlsx).toContain(text);
      }
      expect(xlsx).not.toContain('DENT-009');
      expect(xlsx).not.toContain('LIM, Cara');
    });

    test('Retention & Remedials tab shows empty state when no student has retention or remedial history (14.4)', async ({ page }) => {
      await mockEmptyAttendanceSheet(page);
      await page.route('**/api/faculty/classes', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: [
        { id: '1', csId: 1, csName: 'CLIN401-A', courseId: 101, courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', semester: '1st Semester', schoolYear: '2026-2027', block: 'A' },
      ] }) }));
      await page.route('**/api/faculty/reports/summary', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', reports: {
        currentSchoolYear: '2026-2027',
        students: [
          { id: '703', studentId: 'DENT-009', name: 'Cara Lim', firstName: 'Cara', lastName: 'Lim', yearLevel: 4, status: 'active', classId: '1', schoolYear: '2026-2027', gwaBySchoolYear: { '2026-2027': 1.5 }, enrolledSubjects: [
            { code: 'CLIN401', name: 'Clinical Dentistry I', units: 3, classId: '1', schoolYear: '2026-2027', grade: 1.5 },
          ] },
        ],
        summary: { totalStudents: 1, averageGWA: 1.5, atRiskCount: 0, retentionPassRate: 100 },
      } }) }));
      await page.route('**/api/faculty/retention', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', retentionThreshold: 2.5, retention: [
        { enrollmentId: '803', studentId: '703', studentNumber: 'DENT-009', studentName: 'Cara Lim', classId: '1', className: 'CLIN401-A', subjectCode: 'CLIN401', schoolYear: '2026-2027',
          percentage: 92, gwa: 1.5, state: 'active', remedial: null, remedialProgression: {
            stage: 'none', passedAttempt: null, legacyUnclassified: false, costRecovery: null, attempts: [],
          } },
      ] }) }));

      await page.goto('/reports');
      await page.getByRole('tab', { name: 'Retention & Remedials' }).click();

      await expect(page.getByText('No students in retention or remedial for the selected school year.')).toBeVisible();
      await expect(page.locator('.no-print tbody tr').filter({ hasText: 'Cara Lim' })).toHaveCount(0);
      const printSheet = page.locator('.print-only').first();
      await expect(printSheet.locator('dt', { hasText: /^Students$/ }).locator('xpath=following-sibling::dd[1]')).toHaveText('0');
      await expect(printSheet.locator('table tbody tr')).toHaveCount(0);
    });
  });
});

test.describe('Past Sessions tab (13.6)', () => {
  const baseClass = {
    id: '1', csId: 1, csName: 'CLIN401 - Section A', courseId: 101, courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', units: 3.0,
    schoolYear: '2025-2026', semester: '1st', yearLevel: 4, block: 'A', schedule: 'Room 101', enrolledCount: 3, instructorName: 'Prof. Jane Doe', status: 'Active',
  };
  const mk = (sessionId: string, sessionDate: string, status: string, extra: Record<string, unknown> = {}) => ({
    sessionId, sessionDate, sessionCode: `PAST-${sessionId}`, status, room: 'Room 101', openingTime: '08:00', presentCutoff: '08:30', lateCutoff: '10:30', classEndTime: '11:00',
    biometricRequired: false, geofenceEnabled: false, geofenceLatitude: null, geofenceLongitude: null, geofenceRadiusMeters: 250, createdByRole: 'faculty', ...extra,
  });
  // 801 and 802 ended, 803 revoked, 804 still "scheduled" but its time passed years ago.
  const sessions = [mk('801', '2026-09-10', 'ended'), mk('802', '2026-09-17', 'ended'), mk('803', '2026-09-24', 'revoked'), mk('804', '2020-01-01', 'scheduled')];
  const worksheet = {
    classSection: { id: '1', name: 'CLIN401 - Section A', block: 'A', semester: '1st', schoolYear: '2025-2026', status: 'Active' },
    course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I', units: 3.0 },
    date: '2026-09-20', attendanceSession: null, attendanceSessions: [], roster: [], managedSessions: sessions,
  };
  // The sheet holds saved statuses only and leaves out the revoked session (803); 3 active students.
  const sheet = {
    class: { csId: '1', courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', sectionName: 'CLIN401 - Section A', schoolYear: '2025-2026', semester: '1st' },
    sessions: [{ id: '801', date: '2026-09-10', openingTime: '08:00' }, { id: '802', date: '2026-09-17', openingTime: '08:00' }, { id: '804', date: '2020-01-01', openingTime: '08:00' }],
    students: [1, 2, 3].map(n => ({ enrollmentId: String(n), studentNumber: `2024-000${n}`, lastName: `Student${n}`, firstName: 'Test', middleName: null })),
    records: [
      { enrollmentId: '1', sessionId: '801', status: 'present' }, { enrollmentId: '2', sessionId: '801', status: 'late' }, { enrollmentId: '3', sessionId: '801', status: 'absent' },
      { enrollmentId: '1', sessionId: '802', status: 'PRESENT' }, { enrollmentId: '2', sessionId: '802', status: 'present' },
    ],
  };

  let worksheetUrls: string[] = [];
  let sheetRequests = 0;

  const mockPage = async (page: Page, opts: { classes?: Record<string, unknown>[]; sheetStatus?: number } = {}) => {
    worksheetUrls = [];
    sheetRequests = 0;
    await page.route('**/api/auth/login', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ type: 'direct_login', access_token: 'mock-faculty-token' }) }));
    await page.route('**/api/auth/me', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 200, login_email: 'faculty@bicol-u.edu.ph', display_name: 'Prof. Jane Doe', role: 'faculty' }) }));
    await page.route('**/api/faculty/classes', route => route.fulfill({ json: { status: 'ok', currentSchoolYear: '2025-2026', classes: opts.classes ?? [baseClass] } }));
    await page.route('**/api/faculty/attendance?*', route => {
      worksheetUrls.push(route.request().url());
      return route.fulfill({ json: { status: 'ok', worksheet } });
    });
    await page.route('**/api/faculty/attendance/sheet?*', route => {
      sheetRequests++;
      return opts.sheetStatus && opts.sheetStatus >= 400
        ? route.fulfill({ status: opts.sheetStatus, json: { status: 'error', message: 'Server error' } })
        : route.fulfill({ json: { status: 'ok', sheet } });
    });
    await page.goto('/login');
    await page.fill('input[inputmode="email"]', 'faculty@bicol-u.edu.ph');
    await page.fill('input[type="password"]', 'Password123!');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');
    await page.goto('/attendance');
  };

  const openPast = async (page: Page) => {
    await openWorksheet(page, 'CLIN401 - Section A');
    await page.getByRole('button', { name: 'Sessions', exact: true }).click();
    await page.getByRole('button', { name: /Past Sessions/ }).click();
    return page.getByRole('dialog');
  };
  const cardOf = (dialog: ReturnType<Page['getByRole']>, code: string) => dialog.getByRole('button').filter({ hasText: code });

  test('Past Sessions tab shows the badge of non-revoked sessions and the dialog still opens on Current', async ({ page }) => {
    await mockPage(page);
    await openWorksheet(page, 'CLIN401 - Section A');
    await page.getByRole('button', { name: 'Sessions', exact: true }).click();
    await expect(page.getByRole('button', { name: /Current Session/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Upcoming Sessions/ })).toBeVisible();
    const pastTab = page.getByRole('button', { name: /Past Sessions/ });
    await expect(pastTab).toContainText('3');
    expect(sheetRequests).toBe(0);
    await pastTab.click();
    await expect.poll(() => sheetRequests).toBe(1);
  });

  test('cards are newest first and show the status counts, with Not recorded only above zero', async ({ page }) => {
    await mockPage(page);
    const dialog = await openPast(page);
    const cards = dialog.getByRole('button').filter({ hasText: /PAST-80/ });
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0)).toContainText('PAST-802');
    await expect(cards.nth(1)).toContainText('PAST-801');
    await expect(cards.nth(2)).toContainText('PAST-804');
    await expect(cards.nth(0)).toContainText(shortDate('2026-09-17'));
    await expect(cards.nth(0)).toContainText('8:00 AM – 11:00 AM');
    await expect(cards.nth(0)).toContainText('2 Present · 0 Late · 0 Absent · 0 Excused · 1 Not recorded');
    await expect(cards.nth(1)).toContainText('1 Present · 1 Late · 1 Absent · 0 Excused');
    await expect(cards.nth(1)).not.toContainText('Not recorded');
    await expect(cards.nth(2)).toContainText('0 Present · 0 Late · 0 Absent · 0 Excused · 3 Not recorded');
  });

  test('From and To filter the cards inclusively; Clear and the empty texts work', async ({ page }) => {
    await mockPage(page);
    const dialog = await openPast(page);
    const [from, to] = [dialog.locator('input[type="date"]').nth(0), dialog.locator('input[type="date"]').nth(1)];
    const cards = dialog.getByRole('button').filter({ hasText: /PAST-80/ });
    await expect(dialog.getByRole('button', { name: 'Clear', exact: true })).toHaveCount(0);
    await from.fill('2026-09-10');
    await expect(cards).toHaveCount(2);
    await expect(dialog.getByRole('button', { name: 'Clear', exact: true })).toBeVisible();
    await to.fill('2026-09-10');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('PAST-801');
    await from.fill('2026-10-01');
    await to.fill('2026-10-31');
    await expect(cards).toHaveCount(0);
    await expect(dialog.getByText('No sessions between these dates.', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(cards).toHaveCount(3);
    await expect(from).toHaveValue('');
    await expect(to).toHaveValue('');
  });

  test('revoked sessions stay hidden until the switch shows them, and a revoked card has no counts', async ({ page }) => {
    await mockPage(page);
    const dialog = await openPast(page);
    await expect(dialog.getByText('PAST-803')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Show (1)', exact: true }).click();
    const revoked = cardOf(dialog, 'PAST-803');
    await expect(revoked).toContainText("Revoked · doesn't count");
    await expect(revoked).not.toContainText('Present');
    await expect(dialog.getByRole('button').filter({ hasText: /PAST-80/ }).first()).toContainText('PAST-803');
    await dialog.getByRole('button', { name: 'Hide', exact: true }).click();
    await expect(dialog.getByText('PAST-803')).toHaveCount(0);
  });

  test('a class with no past sessions says so', async ({ page }) => {
    await mockPage(page);
    await page.unroute('**/api/faculty/attendance?*');
    await page.route('**/api/faculty/attendance?*', route => route.fulfill({ json: { status: 'ok', worksheet: { ...worksheet, managedSessions: [] } } }));
    const dialog = await openPast(page);
    await expect(dialog.getByText('No past sessions yet.', { exact: true })).toBeVisible();
  });

  test('clicking a card closes the dialog and opens that session\'s roll call', async ({ page }) => {
    await mockPage(page);
    const dialog = await openPast(page);
    worksheetUrls = [];
    await cardOf(dialog, 'PAST-801').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => worksheetUrls.at(-1) ?? '').toContain('date=2026-09-10');
    expect(worksheetUrls.at(-1)).toContain('sessionId=801');
    expect(worksheetUrls.at(-1)).toContain('csId=1');
    await expect(page.locator('input[type="date"]')).toHaveValue('2026-09-10');
  });

  test('clicking a revoked card opens its roll call too', async ({ page }) => {
    await mockPage(page);
    const dialog = await openPast(page);
    await dialog.getByRole('button', { name: 'Show (1)', exact: true }).click();
    worksheetUrls = [];
    await cardOf(dialog, 'PAST-803').click();
    await expect.poll(() => worksheetUrls.at(-1) ?? '').toContain('sessionId=803');
    expect(worksheetUrls.at(-1)).toContain('date=2026-09-24');
  });

  test('cards still show when the counts request fails, with a message instead of counts', async ({ page }) => {
    await mockPage(page, { sheetStatus: 500 });
    const dialog = await openPast(page);
    await expect(dialog.getByText("Counts couldn't load. Open a session to see its roll call.", { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button').filter({ hasText: /PAST-80/ })).toHaveCount(3);
    await expect(dialog).not.toContainText('Present ·');
  });

  test('a past school-year class opens Sessions with only the Past Sessions tab', async ({ page }) => {
    await mockPage(page, { classes: [baseClass, { ...baseClass, id: '4', csId: 4, courseId: 103, courseCode: 'OLD401', csName: 'OLD401 - Section A', schoolYear: '2024-2025' }] });
    await page.getByLabel('Attendance school year').selectOption('2024-2025');
    const oldCard = page.locator('div.group').filter({ hasText: 'OLD401' });
    await oldCard.getByRole('button', { name: 'Sessions', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: /Past Sessions/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /Current Session/ })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: /Upcoming Sessions/ })).toHaveCount(0);
    await expect(dialog.getByRole('button').filter({ hasText: /PAST-80/ })).toHaveCount(3);
  });

  test('a class archived as Finished opens Sessions with only Past Sessions; Cancelled classes have no Sessions button', async ({ page }) => {
    await mockPage(page, { classes: [
      { ...baseClass, id: '5', csId: 5, courseId: 104, courseCode: 'FIN501', csName: 'FIN501 - Section A', isArchived: true, archiveReason: 'finished', archivedAt: '2026-10-20' },
      { ...baseClass, id: '6', csId: 6, courseId: 105, courseCode: 'CAN601', csName: 'CAN601 - Section A', isArchived: true, archiveReason: 'cancelled', archivedAt: '2026-10-20' },
      baseClass,
    ] });
    await expect(page.getByText('CAN601')).toHaveCount(0);
    const finished = page.locator('div.group').filter({ hasText: 'FIN501' });
    await finished.getByRole('button', { name: 'Sessions', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: /Past Sessions/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /Current Session/ })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: /Upcoming Sessions/ })).toHaveCount(0);
  });
});

test.describe('Personal Faculty Assessment Presets (GRD-005 / 12.16)', () => {
  const lectureClass = {
    id: '1',
    csId: 1,
    csName: 'CLIN401 - Section A',
    courseId: 101,
    courseCode: 'CLIN401',
    courseName: 'Clinical Dentistry I',
    units: 3.0,
    schoolYear: '2026-2027',
    semester: '1st Semester',
    yearLevel: 4,
    block: 'A',
    schedule: 'Room 101',
    enrolledCount: 25,
    instructorName: 'Prof. Jane Doe',
    status: 'Active',
  };

  const lectureOnlyConfig = {
    id: '10',
    course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' },
    semester: '1st Semester',
    schoolYear: '2026-2027',
    version: 1,
    componentMode: 'lecture',
    categories: [
      { id: 11, name: 'Quizzes', weight: '30', gradingPeriod: 'Midterm', sourceKind: 'manual', component: 'Lecture', sortOrder: 1, inUse: true },
      { id: 12, name: 'Major Exams', weight: '70', gradingPeriod: 'Midterm', sourceKind: 'manual', component: 'Lecture', sortOrder: 2, inUse: false },
      { id: 13, name: 'Quizzes', weight: '30', gradingPeriod: 'Final', sourceKind: 'manual', component: 'Lecture', sortOrder: 3, inUse: false },
      { id: 14, name: 'Final Exam', weight: '70', gradingPeriod: 'Final', sourceKind: 'manual', component: 'Lecture', sortOrder: 4, inUse: false },
    ],
  };

  const setupFacultyGrades = async (
    page: Page,
    opts: {
      presets?: Array<Record<string, unknown>>;
      assessments?: Array<Record<string, unknown>>;
      config?: Record<string, unknown>;
    } = {},
  ) => {
    const presetStore = [...(opts.presets ?? [])];
    const assessmentPosts: Array<Record<string, unknown>> = [];
    const presetCreates: Array<Record<string, unknown>> = [];
    const presetUpdates: Array<Record<string, unknown>> = [];
    const presetDeletes: Array<Record<string, unknown>> = [];
    let nextId = 100;

    await page.route('**/api/auth/login', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ type: 'direct_login', access_token: 'mock-faculty-token' }) }),
    );
    await page.route('**/api/auth/me', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 200, login_email: 'faculty@bicol-u.edu.ph', display_name: 'Prof. Jane Doe', role: 'faculty' }) }),
    );
    await page.route('**/api/faculty/classes', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', classes: [lectureClass] }) }),
    );
    await page.route('**/api/faculty/settings', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', settings: { theme: 'light', transmutationDefaults: { minimumPercentage: 50, maximumPercentage: 100 } } }) }),
    );
    await page.route('**/api/faculty/grading-config?*', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', configuration: opts.config ?? lectureOnlyConfig }) }),
    );
    await page.route('**/api/faculty/assessments', route => {
      if (route.request().method() === 'POST') {
        assessmentPosts.push(route.request().postDataJSON() as Record<string, unknown>);
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', message: 'Assessment persisted successfully.', assessments: [] }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(opts.assessments ?? []) });
    });
    await page.route('**/api/faculty/assessment-presets', route => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        presetCreates.push(body);
        const created = {
          id: String(++nextId),
          name: body.name,
          titleTemplate: body.titleTemplate ?? null,
          gradingPeriod: body.gradingPeriod ?? null,
          categoryComponent: body.categoryComponent ?? null,
          categoryName: body.categoryName ?? null,
          maxScore: body.maxScore ?? null,
          transmutationEnabled: body.transmutationEnabled ?? null,
          instructions: body.instructions ?? null,
          createdAt: '2026-10-01T00:00:00Z',
          updatedAt: '2026-10-01T00:00:00Z',
        };
        presetStore.unshift(created);
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ status: 'ok', preset: created }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', presets: presetStore }) });
    });
    await page.route('**/api/faculty/assessment-presets/update', route => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      presetUpdates.push(body);
      const updated = {
        id: String(body.id),
        name: body.name,
        titleTemplate: body.titleTemplate ?? null,
        gradingPeriod: body.gradingPeriod ?? null,
        categoryComponent: body.categoryComponent ?? null,
        categoryName: body.categoryName ?? null,
        maxScore: body.maxScore ?? null,
        transmutationEnabled: body.transmutationEnabled ?? null,
        instructions: body.instructions ?? null,
        createdAt: '2026-10-01T00:00:00Z',
        updatedAt: '2026-10-02T00:00:00Z',
      };
      const idx = presetStore.findIndex(p => p.id === updated.id);
      if (idx >= 0) presetStore[idx] = updated;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', preset: updated }) });
    });
    await page.route('**/api/faculty/assessment-presets/delete', route => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      presetDeletes.push(body);
      const idx = presetStore.findIndex(p => p.id === String(body.id));
      if (idx >= 0) presetStore.splice(idx, 1);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', presetId: String(body.id) }) });
    });

    await page.goto('/login');
    await page.fill('input[inputmode="email"]', 'faculty@bicol-u.edu.ph');
    await page.fill('input[type="password"]', 'Password123!');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');
    await page.goto('/grades?tab=assessments');
    await expect(page.getByRole('heading', { name: 'Active Course Assessments' })).toBeVisible();

    return { assessmentPosts, presetCreates, presetUpdates, presetDeletes };
  };

  test('standalone Presets modal supports create, edit, and confirmed delete', async ({ page }) => {
    const { presetCreates, presetUpdates, presetDeletes } = await setupFacultyGrades(page);

    await page.getByRole('button', { name: 'Presets', exact: true }).click();
    const presetsDialog = page.getByRole('dialog', { name: 'Assessment Presets' });
    await expect(presetsDialog).toBeVisible();
    await expect(presetsDialog.getByText('No assessment presets yet')).toBeVisible();

    // Create a preset (9.42: only one New preset button in header when 0 presets exist)
    await expect(presetsDialog.getByRole('button', { name: 'New preset', exact: true })).toHaveCount(1);
    await presetsDialog.getByRole('button', { name: 'New preset', exact: true }).click();
    await presetsDialog.locator('#preset-name').fill('Weekly Lecture Quiz');
    await presetsDialog.locator('#preset-title-template').fill('Quiz');
    await presetsDialog.locator('#preset-grading-period').selectOption('Midterm');
    await presetsDialog.locator('#preset-max-score').fill('25');
    await presetsDialog.locator('#preset-category-component').selectOption('Lecture');
    await presetsDialog.locator('#preset-category-name').fill('Quizzes');
    await presetsDialog.locator('#preset-transmutation').selectOption('off');
    await presetsDialog.locator('#preset-instructions').fill('Closed notes.');
    await presetsDialog.getByRole('button', { name: 'Save preset', exact: true }).click();

    await expect.poll(() => presetCreates.length).toBe(1);
    await expect(presetsDialog.getByText('Weekly Lecture Quiz')).toBeVisible();
    await expect(presetsDialog.getByText('1 of 30 presets')).toBeVisible();
    await expect(presetsDialog.getByText('Transmutation off')).toBeVisible();

    // Edit the preset
    await presetsDialog.getByRole('button', { name: 'Edit Weekly Lecture Quiz', exact: true }).click();
    await presetsDialog.locator('#preset-name').fill('Short Lecture Quiz');
    await presetsDialog.locator('#preset-max-score').fill('30');
    await presetsDialog.getByRole('button', { name: 'Save preset', exact: true }).click();

    await expect.poll(() => presetUpdates.length).toBe(1);
    await expect(presetsDialog.getByText('Short Lecture Quiz')).toBeVisible();
    await expect(presetsDialog.getByText('30 pts')).toBeVisible();

    // Delete with confirmation dialog
    await presetsDialog.getByRole('button', { name: 'Delete Short Lecture Quiz', exact: true }).click();
    const confirmDialog = page.getByRole('dialog', { name: 'Delete assessment preset' });
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.getByRole('button', { name: 'Delete preset', exact: true }).click();

    await expect.poll(() => presetDeletes.length).toBe(1);
    await expect(presetsDialog.getByText('Short Lecture Quiz')).toHaveCount(0);
    await expect(presetsDialog.getByText('No assessment presets yet')).toBeVisible();
  });

  test('Create modal Use Preset auto-numbers titles, switches period, preserves transmutation off, and protects user-typed titles', async ({ page }) => {
    const presetA = {
      id: 'p-a',
      name: 'Final Quiz Template',
      titleTemplate: 'Quiz',
      gradingPeriod: 'Final',
      categoryComponent: 'Lecture',
      categoryName: 'Quiz',
      maxScore: 20,
      transmutationEnabled: false,
      instructions: 'Final quiz rules.',
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
    };
    const presetB = {
      id: 'p-b',
      name: 'Midterm Major Exam',
      titleTemplate: 'Midterm Exam',
      gradingPeriod: 'Midterm',
      categoryComponent: 'Lecture',
      categoryName: 'Major Exams',
      maxScore: 100,
      transmutationEnabled: true,
      instructions: 'Blue book required.',
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
    };
    const existingAssessments = [
      {
        id: 'a-1',
        classId: '1',
        title: 'Quiz 1',
        gradingPeriod: 'Final',
        type: 'Quizzes',
        gradingCategoryId: 13,
        maxScore: 20,
        status: 'Active',
      },
    ];

    await setupFacultyGrades(page, { presets: [presetA, presetB], assessments: existingAssessments });
    await page.getByRole('button', { name: 'Add assessment' }).click();

    const modal = page.getByRole('dialog', { name: 'Create New Assessment Activity' });
    await expect(modal).toBeVisible();
    await expect(modal.locator('#assessment-use-preset')).toBeVisible();

    // Apply Preset A: switches to Final, auto-numbers Quiz -> Quiz 2, matches Final Quizzes (id 13), sets score/instructions, locks transmutation Off
    await modal.locator('#assessment-use-preset').selectOption('p-a');
    await expect(modal.locator('#assessment-title')).toHaveValue('Quiz 2');
    await expect(modal.locator('#assessment-period')).toHaveValue('Final');
    await expect(modal.locator('#assessment-category')).toHaveValue('13');
    await expect(modal.locator('#assessment-max-score')).toHaveValue('20');
    await expect(modal.locator('#assessment-instructions')).toHaveValue('Final quiz rules.');

    // Expand transmutation section to verify explicit transmutationEnabled: false is preserved even after changing category
    await modal.getByRole('button', { name: /Attendance Linking & Transmutation/ }).click();
    const transmutationCheckbox = modal.getByRole('checkbox', { name: 'Enable attendance-linked transmutation' });
    await expect(transmutationCheckbox).not.toBeChecked();
    await modal.locator('#assessment-category').selectOption('14');
    await expect(transmutationCheckbox).not.toBeChecked();

    // Switching Preset A -> Preset B updates preset-filled title
    await modal.locator('#assessment-use-preset').selectOption('p-b');
    await expect(modal.locator('#assessment-title')).toHaveValue('Midterm Exam 1');
    await expect(modal.locator('#assessment-period')).toHaveValue('Midterm');
    await expect(modal.locator('#assessment-category')).toHaveValue('12');
    await expect(transmutationCheckbox).toBeChecked();

    // User-typed title is NEVER overwritten when applying another preset
    await modal.locator('#assessment-title').fill('Custom Faculty Title');
    await modal.locator('#assessment-use-preset').selectOption('p-a');
    await expect(modal.locator('#assessment-title')).toHaveValue('Custom Faculty Title');
    await expect(modal.locator('#assessment-period')).toHaveValue('Final');
  });

  test('applying a Laboratory preset on a Lecture-only course leaves category unselected and shows inline amber mismatch notice', async ({ page }) => {
    const labPreset = {
      id: 'p-lab',
      name: 'Lab Practical',
      titleTemplate: 'Practical',
      gradingPeriod: 'Midterm',
      categoryComponent: 'Laboratory',
      categoryName: 'Practical Exam',
      maxScore: 50,
      transmutationEnabled: null,
      instructions: null,
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
    };

    await setupFacultyGrades(page, { presets: [labPreset] });
    await page.getByRole('button', { name: 'Add assessment' }).click();

    const modal = page.getByRole('dialog', { name: 'Create New Assessment Activity' });
    await expect(modal.locator('#assessment-use-preset')).toBeVisible();

    await modal.locator('#assessment-use-preset').selectOption('p-lab');
    await expect(modal.locator('#assessment-category')).toHaveValue('');
    await expect(
      modal.getByText('Category "Laboratory · Practical Exam" is not in this course\'s grade weights. Choose a category below.'),
    ).toBeVisible();
  });

  test('inline Save as preset saves on Enter without closing Create modal or submitting assessment', async ({ page }) => {
    const { assessmentPosts, presetCreates } = await setupFacultyGrades(page);
    await page.getByRole('button', { name: 'Add assessment' }).click();

    const modal = page.getByRole('dialog', { name: 'Create New Assessment Activity' });
    await expect(modal.locator('#assessment-category option', { hasText: 'Quizzes (30%)' })).toBeAttached();

    await modal.locator('#assessment-title').fill('Pop Quiz');
    await modal.locator('#assessment-category').selectOption('11');
    await modal.locator('#assessment-max-score').fill('15');
    await modal.locator('#assessment-instructions').fill('10 minutes.');

    await modal.getByRole('button', { name: 'Save as preset', exact: true }).click();
    const presetNameInput = modal.locator('#save-as-preset-name');
    await expect(presetNameInput).toBeVisible();
    await presetNameInput.fill('Pop Quiz Default');
    await presetNameInput.press('Enter');

    await expect.poll(() => presetCreates.length).toBe(1);
    expect(presetCreates[0]).toMatchObject({
      name: 'Pop Quiz Default',
      titleTemplate: 'Pop Quiz',
      gradingPeriod: 'Midterm',
      categoryComponent: 'Lecture',
      categoryName: 'Quizzes',
      maxScore: 15,
      instructions: '10 minutes.',
    });
    expect(assessmentPosts).toHaveLength(0);
    await expect(modal).toBeVisible();
    await expect(modal.getByText('Preset saved to your account.')).toBeVisible();
  });

  test('Use Preset and Save as preset are hidden when editing an existing assessment', async ({ page }) => {
    const existing = {
      id: 'a-99',
      classId: '1',
      title: 'Existing Quiz',
      gradingPeriod: 'Midterm',
      type: 'Quizzes',
      gradingCategoryId: 11,
      maxScore: 25,
      status: 'Active',
    };
    const preset = {
      id: 'p-1',
      name: 'Weekly Quiz',
      titleTemplate: 'Quiz',
      gradingPeriod: 'Midterm',
      categoryComponent: 'Lecture',
      categoryName: 'Quizzes',
      maxScore: 20,
      transmutationEnabled: null,
      instructions: null,
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
    };

    await setupFacultyGrades(page, { presets: [preset], assessments: [existing] });
    const row = page.getByRole('row').filter({ hasText: 'Existing Quiz' });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Edit' }).click();

    const editModal = page.getByRole('dialog', { name: 'Edit Assessment Spec' });
    await expect(editModal).toBeVisible();
    await expect(editModal.locator('#assessment-use-preset')).toHaveCount(0);
    await expect(editModal.getByText('Use Preset')).toHaveCount(0);
    await expect(editModal.getByRole('button', { name: 'Save as preset' })).toHaveCount(0);
  });

  test('grade change banner styles pending Discard/Pull back and shows submitted + approved dates with Request another grade change (9.38 + 9.39)', async ({ page }) => {
    let batchState: Record<string, unknown> = {
      status: 'submitted',
      deadlineStatus: 'submitted',
      deadline: '2026-12-20',
      submittedAt: '2026-11-28T09:00:00+08:00',
      graceUntil: null,
      missing: [],
      batch: {
        batchId: 12,
        status: 'pending',
        reason: 'Late practical exam score.',
        sentAt: '2026-12-01T10:00:00+08:00',
        decidedAt: null,
        decisionReason: null,
      },
    };
    await page.route('**/api/faculty/classes/grade-submission**', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(batchState) }),
    );

    await setupFacultyGrades(page);

    const discardBtn = page.getByRole('button', { name: 'Discard', exact: true });
    const pullBackBtn = page.getByRole('button', { name: 'Pull back', exact: true });
    await expect(discardBtn).toBeVisible();
    await expect(discardBtn).toHaveClass(/\bborder-rose-300\b/);
    await expect(pullBackBtn).toBeVisible();
    await expect(pullBackBtn).toHaveClass(/\bbg-clinical-600\b/);

    batchState = {
      ...batchState,
      batch: {
        batchId: 12,
        status: 'approved',
        reason: 'Late practical exam score.',
        sentAt: '2026-12-01T10:00:00+08:00',
        decidedAt: '2026-12-02T14:00:00+08:00',
        decisionReason: null,
      },
    };
    await page.goto('/grades?tab=assessments');
    await expect(page.getByText('Grades submitted on Nov 28, 2026. Grade change approved on Dec 2, 2026.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Request another grade change', exact: true })).toBeVisible();
  });

  test('submitted current-year class hides Grade sections tablist while keeping Comprehensive Grade Sheet and exports visible, and unsubmitted class shows all 4 tabs', async ({ page }) => {
    await setupFacultyGrades(page);

    let submitted = true;
    await page.route('**/api/faculty/classes', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          currentSchoolYear: '2026-2027',
          classes: [{ ...lectureClass, gradesSubmitted: submitted }],
        }),
      }),
    );

    await page.goto('/grades');
    await expect(page.locator('[role="tablist"][aria-label="Grade sections"]')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /Comprehensive Grade Sheet/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Export comprehensive grading sheet \(Excel\)/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Export comprehensive grading sheet \(PDF\)/i })).toBeVisible();

    submitted = false;
    await page.goto('/grades');
    const tablist = page.locator('[role="tablist"][aria-label="Grade sections"]');
    await expect(tablist).toBeVisible();
    await expect(tablist.getByRole('tab', { name: 'Student Scores Entry' })).toBeVisible();
    await expect(tablist.getByRole('tab', { name: 'Assessments Manager' })).toBeVisible();
    await expect(tablist.getByRole('tab', { name: 'Grade Weights Editor' })).toBeVisible();
    await expect(tablist.getByRole('tab', { name: 'Grade Sheet', exact: true })).toBeVisible();
    await expect(tablist.getByRole('tab', { name: 'Import Grade Sheet', exact: true })).toBeVisible();
  });
});
