// Behavioral tests for scripts/test-stamp.ps1 (Get-PublishBlockers) and the
// scripts/check.ps1 -DocsOnly contract.
// Run: node --test tests/workflow/   (./scripts/check.ps1 runs it)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const testStampScript = join(root, 'scripts', 'test-stamp.ps1');
const checkScript = join(root, 'scripts', 'check.ps1');
const psExe = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
// Never inherit GIT_DIR / GIT_INDEX_FILE etc.: run from inside a hook, they would point git at the real repo.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

function tempRepo() {
  const repo = mkdtempSync(join(tmpdir(), 'dentisys-stamp-'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', env });
  git('init', '-q');

  const commitFiles = (files, message) => {
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = join(repo, relPath);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, content, 'utf8');
      git('add', relPath);
    }
    git(
      '-c', 'user.name=test',
      '-c', 'user.email=test@example.invalid',
      '-c', 'core.hooksPath=',
      '-c', 'commit.gpgsign=false',
      'commit', '-q', '-m', message,
    );
  };

  const headTree = () => git('rev-parse', 'HEAD^{tree}').toString('utf8').trim();

  const writeStamp = (kind, tree = headTree()) => {
    const dir = join(repo, '.git', 'dentisys-pass');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${tree}.${kind}`), `2026-11-29T00:00:00Z head=${tree}\n`, 'utf8');
  };

  const getBlockers = () => {
    const escapedPath = testStampScript.replace(/'/g, "''");
    const cmd = `& { . '${escapedPath}'; $b = @(Get-PublishBlockers); if ($b.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $b -Compress } }`;
    const run = spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], {
      cwd: repo,
      encoding: 'utf8',
      env,
    });
    assert.equal(run.status, 0, `PowerShell failed:\nstdout: ${run.stdout}\nstderr: ${run.stderr}`);
    const parsed = JSON.parse(run.stdout.trim());
    assert.ok(Array.isArray(parsed), `Expected JSON array, got: ${run.stdout}`);
    return parsed;
  };

  commitFiles(
    {
      'docs/notes.md': 'initial notes\n',
      'spec.md': 'initial spec\n',
      '.env.example': 'APP_ENV=dev\n',
      'e2e/live/sample.spec.ts': 'export const ok = true;\n',
      'frontend/src/app.ts': 'export const version = 1;\n',
    },
    'init',
  );
  writeStamp('check');
  writeStamp('pg');

  return { repo, commitFiles, headTree, writeStamp, getBlockers };
}

test('exact .check and .pg stamps on HEAD return 0 blockers', () => {
  const { repo, getBlockers } = tempRepo();
  try {
    assert.deepEqual(getBlockers(), []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('docs-only change without .docs stamp blocks with -DocsOnly message', () => {
  const { repo, commitFiles, getBlockers } = tempRepo();
  try {
    commitFiles(
      {
        'docs/notes.md': 'updated notes\n',
        'spec.md': 'updated spec\n',
      },
      'docs update',
    );
    const blockers = getBlockers();
    assert.equal(blockers.length, 1);
    assert.match(blockers[0], /Documentation changed since the last scripts\/check\.ps1 pass/);
    assert.match(blockers[0], /-DocsOnly/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('docs-only change with .docs stamp on HEAD returns 0 blockers', () => {
  const { repo, commitFiles, writeStamp, getBlockers } = tempRepo();
  try {
    commitFiles(
      {
        'docs/notes.md': 'updated notes\n',
        'spec.md': 'updated spec\n',
      },
      'docs update',
    );
    writeStamp('docs');
    assert.deepEqual(getBlockers(), []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('.env.example change still blocks even with .docs stamp', () => {
  const { repo, commitFiles, writeStamp, getBlockers } = tempRepo();
  try {
    commitFiles({ '.env.example': 'APP_ENV=prod\n' }, 'env example update');
    writeStamp('docs');
    const blockers = getBlockers();
    assert.equal(blockers.length, 1);
    assert.match(blockers[0], /scripts\/check\.ps1 has not passed on exactly this commit's files\./);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('e2e/live change carries .check forward and blocks only .pg until fresh .pg stamp', () => {
  const { repo, commitFiles, writeStamp, getBlockers } = tempRepo();
  try {
    commitFiles({ 'e2e/live/sample.spec.ts': 'export const ok = false;\n' }, 'live e2e update');
    const blockersBeforePg = getBlockers();
    assert.equal(blockersBeforePg.length, 1);
    assert.match(blockersBeforePg[0], /Server-side files changed since the last scripts\/check-postgres\.ps1 pass/);
    assert.doesNotMatch(blockersBeforePg[0], /scripts\/check\.ps1/);

    writeStamp('pg');
    assert.deepEqual(getBlockers(), []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('runtime code change still blocks for .check even with .docs stamp', () => {
  const { repo, commitFiles, writeStamp, getBlockers } = tempRepo();
  try {
    commitFiles({ 'frontend/src/app.ts': 'export const version = 2;\n' }, 'runtime update');
    writeStamp('docs');
    const blockers = getBlockers();
    assert.equal(blockers.length, 1);
    assert.match(blockers[0], /scripts\/check\.ps1 has not passed on exactly this commit's files\./);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('scripts/check.ps1 -DocsOnly contract', () => {
  const raw = readFileSync(checkScript, 'utf8');
  assert.match(raw, /\[switch\]\$DocsOnly/);
  const docsBlockMatch = raw.match(/if\s*\(\$DocsOnly\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(docsBlockMatch, 'Expected if ($DocsOnly) { ... } block in scripts/check.ps1');
  const docsBlock = docsBlockMatch[1];
  assert.match(docsBlock, /git diff --check/);
  assert.match(docsBlock, /doc_contract_test\.php/);
  assert.match(docsBlock, /Write-TestStamp\s+'docs'\s+\$treeAtStart/);
  assert.match(docsBlock, /\breturn\b/);
});
