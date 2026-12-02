// Regression tests for Batch 1 workflow speedups: isolated Playwright output directories,
// E2E_USE_DIST preview mode in scripts/test-e2e.{ps1,sh}, and scripts/check.ps1 scan/Docker integrity.
// Run: node --test tests/workflow/   (./scripts/check.ps1 runs it)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function readRepoFile(...segments) {
  return readFileSync(join(root, ...segments), 'utf8');
}

test('Playwright mocked and live configs declare distinct non-empty outputDir values', () => {
  const mockedConfig = readRepoFile('playwright.config.ts');
  const liveConfig = readRepoFile('playwright.live.config.ts');

  const mockedMatch = mockedConfig.match(/\boutputDir\s*:\s*['"]([^'"]+)['"]/);
  const liveMatch = liveConfig.match(/\boutputDir\s*:\s*['"]([^'"]+)['"]/);

  assert.ok(mockedMatch, 'playwright.config.ts must configure an explicit outputDir');
  assert.ok(liveMatch, 'playwright.live.config.ts must configure an explicit outputDir');

  const mockedOutputDir = mockedMatch[1].trim();
  const liveOutputDir = liveMatch[1].trim();

  assert.ok(mockedOutputDir.length > 0, 'playwright.config.ts outputDir must be non-empty');
  assert.ok(liveOutputDir.length > 0, 'playwright.live.config.ts outputDir must be non-empty');
  assert.notEqual(
    mockedOutputDir,
    liveOutputDir,
    'Mocked and live Playwright configs must use distinct outputDir values to avoid collisions'
  );
});

test('scripts/test-e2e.ps1 and scripts/test-e2e.sh default to Vite dev server and support E2E_USE_DIST preview mode', () => {
  const ps1 = readRepoFile('scripts', 'test-e2e.ps1');
  const sh = readRepoFile('scripts', 'test-e2e.sh');

  // PowerShell script checks
  assert.match(ps1, /\$env:E2E_USE_DIST/, 'test-e2e.ps1 must read E2E_USE_DIST');
  assert.match(ps1, /1\|true/, 'test-e2e.ps1 must accept 1 or true for E2E_USE_DIST');
  assert.match(ps1, /frontend\/dist\/index\.html/, 'test-e2e.ps1 must require frontend/dist/index.html when E2E_USE_DIST is enabled');
  assert.match(ps1, /'preview'/, 'test-e2e.ps1 must launch vite preview when E2E_USE_DIST is enabled');
  assert.match(ps1, /Vite preview server/, 'test-e2e.ps1 must label preview server mode');
  assert.match(ps1, /Vite development server/, 'test-e2e.ps1 must default to Vite development server');

  // Shell twin checks
  assert.match(sh, /\$\{E2E_USE_DIST:-\}/, 'test-e2e.sh must read E2E_USE_DIST');
  assert.match(sh, /1\|\[Tt\]\[Rr\]\[Uu\]\[Ee\]/, 'test-e2e.sh must accept 1 or true (case-insensitive) for E2E_USE_DIST');
  assert.match(sh, /frontend\/dist\/index\.html/, 'test-e2e.sh must require frontend/dist/index.html when E2E_USE_DIST is enabled');
  assert.match(sh, /"\$frontend_vite"\s+preview\b/, 'test-e2e.sh must launch vite preview when E2E_USE_DIST is enabled');
  assert.match(sh, /Vite preview server/, 'test-e2e.sh must label preview server mode');
  assert.match(sh, /Vite development server/, 'test-e2e.sh must default to Vite development server');
});

