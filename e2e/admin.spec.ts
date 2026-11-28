import { test, expect, openAccountMenu, signInAs } from './fixtures';
import type { Download, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from '../frontend/node_modules/fflate';

const deanReportStudents = [
  {
    id: '101', studentId: '2023-0101', name: 'Alex Example', yearLevel: 4, status: 'remedial',
    overallGWA: 2.3, faceEnrolled: false, classId: '21', className: 'CLINIC, "4A"\nSpecial',
    clinicHoursCompleted: 18, enrolledSubjects: [{ classId: '21', className: 'CLINIC, "4A"\nSpecial', code: 'CLIN401', name: 'Oral Surgery', grade: 2.3, isClinical: true, retentionState: 'remedial' }],
    remedialExams: [{ subjectCode: 'CLIN401', status: 'pending' }],
  },
  {
    id: '102', studentId: '2023-0102', name: 'Missing Class Name', yearLevel: 3, status: 'active',
    overallGWA: null, faceEnrolled: false, classId: '22', className: null,
    clinicHoursCompleted: 5,
    enrolledSubjects: [{ classId: '22', className: null, code: 'CLIN402', name: 'Oral Surgery II', grade: null, isClinical: true, retentionState: 'active' }],
    remedialExams: [],
  },
];

const deanReportAttendance = [
  { id: '201', studentId: '101', date: '2026-09-22', subjectCode: 'CLIN401-HISTORY', classId: '21', className: 'CLINIC-4A at attendance', status: 'present' },
  { id: '202', studentId: '102', date: '2026-09-21', subjectCode: 'CLIN402-HISTORY', classId: '22', className: null, status: 'absent' },
];

const deanReportFormulaStudents = [
  { id: '103', studentId: '2023-0103', name: 'Equals Formula', classId: '23', className: '=1+1' },
  { id: '104', studentId: '2023-0104', name: 'Plus Formula', classId: '24', className: '+SUM(1,1)' },
  { id: '105', studentId: '2023-0105', name: 'Minus Formula', classId: '25', className: '-1+1' },
  { id: '106', studentId: '2023-0106', name: 'At Formula', classId: '26', className: '@SUM(1,1)' },
  { id: '107', studentId: '2023-0107', name: 'Leading Tab Formula', classId: '27', className: '\t=1+1' },
  { id: '108', studentId: '2023-0108', name: 'Leading Control Formula', classId: '28', className: '\u0001@SUM(1,1)' },
].map(student => ({
  ...student,
  yearLevel: 4,
  status: 'active',
  overallGWA: 2.8,
  faceEnrolled: false,
  clinicHoursCompleted: 0,
  enrolledSubjects: [{ classId: student.classId, className: student.className, code: 'CLIN401', name: 'Oral Surgery', grade: 2.8, retentionState: 'active' }],
  remedialExams: [],
}));

const mockDeanReportSummary = async (page: Page, students = deanReportStudents) => {
  await page.route('**/api/admin/reports/summary**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      status: 'ok',
      currentSchoolYear: '2026-2027',
      availableSchoolYears: ['2025-2026', '2026-2027'],
      reports: { students, attendance: deanReportAttendance },
    }),
  }));
};

// Opens a class card on the current Reports tab (the footer reads View Students / Retention / History).
const openClassCard = async (page: Page, name: string) => {
  await page.locator('div.cursor-pointer').filter({ has: page.locator('h3', { hasText: name }) }).getByText(/^View /).click();
};

// Dean reports download .xlsx: unzip it and return all the text the workbook holds.
const readDownloadedXlsxText = async (download: Download) => {
  const files = unzipSync(new Uint8Array(await readFile((await download.path())!)));
  return Object.entries(files).filter(([name]) => name.endsWith('.xml')).map(([, data]) => strFromU8(data)).join('\n').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
};

