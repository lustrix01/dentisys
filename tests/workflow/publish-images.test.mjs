// Behavioral tests for scripts/publish-images.ps1 (per-service RETAG vs BUILD,
// ledger tracking, inspect fallback, -RebuildAll, and failed-build safety).
// Run: node --test tests/workflow/   (./scripts/check.ps1 runs it)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const publishScriptSrc = join(root, 'scripts', 'publish-images.ps1');
const testStampScriptSrc = join(root, 'scripts', 'test-stamp.ps1');
const psExe = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
// Never inherit GIT_DIR / GIT_INDEX_FILE etc.: run from inside a hook, they would point git at the real repo.
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

const DOCKER_STUB_JS = `
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
const logPath = process.env.STUB_DOCKER_LOG;
if (logPath) {
  appendFileSync(logPath, JSON.stringify(args) + '\\n', 'utf8');
}

const matchesService = (envVal, text) => {
  if (!envVal) return false;
  return envVal
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .some((svc) => text.includes(\`dentisys-\${svc}:\`));
};

if (args[0] === 'buildx' && args[1] === 'imagetools' && args[2] === 'inspect') {
  const ref = args[args.length - 1] ?? '';
  if (matchesService(process.env.STUB_DOCKER_FAIL_INSPECT, ref)) {
    process.stderr.write(\`manifest unknown for \${ref}\\n\`);
    process.exit(1);
  }
  process.stdout.write('{"digest":"sha256:abc"}\\n');
  process.exit(0);
}

if (args[0] === 'build') {
  const joined = args.join(' ');
  if (matchesService(process.env.STUB_DOCKER_FAIL_BUILD, joined)) {
    process.stderr.write('simulated docker build failure\\n');
    process.exit(1);
  }
  process.exit(0);
}

process.exit(0);
`;

