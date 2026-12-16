import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const liveDir = path.join(repoRoot, 'e2e', 'live');

const PAGE_REQUEST_LOGIN_PATTERN = /\b(?:page\.request|_request)\.post\s*\(\s*['"`][^'"`]*\/api\/auth\/login(?:['"`?]|$)/g;
const ADMIN_PAGE_REQUEST_LOGIN_PATTERN = /\bpage\.request\.post\s*\(\s*['"`][^'"`]*\/api\/auth\/login['"`]\s*,\s*\{[\s\S]{0,240}?(?:SUPERADMIN_EMAIL|superadmin|associate)/gi;
const UI_LOGIN_PATTERN = /\b(?:signInSuperadmin\s*\(|page\.goto\s*\(\s*['"`]\/login['"`])/;

function findIsolatedAuthViolations(source: string, relativePath: string): string[] {
  const violations: string[] = [];

  for (const match of source.matchAll(ADMIN_PAGE_REQUEST_LOGIN_PATTERN)) {
    const line = source.slice(0, match.index ?? 0).split(/\r?\n/).length;
    violations.push(`${relativePath}:${line} (admin/Associate Dean page.request.post /api/auth/login)`);
  }

  const hasUiLogin = UI_LOGIN_PATTERN.test(source);
  const isHelperFile = relativePath.endsWith('superadminSignIn.ts');
  if (hasUiLogin || isHelperFile) {
    for (const match of source.matchAll(PAGE_REQUEST_LOGIN_PATTERN)) {
      const line = source.slice(0, match.index ?? 0).split(/\r?\n/).length;
      const entry = `${relativePath}:${line} (page.request.post /api/auth/login in UI-login or auth-helper file)`;
      if (!violations.some((v) => v.startsWith(`${relativePath}:${line} `))) {
        violations.push(entry);
      }
    }
  }

  return violations;
}

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      results.push(full);
    }
  }
  return results.sort();
}

test('blocks Associate Dean page.request.post on /api/auth/login', () => {
  const badSample = [
    "const login = await page.request.post('/api/auth/login', {",
    '  data: { email: SUPERADMIN_EMAIL, password: SUPERADMIN_PASSWORD },',
    '});',
  ].join('\n');
  assert.equal(findIsolatedAuthViolations(badSample, 'e2e/live/sample.spec.ts').length, 1);
});

test('blocks mixing UI /login with page.request.post on /api/auth/login', () => {
  const badMixedSample = [
    "const setup = await page.request.post('/api/auth/login', { data: { email, password } });",
    "await page.goto('/login');",
  ].join('\n');
  assert.equal(findIsolatedAuthViolations(badMixedSample, 'e2e/live/mixed.spec.ts').length, 1);
});

test('allows isolated playwrightRequest.newContext() login alongside UI /login', () => {
  const goodSample = [
    'const ctx = await playwrightRequest.newContext({ baseURL });',
    "const login = await ctx.post('/api/auth/login', { data: { email: SUPERADMIN_EMAIL, password: SUPERADMIN_PASSWORD } });",
    'await ctx.dispose();',
    "await page.goto('/login');",
  ].join('\n');
  assert.deepEqual(findIsolatedAuthViolations(goodSample, 'e2e/live/good.spec.ts'), []);
});

test('e2e/live/**/*.ts isolates API setup logins from browser page.request cookies', () => {
  const helperPath = path.join(liveDir, 'superadminSignIn.ts');
  const helperSource = fs.readFileSync(helperPath, 'utf8');
  assert.match(helperSource, /playwrightRequest\.newContext\s*\(/);

  const files = collectTsFiles(liveDir);
  assert.ok(files.length > 0, 'Expected live E2E TypeScript files under e2e/live');

  const violations: string[] = [];
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    const rel = path.relative(repoRoot, file).replace(/\\/g, '/');
    violations.push(...findIsolatedAuthViolations(source, rel));
  }

  assert.deepEqual(
    violations,
    [],
    `Use isolated playwrightRequest.newContext() instead of page.request.post('/api/auth/login'): ${violations.join(', ')}`
  );
});