test.describe('Admin (Dean) Module E2E Tests', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/auth/login', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ type: 'direct_login', access_token: 'mock-admin-token' }),
      });
    });

    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 100,
          login_email: 'dean@bicol-u.edu.ph',
          display_name: 'Dr. Dean Admin',
          role: 'admin',
        }),
      });
    });

    await page.goto('/login');
    await page.fill('input[inputmode="email"]', 'dean@bicol-u.edu.ph');
    await page.fill('input[type="password"]', 'Password123!');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');
  });


  test('admin dashboard renders user info and role panel', async ({ page }) => {
    await expect(page.locator('body')).toContainText(/Dean|Office of the Dean|Dashboard/i);
  });

  test('admin can navigate to the Faculty Invitation page', async ({ page }) => {
    await page.click('a[href="/admin/faculty-invite"]');
    await expect(page).toHaveURL('/admin/faculty-invite');
    await expect(page.locator('body')).toContainText(/Faculty Invitation|Invite|Pending/i);
  });

  test('admin can reach reports from the retained retention-criteria redirect', async ({ page }) => {
    await page.click('a[href="/admin/reports"]');
    await expect(page).toHaveURL('/admin/reports');
    await expect(page.locator('body')).toContainText(/Report|System|Analytics/i);
  });

  test('admin can navigate to System Audit Reports page', async ({ page }) => {
    await page.click('a[href="/admin/reports"]');
    await expect(page).toHaveURL('/admin/reports');
    await expect(page.locator('body')).toContainText(/Report|Audit|System/i);
  });

  test('Dean report tables show supplied class names and preserve class filtering and report values', async ({ page }) => {
    const unassigned = { ...deanReportStudents[1], id: '109', studentId: '2023-0109', name: 'No Class Student', classId: null, className: null, enrolledSubjects: [] };
    await mockDeanReportSummary(page, [...deanReportStudents, unassigned]);
    await page.goto('/admin/reports');

    // Student Summaries opens on class cards: no on-screen table until a class is opened.
    await expect(page.locator('table:not(.print-only table)')).toHaveCount(0);
    const studentTable = page.locator('table:not(.print-only table)');

    // Class filtering through the drill-down: only that class's students appear.
    await openClassCard(page, 'CLINIC');
    await expect(studentTable.getByRole('row')).toHaveCount(2);
    const alexSummaryRow = studentTable.getByRole('row').filter({ hasText: '2023-0101' });
    await expect(alexSummaryRow.getByRole('cell').nth(0)).toHaveText('2023-0101');
    await expect(alexSummaryRow.getByRole('cell').nth(2)).toHaveText('CLINIC, "4A" Special');
    await expect(alexSummaryRow.getByRole('cell').nth(4)).toHaveText('2.3');
    await expect(alexSummaryRow.getByRole('cell').nth(5)).toContainText('Remedial');
    await expect(studentTable).toContainText('Alex Example');
    await expect(studentTable).not.toContainText('Missing Class Name');
    await page.getByRole('button', { name: /Back/ }).click();

    await openClassCard(page, 'Class 22');
    await expect(studentTable.getByRole('row')).toHaveCount(2);
    await expect(studentTable).not.toContainText('Alex Example');
    const missingNameSummaryRow = studentTable.getByRole('row').filter({ hasText: '2023-0102' });
    await expect(missingNameSummaryRow.getByRole('cell').nth(2)).toHaveText('—');
    await expect(missingNameSummaryRow.getByRole('cell').nth(4)).toHaveText('—');
    await page.getByRole('button', { name: /Back/ }).click();

    // Students without a class are listed under the Unassigned card.
    await openClassCard(page, 'Unassigned');
    await expect(studentTable.getByRole('row')).toHaveCount(2);
    await expect(studentTable.getByRole('row').filter({ hasText: '2023-0109' })).toContainText('No Class Student');
    await page.getByRole('button', { name: /Back/ }).click();

    await page.getByRole('tab', { name: 'Retention Reports' }).click();
    await openClassCard(page, 'CLINIC');
    const retentionTable = page.locator('table:not(.print-only table)');
    await expect(retentionTable.getByRole('columnheader', { name: 'Clinic Hrs' })).toHaveCount(0);
    const alexRetentionRow = retentionTable.getByRole('row').filter({ hasText: 'Alex Example' });
    await expect(alexRetentionRow.getByRole('cell').nth(1)).toHaveText('CLINIC, "4A" Special');
    await expect(alexRetentionRow.getByRole('cell').nth(2)).toHaveText('2.3');
    await expect(alexRetentionRow.getByRole('cell').nth(3)).toContainText('Remedial');
    await expect(alexRetentionRow.getByRole('cell').nth(4)).toContainText('1 Pending');
    await expect(alexRetentionRow).not.toContainText('18h');
    await page.getByRole('button', { name: /Back/ }).click();
    await openClassCard(page, 'Class 22');
    const missingNameRetentionRow = retentionTable.getByRole('row').filter({ hasText: 'Missing Class Name' });
    await expect(missingNameRetentionRow.getByRole('cell').nth(1)).toHaveText('—');
    await expect(missingNameRetentionRow.getByRole('cell').nth(2)).toHaveText('—');
    await expect(missingNameRetentionRow.getByRole('cell').nth(3)).toContainText('No grade yet');

    await page.getByRole('tab', { name: 'Attendance Reports' }).click();
    await openClassCard(page, 'CLINIC');
    const attendanceTable = page.locator('table:not(.print-only table)');
    const historicalAttendanceRow = attendanceTable.getByRole('row').filter({ hasText: 'CLIN401-HISTORY' });
    await expect(historicalAttendanceRow.getByRole('cell').nth(0)).toHaveText('2026-09-22');
    await expect(historicalAttendanceRow.getByRole('cell').nth(2)).toHaveText('Alex Example');
    await expect(historicalAttendanceRow.getByRole('cell').nth(3)).toHaveText('CLINIC-4A at attendance');
    await expect(historicalAttendanceRow.getByRole('cell').nth(3)).not.toContainText('CLINIC, "4A"');
    await expect(historicalAttendanceRow.getByRole('cell').nth(5)).toContainText('present');
    await page.getByRole('button', { name: /Back/ }).click();
    await openClassCard(page, 'Class 22');
    const missingNameAttendanceRow = attendanceTable.getByRole('row').filter({ hasText: 'CLIN402-HISTORY' });
    await expect(missingNameAttendanceRow.getByRole('cell').nth(3)).toHaveText('Class 22');
    await expect(missingNameAttendanceRow.getByRole('cell').nth(5)).toContainText('absent');
  });

  test('Dean Student Summary and Retention exports are Excel files that keep readable class names and report values', async ({ page }) => {
    await mockDeanReportSummary(page, [...deanReportStudents, ...deanReportFormulaStudents]);
    await page.goto('/admin/reports');
    await expect(page.getByRole('heading', { name: 'Class 22' })).toBeVisible();

    let downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export Excel' }).click();
    let download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^Student_Summary_.*\.xlsx$/);
    const summary = await readDownloadedXlsxText(download);
    for (const text of ['STUDENT SUMMARY', 'Student Number', 'Face Enrolled', '2023-0101', 'Alex Example', '2023-0102', 'Missing Class Name', 'Remedial', 'No grade yet']) expect(summary).toContain(text);
    expect(summary).toContain('CLINIC, "4A"\nSpecial');
    // Formula-looking class names stay plain text (no formula cell, no guard apostrophe).
    for (const text of ['=1+1', '+SUM(1,1)', '-1+1', '@SUM(1,1)']) expect(summary).toContain(text);
    expect(summary).not.toContain("'=1+1");
    expect(summary).not.toContain('<f>');

    await page.getByRole('tab', { name: 'Retention Reports' }).click();
    downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export Excel' }).click();
    await page.getByRole('menuitem', { name: 'Retention report' }).click();
    download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^Retention_Report_.*\.xlsx$/);
    const retention = await readDownloadedXlsxText(download);
    for (const text of ['RETENTION REPORT', 'Pending Remedials', '2023-0101', 'Alex Example', '2023-0102', 'Missing Class Name']) expect(retention).toContain(text);
    expect(retention).toContain('CLINIC, "4A"\nSpecial');
    for (const text of ['=1+1', '+SUM(1,1)']) expect(retention).toContain(text);
    expect(retention).not.toContain('<f>');
  });

  // X31 / X32: Dean Reports export the attendance sheet of one class and the remedial summary of every class.
  const remedialSubject = (over: Record<string, unknown>) => ({ classId: '21', code: 'CLIN401', name: 'Oral Surgery', grade: 3, isClinical: true, className: 'CLINIC-4A', ...over });
  const deanSheetStudents = [
    { ...deanReportStudents[0], name: 'Alex Example', firstName: 'Alex', lastName: 'Example', enrolledSubjects: [remedialSubject({
      enrollmentId: '901', retentionState: 'remedial',
      remedialProgression: { stage: 'attempt_2_pending', passedAttempt: null, legacyUnclassified: false, costRecovery: null, attempts: [
        { attemptNumber: 1, scheduledDate: '2026-11-10', percentage: 60, outcome: 'failed', actorUserId: null, createdAt: '', updatedAt: '' },
        { attemptNumber: 2, scheduledDate: '2026-11-24', percentage: null, outcome: 'pending', actorUserId: null, createdAt: '', updatedAt: '' },
      ] },
    })] },
    { ...deanReportStudents[1], name: 'Missing Class Name', firstName: 'Missing', lastName: 'Name', enrolledSubjects: [remedialSubject({ enrollmentId: '902', classId: '22', className: null, grade: 1.5, retentionState: 'active' })] },
  ];

  test('Dean attendance sheet needs one class and exports the whole term as Excel', async ({ page }) => {
    await mockDeanReportSummary(page, deanSheetStudents);
    await page.route('**/api/admin/reports/attendance-sheet?*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', sheet: {
      class: { csId: '21', courseCode: 'CLIN401', courseName: 'Oral Surgery', sectionName: 'CLINIC-4A', schoolYear: '2026-2027', semester: '1st Semester' },
      sessions: [{ id: '31', date: '2026-09-22', openingTime: '08:00' }],
      students: [{ enrollmentId: '901', studentNumber: '2023-0101', lastName: 'Example', firstName: 'Alex', middleName: null }],
      records: [{ enrollmentId: '901', sessionId: '31', status: 'late' }],
    } }) }));
    await page.goto('/admin/reports');
    await page.getByRole('tab', { name: 'Attendance Reports' }).click();
    await page.getByRole('button', { name: 'Export Excel' }).click();
    await expect(page.getByRole('menuitem', { name: /Attendance sheet/ })).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByRole('menuitem', { name: /Attendance sheet/ })).toContainText('Select one class first');
    await page.keyboard.press('Escape');
    await openClassCard(page, 'CLINIC');
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export Excel' }).click();
    await page.getByRole('menuitem', { name: 'Attendance sheet' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('CLIN401_CLINIC-4A_Attendance_Sheet_2026-2027_1st.xlsx');
    const xlsx = await readDownloadedXlsxText(download);
    for (const text of ['ATTENDANCE SHEET', 'EXAMPLE, Alex', 'Sep 22', '100%']) expect(xlsx).toContain(text);
  });

  test('Dean remedial summary lists every class that entered remedial as Excel', async ({ page }) => {
    await mockDeanReportSummary(page, deanSheetStudents);
    await page.goto('/admin/reports');
    await page.getByRole('tab', { name: 'Retention Reports' }).click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export Excel' }).click();
    await page.getByRole('menuitem', { name: 'Remedial summary' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('Remedial_Summary_2026-2027.xlsx');
    const xlsx = await readDownloadedXlsxText(download);
    for (const text of ['REMEDIAL SUMMARY', '2023-0101', 'EXAMPLE, Alex', 'CLINIC-4A', 'Attempt 2 pending', 'Failed']) expect(xlsx).toContain(text);
    expect(xlsx).not.toContain('2023-0102');
  });

  test('admin can navigate to My Activity (the Dean Audit Trail)', async ({ page }) => {
    await page.click('a[href="/admin/audit-trail"]');
    await expect(page).toHaveURL('/admin/audit-trail');
    await expect(page.getByRole('heading', { level: 1, name: 'My Activity' })).toBeVisible();
    await expect(page.getByText('No activity recorded yet.').first()).toBeVisible(); // the list loaded and rendered
  });

  test('admin can view Profile page', async ({ page }) => {
    await openAccountMenu(page);
    await page.click('a[href="/admin/profile"] >> visible=true');
    await expect(page).toHaveURL('/admin/profile');
    await expect(page.locator('body')).toContainText(/Profile|Dean/i);
  });

  test('admin can view Settings page', async ({ page }) => {
    await openAccountMenu(page);
    await page.click('a[href="/admin/settings"] >> visible=true');
    await expect(page).toHaveURL('/admin/settings');
    await expect(page.locator('body')).toContainText(/Settings/i);
  });
  test('Dean Dashboard shows server charts and no audit events widget', async ({ page }) => {
    await page.route('**/api/admin/dashboard/kpis**', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok', currentSchoolYear: '2026-2027', schoolYearFilter: '2026-2027', availableSchoolYears: ['2026-2027'],
          kpis: { totalStudents: 10, totalFaculty: 3, goodStanding: 9, atRisk: 2, remedialCount: 1, attendanceRate: 91 },
          gwaBuckets: [{ range: '1.0–1.5', count: 2, color: '#000' }, { range: 'Above 3.0', count: 1, color: '#000' }],
          statusCounts: { active: 9, remedial: 1 },
          classAttendance: [{ name: 'CLINIC-4A', rate: 92 }],
        }),
      });
    });
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Grade Distribution' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Standing Breakdown' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Attendance by Class' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Latest Audit Events' })).toHaveCount(0);
  });

  test('Dean report print sheet lists every filtered row and uses student numbers and class names', async ({ page }) => {
    const many = Array.from({ length: 14 }, (_, i) => ({
      id: String(300 + i), studentId: `2023-03${String(i).padStart(2, '0')}`, name: `Bulk Student ${i}`, yearLevel: 2, status: 'active',
      overallGWA: 1.8, faceEnrolled: true, classId: '21', className: 'CLINIC-4A', clinicHoursCompleted: 2,
      enrolledSubjects: [{ classId: '21', className: 'CLINIC-4A', code: 'CLIN401', name: 'Oral Surgery', grade: 1.8, isClinical: false, retentionState: 'active', components: { quizzes: 90 } }], remedialExams: [],
    }));
    await mockDeanReportSummary(page, [...many, ...deanReportStudents]);
    await page.goto('/admin/reports');
    const screenTable = page.locator('table:not(.print-only table)');
    await expect(screenTable).toHaveCount(0);

    const sheet = page.locator('.print-only');
    await expect(sheet.locator('th', { hasText: 'Student No.' })).toBeAttached();
    await expect(sheet.locator('tbody tr')).toHaveCount(16);
    await expect(sheet).toContainText('Bulk Student 13');

    // Opening a class: first page of its 15 students (10 + header) on screen, the sheet lists only that class.
    await openClassCard(page, 'CLINIC-4A');
    await expect(screenTable.getByRole('row')).toHaveCount(11);
    await expect(sheet.locator('tbody tr')).toHaveCount(15);
    await expect(sheet).not.toContainText('2023-0102');
    await page.getByRole('button', { name: /Back/ }).click();

    // The former Academic Reports tab no longer exists; Retention lists every student on the sheet.
    await page.getByRole('tab', { name: 'Retention Reports' }).click();
    await expect(sheet.locator('th', { hasText: 'Clinic Hrs' })).toHaveCount(0);
    await expect(sheet).not.toContainText('18h');
    await expect(sheet).not.toContainText('2h');
    // Rows sort by last name (9.13), so find a bulk student's row by Student No.
    const row = sheet.locator('tbody tr', { hasText: '2023-0300' });
    await expect(sheet.locator('tbody tr')).toHaveCount(16);
    await expect(row.locator('td').nth(2)).toHaveText('CLINIC-4A');
    await openClassCard(page, 'CLINIC-4A');
    await expect(screenTable.getByRole('row').nth(1).getByRole('cell').nth(1)).toHaveText('CLINIC-4A');
    await page.getByRole('button', { name: /Back/ }).click();

    await page.getByRole('tab', { name: 'Attendance Reports' }).click();
    await expect(sheet).toContainText('Attendance by Class');
    await expect(sheet.locator('tbody tr').last()).toContainText('2023-0102');

    await page.getByRole('tab', { name: 'Student Summaries' }).click();
    await openClassCard(page, 'CLINIC-4A');
    // In print only the sheet shows: the on-screen report tables must be hidden.
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('table:not(.print-only table)').first()).toBeHidden();
  });

  test('Activity log print sheet has the six columns and a row per member of a batch', async ({ page }) => {
    const base = { area: 'Sign-in & security', isSignIn: false, batch: null, details: { fromWhere: { ip: null, device: null }, reason: null, changes: [] } };
    await page.route('**/api/admin/audit-logs*', route => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        status: 'ok', total: 2, page: 1, pageSize: 50, areas: ['Sign-in & security', 'People & accounts'],
        attention: { failedSignIns: 1, securityAlerts: 0, mfaTurnedOff: 0 },
        entries: [
          { ...base, id: 'e:1', occurredAt: '2026-09-17T10:00:00+08:00', who: null, whoText: 'Unknown account (typed: x@bicol-u.edu.ph)', what: 'Sign-in failed', record: '—', change: '—', status: 'Failed' },
          { ...base, id: 'b:2', occurredAt: '2026-09-17T09:00:00+08:00', who: { name: 'Dean Admin', email: 'd@bicol-u.edu.ph', role: 'admin', roleLabel: 'Dean' }, whoText: null, what: 'Imported students', area: 'People & accounts', record: 'CLINIC-4A', change: '2 added', status: 'Success', batch: { count: 2, members: [{ record: 'Ana Cruz', change: 'added' }, { record: 'Ben Lim', change: 'added' }] } },
        ],
      }),
    }));
    await page.goto('/admin/audit-trail');
    const sheet = page.locator('.print-only');
    await expect(sheet.locator('tbody tr')).toHaveCount(3);
    await expect(sheet.locator('thead th')).toHaveText(['When', 'Who', 'What', 'Record', 'Change', 'Status']);
    await expect(sheet.locator('tbody tr').first()).toContainText('Unknown account');
    await expect(sheet.locator('tbody tr').first().locator('td.bad')).toHaveText('Failed');
    await expect(sheet.locator('tbody tr').nth(2)).toContainText('Ben Lim');

    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('table:not(.print-only table)').first()).toBeHidden();
    await expect(page.locator('h1', { hasText: 'System Audit Trail' })).toBeHidden();
  });

  test('Revoke Biometric Enrollment modal validates 8-char reason inline without HTML5 tooltip', async ({ page }) => {
    const posted: unknown[] = [];
    await mockDeanReportSummary(page, [{ ...deanReportStudents[0], faceEnrolled: true }]);
    await page.route('**/api/admin/biometrics/revoke**', async route => {
      posted.push(route.request().postDataJSON());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', message: 'Face enrollment revoked.' }),
      });
    });

    await page.goto('/admin/reports');
    await openClassCard(page, 'CLINIC');
    await page.getByRole('button', { name: 'Revoke biometric enrollment for Alex Example' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Revoke Biometric Enrollment' })).toBeVisible();
    const reasonField = dialog.getByLabel('Reason (8 to 240 characters)');
    await expect(reasonField).toBeVisible();
    const confirm = dialog.getByRole('button', { name: 'Revoke enrollment' });
    await expect(confirm).toBeEnabled();

    await confirm.click();
    await expect(dialog.getByRole('alert')).toHaveText('Give a reason of at least 8 characters.');
    expect(posted).toEqual([]);

    await reasonField.fill('1234567');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await confirm.click();
    await expect(dialog.getByRole('alert')).toHaveText('Give a reason of at least 8 characters.');
    expect(posted).toEqual([]);

    await reasonField.fill('Student requested reset.');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await confirm.click();

    await expect(dialog).toHaveCount(0);
    expect(posted).toEqual([{ studentId: '101', reason: 'Student requested reset.' }]);
    await expect(page.getByText('Alex Example: Face enrollment revoked.').first()).toBeVisible();
  });

});

