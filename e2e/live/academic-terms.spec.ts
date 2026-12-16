import { test, expect } from '@playwright/test';
import { signInSuperadmin } from './superadminSignIn';

// The Superadmin sign-in may wait up to 30 s for a fresh authenticator step.
test.describe.configure({ timeout: 120_000 });

test('Superadmin term dates persist and Faculty selects only current-year defined terms', async ({ page }) => {
  await signInSuperadmin(page);
  await page.locator('a[href="/associate-dean/terms"]').click();
  const section = page.locator('#academic-terms');
  await section.getByRole('button', { name: 'Add term', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('School Year').fill('2097-2098');
  await dialog.getByLabel('Start date').fill('2097-08-01');
  await dialog.getByLabel('End date').fill('2097-12-31');
  await dialog.getByRole('button', { name: 'Save term', exact: true }).click();
  const row = section.getByTestId('2097-2098-1ST');
  await expect(row).toContainText('Aug 1 – Dec 31, 2097');
  await page.reload();
  await expect(row).toContainText('Aug 1 – Dec 31, 2097');
  await row.getByRole('button', { name: /^Edit / }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('End date').fill('2098-01-31');
  await dialog.getByRole('button', { name: 'Save term', exact: true }).click();
  await expect(row).toContainText('Aug 1, 2097 – Jan 31, 2098');
  await row.getByRole('button', { name: /^Delete / }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete term' }).click();
  await expect(row).toHaveCount(0);

  await page.locator('a[href="/associate-dean/classes"]').click();
  await page.getByRole('button', { name: /Create class/i }).first().click();
  const createDialog = page.getByRole('dialog');
  const dropdown = createDialog.getByLabel(/Academic Term/i);
  await expect(dropdown).toBeEnabled();
  await expect(dropdown).toContainText('1st Semester S.Y. 2026\u20132027');
  await expect(dropdown).toContainText('2nd Semester S.Y. 2026\u20132027');
  await expect(dropdown).toContainText('Summer S.Y. 2026\u20132027');
  await expect(dropdown).not.toContainText('2087\u20132088');
  await dropdown.selectOption({ label: await dropdown.locator('option').filter({ hasText: 'Summer S.Y. 2026\u20132027' }).innerText() });
  await expect(dropdown).not.toHaveValue('');
});
