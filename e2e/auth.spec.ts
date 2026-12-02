import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';

const GOOGLE_RUNTIME_CONFIG = {
  status: 'ok',
  environment: 'test',
  allowed_email_domains: ['bicol-u.edu.ph'],
  providers: {
    identity: {
      password: { enabled: true },
      google: { enabled: true, client_id: 'client.apps.googleusercontent.com' },
      development_mock: { enabled: false },
    },
    email: { active: 'mailpit' },
    biometrics: { active: 'disabled' },
    location: { active: 'disabled' },
  },
  features: { browser_attendance_prototype: false, student_auth_enabled: false },
};

async function installMockGoogleIdentityServices(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const state = { callback: null as null | ((response: { credential: string }) => void) };
    (window as unknown as { __mockGoogle: typeof state }).__mockGoogle = state;
    (window as unknown as { google: unknown }).google = {
      accounts: {
        id: {
          initialize: (options: { callback: (response: { credential: string }) => void }) => {
            state.callback = options.callback;
          },
          renderButton: (element: HTMLElement) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = 'Continue with Google';
            button.onclick = () => state.callback?.({ credential: 'mock-google-credential' });
            element.appendChild(button);
          },
        },
      },
    };
  });
}

test.describe('Auth Module E2E Tests', () => {
  test('login page renders correctly with brand title and form elements', async ({ page }) => {
    await page.goto('/login');
    await expect(page).toHaveTitle(/DentiSys/i);
    await expect(page.locator('h1')).toHaveText('Login');
    await expect(page.getByRole('heading', { level: 2, name: 'DentiSYS' })).toBeVisible();

    const emailInput = page.locator('input[inputmode="email"]');
    const passwordInput = page.locator('input[type="password"]');
    const submitButton = page.locator('button[type="submit"]');

    await expect(emailInput).toBeVisible();
    await expect(passwordInput).toBeVisible();
    await expect(submitButton).toBeVisible();
    const unavailableGoogle = page.getByRole('button', { name: 'Continue with Google' });
    await expect(unavailableGoogle).toBeVisible();
    await expect(unavailableGoogle).toBeDisabled();
    await expect(page.getByText('Google Sign-In is not configured in this environment.')).toBeVisible();
  });

  test('all legacy signup URLs redirect to login with an invitation-required notice', async ({ page }) => {
    for (const path of ['/signup', '/register', '/signup/student']) {
      await page.goto(path);
      await expect(page).toHaveURL('/login?invitationRequired=1');
      await expect(page.getByText(/accounts are created through invitations/i)).toBeVisible();
      await expect(page.getByRole('button', { name: /create account|request activation/i })).toHaveCount(0);
    }
  });

  test('a class join link opened while signed out shows the join notice on sign-in; a plain visit does not (14.8)', async ({ page }) => {
    await page.route('**/api/auth/refresh', route => route.fulfill({ status: 401, json: { status: 'error', message: 'Not signed in.' } }));
    await page.goto('/login');
    await expect(page.locator('h1')).toHaveText('Login');
    await expect(page.getByText('Sign in to join the class.', { exact: false })).toHaveCount(0);
    await page.goto('/student/classes?join=K7M4QX');
    await expect(page).toHaveURL('/login');
    await expect(page.getByRole('status').filter({ hasText: 'Sign in to join the class.' }))
      .toHaveText('Sign in to join the class. No account yet? Accept the invitation email from your Faculty first, then open the join link again.');
  });

  test('student signing in from a hyphenated join link lands on /student/classes with Join a Class prefilled (9.41)', async ({ page }) => {
    await page.route('**/api/auth/refresh', route => route.fulfill({ status: 401, json: { status: 'error', message: 'Not signed in.' } }));
    await page.route('**/api/auth/login', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ type: 'direct_login', access_token: 'mock-student-join-token' }) }),
    );
    await page.route('**/api/auth/me', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 301,
          user_id: 301,
          login_email: 'student@bicol-u.edu.ph',
          display_name: 'Juan Dela Cruz',
          role: 'student',
          authentication_source: 'password',
          student: { student_id: 301, student_number: '2024-0011', status: 'active' },
        }),
      }),
    );
    await page.route('**/api/student/classes/join/preview**', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          class: { csId: 41, courseCode: 'DENT 101', title: 'Oral Anatomy', section: 'A', semester: '1ST', schoolYear: '2026-2027', facultyName: 'Dr. Faculty Example' },
          alreadyEnrolled: false,
          pending: false,
          autoApprove: false,
        }),
      }),
    );

    await page.goto('/student/classes?join=K7M-4QX');
    await expect(page).toHaveURL('/login');
    await expect(page.getByRole('status').filter({ hasText: 'Sign in to join the class.' })).toBeVisible();

    await page.fill('input[inputmode="email"]', 'student@bicol-u.edu.ph');
    await page.fill('input[type="password"]', 'Password123!');
    await page.click('button[type="submit"]');

    await expect(page).toHaveURL('/student/classes?join=K7M-4QX');
    const dialog = page.getByRole('dialog', { name: 'Join a Class' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Class Code')).toHaveValue('K7M-4QX');
  });

  test('Join a Class dialog shows pending and already-enrolled status notices with matching disabled button labels', async ({ page }) => {
    let loggedIn = false;
    await page.route('**/api/auth/refresh', route =>
      loggedIn
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ access_token: 'mock-student-join-token' }) })
        : route.fulfill({ status: 401, json: { status: 'error', message: 'Not signed in.' } }),
    );
    await page.route('**/api/auth/login', route => {
      loggedIn = true;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ type: 'direct_login', access_token: 'mock-student-join-token' }) });
    });
    await page.route('**/api/auth/me', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 301,
          user_id: 301,
          login_email: 'student@bicol-u.edu.ph',
          display_name: 'Juan Dela Cruz',
          role: 'student',
          authentication_source: 'password',
          student: { student_id: 301, student_number: '2024-0011', status: 'active' },
        }),
      }),
    );

    let previewState: { alreadyEnrolled: boolean; pending: boolean } = { alreadyEnrolled: false, pending: true };
    await page.route('**/api/student/classes/join/preview**', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          class: { csId: 41, courseCode: 'DENT 101', title: 'Oral Anatomy', section: 'A', semester: '1ST', schoolYear: '2026-2027', facultyName: 'Dr. Faculty Example' },
          alreadyEnrolled: previewState.alreadyEnrolled,
          pending: previewState.pending,
          autoApprove: false,
        }),
      }),
    );

    await page.goto('/student/classes?join=K7M-4QX');
    await expect(page).toHaveURL('/login');
    await page.fill('input[inputmode="email"]', 'student@bicol-u.edu.ph');
    await page.fill('input[type="password"]', 'Password123!');
    await page.click('button[type="submit"]');

    await expect(page).toHaveURL('/student/classes?join=K7M-4QX');
    const dialog = page.getByRole('dialog', { name: 'Join a Class' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('status')).toContainText('You already requested to join this class. Your request to join is waiting for the Faculty.');
    const waitingBtn = dialog.getByRole('button', { name: 'Waiting for approval', exact: true });
    await expect(waitingBtn).toBeVisible();
    await expect(waitingBtn).toBeDisabled();

    previewState = { alreadyEnrolled: true, pending: false };
    await page.goto('/student/classes?join=K7M-4QX');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('status')).toContainText('You are already in this class.');
    const enrolledBtn = dialog.getByRole('button', { name: 'Already enrolled', exact: true });
    await expect(enrolledBtn).toBeVisible();
    await expect(enrolledBtn).toBeDisabled();
  });

  test('student with 2FA signing in from a join link returns to /student/classes after 2FA verification (9.41)', async ({ page }) => {
    await page.route('**/api/auth/refresh', route => route.fulfill({ status: 401, json: { status: 'error', message: 'Not signed in.' } }));
    await page.route('**/api/auth/login', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          type: 'two_factor_required',
          two_factor_required: true,
          two_factor_enrolled: true,
          two_factor_challenge_token: 'mock-student-2fa-challenge',
          expires_in: 300,
        }),
      }),
    );
    await page.route('**/api/auth/mfa/verify', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ access_token: 'mock-student-mfa-token' }) }),
    );
    await page.route('**/api/auth/me', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 302,
          user_id: 302,
          login_email: 'student2fa@bicol-u.edu.ph',
          display_name: 'Maria Santos',
          role: 'student',
          authentication_source: 'password',
          student: { student_id: 302, student_number: '2024-0012', status: 'active' },
        }),
      }),
    );
    await page.route('**/api/student/classes/join/preview**', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          class: { csId: 41, courseCode: 'DENT 101', title: 'Oral Anatomy', section: 'A', semester: '1ST', schoolYear: '2026-2027', facultyName: 'Dr. Faculty Example' },
          alreadyEnrolled: false,
          pending: false,
          autoApprove: false,
        }),
      }),
    );

    await page.goto('/student/classes?join=K7M4QX');
    await expect(page).toHaveURL('/login');
    await page.fill('input[inputmode="email"]', 'student2fa@bicol-u.edu.ph');
    await page.fill('input[type="password"]', 'Password123!');
    await page.click('button[type="submit"]');

    await expect(page).toHaveURL('/2fa/verify');
    await page.fill('input[placeholder="000000"]', '123456');
    await page.click('button[type="submit"]');

    await expect(page).toHaveURL('/student/classes?join=K7M4QX');
    const dialog = page.getByRole('dialog', { name: 'Join a Class' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Class Code')).toHaveValue('K7M-4QX');
  });

  test('faculty signing in after opening a join link clears stored join return and lands on / (9.41)', async ({ page }) => {
    await page.route('**/api/auth/refresh', route => route.fulfill({ status: 401, json: { status: 'error', message: 'Not signed in.' } }));
    await page.route('**/api/auth/login', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ type: 'direct_login', access_token: 'mock-faculty-join-token' }) }),
    );
    await page.route('**/api/auth/me', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 21,
          user_id: 21,
          login_email: 'faculty@bicol-u.edu.ph',
          display_name: 'Dr. Faculty Example',
          role: 'faculty',
          authentication_source: 'password',
        }),
      }),
    );

    await page.goto('/student/classes?join=K7M4QX');
    await expect(page).toHaveURL('/login');
    await page.fill('input[inputmode="email"]', 'faculty@bicol-u.edu.ph');
    await page.fill('input[type="password"]', 'Password123!');
    await page.click('button[type="submit"]');

    await expect(page).toHaveURL('/');
    const storedJoinReturn = await page.evaluate(() => sessionStorage.getItem('dentisys:joinReturn'));
    expect(storedJoinReturn).toBeNull();
  });

  test('login card with join or invitation notice keeps all sections visible without clipping or overlap', async ({ page }) => {
    await page.route('**/api/auth/refresh', route => route.fulfill({ status: 401, json: { status: 'error', message: 'Not signed in.' } }));

    const viewports = [
      { name: 'desktop', width: 1280, height: 800, isDesktop: true },
      { name: 'phone', width: 393, height: 852, isDesktop: false },
    ] as const;

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/student/classes?join=K7M4QX');
      await expect(page).toHaveURL('/login');

      const main = page.locator('main');
      const backButton = page.getByRole('button', { name: 'Back to site' });
      const heading = page.getByRole('heading', { level: 1, name: 'Login' });
      const joinNotice = page.getByRole('status').filter({ hasText: 'Sign in to join the class.' });
      const emailInput = page.locator('input[inputmode="email"]');
      const passwordInput = page.locator('input[type="password"]');
      const submitButton = page.locator('button[type="submit"]');
      const googleButton = page.getByRole('button', { name: 'Continue with Google' });
      const googleSection = main.locator('[aria-live="polite"]');
      const copyright = page.getByText('© 2026 Bicol University College of Dental Medicine');

      for (const locator of [backButton, heading, joinNotice, emailInput, passwordInput, submitButton, googleButton, googleSection, copyright]) {
        await expect(locator, `${vp.name}: element should be visible`).toBeVisible();
      }

      const [backBox, headingBox, noticeBox, emailBox, submitBox, googleBox, copyrightBox, mainBox] = await Promise.all([
        backButton.boundingBox(),
        heading.boundingBox(),
        joinNotice.boundingBox(),
        emailInput.boundingBox(),
        submitButton.boundingBox(),
        googleSection.boundingBox(),
        copyright.boundingBox(),
        main.boundingBox(),
      ]);

      expect(backBox && headingBox && noticeBox && emailBox && submitBox && googleBox && copyrightBox && mainBox, `${vp.name}: bounding boxes present`).toBeTruthy();

      expect(backBox!.y + backBox!.height, `${vp.name}: Back to site above heading`).toBeLessThanOrEqual(headingBox!.y + 1);
      expect(headingBox!.y + headingBox!.height, `${vp.name}: heading above join notice`).toBeLessThanOrEqual(noticeBox!.y + 1);
      expect(noticeBox!.y + noticeBox!.height, `${vp.name}: join notice above email input`).toBeLessThanOrEqual(emailBox!.y + 1);
      expect(submitBox!.y + submitBox!.height, `${vp.name}: submit button above Google section`).toBeLessThanOrEqual(googleBox!.y + 1);
      expect(googleBox!.y + googleBox!.height, `${vp.name}: Google section above copyright`).toBeLessThanOrEqual(copyrightBox!.y + 1);

      const horizontalOverflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(horizontalOverflow.scrollWidth, `${vp.name}: no horizontal overflow`).toBeLessThanOrEqual(horizontalOverflow.innerWidth);

      if (vp.isDesktop) {
        const mainMetrics = await main.evaluate((el) => ({
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
        }));
        expect(mainMetrics.scrollHeight, 'desktop: main does not clip vertically').toBeLessThanOrEqual(mainMetrics.clientHeight + 2);
        expect(copyrightBox!.y + copyrightBox!.height, 'desktop: copyright inside main').toBeLessThanOrEqual(mainBox!.y + mainBox!.height + 1);

        const heroPane = main.locator('xpath=following-sibling::div[1]');
        await expect(heroPane).toBeVisible();
        const heroBox = await heroPane.boundingBox();
        expect(heroBox, 'desktop: hero pane bounding box present').toBeTruthy();
        expect(Math.abs(heroBox!.height - mainBox!.height), 'desktop: hero pane height matches main').toBeLessThanOrEqual(2);
      }
    }

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/login?invitationRequired=1');
    await expect(page.getByText(/accounts are created through invitations/i)).toBeVisible();
    const invitationMainMetrics = await page.locator('main').evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(invitationMainMetrics.scrollHeight, 'desktop invitationRequired: main does not clip vertically').toBeLessThanOrEqual(invitationMainMetrics.clientHeight + 2);
  });

  test('Faculty invitation acceptance inspects identity, scrubs the token, and activates with a password', async ({ page }) => {
    let acceptedPayload: Record<string, unknown> | null = null;
    await page.route('**/api/auth/faculty/invitation**', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        status: 'ok', invitation: { name: 'Dr. Test Faculty', email: 'test.faculty@bicol-u.edu.ph', expiresAt: '2026-09-25T00:00:00Z' },
      }) });
    });
    await page.route('**/api/auth/faculty/activate', async route => {
      acceptedPayload = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', message: 'Faculty account activated.' }) });
    });
    await page.goto('/activate-faculty?token=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    await expect(page).toHaveURL('/activate-faculty');
    await expect(page.getByText('Dr. Test Faculty')).toBeVisible();
    await expect(page.getByText('test.faculty@bicol-u.edu.ph')).toBeVisible();
    await page.getByLabel(/^Password$/i).fill('FacultyPass123!');
    await page.getByLabel(/Confirm Password/i).fill('FacultyPass123!');
    await page.getByRole('button', { name: /Accept invitation and activate/i }).click();
    await expect(page).toHaveURL('/login?activated=1');
    expect(acceptedPayload).toEqual({ token: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', password: 'FacultyPass123!' });
  });

  test('Faculty invitation acceptance keeps password-only onboarding when Google is configured', async ({ page }) => {
    await page.route('**/api/runtime-config', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GOOGLE_RUNTIME_CONFIG) });
    });
    await page.route('**/api/auth/faculty/invitation**', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        status: 'ok', invitation: { name: 'Dr. Test Faculty', email: 'test.faculty@bicol-u.edu.ph', expiresAt: '2026-09-25T00:00:00Z' },
      }) });
    });
    let submittedPayload: Record<string, unknown> | null = null;
    await page.route('**/api/auth/faculty/activate', async route => {
      submittedPayload = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', message: 'Faculty account activated.' }) });
    });
    await page.goto('/activate-faculty?token=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toHaveCount(0);
    await page.getByLabel(/^Password$/i).fill('FacultyPass123!');
    await page.getByLabel(/Confirm Password/i).fill('FacultyPass123!');
    await page.getByRole('button', { name: /Accept invitation and activate/i }).click();
    await expect(page).toHaveURL('/login?activated=1');
    expect(submittedPayload).toEqual({ token: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', password: 'FacultyPass123!' });
  });

  test('first Dean invitation uses the same acceptance page and is labelled as a Dean invitation', async ({ page }) => {
    await page.route('**/api/auth/faculty/invitation**', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        status: 'ok', invitation: { name: 'Dr. Lourdes Villamor', email: 'first.dean@bicol-u.edu.ph', expiresAt: '2026-10-07T00:00:00Z', role: 'admin' },
      }) });
    });
    await page.goto('/activate-faculty?token=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    await expect(page.getByText('Dean invitation', { exact: true })).toBeVisible();
    await expect(page.getByText('Faculty invitation')).toHaveCount(0);
    await expect(page.getByText('first.dean@bicol-u.edu.ph')).toBeVisible();
  });

  test('Admin Faculty invitation screen creates and reissues invitations using server state', async ({ page }) => {
    const invitations: Array<{ id: string; name: string; email: string; status: string; invitedAt: string; expiresAt: string }> = [];
    let reissuePayload: Record<string, unknown> | null = null;
    await page.route('**/api/auth/refresh', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ access_token: 'admin-access-token', user: { user_id: 1 } }) });
    });
    await page.route('**/api/auth/me', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user_id: 1, login_email: 'admin@bicol-u.edu.ph', display_name: 'Admin', role: 'admin', authentication_source: 'password' }) });
    });
    await page.route('**/api/admin/faculty-invitations', async route => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', invitations }) });
        return;
      }
      const body = route.request().postDataJSON() as { firstName: string; lastName: string; email: string };
      if (body.email === 'invalid.faculty@bicol-u.edu.ph') {
        await route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ status: 'error', code: 'VALIDATION_ERROR', message: 'Validation failed.', errors: [{ field: 'email', message: 'This Faculty email cannot be invited.' }] }) });
        return;
      }
      const existing = invitations.find(invitation => invitation.email === body.email);
      if (existing) existing.invitedAt = new Date().toISOString();
      else invitations.push({ id: '17', name: `${body.firstName} ${body.lastName}`, email: body.email, status: 'Pending', invitedAt: new Date().toISOString(), expiresAt: '2026-09-26T00:00:00Z' });
      const invitation = invitations.find(item => item.email === body.email);
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ status: 'ok', delivery_status: 'Sent', invitation }) });
    });
    await page.route('**/api/admin/email-logs', async route => {
      const actions = invitations.length === 0 ? [] : [{ id: 'act-1', type: 'Faculty Invitation', sentAt: '2026-10-15 01:00:00', recipients: [{ name: 'Test Faculty', email: 'test.faculty@bicol-u.edu.ph', status: 'Sent', failureReason: null }] }];
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', actions }) });
    });
    await page.route('**/api/admin/faculty-invitations/reissue', async route => {
      const body = route.request().postDataJSON() as { id: string };
      reissuePayload = body;
      const existing = invitations.find(invitation => invitation.id === body.id);
      if (!existing) {
        await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ status: 'error', message: 'This Faculty account cannot be re-invited.' }) });
        return;
      }
      existing.invitedAt = new Date().toISOString();
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ status: 'ok', delivery_status: 'Sent', invitation: existing }) });
    });
    await page.goto('/admin/faculty-invite');
    await expect(page.getByRole('heading', { level: 1, name: 'Faculty Invitations' })).toBeVisible();
    await page.getByLabel('First Name *').fill('Maria,');
    await expect(page.getByLabel('First Name *')).toHaveValue('Maria');
    await page.getByLabel('Last Name *').fill('Invalid');
    await page.getByLabel('Institutional Email').fill('invalid.faculty@bicol-u.edu.ph');
    await page.getByRole('button', { name: 'Send invite' }).click();
    await expect(page.getByText(/This Faculty email cannot be invited/i)).toBeVisible();
    await page.getByLabel('First Name *').fill('Test');
    await page.getByLabel('Last Name *').fill('Faculty');
    await page.getByLabel('Institutional Email').fill('test.faculty@bicol-u.edu.ph');
    await page.getByRole('button', { name: 'Send invite' }).click();
    await expect(page.getByRole('cell', { name: 'test.faculty@bicol-u.edu.ph' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Pending' })).toBeVisible();
    await expect(page.getByText('Email History', { exact: true })).toBeVisible();
    await expect(page.getByText('Invitation emails you sent. View-only.')).toBeVisible();
    await expect(page.getByRole('table').filter({ hasText: 'Date Sent' }).getByText('Faculty Invitation', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Reissue' }).click();
    await expect(page.getByText(/Invitation sent to test.faculty@bicol-u.edu.ph/)).toBeVisible();
    expect(reissuePayload).toEqual({ id: '17' });
    const statusFilter = page.getByLabel('Filter Faculty invitations by status');
    await statusFilter.selectOption('Accepted');
    await expect(page.getByRole('cell', { name: 'test.faculty@bicol-u.edu.ph' })).toHaveCount(0);
    await expect(page.getByRole('cell', { name: 'No Faculty invitations found.' })).toBeVisible();
    await statusFilter.selectOption('Pending');
    await expect(page.getByRole('cell', { name: 'test.faculty@bicol-u.edu.ph' })).toBeVisible();
  });

  test('Faculty roster invite sends canonical Student and class identifiers to the server', async ({ page }) => {
    await page.route('**/api/auth/refresh', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ access_token: 'faculty-access-token', user: { user_id: 7 } }) });
    });
    await page.route('**/api/auth/me', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user_id: 7, login_email: 'faculty@bicol-u.edu.ph', display_name: 'Faculty', role: 'faculty', authentication_source: 'password' }) });
    });
    await page.route('**/api/faculty/classes', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', classes: [{ id: '77', csId: 77, csName: 'CLIN401-A', courseId: 1, courseCode: 'CLIN401', courseName: 'Clinical Dentistry I', units: 3, schoolYear: '2026-2027', semester: '1st Semester', yearLevel: 4, block: 'A', schedule: 'TBA', enrolledCount: 1, instructorName: 'Faculty', status: 'Active' }] }) });
    });
    await page.route('**/api/faculty/courses', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', courses: [] }) });
    });
    await page.route('**/api/faculty/students', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ id: '42', studentId: 'P03-42', name: 'Test Student', email: 'student@bicol-u.edu.ph', yearLevel: 4, status: 'active', faceEnrolled: false, consentStatus: 'pending', classSections: [{ classId: '77', className: 'CLIN401-A', enrollmentId: '88' }] }]) });
    });
    let submittedPayload: Record<string, unknown> | null = null;
    await page.route('**/api/faculty/student-invitations', async route => {
      submittedPayload = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ status: 'ok', message: 'Student invitation issued and sent.' }) });
    });
    await page.goto('/classes');
    await page.getByRole('button', { name: 'View roster' }).click();
    await page.getByRole('button', { name: 'Actions for Test Student' }).click();
    await page.getByRole('button', { name: 'Send invite', exact: true }).click();
    await expect(page.getByRole('main').getByText('Student invitation issued and sent.')).toBeVisible();
    expect(submittedPayload).toEqual({ studentId: '42', classId: '77' });
  });

  test('activate secretary page loads correctly', async ({ page }) => {
    await page.goto('/activate-secretary');
    await expect(page.locator('body')).toContainText(/Class Secretary|Invitation|Activate/i);
  });

  test('forgot password page loads correctly', async ({ page }) => {
    await page.goto('/forgot-password');
    await expect(page.locator('body')).toContainText(/Password/i);
  });

  test('forgot password flow confirms the email step without exposing a reset link', async ({ page }) => {
    await page.route('**/api/auth/password/reset-request', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          token: 'mocktoken123456789012345678901234',
          reset_link: 'http://localhost:5173/reset-password?token=mocktoken123456789012345678901234',
          message: 'If an account exists with that email address, password reset instructions have been issued.',
        }),
      });
    });

    await page.goto('/forgot-password');
    await page.fill('input[inputmode="email"]', 'faculty@bicol-u.edu.ph');
    await page.click('button[type="submit"]');

    await expect(page.locator('body')).toContainText(/Check your email/i);
    // The reset link is delivered by email only, never shown on the page.
    await expect(page.locator('body')).not.toContainText(/Development Mode Reset Link/i);
    await expect(page.locator('a', { hasText: /Reset Password Now/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Resend in \d+s/ })).toBeDisabled();
  });

  test('forgot password flow hides development reset link when reset_link is null', async ({ page }) => {
    await page.route('**/api/auth/password/reset-request', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          token: null,
          reset_link: null,
          message: 'If an account exists with that email address, password reset instructions have been issued.',
        }),
      });
    });

    await page.goto('/forgot-password');
    await page.fill('input[inputmode="email"]', 'faculty@bicol-u.edu.ph');
    await page.click('button[type="submit"]');

    await expect(page.locator('body')).toContainText(/Check your email/i);
    await expect(page.locator('body')).not.toContainText(/Development Mode Reset Link/i);
  });

  test('login flow redirects user to dashboard when authenticated', async ({ page }) => {
    await page.route('**/api/auth/login', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ type: 'direct_login', access_token: 'mock-access-token' }),
      });
    });

    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 1,
          login_email: 'faculty@bicol-u.edu.ph',
          display_name: 'Dr. Faculty User',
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

  test('login with 2FA enrolled goes directly to authenticator verification before a session is issued', async ({ page }) => {
    await page.route('**/api/auth/login', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          type: 'two_factor_required',
          two_factor_required: true,
          two_factor_enrolled: true,
          two_factor_challenge_token: 'mock-two-factor-session-123456',
          expires_in: 300,
        }),
      });
    });

    await page.route('**/api/auth/mfa/verify', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ access_token: 'mock-mfa-verified-access-token' }),
      });
    });

    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 2,
          login_email: 'mfa_user@bicol-u.edu.ph',
          display_name: 'Dr. MFA User',
          role: 'faculty',
        }),
      });
    });

    await page.goto('/login');
    await page.fill('input[inputmode="email"]', 'mfa_user@bicol-u.edu.ph');
    await page.fill('input[type="password"]', 'Password123!');
    await page.click('button[type="submit"]');

    await expect(page).toHaveURL('/2fa/verify');
    await expect(page.locator('body')).toContainText(/Two-Factor Authentication/i);

    // Enter 6-digit code and submit
    await page.fill('input[placeholder="000000"]', '123456');
    await page.click('button[type="submit"]');

    // Should proceed to dashboard home upon successful TOTP verification
    await expect(page).toHaveURL('/');
  });

