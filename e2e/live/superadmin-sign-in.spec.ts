import { test, expect } from '@playwright/test';
import { nextCode, SUPERADMIN_EMAIL, SUPERADMIN_PASSWORD } from './superadminSignIn';

// Backlog 12.8 against the real backend and the dev seed: the Superadmin is refused on the shared /login (one counted failure,
// cleared by the next good sign-in) and reaches the 2FA step on /superadmin/sign-in. Each code step may wait up to 30 s.
test.describe.configure({ timeout: 120_000 });

// demo-test.ps1 sets E2E_FACULTY_EMAIL from demo.env, which holds no Superadmin login, so the demo runs only the Faculty test.
const onDemo = Boolean(process.env.E2E_FACULTY_EMAIL);
const FACULTY_EMAIL = process.env.E2E_FACULTY_EMAIL ?? 'faculty@bicol-u.edu.ph';
const FACULTY_PASSWORD = process.env.E2E_FACULTY_PASSWORD ?? 'Faculty123!';

test('Faculty signs in on shared /login', async ({ page }) => {
  await page.goto('/login');
  await page.locator('input[inputmode="email"]').fill(FACULTY_EMAIL);
  await page.locator('input[type="password"]').fill(FACULTY_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page).not.toHaveURL(/\/login/);
});

test('Associate Dean signs in on shared /login, completes 2FA, and lands on /associate-dean/overview', async ({ page }) => {
  test.skip(onDemo, 'demo.env holds no Associate Dean login');
  await page.goto('/login');
  await page.locator('input[inputmode="email"]').fill(SUPERADMIN_EMAIL);
  await page.locator('input[type="password"]').fill(SUPERADMIN_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/2fa\/verify/);
  await page.locator('input[inputmode="numeric"]').fill(await nextCode());
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(page).toHaveURL('/associate-dean/overview');
});
