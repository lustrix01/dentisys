import { test, expect, signInAs } from './fixtures';

test.describe('Person name sorting by last name', () => {
  test('Faculty Attendance Monitoring sorts Student Details by last name asc then desc', async ({ page }) => {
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

    await page.route('**/api/faculty/classes**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          currentSchoolYear: '2026-2027',
          classes: [
            {
              id: '1',
              csId: 1,
              csName: 'CLIN401 - Section A',
              courseId: 101,
              courseCode: 'CLIN401',
              courseName: 'Clinical Dentistry I',
              units: 3.0,
              schoolYear: '2026-2027',
              semester: '1st',
              yearLevel: 4,
              block: 'A',
              schedule: 'Room 101',
              enrolledCount: 5,
              instructorName: 'Prof. Jane Doe',
              status: 'Active',
            },
          ],
        }),
      });
    });

    const rosterNames = [
      { id: '1', studentNumber: '2024-0001', studentName: 'Trisha Pineda Manalo' },
      { id: '2', studentNumber: '2024-0002', studentName: 'Rafael Gabriel Soriano Pascual' },
      { id: '3', studentNumber: '2024-0003', studentName: 'Patricia Villanueva Santos' },
      { id: '4', studentNumber: '2024-0004', studentName: 'Miguel Ramos Garcia' },
      { id: '5', studentNumber: '2024-0005', studentName: 'Maria Angelica Reyes Dela Cruz' },
    ];

    await page.route('**/api/faculty/attendance**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          worksheet: {
            classSection: { id: '1', name: 'CLIN401 - Section A', block: 'A', semester: '1st', schoolYear: '2026-2027', status: 'Active' },
            course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I', units: 3.0 },
            date: '2026-09-20',
            attendanceSession: null,
            attendanceSessions: [],
            roster: rosterNames.map((s) => ({
              id: null,
              enrollmentId: s.id,
              studentId: `100${s.id}`,
              studentNumber: s.studentNumber,
              studentName: s.studentName,
              date: '2026-09-20',
              sessionCode: null,
              attendanceSessionId: null,
              status: null,
              verificationMethod: null,
              timeRecorded: null,
              overrideReason: null,
              overrideAt: null,
            })),
          },
        }),
      });
    });

    await page.goto('/login');
    await page.fill('input[inputmode="email"]', 'faculty@bicol-u.edu.ph');
    await page.fill('input[type="password"]', 'Password123!');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');

    await page.goto('/attendance');
    await page.getByRole('button', { name: 'View attendance', exact: true }).first().click();

    const table = page.locator('table').filter({ hasText: 'Student Details' });
    await expect(table).toBeVisible();

    // 15.8: the roster opens already sorted by surname, A-Z; the first click on the header reverses it.
    const sortButton = table.getByRole('button', { name: /Student Details/i });
    const ascRows = await table.locator('tbody tr').allInnerTexts();
    expect(ascRows[0]).toContain('Maria Angelica Reyes Dela Cruz');
    expect(ascRows[1]).toContain('Miguel Ramos Garcia');
    expect(ascRows[2]).toContain('Trisha Pineda Manalo');
    expect(ascRows[3]).toContain('Rafael Gabriel Soriano Pascual');
    expect(ascRows[4]).toContain('Patricia Villanueva Santos');

    await sortButton.click();

    const descRows = await table.locator('tbody tr').allInnerTexts();
    expect(descRows[0]).toContain('Patricia Villanueva Santos');
    expect(descRows[1]).toContain('Rafael Gabriel Soriano Pascual');
    expect(descRows[2]).toContain('Trisha Pineda Manalo');
    expect(descRows[3]).toContain('Miguel Ramos Garcia');
    expect(descRows[4]).toContain('Maria Angelica Reyes Dela Cruz');
  });

  test('15.8: Faculty Attendance Monitoring shows SURNAME, First Middle Suffix and search matches either order', async ({ page }) => {
    await page.route('**/api/auth/login', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ type: 'direct_login', access_token: 'mock-faculty-token' }) }));
    await page.route('**/api/auth/me', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 200, login_email: 'faculty@bicol-u.edu.ph', display_name: 'Prof. Jane Doe', role: 'faculty' }) }));
    await page.route('**/api/faculty/classes**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      status: 'ok', currentSchoolYear: '2026-2027',
      classes: [{ id: '1', csId: 1, csName: 'CLIN401 - Section A', courseId: 101, courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', units: 3.0, schoolYear: '2026-2027', semester: '1st', yearLevel: 4, block: 'A', schedule: 'Room 101', enrolledCount: 3, instructorName: 'Prof. Jane Doe', status: 'Active' }],
    }) }));
    const people = [
      { id: '1', studentNumber: '2024-0001', studentName: 'Zoe Villanueva', firstName: 'Zoe', middleName: null, lastName: 'Villanueva', suffix: null },
      { id: '2', studentNumber: '2024-0002', studentName: 'Juan Miguel Dela Cruz', firstName: 'Juan', middleName: 'Miguel', lastName: 'Dela Cruz', suffix: 'Jr.' },
      { id: '3', studentNumber: '2024-0003', studentName: 'Ana Abad', firstName: 'Ana', middleName: null, lastName: 'Abad', suffix: null },
    ];
    await page.route('**/api/faculty/attendance**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      status: 'ok',
      worksheet: {
        classSection: { id: '1', name: 'CLIN401 - Section A', block: 'A', semester: '1st', schoolYear: '2026-2027', status: 'Active' },
        course: { id: 101, code: 'CLIN401', name: 'Clinical Dentistry I', units: 3.0 },
        date: '2026-09-20', attendanceSession: null, attendanceSessions: [],
        roster: people.map(s => ({ ...s, id: null, enrollmentId: s.id, studentId: `100${s.id}`, date: '2026-09-20', sessionCode: null, attendanceSessionId: null, status: null, verificationMethod: null, timeRecorded: null, overrideReason: null, overrideAt: null })),
      },
    }) }));

    await page.goto('/login');
    await page.fill('input[inputmode="email"]', 'faculty@bicol-u.edu.ph');
    await page.fill('input[type="password"]', 'Password123!');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');
    await page.goto('/attendance');
    await page.getByRole('button', { name: 'View attendance', exact: true }).first().click();

    const rows = page.locator('table').filter({ hasText: 'Student Details' }).locator('tbody tr');
    await expect(rows).toHaveCount(3);
    const texts = await rows.allInnerTexts();
    expect(texts[0]).toContain('ABAD, Ana');
    expect(texts[1]).toContain('DELA CRUZ, Juan Miguel Jr.');
    expect(texts[2]).toContain('VILLANUEVA, Zoe');

    const search = page.locator('input[placeholder="Search student name or ID..."]:visible');
    await search.fill('dela cruz, juan');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('DELA CRUZ, Juan Miguel Jr.');
    await search.fill('juan miguel dela cruz');
    await expect(rows).toHaveCount(1);
  });

  test('Dean Faculty Invitations sorts Faculty by last name ignoring leading titles', async ({ page }) => {
    await signInAs(page, 'admin', 'Dr. Dean Admin');

    await page.route('**/api/admin/faculty-invitations', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          invitations: [
            {
              id: '1',
              name: 'Dr. Ana Zulueta',
              email: 'ana.zulueta@bicol-u.edu.ph',
              status: 'Pending',
              invitedAt: '2026-10-15T01:00:00Z',
              expiresAt: '2026-10-22T01:00:00Z',
            },
            {
              id: '2',
              name: 'Prof. Zara Abad',
              email: 'zara.abad@bicol-u.edu.ph',
              status: 'Pending',
              invitedAt: '2026-10-14T01:00:00Z',
              expiresAt: '2026-10-21T01:00:00Z',
            },
          ],
        }),
      });
    });

    await page.route('**/api/admin/email-logs', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', actions: [] }),
      });
    });

    await page.goto('/admin/faculty-invite');
    await expect(page.getByRole('heading', { level: 1, name: 'Faculty Invitations' })).toBeVisible();

    const table = page.locator('table').filter({ hasText: 'Faculty' }).first();
    await expect(table).toBeVisible();

    const sortButton = table.getByRole('button', { name: /^Faculty$/i });

    // The list opens in surname order (spec UI-001 "Names in lists"); unsplit names are shown as stored.
    await expect(table.locator('tbody tr').first()).toContainText('Prof. Zara Abad');
    const ascRows = await table.locator('tbody tr').allInnerTexts();
    expect(ascRows[0]).toContain('Prof. Zara Abad');
    expect(ascRows[1]).toContain('Dr. Ana Zulueta');

    await sortButton.click();
    await expect(table.locator('tbody tr').first()).toContainText('Dr. Ana Zulueta');

    const descRows = await table.locator('tbody tr').allInnerTexts();
    expect(descRows[0]).toContain('Dr. Ana Zulueta');
    expect(descRows[1]).toContain('Prof. Zara Abad');
  });
});
