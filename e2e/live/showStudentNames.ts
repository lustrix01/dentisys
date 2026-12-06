import type { Page } from '@playwright/test';

// 15.2: Student names on staff screens start hidden. A live spec that asserts real names calls this before it opens the
// app: every page of the context then starts with names shown and a fresh activity time (names lapse 15 minutes after
// the last activity). e2e/name-privacy.spec.ts covers the hidden start and the real Show names flow.
export async function showStudentNames(page: Page): Promise<void> {
  await page.context().addInitScript(() => {
    try {
      localStorage.setItem('dentisys_student_names_shown', '1');
      if (!Number(localStorage.getItem('dentisys_auth_last_activity_at'))) localStorage.setItem('dentisys_auth_last_activity_at', String(Date.now()));
    } catch { /* a page without storage stays hidden */ }
  });
}