// 13.9: Academic Terms and Rooms moved from the Dean to the Superadmin (D9).
test.describe('Superadmin setup pages', () => {
  test.beforeEach(async ({ page }) => {
    await signInAs(page, 'superadmin');
  });

  test('Academic terms groups missing dates, validates fields, confirms expiry, copies and deletes', async ({ page }) => {
    let terms = [
      { id: null as number | null, schoolYear: '2026-2027', semester: '1ST', startDate: null as string | null, endDate: null as string | null, classCount: 3 },
      { id: 2, schoolYear: '2025-2026', semester: 'Summer', startDate: '2026-04-01', endDate: '2026-06-01', classCount: 0 },
    ];
    let invalid = true;
    let saves = 0;
    const posted: Array<Record<string, unknown>> = [];
    await page.route('**/api/admin/academic-terms**', async route => {
      const pathname = new URL(route.request().url()).pathname;
      const data = route.request().method() === 'GET' ? {} : route.request().postDataJSON();
      posted.push({ path: pathname, ...data });
      let body: unknown = { status: 'ok' }; let status = 200;
      if (route.request().method() === 'GET') body = { status: 'ok', currentSchoolYear: '2026-2027', today: '2026-10-10', terms };
      else if (pathname.endsWith('/preview') && invalid) { status = 422; body = { status: 'error', code: 'VALIDATION_ERROR', message: 'Validation failed.', errors: [{ field: 'endDate', message: 'End date must be after start date.' }] }; invalid = false; }
      else if (pathname.endsWith('/preview')) body = { status: 'ok', confirmationRequired: !!data.id && data.endDate < '2026-10-10', expiringEnrollments: !!data.id && data.endDate < '2026-10-10' ? 3 : 0 };
      else if (pathname.endsWith('/copy')) { body = { status: 'ok', schoolYear: '2027-2028', created: 1 }; terms = [...terms, { id: 3, schoolYear: '2027-2028', semester: '1ST', startDate: '2027-08-01', endDate: '2027-12-31', classCount: 0 }]; }
      else if (pathname.endsWith('/delete')) terms = terms.filter(term => term.id !== data.id);
      else { saves++; terms = terms.map(term => term.schoolYear === data.schoolYear && term.semester === data.semester ? { ...term, id: 1, startDate: data.startDate, endDate: data.endDate } : term); body = { status: 'ok', confirmationRequired: false, id: 1 }; }
      await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.click('a[href="/superadmin/terms"]');
    const section = page.locator('#academic-terms');
    const row = section.getByTestId('2026-2027-1ST');
    await expect(row).toContainText('Dates not set');
    await expect(row).toContainText('Not set');
    await expect(row).toContainText('3 classes');
    await row.getByRole('button', { name: 'Add dates' }).click();
    let dialog = page.getByRole('dialog');
    await dialog.getByLabel('Start date').fill('2026-08-01');
    await dialog.getByLabel('End date').fill('2026-07-01');
    await dialog.getByRole('button', { name: 'Save term' }).click();
    await expect(dialog.getByLabel('End date')).toHaveAttribute('aria-invalid', 'true');
    expect(saves).toBe(0);
    await dialog.getByLabel('End date').fill('2026-12-31');
    await dialog.getByRole('button', { name: 'Save term' }).click();
    await expect(row).toContainText('Aug 1 – Dec 31, 2026');
    await expect(row).toContainText('Current');
    await expect(row.getByRole('button', { name: /^Delete / })).toBeDisabled();
    await row.getByRole('button', { name: /^Edit / }).click();
    dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('School Year')).toHaveAttribute('readonly', '');
    await expect(dialog.getByLabel('Semester')).toBeDisabled();
    await dialog.getByLabel('End date').fill('2026-10-10');
    await dialog.getByRole('button', { name: 'Save term' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(row).toContainText('Oct 10, 2026');
    expect(saves).toBe(2);
    expect(posted.some(data => data.confirmedExpiringEnrollments !== undefined)).toBe(false);
    await row.getByRole('button', { name: /^Edit / }).click();
    dialog = page.getByRole('dialog');
    await dialog.getByLabel('End date').fill('2026-10-09');
    await dialog.getByRole('button', { name: 'Save term' }).click();
    await expect(dialog).toContainText('3 unexpired biometric enrollments will expire');
    expect(saves).toBe(2);
    await dialog.getByRole('button', { name: 'Confirm and save' }).click();
    await expect(row).toContainText('Oct 9, 2026');
    expect(posted.some(data => data.confirmedExpiringEnrollments === 3)).toBe(true);
    await section.getByRole('button', { name: 'Add next school year' }).click();
    await expect(page.getByRole('dialog', { name: 'Add Next School Year' })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Copy terms', exact: true }).click();
    await expect(section).toContainText('Review and adjust their dates.');
    const copied = section.getByTestId('2027-2028-1ST');
    await expect(copied).toBeVisible();
    await copied.getByRole('button', { name: /^Delete / }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete term', exact: true }).click();
    await expect(copied).toHaveCount(0);
  });

  test('Academic terms: ended year is collapsed, empty semester offers Add dates, term used by a class cannot be deleted', async ({ page }) => {
    const terms = [
      { id: null as number | null, schoolYear: '2024-2025', semester: '1ST', startDate: null as string | null, endDate: null as string | null, classCount: 1 },
      { id: 1, schoolYear: '2025-2026', semester: '1ST', startDate: '2025-08-01', endDate: '2025-12-15', classCount: 0 },
      { id: 2, schoolYear: '2025-2026', semester: '2ND', startDate: '2026-01-05', endDate: '2026-05-15', classCount: 0 },
      { id: 3, schoolYear: '2026-2027', semester: '1ST', startDate: '2026-08-01', endDate: '2026-12-31', classCount: 2 },
      { id: 4, schoolYear: '2026-2027', semester: '2ND', startDate: '2027-01-05', endDate: '2027-05-15', classCount: 0 },
    ];
    await page.route('**/api/admin/academic-terms**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', currentSchoolYear: '2026-2027', today: '2026-10-10', terms }) }));
    await page.click('a[href="/superadmin/terms"]');
    const section = page.locator('#academic-terms');
    const pastYear = section.getByTestId('year-2025-2026');
    await expect(section.getByTestId('year-2024-2025')).toContainText('No dates set');
    await expect(section.getByTestId('year-2024-2025')).toHaveAttribute('aria-expanded', 'false');
    await expect(pastYear).toContainText('2 terms · ended');
    await expect(pastYear).toHaveAttribute('aria-expanded', 'false');
    await expect(section.getByTestId('2025-2026-1ST')).toHaveCount(0);
    await pastYear.click();
    await expect(section.getByTestId('2025-2026-1ST')).toContainText('Ended');
    await expect(section.getByTestId('2025-2026-Summer')).toContainText('Dates not set');

    const used = section.getByTestId('2026-2027-1ST');
    await expect(used.getByRole('button', { name: /^Delete / })).toBeDisabled();
    await expect(used.getByRole('button', { name: /^Delete / })).toHaveAttribute('title', 'A term used by a class cannot be deleted.');
    await expect(section.getByTestId('2026-2027-2ND').getByRole('button', { name: /^Delete / })).toBeEnabled();

    await section.getByTestId('2026-2027-Summer').getByRole('button', { name: 'Add dates' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('School Year')).toHaveValue('2026-2027');
    await expect(dialog.getByLabel('Semester')).toHaveValue('Summer');
  });

  const usage0 = { classes: 0, meetings: 0, scheduledSessions: 0 };
  const mockRooms = async (page: Page) => {
    const base = { latitude: null, longitude: null, radiusMeters: null };
    let rooms: Array<Record<string, any>> = [
      { ...base, roomId: 1, name: 'Room 302', categoryId: 1, group: 'Standard Classrooms', status: 'active', usage: { classes: 3, meetings: 4, scheduledSessions: 1 }, inUse: true, deletable: false },
      { ...base, roomId: 2, name: 'Room 405', categoryId: 1, group: 'Standard Classrooms', status: 'active', usage: usage0, inUse: false, deletable: false },
      { ...base, roomId: 3, name: 'Old Lab', categoryId: 2, group: 'Laboratories', status: 'retired', usage: usage0, inUse: false, deletable: true },
      { ...base, roomId: 4, name: 'Simulation Lab', categoryId: 2, group: 'Laboratories', status: 'retired', usage: { classes: 1, meetings: 1, scheduledSessions: 0 }, inUse: true, deletable: false },
      { ...base, roomId: 6, name: 'Annex', categoryId: 1, group: 'Standard Classrooms', status: 'active', usage: { classes: 0, meetings: 2, scheduledSessions: 0 }, inUse: true, deletable: false },
      { ...base, roomId: 7, name: 'Ran Hall', categoryId: 1, group: 'Standard Classrooms', status: 'active', usage: usage0, inUse: false, deletable: false },
    ];
    let categories: Array<Record<string, any>> = [
      { categoryId: 1, name: 'Standard Classrooms', status: 'active' },
      { categoryId: 2, name: 'Laboratories', status: 'active' },
      { categoryId: 3, name: 'Empty Wing', status: 'active' },
      { categoryId: 4, name: 'Old Wing', status: 'retired' },
    ];
    const posted: Array<Record<string, any>> = [];
    await page.route('**/api/admin/room-categories**', async route => {
      const data = route.request().postDataJSON();
      const path = new URL(route.request().url()).pathname.replace('/api/admin/room-categories', '') || '/';
      posted.push({ path: `cat${path}`, ...data });
      const cat = categories.find(c => c.categoryId === data.categoryId);
      if (path === '/') categories.push({ categoryId: 9, name: data.name, status: 'active' });
      if (path === '/update' && cat) cat.name = data.name;
      if (path === '/retire' && cat) cat.status = 'retired';
      if (path === '/restore' && cat) cat.status = 'active';
      if (path === '/delete') categories = categories.filter(c => c.categoryId !== data.categoryId);
      return route.fulfill({ json: { status: 'ok', category: cat ?? categories[categories.length - 1] } });
    });
    await page.route('**/api/admin/rooms**', async route => {
      const request = route.request();
      const pathname = new URL(request.url()).pathname;
      if (request.method() === 'GET') {
        const counted = categories.map(c => {
          const own = rooms.filter(r => r.categoryId === c.categoryId);
          return { ...c, roomCount: own.length, activeRoomCount: own.filter(r => r.status === 'active').length };
        });
        return route.fulfill({ json: { status: 'ok', rooms, categories: counted } });
      }
      const data = request.postDataJSON();
      posted.push({ path: pathname.replace('/api/admin/rooms', '') || '/', ...data });
      const room = rooms.find(r => r.roomId === data.roomId);
      if (pathname.endsWith('/retire') && room) room.status = 'retired';
      if (pathname.endsWith('/restore') && room) room.status = 'active';
      if (pathname.endsWith('/delete')) rooms = rooms.filter(r => r.roomId !== data.roomId);
      if (pathname.endsWith('/update') && room) {
        if (data.name !== room.name && (room.inUse || room.name === 'Ran Hall') && !data.confirmRename) {
          return route.fulfill({ status: 409, json: { status: 'error', code: 'ROOM_RENAME_CONFIRM', message: 'Confirm the rename.', usage: room.usage } });
        }
        Object.assign(room, { name: data.name });
        return route.fulfill({ json: { status: 'ok', room, renamed: room.usage } });
      }
      return route.fulfill({ json: { status: 'ok', room } });
    });
    return posted;
  };

  test('Rooms page: Retire and Delete ask first; Cancel sends nothing', async ({ page }) => {
    const posted = await mockRooms(page);
    await page.click('a[href="/superadmin/rooms"]');
    const used = page.getByTestId('room-Room 302');
    await expect(used).toContainText('Active');
    await expect(used).toContainText('Used by 3 classes · 1 session');
    // Delete is not offered for an active room.
    await expect(used.getByRole('button', { name: 'Delete' })).toHaveCount(0);

    await used.getByRole('button', { name: 'Retire' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Retire Room 302? Used by 3 classes and 1 scheduled session. They keep it and will show a warning. Each Faculty using it is notified to change the room. You can restore it later.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(posted).toHaveLength(0);

    await used.getByRole('button', { name: 'Retire' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Retire room' }).click();
    expect(posted).toEqual([{ path: '/retire', roomId: 1 }]);
    await expect(page.getByRole('status').filter({ hasText: 'Room 302 retired.' })).toBeVisible();
    await expect(used).toHaveCount(0); // moved to the Retired tab
  });

  test('Rooms page: categories, Retired tab, Delete only for retired unused rooms, Restore returns to Rooms', async ({ page }) => {
    const posted = await mockRooms(page);
    await page.goto('/superadmin/rooms');
    // Rooms tab: active categories only; a category with only retired rooms says so.
    await expect(page.getByTestId('group-Standard Classrooms')).toContainText('4 rooms');
    await expect(page.getByTestId('group-Laboratories')).toContainText('2 in Retired');
    await expect(page.getByTestId('group-Laboratories')).toContainText('All rooms here are retired. They are in the Retired tab.');
    await expect(page.getByTestId('group-Laboratories').getByRole('button', { name: 'Delete' })).toHaveCount(0);
    await expect(page.getByTestId('group-Empty Wing').getByRole('button', { name: 'Delete' })).toBeVisible();
    await expect(page.getByTestId('group-Old Wing')).toHaveCount(0);

    await page.getByRole('tab', { name: /^Retired/ }).click();
    await expect(page.getByTestId('group-Laboratories')).toContainText('Category is active');
    await expect(page.getByTestId('group-Old Wing')).toContainText('Retired category');
    const blocked = page.getByTestId('room-Simulation Lab');
    await expect(blocked.getByRole('button', { name: 'Delete' })).toBeDisabled();
    await expect(blocked).toContainText('Used by 1 class');

    const old = page.getByTestId('room-Old Lab');
    await old.getByRole('button', { name: 'Delete' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Delete Old Lab for good? Past classes and sessions keep the name. This cannot be undone.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(posted).toHaveLength(0);
    await old.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete room' }).click();
    expect(posted).toEqual([{ path: '/delete', roomId: 3 }]);
    await expect(old).toHaveCount(0);

    await blocked.getByRole('button', { name: 'Restore' }).click();
    const restoreDialog = page.getByRole('dialog');
    await expect(restoreDialog).toContainText('Review this action');
    await expect(restoreDialog).toContainText('Restore Simulation Lab? It will be available for classes to use again.');
    await restoreDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(restoreDialog).toHaveCount(0);
    expect(posted).toHaveLength(1);
    await blocked.getByRole('button', { name: 'Restore' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
    expect(posted[1]).toEqual({ path: '/restore', roomId: 4 });
    await expect(page.getByRole('status').filter({ hasText: 'Simulation Lab restored.' })).toBeVisible();
    await expect(page.getByTestId('room-Simulation Lab')).toContainText('Active'); // back on the Rooms tab
  });

  test('Rooms page: Restore a retired category asks first; Cancel sends nothing', async ({ page }) => {
    const posted = await mockRooms(page);
    await page.goto('/superadmin/rooms');
    await page.getByRole('tab', { name: /^Retired/ }).click();
    await page.getByRole('button', { name: 'Restore category Old Wing' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Review this action');
    await expect(dialog).toContainText('Restore Old Wing? It will be available when adding or editing rooms.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    expect(posted).toEqual([]);
    await page.getByRole('button', { name: 'Restore category Old Wing' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]).toEqual({ path: 'cat/restore', categoryId: 4 });
  });

  test('Course Catalog: Restore a retired course asks first; Cancel sends nothing', async ({ page }) => {
    const course = { id: 7, courseCode: 'DENT 101', name: 'Oral Anatomy', units: 3, lectureUnits: 2, labUnits: 1, status: 'retired', retiredAt: '2026-06-01', classCount: 2, currentClassCount: 0 };
    const posted: unknown[] = [];
    await page.route('**/api/admin/courses**', async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { status: 'ok', courses: [course] } });
      posted.push({ path: new URL(route.request().url()).pathname, ...route.request().postDataJSON() });
      course.status = 'active';
      return route.fulfill({ json: { status: 'ok', course } });
    });
    await page.goto('/superadmin/course-catalog?tab=retired');
    await page.getByRole('button', { name: 'Restore DENT 101' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Review this action');
    await expect(dialog).toContainText('Restore DENT 101? It will be available in Faculty course lists again.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    expect(posted).toEqual([]);
    await page.getByRole('button', { name: 'Restore DENT 101' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]).toEqual({ path: '/api/admin/courses/restore', id: 7 });
    await expect(page.getByRole('status').filter({ hasText: 'DENT 101 restored.' })).toBeVisible();
  });

  test('Rooms page: add, rename and retire a category', async ({ page }) => {
    const posted = await mockRooms(page);
    await page.goto('/superadmin/rooms');
    await page.getByRole('button', { name: 'Add category' }).click();
    await page.getByLabel('Category Name').fill('Clinics');
    await page.getByRole('button', { name: 'Save category' }).click();
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]).toEqual({ path: 'cat/', name: 'Clinics' });

    await page.getByTestId('group-Empty Wing').getByRole('button', { name: 'Retire' }).click();
    await expect(page.getByRole('dialog')).toContainText('Retire Empty Wing? You can restore it later.');
    await page.getByRole('dialog').getByRole('button', { name: 'Retire category' }).click();
    expect(posted[1]).toEqual({ path: 'cat/retire', categoryId: 3 });
    await expect(page.getByTestId('group-Empty Wing')).toHaveCount(0);
  });

  test('Rooms page: renaming a used room asks first, then resends with confirmRename', async ({ page }) => {
    const posted = await mockRooms(page);
    await page.goto('/superadmin/rooms');
    await page.getByTestId('room-Room 302').getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Room Name').fill('Room 302A');
    await page.getByRole('button', { name: 'Save room' }).click();
    const confirm = page.getByRole('dialog').filter({ hasText: 'Renaming Room 302 changes' });
    await expect(confirm).toContainText('Renaming Room 302 changes 3 classes, 4 class meetings and 1 scheduled session this school year. Past school years and sessions that already ran keep the old name. Each affected Faculty is notified.');
    expect(posted).toHaveLength(1);
    expect(posted[0].confirmRename).toBeUndefined();
    await confirm.getByRole('button', { name: 'Rename room' }).click();
    await expect(page.getByTestId('room-Room 302A')).toBeVisible();
    expect(posted[1]).toMatchObject({ path: '/update', roomId: 1, name: 'Room 302A', categoryId: 1, confirmRename: true });
  });

  test('Rooms page: a meetings-only room names its class meetings; a rename that changes nothing goes through without asking', async ({ page }) => {
    const posted = await mockRooms(page);
    await page.goto('/superadmin/rooms');
    await page.getByTestId('room-Annex').getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Room Name').fill('Annex B');
    await page.getByRole('button', { name: 'Save room' }).click();
    const confirm = page.getByRole('dialog').filter({ hasText: 'Renaming Annex changes' });
    await expect(confirm).toContainText('changes 2 class meetings this school year.');
    await expect(confirm).not.toContainText('0 ');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    expect(posted).toHaveLength(1);
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click(); // the edit form

    await page.getByTestId('room-Ran Hall').getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Room Name').fill('Ran Hall B');
    await page.getByRole('button', { name: 'Save room' }).click();
    await expect(page.getByTestId('room-Ran Hall B')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(posted[posted.length - 1]).toMatchObject({ path: '/update', roomId: 7, name: 'Ran Hall B', confirmRename: true });
  });

  test('Rooms page: adds a room into a new category', async ({ page }) => {
    const posted = await mockRooms(page);
    await page.goto('/superadmin/rooms');
    await page.getByRole('button', { name: 'Add room' }).click();
    await page.getByLabel('Room Name').fill('Skills Lab');
    await page.getByRole('dialog').locator('select').selectOption('New category…');
    await page.getByLabel('New Category Name').fill('Skills');
    await page.getByRole('button', { name: 'Save room' }).click();
    await expect.poll(() => posted.length).toBe(2);
    expect(posted[0]).toEqual({ path: 'cat/', name: 'Skills' });
    expect(posted[1]).toMatchObject({ path: '/', name: 'Skills Lab', categoryId: 9, latitude: null, longitude: null });
  });
});
