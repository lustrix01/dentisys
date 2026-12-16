import { test, expect, openAccountMenu } from './fixtures';
import type { Page } from '@playwright/test';

// Backlog 12.8: the Superadmin signs in at /superadmin/sign-in. The server side (401 on the wrong page, the lock, the audit row,
// sign_in_path) is covered by tests/backend and tests/database; this checks the page and what the browser sends.

const BOX = 'Remember me for 7 days';

async function captureLogin(page: Page, response: { status: number; body: Record<string, unknown> }): Promise<Array<Record<string, unknown>>> {
  const bodies: Array<Record<string, unknown>> = [];
  await page.route('**/api/auth/login', route => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ status: response.status, contentType: 'application/json', body: JSON.stringify(response.body) });
  });
  return bodies;
}

async function submit(page: Page): Promise<void> {
  await page.fill('input[inputmode="email"]', 'superadmin@bicol-u.edu.ph');
  await page.fill('input[type="password"]', 'Password123!');
  await page.click('button[type="submit"]');
}

test.describe('Shared login for Associate Dean', () => {
  test('Associate Dean signs in on /login without sending sign_in_page and reaches 2FA', async ({ page }) => {
    const loginBodies = await captureLogin(page, { status: 200, body: { type: 'two_factor_required', two_factor_required: true, two_factor_challenge_token: 'mock-challenge', expires_in: 300 } });
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Login', exact: true })).toBeVisible();
    await expect(page.getByLabel(BOX)).toBeVisible();
    await submit(page);
    await expect(page).toHaveURL(/\/2fa\/verify/);
    expect(loginBodies).toHaveLength(1);
    expect('sign_in_page' in loginBodies[0]).toBe(false);
  });

  test('Forgot password returns to /login', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('link', { name: 'Forgot password?' })).toHaveAttribute('href', '/forgot-password');
    await page.goto('/forgot-password');
    await expect(page.getByRole('link', { name: 'Back to login' })).toHaveAttribute('href', '/login');
  });

  test('signing out as the Associate Dean returns to /login', async ({ page }) => {
    await page.route('**/api/auth/logout', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok' }) }));
    await page.route('**/api/auth/login', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ type: 'direct_login', access_token: 'mock-superadmin-token' }) }));
    await page.route('**/api/auth/me', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 100, user_id: 100, login_email: 'superadmin@bicol-u.edu.ph', display_name: 'Sam Associate Dean', role: 'superadmin' }) }));
    await page.goto('/login');
    await submit(page);
    await expect(page).toHaveURL('/associate-dean/overview');
    await openAccountMenu(page);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL('/login');
  });
});