test('scripts/test-e2e.ps1 fails fast when E2E_USE_DIST=1 and frontend/dist/index.html is missing', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'dentisys-e2e-dist-'));
  try {
    mkdirSync(join(tempRoot, 'scripts'), { recursive: true });
    mkdirSync(join(tempRoot, 'frontend', 'node_modules', 'vite', 'bin'), { recursive: true });
    mkdirSync(join(tempRoot, 'node_modules', '@playwright', 'test'), { recursive: true });

    copyFileSync(join(root, 'scripts', 'test-e2e.ps1'), join(tempRoot, 'scripts', 'test-e2e.ps1'));
    writeFileSync(join(tempRoot, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'), '// stub\n');
    writeFileSync(join(tempRoot, 'node_modules', '@playwright', 'test', 'cli.js'), '// stub\n');

    const shell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
    const run = spawnSync(
      shell,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(tempRoot, 'scripts', 'test-e2e.ps1')],
      {
        cwd: tempRoot,
        encoding: 'utf8',
        env: { ...process.env, E2E_USE_DIST: '1' },
      }
    );

    assert.notEqual(run.status, 0, 'test-e2e.ps1 must fail when E2E_USE_DIST=1 and frontend/dist/index.html is missing');
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    assert.match(
      output,
      /E2E_USE_DIST is enabled, but frontend\/dist\/index\.html is missing/,
      `Expected missing dist/index.html error, got:\n${output}`
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('scripts/check.ps1 preserves all PostgreSQL compatibility patterns, obsolete checks, and pruned directory exclusions', () => {
  const checkPs1 = readRepoFile('scripts', 'check.ps1');

  // Split literals so check.ps1's PostgreSQL compatibility scan of tests/ does not self-match.
  const requiredCompatibilityPatterns = [
    'last' + 'InsertId',
    'INSERT ' + 'IGNORE',
    'ON DUPLICATE ' + 'KEY',
    'LAST_' + 'INSERT_ID',
    'GROUP_' + 'CONCAT',
    'JSON_' + 'SET',
    'JSON_' + 'EXTRACT',
    'JSON_' + 'UNQUOTE',
    'IF' + 'NULL(',
    'DATE_' + 'ADD',
    'DATE' + 'DIFF(',
    'FIND_IN_' + 'SET',
    'my' + 'sql:',
    '33' + '06',
  ];
  for (const pattern of requiredCompatibilityPatterns) {
    assert.ok(
      checkPs1.includes(`'${pattern}'`),
      `scripts/check.ps1 must preserve PostgreSQL compatibility pattern: ${pattern}`
    );
  }

  // Joined UPDATE check
  assert.match(
    checkPs1,
    /UPDATE\\s\+\[A-Za-z_\]\[A-Za-z0-9_\]\*\\s\+\[A-Za-z_\]\[A-Za-z0-9_\]\*\\s\+JOIN\\s\+/,
    'scripts/check.ps1 must preserve the MariaDB joined UPDATE check'
  );

  // Obsolete runtime references
  for (const obsolete of ['email_' + 'mfa', 'EMAIL_OTP_' + 'HMAC_KEY', 'XA' + 'MPP']) {
    assert.ok(
      checkPs1.includes(obsolete),
      `scripts/check.ps1 must preserve obsolete runtime reference check: ${obsolete}`
    );
  }

  // Pruned directory exclusions
  for (const excludedDir of ['vendor', 'node_modules', 'archive', 'test-results', 'dist']) {
    assert.ok(
      checkPs1.includes(`'${excludedDir}'`),
      `scripts/check.ps1 must preserve pruned directory exclusion: ${excludedDir}`
    );
  }
});

test('scripts/check.ps1 combined Docker web invocation preserves all 4 PHP/doc checks and restores E2E_USE_DIST in finally', () => {
  const checkPs1 = readRepoFile('scripts', 'check.ps1');

  // Combined Docker web invocation with all 4 checks
  assert.match(checkPs1, /validate-config\.php/, 'scripts/check.ps1 must run the negative production validator');
  assert.match(checkPs1, /DEV_MOCK_IDENTITY_ENABLED=true/, 'scripts/check.ps1 must test production validator rejection of mock identity');
  assert.match(checkPs1, /php -l/, 'scripts/check.ps1 must run PHP syntax lint');
  assert.match(checkPs1, /\/var\/www\/html\/tests\/backend\/\*_test\.php/, 'scripts/check.ps1 must run backend PHP tests');
  assert.match(checkPs1, /academic_notifications_migration_test\.php/, 'scripts/check.ps1 must run academic_notifications_migration_test.php');
  assert.match(checkPs1, /doc_contract_test\.php/, 'scripts/check.ps1 must run doc_contract_test.php');

  // E2E_USE_DIST set and restored in finally
  assert.match(checkPs1, /\$previousE2eUseDist\s*=\s*\$env:E2E_USE_DIST/, 'scripts/check.ps1 must save previous E2E_USE_DIST');
  assert.match(
    checkPs1,
    /try\s*\{[\s\S]*?\$env:E2E_USE_DIST\s*=\s*'1'[\s\S]*?npm run test:e2e[\s\S]*?\}\s*finally\s*\{[\s\S]*?Remove-Item Env:E2E_USE_DIST[\s\S]*?\$env:E2E_USE_DIST\s*=\s*\$previousE2eUseDist[\s\S]*?\}/,
    'scripts/check.ps1 must set E2E_USE_DIST=1 for mocked E2E and restore it in a finally block'
  );
});

test('frontend/package.json "test" script lists every frontend/src/tests/*.test.{ts,tsx} file without duplicates', () => {
  const diskTests = readdirSync(join(root, 'frontend', 'src', 'tests'))
    .filter((file) => /\.test\.tsx?$/.test(file))
    .sort();
  const pkg = JSON.parse(readRepoFile('frontend', 'package.json'));
  const script = String(pkg.scripts?.test ?? '');
  const listed = [...script.matchAll(/src\/tests\/([^\s]+)/g)].map((m) => m[1]);

  const missingFromScript = diskTests.filter((file) => !listed.includes(file));
  const missingOnDisk = listed.filter((file) => !diskTests.includes(file));
  const duplicates = listed.filter((file, index) => listed.indexOf(file) !== index);

  assert.deepEqual(missingFromScript, [], `Add missing test file(s) to frontend/package.json "test": ${missingFromScript.join(', ')}`);
  assert.deepEqual(missingOnDisk, [], `Remove nonexistent test file(s) from frontend/package.json "test": ${missingOnDisk.join(', ')}`);
  assert.deepEqual(duplicates, [], `Remove duplicate test file(s) from frontend/package.json "test": ${duplicates.join(', ')}`);
});

test('e2e/fixtures.ts registered API paths and HTTP methods match backend/routes/api.php', () => {
  const apiPhp = readRepoFile('backend', 'routes', 'api.php');
  const fixturesTs = readRepoFile('e2e', 'fixtures.ts');

  const routes = [...apiPhp.matchAll(/\[\s*'method'\s*=>\s*'([^']+)'\s*,\s*'path'\s*=>\s*'([^']+)'/g)]
    .map((m) => ({ method: m[1], path: m[2] }));
  assert.ok(routes.length > 0, 'Expected backend/routes/api.php to define API routes');

  const backendPaths = new Set(routes.map((r) => r.path));
  const startIdx = fixturesTs.indexOf('const KNOWN_API_PATHS = new Set([');
  const endIdx = fixturesTs.indexOf('function responseFor(');
  assert.ok(startIdx >= 0 && endIdx > startIdx, 'Could not locate API path sets and matchers in e2e/fixtures.ts');

  const rawKnownMatch = fixturesTs.slice(startIdx, endIdx).match(/const KNOWN_API_PATHS = new Set\(\[([\s\S]*?)\]\);/);
  assert.ok(rawKnownMatch, 'Could not parse KNOWN_API_PATHS in e2e/fixtures.ts');
  const rawKnownList = [...rawKnownMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const duplicateKnown = rawKnownList.filter((p, idx) => rawKnownList.indexOf(p) !== idx);
  assert.deepEqual(duplicateKnown, [], `Remove duplicate KNOWN_API_PATHS entries in e2e/fixtures.ts: ${duplicateKnown.join(', ')}`);

  const jsSlice = fixturesTs.slice(startIdx, endIdx).replace(/:\s*(?:string|boolean)\b/g, '');
  const { KNOWN_API_PATHS, GET_ONLY_API_PATHS, MULTI_METHOD_API_PATHS, isKnownApiPath, isKnownApiRequest } = new Function(
    `${jsSlice}\nreturn { KNOWN_API_PATHS, GET_ONLY_API_PATHS, MULTI_METHOD_API_PATHS, isKnownApiPath, isKnownApiRequest };`
  )();

  const unknownInBackend = [...KNOWN_API_PATHS].filter((p) => !backendPaths.has(p));
  assert.deepEqual(unknownInBackend, [], `KNOWN_API_PATHS contains route(s) not in backend/routes/api.php: ${unknownInBackend.join(', ')}`);

  const unreachableSubsets = [...new Set([...GET_ONLY_API_PATHS, ...MULTI_METHOD_API_PATHS])].filter((p) => !isKnownApiPath(p));
  assert.deepEqual(unreachableSubsets, [], `GET_ONLY_API_PATHS/MULTI_METHOD_API_PATHS entries missing from isKnownApiPath(): ${unreachableSubsets.join(', ')}`);

  const methodMismatches = [];
  for (const route of routes) {
    const samplePath = route.path.replace(/\{[^}]+\}/g, '123');
    if (isKnownApiPath(samplePath) && !isKnownApiRequest(samplePath, route.method)) {
      methodMismatches.push(`${route.method} ${route.path}`);
    }
  }
  assert.deepEqual(methodMismatches, [], `Registered e2e/fixtures.ts route(s) reject valid backend HTTP method(s): ${methodMismatches.join(', ')}`);
});
