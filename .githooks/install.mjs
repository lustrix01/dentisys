#!/usr/bin/env node
/**
 * install.mjs - points this clone's git at .githooks/ (pre-commit, commit-msg).
 * Runs from the root package.json "prepare" script, so `npm ci` and `npm install`
 * turn the hooks on. Outside a git checkout it does nothing and never fails the install.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const norm = (p) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));

function currentHooksPath(root) {
  try {
    return execFileSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function chainsGithooks(root) {
  const projectFile = join(root, '.aw', 'project.json');
  if (!existsSync(projectFile)) return false;
  try {
    const project = JSON.parse(readFileSync(projectFile, 'utf8'));
    return Boolean(
      project
      && typeof project.chainHooksDir === 'string'
      && norm(resolve(root, project.chainHooksDir)) === norm(resolve(root, '.githooks')),
    );
  } catch {
    return false;
  }
}

try {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  const current = currentHooksPath(root);
  if (current && existsSync(join(resolve(root, current), 'dispatch.mjs')) && chainsGithooks(root)) {
    console.log(`git hooks: keeping core.hooksPath = ${current} (chains .githooks)`);
  } else {
    execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: root, stdio: 'ignore' });
    console.log('git hooks: core.hooksPath = .githooks');
  }
} catch {
  // not a git checkout, or git is missing: nothing to install
}