test('mocked Google direct login completes normal authentication', async ({ page }) => {
    await installMockGoogleIdentityServices(page);
    await page.route('**/api/runtime-config', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GOOGLE_RUNTIME_CONFIG) });
    });
    await page.route('**/api/auth/google', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ type: 'direct_login', access_token: 'mock-google-access-token' }),
      });
    });
    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: 20, user_id: 20, login_email: 'google@bicol-u.edu.ph', display_name: 'Google Faculty', role: 'faculty', authentication_source: 'google' }),
      });
    });

    await page.goto('/login');
    const googleButton = page.getByRole('button', { name: 'Continue with Google' });
    await expect(googleButton).toBeVisible();
    await googleButton.click();
    await expect(page).toHaveURL('/');
  });

  test('mocked Google first-time linking prompts for DentiSys password and completes login', async ({ page }) => {
    await installMockGoogleIdentityServices(page);
    await page.route('**/api/runtime-config', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GOOGLE_RUNTIME_CONFIG) });
    });
    await page.route('**/api/auth/google', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ type: 'account_link_required', account_link_required: true, email: 'faculty@bicol-u.edu.ph', link_challenge_token: 'mock-link-challenge' }),
      });
    });
    await page.route('**/api/auth/google/link', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ type: 'direct_login', access_token: 'mock-linked-google-access-token' }),
      });
    });
    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: 21, user_id: 21, login_email: 'faculty@bicol-u.edu.ph', display_name: 'Linked Faculty', role: 'faculty', authentication_source: 'google' }),
      });
    });

    await page.goto('/login');
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(page.getByText('Confirm your DentiSYS password to link this Google account.')).toBeVisible();
    await page.getByPlaceholder('DentiSYS password').fill('Faculty123!');
    await page.getByRole('button', { name: 'Confirm and link Google' }).click();
    await expect(page).toHaveURL('/');
  });

  test('mocked Google domain policy error is surfaced to the user', async ({ page }) => {
    await installMockGoogleIdentityServices(page);
    await page.route('**/api/runtime-config', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GOOGLE_RUNTIME_CONFIG) });
    });
    await page.route('**/api/auth/google', async (route) => {
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'error', code: 'GOOGLE_DOMAIN_NOT_ALLOWED', message: 'Google Workspace domain is not allowed.' }),
      });
    });

    await page.goto('/login');
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(page.getByText('This Google account is outside the approved institutional domains.')).toBeVisible();
  });

  test('reset password without a link asks for a new link instead of showing the form', async ({ page }) => {
    await page.goto('/reset-password');
    await expect(page.getByRole('heading', { name: 'Reset link needed' })).toBeVisible();
    await expect(page.getByText('This page only works from the reset link in your email. Request a new link to continue.')).toBeVisible();
    await expect(page.locator('input[id="password"]')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Send a new link' })).toHaveAttribute('href', '/forgot-password');
    await expect(page.getByRole('link', { name: 'Back to login' })).toBeVisible();

    await page.goto('/reset-password?token=x');
    await expect(page.locator('input[id="password"]')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Reset link needed' })).toHaveCount(0);
  });

  test('password reset and login lifecycle remains available', async ({ page }) => {
    const testEmail = 'testfaculty_reset@bicol-u.edu.ph';
    const testPassword = 'NewFacultyPass123!';
    const mockToken = 'testresettoken9876543210987654';
    const resetUrl = `http://localhost:5173/reset-password?token=${mockToken}`;

    // 2. Intercept Password Reset Request API
    await page.route('**/api/auth/password/reset-request', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          token: mockToken,
          reset_link: resetUrl,
          message: 'Password reset instructions have been issued.',
        }),
      });
    });

    // Navigate to /forgot-password and submit reset request
    await page.goto('/forgot-password');
    await page.fill('input[inputmode="email"]', testEmail);
    await page.click('button[type="submit"]');

    // The reset link arrives by email; the page only confirms the request.
    await expect(page.locator('body')).toContainText(/Check your email/i);
    expect(resetUrl).toContain(mockToken);

    // 3. Intercept Password Reset Confirm API
    await page.route('**/api/auth/password/reset-confirm', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          message: 'Password reset successfully!',
        }),
      });
    });

    // Follow the reset link to /reset-password?token=...
    await page.goto(`/reset-password?token=${mockToken}`);
    await page.fill('input[id="password"]', testPassword);
    await page.fill('input[id="confirm-password"]', testPassword);
    await page.click('button[type="submit"]');

    // 4. Intercept Login API & Auth Me API for testing login with new password
    await page.route('**/api/auth/login', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ type: 'direct_login', access_token: 'mock-new-password-token' }),
      });
    });

    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 99,
          login_email: testEmail,
          display_name: 'Test Faculty',
          role: 'faculty',
        }),
      });
    });

    // Assert redirection to /login or navigate to /login and verify logging in with new password
    await page.waitForURL('**/login');
    await expect(page.getByRole('heading', { level: 1, name: 'Login' })).toBeVisible();
    await page.fill('input[inputmode="email"]', testEmail);
    await page.fill('input[type="password"]', testPassword);
    await page.click('button[type="submit"]');

    // Verify redirected to dashboard home
    await expect(page).toHaveURL('/');
  });

});

test('configured Google Sign-In reports GIS script load failure without blocking password login', async ({ page }) => {
  await page.route('**/api/runtime-config', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GOOGLE_RUNTIME_CONFIG) });
  });
  await page.route('**/gsi/client*', async (route) => {
    await route.abort();
  });

  await page.goto('/login');
  await expect(page.getByRole('alert')).toContainText('Google Sign-In could not be loaded.');
  await expect(page.locator('input[inputmode="email"]')).toBeVisible();
  await expect(page.locator('input[type="password"]')).toBeVisible();
});
