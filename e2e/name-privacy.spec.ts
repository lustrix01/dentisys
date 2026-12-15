import { test, expect, installMockApi, openAccountMenu, signInAs } from './fixtures';
import type { Page } from '@playwright/test';

// 15.2 Student name privacy (spec UI-001, docs/contracts/name-privacy.md): on staff screens each Student name is a frosted
// bar until the staff member selects Show names and confirms it is them. Every spec in this file starts with names hidden.
test.use({ studentNamesShown: false });

const NAMES_KEY = 'dentisys_student_names_shown';
const ACTIVITY_KEY = 'dentisys_auth_last_activity_at';
const REAL_NAMES = /lumbang|villanueva/i;
// The screen's visible text: the print-only copies of the sheets stay out of it.
const VISIBLE = { useInnerText: true };
const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

type IdentityCall = Record<string, unknown>;

// One faculty class with two students; the Grade Sheet and Reports read them. The right password is Password123!.
async function mockFaculty(page: Page): Promise<IdentityCall[]> {
  const identityCalls: IdentityCall[] = [];
  const config = {
    id: 'cfg-1', course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I' }, semester: '1st Semester', schoolYear: '2026-2027', version: 1,
    schemaMode: 'periods', termRatio: { midterm: 40, final: 60 }, categories: [],
    midtermCategories: [{ id: 11, name: 'Quizzes', weight: '100', sortOrder: 1, gradingPeriod: 'Midterm', sourceKind: 'assessment' }],
    finalCategories: [{ id: 12, name: 'Exams', weight: '100', sortOrder: 1, gradingPeriod: 'Final', sourceKind: 'assessment' }],
  };
  const classes = [{ id: '1', csId: 1, csName: 'CLIN401-A', courseId: 101, courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', semester: '1st Semester', schoolYear: '2026-2027', block: 'A', isCurrentSchoolYear: true, status: 'Active' }];
  const people = [
    { id: '701', studentId: '2024-0001', name: 'Owhie Santillan Lumbang', firstName: 'Owhie', middleName: 'Santillan', lastName: 'Lumbang', email: 'owhie@bicol-u.edu.ph' },
    { id: '702', studentId: '2024-0002', name: 'Rosario Dela Villanueva', firstName: 'Rosario', middleName: 'Dela', lastName: 'Villanueva', email: 'rosario@bicol-u.edu.ph' },
  ];
  const subject = (grade: number) => ({ code: 'CLIN401', name: 'Clinical Dentistry I', units: 3, classId: '1', schoolYear: '2026-2027', enrollmentId: '801', grade, isClinical: false, hasRemedial: false, components: {} });
  await page.route('**/api/auth/login', route => route.fulfill(json({ type: 'direct_login', access_token: 'mock-faculty-token' })));
  await page.route('**/api/auth/me', route => route.fulfill(json({ id: 200, user_id: 200, login_email: 'faculty@bicol-u.edu.ph', display_name: 'Prof. Jane Doe', role: 'faculty', session_uuid: 'name-privacy', authentication_source: 'password' })));
  await page.route('**/api/faculty/classes', route => route.fulfill(json({ status: 'ok', currentSchoolYear: '2026-2027', classes })));
  await page.route('**/api/faculty/students', route => route.fulfill(json(people.map((person, index) => ({
    ...person, yearLevel: 2, status: 'active', classSections: [{ classId: '1', className: 'CLIN401-A', enrollmentId: '801' }],
    enrolledSubjects: [subject(index === 0 ? 2.1 : 2.8)],
  })))));
  await page.route('**/api/faculty/grading-config?*', route => route.fulfill(json({ status: 'ok', configuration: config })));
  await page.route('**/api/faculty/grades/compute', route => route.fulfill(json({ status: 'ok', results: [] })));
  await page.route('**/api/faculty/retention', route => route.fulfill(json({ status: 'ok', retention: [] })));
  await page.route('**/api/faculty/reports/summary', route => route.fulfill(json({ status: 'ok', currentSchoolYear: '2026-2027', reports: {
    currentSchoolYear: '2026-2027',
    students: people.map((person, index) => ({ ...person, status: 'active', classId: '1', schoolYear: '2026-2027', enrolledSubjects: [subject(index === 0 ? 2.1 : 2.8)] })),
    summary: { totalStudents: 2, averageGWA: 2.45, atRiskCount: 0, retentionPassRate: 100 },
  } })));
  await page.route('**/api/auth/identity-check', route => {
    const body = route.request().postDataJSON() as IdentityCall;
    identityCalls.push(body);
    if (body.password === 'Password123!') return route.fulfill(json({ status: 'ok' }));
    return route.fulfill(json({ status: 'error', code: 'INVALID_PASSWORD', message: 'Incorrect password.' }, 403));
  });
  return identityCalls;
}

async function signInFaculty(page: Page) {
  await page.goto('/login');
  await page.locator('input[inputmode="email"]').fill('faculty@bicol-u.edu.ph');
  await page.locator('input[type="password"]').fill('Password123!');
  await page.getByRole('button', { name: 'Login', exact: true }).click();
  await expect(page).toHaveURL('/');
}

const hiddenBars = (page: Page) => page.getByRole('button', { name: 'Name hidden. Select to show name' });
const showToggle = (page: Page) => page.getByRole('button', { name: 'Show all names', exact: true });
const hideToggle = (page: Page) => page.getByRole('button', { name: 'Hide all names', exact: true });
const storedFlag = (page: Page) => page.evaluate(key => localStorage.getItem(key), NAMES_KEY);

// Opens the dialog from the page's toggle and confirms with the password.
async function showNamesWith(page: Page, password: string) {
  await showToggle(page).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Confirm It Is You' })).toBeVisible();
  await dialog.getByLabel('Password', { exact: true }).fill(password);
  await dialog.getByRole('button', { name: 'Show names', exact: true }).click();
  return dialog;
}

test.describe('Student name privacy', () => {
  test('Faculty Grade Sheet opens hidden, a wrong password keeps it hidden, the right one shows names and Hide names hides them again', async ({ page }) => {
    const identityCalls = await mockFaculty(page);
    await signInFaculty(page);
    await page.goto('/grades?tab=summaries');
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'Comprehensive Grade Sheet' })).toBeVisible();

    // Hidden: one bar per Student, no real name in the page text, Student numbers still readable.
    await expect(hiddenBars(page)).toHaveCount(2);
    await expect(main).not.toContainText(REAL_NAMES, VISIBLE);
    await expect(main).toContainText('2024-0001');
    await expect(main).toContainText('2024-0002');
    await expect(showToggle(page)).toHaveAttribute('aria-pressed', 'false');
    expect(await storedFlag(page)).toBeNull();

    // A wrong password shows the server message, keeps the dialog open and the names hidden.
    const dialog = await showNamesWith(page, 'not-the-password');
    await expect(dialog.getByRole('alert')).toHaveText('Incorrect password.');
    await expect(dialog.getByRole('heading', { name: 'Confirm It Is You' })).toBeVisible();
    await expect(main).not.toContainText(REAL_NAMES, VISIBLE);
    expect(await storedFlag(page)).toBeNull();

    // The right password closes the dialog and shows the names.
    await dialog.getByLabel('Password', { exact: true }).fill('Password123!');
    await dialog.getByRole('button', { name: 'Show names', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(main).toContainText(/lumbang/i, VISIBLE);
    await expect(main).toContainText(/villanueva/i, VISIBLE);
    await expect(hiddenBars(page)).toHaveCount(0);
    await expect(hideToggle(page)).toHaveAttribute('aria-pressed', 'true');
    expect(await storedFlag(page)).toBe('1');
    expect(identityCalls).toEqual([
      { purpose: 'show_names', password: 'not-the-password' },
      { purpose: 'show_names', password: 'Password123!' },
    ]);

    // Hide names needs no check and hides at once.
    await hideToggle(page).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(hiddenBars(page)).toHaveCount(2);
    await expect(main).not.toContainText(REAL_NAMES, VISIBLE);
    await expect(showToggle(page)).toBeVisible();
    expect(await storedFlag(page)).toBeNull();
    expect(identityCalls).toHaveLength(2);
  });

  test('selecting one name bar verifies once, reveals only that student with per-student Hide, and reveals a second student without re-prompting', async ({ page }) => {
    const identityCalls = await mockFaculty(page);
    await signInFaculty(page);
    await page.goto('/grades?tab=summaries');
    const main = page.getByRole('main');
    await expect(hiddenBars(page)).toHaveCount(2);

    await hiddenBars(page).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Confirm It Is You' })).toBeVisible();
    await expect(dialog).toContainText('Enter your password to show student names.');
    await dialog.getByLabel('Password', { exact: true }).fill('Password123!');
    await dialog.getByRole('button', { name: 'Show names', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await expect(main).toContainText(/lumbang/i, VISIBLE);
    await expect(main).not.toContainText(/villanueva/i, VISIBLE);
    await expect(hiddenBars(page)).toHaveCount(1);
    expect(await storedFlag(page)).toBeNull();
    expect(identityCalls).toHaveLength(1);

    await main.getByRole('button', { name: 'Hide name', exact: true }).click();
    await expect(main).not.toContainText(/lumbang/i, VISIBLE);
    await expect(hiddenBars(page)).toHaveCount(2);

    await hiddenBars(page).nth(1).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(main).toContainText(/villanueva/i, VISIBLE);
    await expect(main).not.toContainText(/lumbang/i, VISIBLE);
    await expect(hiddenBars(page)).toHaveCount(1);
    expect(identityCalls).toHaveLength(1);

    await page.getByRole('button', { name: 'Hide all', exact: true }).click();
    await expect(main).not.toContainText(REAL_NAMES, VISIBLE);
    await expect(hiddenBars(page)).toHaveCount(2);
  });

  test('shown names stay shown on Reports and after a reload, and Reports hides again with the same toggle', async ({ page }) => {
    await mockFaculty(page);
    await signInFaculty(page);
    await page.goto('/grades?tab=summaries');
    await showNamesWith(page, 'Password123!');
    await expect(page.getByRole('main')).toContainText(/lumbang/i, VISIBLE);

    // Move to Reports through the sidebar (no reload): names are still shown.
    await page.getByRole('link', { name: /Reports/ }).first().click();
    await expect(page).toHaveURL(/\/reports/);
    await expect(page.getByRole('heading', { name: 'Grades & Assessment Summary' })).toBeVisible();
    await expect(page.getByRole('main')).toContainText(/lumbang/i, VISIBLE);
    await expect(hiddenBars(page)).toHaveCount(0);
    await expect(hideToggle(page).first()).toBeVisible();

    // A reload keeps them shown (the activity time is fresh).
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Grades & Assessment Summary' })).toBeVisible();
    await expect(page.getByRole('main')).toContainText(/lumbang/i, VISIBLE);
    expect(await storedFlag(page)).toBe('1');

    // Hide names on Reports hides them everywhere.
    await hideToggle(page).first().click();
    await expect(page.getByRole('main')).not.toContainText(REAL_NAMES, VISIBLE);
    await expect(hiddenBars(page).first()).toBeVisible();
    await page.goto('/grades?tab=summaries');
    await expect(hiddenBars(page)).toHaveCount(2);
  });

  test('a second tab of the same sign-in follows Show names and Hide names', async ({ page }) => {
    await mockFaculty(page);
    await signInFaculty(page);
    await page.goto('/grades?tab=summaries');
    await expect(hiddenBars(page)).toHaveCount(2);

    const second = await page.context().newPage();
    const secondUnhandled = await installMockApi(second);
    await mockFaculty(second);
    await second.goto('/grades?tab=summaries');
    await expect(second.getByRole('main').getByRole('heading', { name: 'Comprehensive Grade Sheet' })).toBeVisible();
    await expect(hiddenBars(second)).toHaveCount(2);

    // Show in the first tab: the second tab shows names without a reload.
    await showNamesWith(page, 'Password123!');
    await expect(page.getByRole('main')).toContainText(/lumbang/i, VISIBLE);
    await expect(second.getByRole('main')).toContainText(/lumbang/i, VISIBLE);
    await expect(hiddenBars(second)).toHaveCount(0);

    // Hide in the second tab: the first tab hides again.
    await hideToggle(second).click();
    await expect(second.getByRole('main')).not.toContainText(REAL_NAMES, VISIBLE);
    await expect(hiddenBars(page)).toHaveCount(2);
    await expect(page.getByRole('main')).not.toContainText(REAL_NAMES, VISIBLE);
    expect(secondUnhandled.filter(call => !/\/api\/(notifications|faculty\/activity)/.test(call))).toEqual([]);
  });

  test('exporting while names are hidden opens the check; Cancel downloads nothing and the right password exports and keeps names shown', async ({ page }) => {
    await mockFaculty(page);
    await signInFaculty(page);
    await page.goto('/grades?tab=summaries');
    const downloads: string[] = [];
    page.on('download', download => downloads.push(download.suggestedFilename()));
    await expect(hiddenBars(page)).toHaveCount(2);

    const exportExcel = page.getByRole('button', { name: 'Export comprehensive grading sheet (Excel)' });
    await expect(exportExcel).toBeEnabled();
    await exportExcel.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Confirm It Is You' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // Cancel runs nothing: give a download time to start, then confirm none did and names stay hidden.
    await page.waitForTimeout(800);
    expect(downloads).toEqual([]);
    await expect(hiddenBars(page)).toHaveCount(2);

    const downloadPromise = page.waitForEvent('download');
    await exportExcel.click();
    await page.getByRole('dialog').getByLabel('Password', { exact: true }).fill('Password123!');
    await page.getByRole('dialog').getByRole('button', { name: 'Show names', exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^CLIN401_.*\.xlsx$/);
    expect(downloads).toHaveLength(1);
    await expect(page.getByRole('main')).toContainText(/lumbang/i, VISIBLE);
    await expect(hideToggle(page)).toBeVisible();

    // With names shown the export runs at once, without the dialog.
    const secondDownload = page.waitForEvent('download');
    await exportExcel.click();
    await secondDownload;
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('names shown with an activity time older than 15 minutes start hidden after a reload', async ({ page }) => {
    await mockFaculty(page);
    await signInFaculty(page);
    // Set before every page load of this context: shown, but the last activity was 20 minutes ago (still inside the 30-minute sign-in).
    await page.context().addInitScript(([names, activity]) => {
      localStorage.setItem(names, '1');
      localStorage.setItem(activity, String(Date.now() - 20 * 60 * 1000));
    }, [NAMES_KEY, ACTIVITY_KEY]);
    await page.goto('/grades?tab=summaries');
    await expect(page.getByRole('main').getByRole('heading', { name: 'Comprehensive Grade Sheet' })).toBeVisible();
    await expect(hiddenBars(page)).toHaveCount(2);
    await expect(showToggle(page)).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText(REAL_NAMES, VISIBLE);
    expect(await storedFlag(page)).toBeNull();
  });

  test('names shown with a recent activity time stay shown after a reload', async ({ page }) => {
    await mockFaculty(page);
    await signInFaculty(page);
    await page.context().addInitScript(([names, activity]) => {
      localStorage.setItem(names, '1');
      localStorage.setItem(activity, String(Date.now() - 5 * 60 * 1000));
    }, [NAMES_KEY, ACTIVITY_KEY]);
    await page.goto('/grades?tab=summaries');
    await expect(page.getByRole('main')).toContainText(/lumbang/i, VISIBLE);
    await expect(hiddenBars(page)).toHaveCount(0);
  });

  test('signing out hides names for the next sign-in', async ({ page }) => {
    await mockFaculty(page);
    await signInFaculty(page);
    await page.goto('/grades?tab=summaries');
    await showNamesWith(page, 'Password123!');
    await expect(hideToggle(page)).toBeVisible();
    await openAccountMenu(page);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).not.toHaveURL(/\/grades/);
    expect(await storedFlag(page)).toBeNull();
    // The next sign-in starts hidden even though the same browser profile just had names shown.
    await signInFaculty(page);
    await page.goto('/grades?tab=summaries');
    await expect(hiddenBars(page)).toHaveCount(2);
  });

  test('Dean grade-change detail hides Student names with the accent toggle', async ({ page }) => {
    const request = { batchId: 7, csId: 41, courseCode: 'DENT 101', section: 'A', faculty: 'Dr. Faculty Example', reason: 'Late lab practical scores for three students.', sentAt: '2026-12-02T09:14:00+08:00', status: 'pending', studentCount: 2 };
    const detail = { request, students: [
      { studentId: 1, name: 'Alex Example', firstName: 'Alex', lastName: 'Example', studentNumber: '2026-0001', oldGrade: 2.5, newGrade: 2.0, changes: [{ kind: 'score', label: 'Lab Practical 1', old: '60', new: '85' }] },
      { studentId: 2, name: 'Bea Sample', firstName: 'Bea', lastName: 'Sample', studentNumber: '2026-0002', oldGrade: 1.75, newGrade: 1.75, changes: [{ kind: 'attendance', label: 'Attendance 2026-11-03', old: 'Absent', new: 'Present' }] },
    ] };
    await page.route('**/api/admin/grade-submissions**', route => route.fulfill(json({ term: { id: 1, schoolYear: '2026-2027', semester: '1ST' }, lateFromEarlierTerms: 0, classes: [] })));
    await page.route('**/api/admin/grade-change-requests**', route => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/detail')) return route.fulfill(json(detail));
      return route.fulfill(json({ requests: [request], pendingCount: 1 }));
    });
    const identityCalls: IdentityCall[] = [];
    await page.route('**/api/auth/identity-check', route => { identityCalls.push(route.request().postDataJSON() as IdentityCall); return route.fulfill(json({ status: 'ok' })); });
    await signInAs(page, 'admin');
    await page.goto('/admin/grade-submissions?tab=changes');
    await page.getByRole('button', { name: 'Show changes for DENT 101 A' }).click();

    const main = page.getByRole('main');
    await expect(main).toContainText('2026-0001');
    await expect(main).toContainText('Lab Practical 1: 60 → 85');
    await expect(hiddenBars(page)).toHaveCount(2);
    await expect(main).not.toContainText(/example, alex|sample, bea|alex example|bea sample/i);
    // The Dean's toggle and bars use the accent colour, not the Faculty green.
    await expect(showToggle(page)).toHaveClass(/text-accent-700/);
    await expect(showToggle(page)).not.toHaveClass(/text-clinical-700/);
    await expect(hiddenBars(page).first()).toHaveClass(/focus-visible:ring-accent-500/);

    await showToggle(page).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Show names', exact: true })).toHaveClass(/bg-accent-600/);
    await dialog.getByLabel('Password', { exact: true }).fill('Admin123!');
    await dialog.getByRole('button', { name: 'Show names', exact: true }).click();
    await expect(main).toContainText(/example, alex/i, VISIBLE);
    await expect(main).toContainText(/sample, bea/i, VISIBLE);
    expect(identityCalls).toEqual([{ purpose: 'show_names', password: 'Admin123!' }]);
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 393, height: 852 } });

    test('Grade Sheet cards show bars and the toggle sits under the search box', async ({ page }) => {
      await mockFaculty(page);
      await signInFaculty(page);
      await page.goto('/grades?tab=summaries');
      const main = page.getByRole('main');
      await expect(main.getByRole('heading', { name: 'Comprehensive Grade Sheet' })).toBeVisible();
      await expect(hiddenBars(page)).toHaveCount(2);
      await expect(main).not.toContainText(REAL_NAMES, VISIBLE);
      await expect(main).toContainText('2024-0001');

      const search = main.getByPlaceholder(/search/i).first();
      const toggle = showToggle(page);
      await expect(search).toBeVisible();
      await expect(toggle).toBeVisible();
      const searchBox = (await search.boundingBox())!;
      const toggleBox = (await toggle.boundingBox())!;
      expect(toggleBox.y).toBeGreaterThanOrEqual(searchBox.y + searchBox.height - 1);
      expect(toggleBox.x + toggleBox.width).toBeLessThanOrEqual(393);
      const overflow = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);

      await toggle.click();
      await page.getByRole('dialog').getByLabel('Password', { exact: true }).fill('Password123!');
      await page.getByRole('dialog').getByRole('button', { name: 'Show names', exact: true }).click();
      await expect(main).toContainText(/lumbang/i, VISIBLE);
      await expect(hideToggle(page)).toBeVisible();
    });
  });
});
