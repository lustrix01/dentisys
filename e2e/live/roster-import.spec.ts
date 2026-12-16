import { test, expect } from '@playwright/test';
import { superadminAuthHeaders } from './superadminSignIn';

test('provisional roster enrolls registered records and repeat import flags Already in class', async ({ page }) => {
  await page.goto('/login');
  await page.locator('input[inputmode="email"]').fill(process.env.E2E_FACULTY_EMAIL ?? 'faculty@bicol-u.edu.ph');
  await page.locator('input[type="password"]').fill(process.env.E2E_FACULTY_PASSWORD ?? 'Faculty123!');
  const loginResponse = page.waitForResponse(response => response.url().endsWith('/api/auth/login') && response.request().method() === 'POST');
  await page.locator('button[type="submit"]').click();
  const credentials = await (await loginResponse).json();
  await expect(page).toHaveURL('/');
  const auth = { Authorization: `Bearer ${credentials.access_token}` };
  const classes = await (await page.request.get('/api/faculty/classes', { headers: auth })).json();
  const target = classes.classes.find((candidate: Record<string, unknown>) => candidate.schoolYear === classes.currentSchoolYear && String(candidate.status).toLowerCase() === 'active' && !candidate.archivedAt);
  expect(target).toBeTruthy();
  const suffix = Date.now().toString(36);
  const number = `PROVISIONAL-${suffix}`;
  const superAuth = await superadminAuthHeaders(page.request);
  const reg = await page.request.post('/api/admin/people/students', {
    headers: superAuth,
    data: {
      studentNumber: number,
      firstName: 'Ana',
      middleName: 'Reyes',
      lastName: 'Peña',
      email: `provisional.${suffix}@bicol-u.edu.ph`,
      yearLevel: 3,
      sex: 'F',
      contact: '09171234567',
      sendInvitation: false,
    },
  });
  expect(reg.ok(), await reg.text()).toBeTruthy();
  const csv = Buffer.from(`Student ID,First Name,Middle Name,Last Name,Email,Year Level,Gender,Contact #\n${number},Ana,Reyes,Peña,provisional.${suffix}@bicol-u.edu.ph,3,Female,+63 917 123 4567`);
  await page.locator('a[href="/classes"]').click();
  await page.getByRole('button', { name: 'Import class and roster', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Import Class and Roster', exact: true })).toBeVisible();
  await page.getByLabel('Class list or student roster file').setInputFiles({ name: 'fictional-live.csv', mimeType: 'text/csv', buffer: csv });
  await expect(page.getByText('Parsed Students (1)', { exact: true })).toBeVisible();
  await page.getByLabel('Target class section').selectOption(String(target.csId));
  await expect(page.getByText('Registered - ready to enroll')).toBeVisible();
  await page.getByRole('checkbox', { name: /I reviewed the source course/ }).check();
  await page.getByRole('button', { name: 'Confirm & import (1) Students' }).click();
  await expect(page.getByRole('heading', { name: 'Import Class and Roster', exact: true })).not.toBeVisible();
  const read = async () => {
    const response = await page.request.get('/api/faculty/students', { headers: auth });
    expect(response.ok(), await response.text()).toBeTruthy();
    const records = await response.json();
    const matching = records.filter((row: Record<string, unknown>) => row.studentId === number);
    expect(matching).toHaveLength(1);
    return matching[0];
  };
  const before = await read();
  expect(before).toMatchObject({ studentId: number, firstName: 'Ana', middleName: 'Reyes', lastName: 'Peña', email: `provisional.${suffix}@bicol-u.edu.ph`, contact: '09171234567', sex: 'F', yearLevel: 3 });
  const targetEnrollment = before.classSections.find((section: { classId: string }) => String(section.classId) === String(target.csId));
  expect(Number(targetEnrollment.enrollmentId)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Import class and roster', exact: true }).click();
  await page.getByLabel('Class list or student roster file').setInputFiles({ name: 'fictional-live.csv', mimeType: 'text/csv', buffer: csv });
  await page.getByLabel('Target class section').selectOption(String(target.csId));
  await expect(page.getByText('Already in class', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  const after = await read();
  expect(after.id).toBe(before.id);
  expect(after.classSections).toEqual(before.classSections);
  expect(after.firstName).toBe(before.firstName);
  expect(after.email).toBe(before.email);
});