function createFixture() {
  const workDir = mkdtempSync(join(tmpdir(), 'dentisys-publish-test-'));
  const repo = join(workDir, 'repo');
  const stubDir = join(workDir, 'stub-bin');
  const logFile = join(workDir, 'docker-calls.jsonl');
  mkdirSync(repo, { recursive: true });
  mkdirSync(stubDir, { recursive: true });

  // Create cross-platform docker stub outside repo so git working tree stays clean.
  writeFileSync(join(stubDir, 'docker-stub.mjs'), DOCKER_STUB_JS, 'utf8');
  if (process.platform === 'win32') {
    writeFileSync(
      join(stubDir, 'docker.cmd'),
      `@echo off\r\n"${process.execPath}" "%~dp0docker-stub.mjs" %*\r\n`,
      'utf8',
    );
  } else {
    const dockerSh = join(stubDir, 'docker');
    writeFileSync(
      dockerSh,
      `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/docker-stub.mjs" "$@"\n`,
      'utf8',
    );
    chmodSync(dockerSh, 0o755);
  }

  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', env: baseEnv });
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
  const shortSha = () => git('rev-parse', '--short=12', 'HEAD').toString('utf8').trim();

  const writeStamps = (tree = headTree()) => {
    const dir = join(repo, '.git', 'dentisys-pass');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${tree}.check`), `2026-11-29T00:00:00Z head=${tree}\n`, 'utf8');
    writeFileSync(join(dir, `${tree}.pg`), `2026-11-29T00:00:00Z head=${tree}\n`, 'utf8');
  };

  const ledgerPath = (namespace = 'light505', tag = 'demo') =>
    join(repo, '.git', 'dentisys-publish', `${namespace}-${tag}.sha`);

  const writeLedger = (sha, namespace = 'light505', tag = 'demo') => {
    const p = ledgerPath(namespace, tag);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, `${sha}\n`, 'utf8');
  };

  const readLedger = (namespace = 'light505', tag = 'demo') => {
    const p = ledgerPath(namespace, tag);
    return existsSync(p) ? readFileSync(p, 'utf8').trim() : null;
  };

  const runPublish = (args = [], extraEnv = {}) => {
    if (existsSync(logFile)) {
      rmSync(logFile, { force: true });
    }
    const pathKey = Object.keys(baseEnv).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
    const currentPath = baseEnv[pathKey] ?? '';
    const runEnv = {
      ...baseEnv,
      [pathKey]: `${stubDir}${delimiter}${currentPath}`,
      STUB_DOCKER_LOG: logFile,
      ...extraEnv,
    };
    const res = spawnSync(
      psExe,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(repo, 'scripts', 'publish-images.ps1'), ...args],
      { cwd: repo, encoding: 'utf8', env: runEnv },
    );
    const calls = existsSync(logFile)
      ? readFileSync(logFile, 'utf8')
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
    return {
      status: res.status,
      stdout: res.stdout ?? '',
      stderr: res.stderr ?? '',
      calls,
    };
  };

  // Copy publish-images.ps1 and test-stamp.ps1 into the throwaway repo.
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  copyFileSync(publishScriptSrc, join(repo, 'scripts', 'publish-images.ps1'));
  copyFileSync(testStampScriptSrc, join(repo, 'scripts', 'test-stamp.ps1'));
  git('add', 'scripts/publish-images.ps1', 'scripts/test-stamp.ps1');

  commitFiles(
    {
      Dockerfile: 'FROM scratch AS runtime\n',
      '.dockerignore': '.git\n',
      'backend/a.php': '<?php echo "ok";\n',
      'docker/php/zz-dentisys.ini': 'memory_limit=128M\n',
      'frontend/Dockerfile': 'FROM scratch AS production\n',
      'frontend/.dockerignore': 'node_modules\n',
      'frontend/a.ts': 'export const v = 1;\n',
      'biometric-sidecar/Dockerfile': 'FROM scratch\n',
      'biometric-sidecar/.dockerignore': '__pycache__\n',
      'biometric-sidecar/app.py': 'print("ok")\n',
    },
    'init',
  );
  writeStamps();

  return {
    workDir,
    repo,
    commitFiles,
    shortSha,
    writeStamps,
    writeLedger,
    readLedger,
    runPublish,
    cleanup: () => rmSync(workDir, { recursive: true, force: true }),
  };
}

test('no prior publish ledger (-DryRun) plans BUILD for all 3, invokes no build/push/create, writes no ledger', () => {
  const fx = createFixture();
  try {
    const res = fx.runPublish(['-DryRun']);
    assert.equal(res.status, 0, `publish-images failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
    assert.match(res.stdout, /web\s+BUILD/);
    assert.match(res.stdout, /frontend\s+BUILD/);
    assert.match(res.stdout, /biometric\s+BUILD/);
    assert.doesNotMatch(res.stdout, /RETAG/);

    const mutatingCalls = res.calls.filter(
      (c) => c[0] === 'build' || c[0] === 'push' || (c[0] === 'buildx' && c[2] === 'create'),
    );
    assert.deepEqual(mutatingCalls, []);
    assert.equal(fx.readLedger(), null);
  } finally {
    fx.cleanup();
  }
});

