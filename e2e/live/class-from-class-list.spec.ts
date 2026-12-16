import { test, expect } from '@playwright/test';
import { makeClassListPdf } from '../officialClassListPdf';
import { signInSuperadmin, superadminAuthHeaders } from './superadminSignIn';

let cleanup: { code: string; auth: Record<string, string>; superAuth: Record<string, string> } | null = null;
test.afterEach(async ({ request }) => {
  if (!cleanup) return;
  const { code, auth, superAuth } = cleanup;
  cleanup = null;
  const classes = await (await request.get('/api/faculty/classes', { headers: auth })).json();
  for (const cls of (classes.classes ?? []).filter((candidate: Record<string, unknown>) => candidate.courseCode === code)) {
    await request.post('/api/admin/classes/archive', { headers: superAuth, data: { csId: Number(cls.csId ?? cls.id), reason: 'cancelled' } });
  }
});

test('Associate Dean imports an official class list PDF to create a class and enroll registered students', async ({ page }) => {
  test.setTimeout(150_000);
  const facultyLogin = await page.request.post('/api/auth/login', {
    data: {
      email: process.env.E2E_FACULTY_EMAIL ?? 'faculty@bicol-u.edu.ph',
      password: process.env.E2E_FACULTY_PASSWORD ?? 'Faculty123!',
    },
  });
  expect(facultyLogin.ok(), await facultyLogin.text()).toBeTruthy();
  const facultyCreds = await facultyLogin.json();
  const auth = { Authorization: `Bearer ${facultyCreds.access_token}` };
  const facultyMe = await (await page.request.get('/api/auth/me', { headers: auth })).json();
  const facultyUserId = Number(facultyMe.user_id ?? facultyMe.id);
  expect(facultyUserId).toBeGreaterThan(0);

  const superAuth = await superadminAuthHeaders(page.request);
  const filters = await (await page.request.get('/api/admin/classes/filters', { headers: superAuth })).json();
  const currentSchoolYear = String(filters.currentSchoolYear);
  const term = (filters.academicTerms as Array<{ id: number | null; schoolYear: string; semester: string }>)
    .find(candidate => candidate.id !== null && candidate.schoolYear === currentSchoolYear && candidate.semester === '1ST');
  expect(term, 'the current school year needs a 1ST academic term').toBeTruthy();

  const suffix = Date.now().toString(36).toUpperCase();
  const code = `CL-${suffix}`;
  cleanup = { code, auth, superAuth };
  const ids = [1, 2, 3].map(n => `CL${suffix}-${n}`);
  for (let i = 0; i < ids.length; i++) {
    const reg = await page.request.post('/api/admin/people/students', {
      headers: superAuth,
      data: {
        studentNumber: ids[i],
        firstName: 'Student Test',
        lastName: ['Alpha', 'Bravo', 'Charlie'][i],
        email: `cl.${suffix.toLowerCase()}.${i}@bicol-u.edu.ph`,
        yearLevel: 1,
        sendInvitation: false,
      },
    });
    expect(reg.ok(), await reg.text()).toBeTruthy();
  }

  await signInSuperadmin(page);
  const pdf = await makeClassListPdf(page, {
    ay: currentSchoolYear, semester: '1st Semester', code, section: 'DMD-1A', title: 'Made Up Perspectives', year: '1st Year',
    lectureUnits: '3.0', labUnits: '0.0', schedules: ['Mon (09:00 AM - 11:00 AM) | Lecture | CDM 1'],
    students: ids.map((id, i) => ({ id, name: `${['Alpha', 'Bravo', 'Charlie'][i]}, Student Test`, email: `cl.${suffix.toLowerCase()}.${i}@bicol-u.edu.ph` })),
  });

  await page.goto('/associate-dean/classes');
  await page.getByRole('button', { name: /Import class/i }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('input[type="file"]').setInputFiles({ name: 'made-up-class-list.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(dialog.getByText(/Parsed Students \(3\)/i)).toBeVisible({ timeout: 45_000 });
  await dialog.getByLabel('Assigned Faculty', { exact: true }).selectOption(String(facultyUserId));
  await expect(dialog.getByLabel(/Course Code/i)).toHaveValue(code);
  await expect(dialog.getByLabel(/Course Title/i)).toHaveValue('Made Up Perspectives');
  await expect(dialog.getByLabel(`Include student ${ids[0]}`, { exact: true })).toBeEnabled({ timeout: 15_000 });
  const selectAllBtn = dialog.getByRole('button', { name: /Select all matched/i });
  if (await selectAllBtn.count() > 0 && await selectAllBtn.isVisible()) {
    await selectAllBtn.click();
  } else {
    for (const id of ids) {
      const box = dialog.getByLabel(`Include student ${id}`, { exact: true });
      if (await box.count() > 0 && !(await box.isChecked())) await box.check();
    }
  }
  const reviewBox = dialog.getByRole('checkbox', { name: /I reviewed/i });
  if (await reviewBox.count() > 0 && !(await reviewBox.isChecked())) {
    await reviewBox.check();
  }
  await dialog.getByRole('button', { name: /Create class/i }).click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });

  const after = await (await page.request.get('/api/faculty/classes', { headers: auth })).json();
  const made = after.classes.filter((candidate: Record<string, unknown>) => candidate.courseCode === code);
  expect(made).toHaveLength(1);
  expect(made[0]).toMatchObject({ csName: `${code}-DMD-1A`, block: 'DMD-1A', lectureUnits: 3, yearLevel: 1, enrolledCount: 3 });
  expect(Number(made[0].labUnits ?? 0)).toBe(0);
  expect(made[0].meetings).toEqual([{ component: 'Lecture', day: 'Mon', room: 'CDM 1', startTime: '09:00', endTime: '11:00' }]);
  const students = await (await page.request.get('/api/faculty/students', { headers: auth })).json();
  for (const id of ids) {
    const row = students.find((candidate: Record<string, unknown>) => candidate.studentId === id);
    expect(row, id).toBeTruthy();
    expect(row.classSections.some((section: { classId: string }) => String(section.classId) === String(made[0].csId))).toBe(true);
  }
});