test('only frontend/ changed since last published ledger (-DryRun) plans web=RETAG, frontend=BUILD, biometric=RETAG', () => {
  const fx = createFixture();
  try {
    const prevSha = fx.shortSha();
    fx.writeLedger(prevSha);

    fx.commitFiles({ 'frontend/a.ts': 'export const v = 2;\n' }, 'update frontend');
    fx.writeStamps();

    const res = fx.runPublish(['-DryRun']);
    assert.equal(res.status, 0, `publish-images failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
    assert.match(res.stdout, new RegExp(`web\\s+RETAG from sha-${prevSha}`));
    assert.match(res.stdout, /frontend\s+BUILD/);
    assert.match(res.stdout, new RegExp(`biometric\\s+RETAG from sha-${prevSha}`));
    assert.equal(fx.readLedger(), prevSha);
  } finally {
    fx.cleanup();
  }
});

test('only frontend/ changed full run builds+pushes frontend, retags web+biometric after build, updates ledger', () => {
  const fx = createFixture();
  try {
    const prevSha = fx.shortSha();
    fx.writeLedger(prevSha);

    fx.commitFiles({ 'frontend/a.ts': 'export const v = 2;\n' }, 'update frontend');
    fx.writeStamps();
    const newSha = fx.shortSha();
    assert.notEqual(newSha, prevSha);

    const res = fx.runPublish([]);
    assert.equal(res.status, 0, `publish-images failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);

    const buildCalls = res.calls.filter((c) => c[0] === 'build');
    const pushCalls = res.calls.filter((c) => c[0] === 'push');
    const createCalls = res.calls.filter((c) => c[0] === 'buildx' && c[1] === 'imagetools' && c[2] === 'create');

    // Only frontend is built and pushed.
    assert.equal(buildCalls.length, 1);
    assert.ok(buildCalls[0].includes(`ghcr.io/light505/dentisys-frontend:sha-${newSha}`));
    assert.ok(buildCalls[0].includes('ghcr.io/light505/dentisys-frontend:demo'));

    assert.deepEqual(pushCalls, [
      ['push', `ghcr.io/light505/dentisys-frontend:sha-${newSha}`],
      ['push', 'ghcr.io/light505/dentisys-frontend:demo'],
    ]);

    // web and biometric are retagged via buildx imagetools create.
    assert.deepEqual(createCalls, [
      [
        'buildx', 'imagetools', 'create',
        '-t', `ghcr.io/light505/dentisys-web:sha-${newSha}`,
        '-t', 'ghcr.io/light505/dentisys-web:demo',
        `ghcr.io/light505/dentisys-web:sha-${prevSha}`,
      ],
      [
        'buildx', 'imagetools', 'create',
        '-t', `ghcr.io/light505/dentisys-biometric:sha-${newSha}`,
        '-t', 'ghcr.io/light505/dentisys-biometric:demo',
        `ghcr.io/light505/dentisys-biometric:sha-${prevSha}`,
      ],
    ]);

    // docker build ran BEFORE any push or imagetools create.
    const buildIdx = res.calls.findIndex((c) => c[0] === 'build');
    const firstPushIdx = res.calls.findIndex((c) => c[0] === 'push');
    const firstCreateIdx = res.calls.findIndex((c) => c[0] === 'buildx' && c[2] === 'create');
    assert.ok(buildIdx >= 0 && firstPushIdx > buildIdx && firstCreateIdx > buildIdx);

    // Ledger updated to new 12-char SHA.
    assert.equal(fx.readLedger(), newSha);
  } finally {
    fx.cleanup();
  }
});

test('remote image missing on inspect (-DryRun) falls back to BUILD for biometric while keeping RETAG for web', () => {
  const fx = createFixture();
  try {
    const prevSha = fx.shortSha();
    fx.writeLedger(prevSha);

    fx.commitFiles({ 'frontend/a.ts': 'export const v = 2;\n' }, 'update frontend');
    fx.writeStamps();

    const res = fx.runPublish(['-DryRun'], { STUB_DOCKER_FAIL_INSPECT: 'biometric' });
    assert.equal(res.status, 0, `publish-images failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
    assert.match(res.stdout, new RegExp(`web\\s+RETAG from sha-${prevSha}`));
    assert.match(res.stdout, /frontend\s+BUILD/);
    assert.match(res.stdout, /biometric\s+BUILD \(remote .* not found; falling back to BUILD\)/);
  } finally {
    fx.cleanup();
  }
});

test('-RebuildAll (-DryRun) forces BUILD for all 3 even when ledger exists and nothing changed', () => {
  const fx = createFixture();
  try {
    const sha = fx.shortSha();
    fx.writeLedger(sha);

    const res = fx.runPublish(['-RebuildAll', '-DryRun']);
    assert.equal(res.status, 0, `publish-images failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
    assert.match(res.stdout, /web\s+BUILD/);
    assert.match(res.stdout, /frontend\s+BUILD/);
    assert.match(res.stdout, /biometric\s+BUILD/);
    assert.doesNotMatch(res.stdout, /RETAG/);
  } finally {
    fx.cleanup();
  }
});

test('failed docker build on frontend exits non-zero, skips push and imagetools create, and keeps prior ledger', () => {
  const fx = createFixture();
  try {
    const prevSha = fx.shortSha();
    fx.writeLedger(prevSha);

    fx.commitFiles({ 'frontend/a.ts': 'export const v = 2;\n' }, 'update frontend');
    fx.writeStamps();

    const res = fx.runPublish([], { STUB_DOCKER_FAIL_BUILD: 'frontend' });
    assert.notEqual(res.status, 0, 'Expected non-zero exit when docker build fails');

    const pushCalls = res.calls.filter((c) => c[0] === 'push');
    const createCalls = res.calls.filter((c) => c[0] === 'buildx' && c[2] === 'create');
    assert.deepEqual(pushCalls, []);
    assert.deepEqual(createCalls, []);
    assert.equal(fx.readLedger(), prevSha);
  } finally {
    fx.cleanup();
  }
});
