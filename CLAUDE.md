# Project instructions

## Encoding safety (Windows)

This machine has **PowerShell 7** (`pwsh`) and **Windows PowerShell 5.1**
(`powershell.exe`). They behave differently; use the right one:

- `pwsh` 7 is safe: `Set-Content`/`Out-File -Encoding utf8`, default encodings and
  `>` redirection all write UTF-8 **without BOM**.
- `powershell` / `powershell.exe` (5.1) is unsafe for file writes: `-Encoding utf8`
  adds a UTF-8 BOM, no `-Encoding` means ANSI (mojibake for `ñ`, `é`, `—`, `·`), and
  `>` / `*>` writes UTF-16LE.
- Do not invoke `powershell.exe` for writes. Use `pwsh`, the `Write`/`Edit` tools
  (UTF-8 no BOM), or `.NET`/Node:
  - `[System.IO.File]::WriteAllText($path, $text, [System.Text.UTF8Encoding]::new($false))`
  - `fs.writeFileSync(path, text, 'utf8')`
- Never `-Encoding utf8BOM`. Never write project text files through a 5.1 `>` redirect.

Existing BOMs are committed in this repo (source files and `.env`); do not add more.
`.env`/JSON/YAML are highest risk because parsers may not strip a BOM.

Guards: a `pre-commit` hook in `.githooks/` blocks commits that introduce BOM /
UTF-16 / mojibake / invalid UTF-8 text and then runs `git diff --cached --check`
(whitespace errors, conflict markers), and a `PreToolUse` hook in
`.claude/settings.json` refuses the 5.1 write commands above before they run.
After editing config files, `node .githooks/check-staged-encoding.mjs` verifies the
staged content (run `git add` first).
A `commit-msg` hook in `.githooks/` (rules in `check-commit-msg.mjs`) refuses:
- any AI trailer (`Co-Authored-By: Claude`, `Claude-Session:`, "Generated with Claude Code");
- a `fix:` commit that stages no test file and has no `Test: none - <reason>` line;
- a `feat:` commit with no backlog or spec id in the subject (`(13.3)`, `(GRA-03)`) and
  no `Contract: <where>` line;
- a commit that changes `frontend/src` .tsx/.css files outside tests without a
  `Demo: <artifact link>` or `Demo: none - <reason>` line;
- a commit that stages `spec.md` without a `Spec-approved: <date>` line.

Merge, revert, fixup and squash commits skip all but the trailer rule.
A message-only amend (nothing staged) skips the `fix:` test check; an amend that adds
files to a `fix:` commit whose test is already in it needs `Test: none - test is in the
amended commit`. `npm ci` turns the
hooks on in a clone (`node .githooks/install.mjs` does the same alone). In Claude
sessions, a `PreToolUse` hook (`.claude/hooks/guard-no-verify.mjs`) refuses
`--no-verify`, `git commit -n`, `git -c core.hooksPath=…` and changes to
`core.hooksPath`; only the Owner bypasses a hook, from their own terminal.

## Kinds of work

Find the row for the task and follow its routine. When several rows match, follow
each; the heavier routine wins (a bug fix that changes the screen also follows the UI
row). The checks are defined in `AGENTS.md` "Validation".

Until the Owner says the capstone paper is updated, every `feat`, `fix`, `refactor`,
`perf` or migration commit adds its row to `docs/paper-updates.md` in the same commit
(Owner ruling 2026-12-07).

| Work | Routine | Checks before commit |
|---|---|---|
| Trivial edit: typo, one file, ≲20 lines, no new logic | Edit and commit. | `npx tsc -b` in `frontend/`, or `git diff --check` for text |
| Bug fix | "Fixing bugs" below. | the reproducing test, then `./scripts/check.ps1` |
| How a screen looks: wording, colour, spacing, layout, a new control | `ui-fix-demo` skill; its Route C is the short path for small text, colour or spacing changes. | the skill's demo and design review, then `./scripts/check.ps1` |
| Feature or behaviour change | `feature` skill: contract first, and the Owner runs `/grill-me` on it before any code unless the Owner waives it for that feature; a demo when anything is visible, build, tests, then the real built screens before commit. | focused tests, then `./scripts/check.ps1` |
| Spec decision | `AGENTS.md` "Product specification": propose the exact line; edit `spec.md` only after the Owner's OK, in the same commit as the change. | as for the change |
| Database migration | `database/README.md` "Migration rules": a new ordered `NNN_description.sql`, never an edit to an applied one. It must keep working with the previous images, because a rollback ships images only; the demo runs it (release step 4) before the code that needs it. | `./scripts/check-postgres.ps1`; release step 4 runs it on the demo |
| Dependency, Dockerfile or Compose change | | `docker compose config --quiet`, build the service, `./scripts/check-postgres.ps1` |
| Performance | Measure with `scripts/benchmark.ps1` ([docs/benchmark.md](docs/benchmark.md)) before and after. | as for the code it touches |
| Tests only | | `npx tsc -b` and the changed tests |
| Docs only | Edit current docs in place; dated records go to `docs/archive/`. | `./scripts/check.ps1 -DocsOnly` (`git diff --check` and the documentation contract, ~25 s; carries a prior `check.ps1` pass forward only when every file changed since that pass is under `docs/`, `spec.md`, `README.md`, `AGENTS.md`, `CLAUDE.md` or `GEMINI.md` (`scripts/test-stamp.ps1` `$CheckDocPaths`); `.env*.example`, `.claude/` and `.agents/` need the full `check.ps1`) |
| A colleague's branch | `colleague-merge` skill. | as the skill says |
| Whole-app user audit | `user-walkthrough-audit` skill. | as the skill says |
| Release to demo, then production (a production hotfix too) | [docs/release-guide.md](docs/release-guide.md). | the scripts refuse a commit that has not passed the checks |
| Workflow: skills, hooks, scripts and these instruction files | When a project skill or script falls short, fix it in the same task instead of working around it, test it once on a real case, and commit it as `chore(workflow)`. | none beyond the `pre-commit` hook (encoding check and `git diff --cached --check` on every commit); run `git diff --check` yourself only before a commit can be made |

## Cross-agent lessons inbox

Owner ruling (2026-11-30): Neon owns `.agents/rules/` and `.agents/skills/`; Claude owns
`CLAUDE.md`, `CLAUDE.local.md` and `.claude/`. Neither edits the other's rule or skill files.
- Never edit `.agents/rules/` or `.agents/skills/`. Append each new Owner-approved lesson
  for Neon to `## Pending` in `.agents/inbox/for-neon.md`: date, source commit or file,
  lesson, evidence, caveats.
- At session start, read `## Pending` in `.agents/inbox/for-claude.md`; if it is empty, do
  nothing. For each entry, Adopt or Adapt it into Claude's files, or Reject it only after
  verifying it yourself: run the command or check, or cite the exact script, hook or file
  lines, and search every `.claude/` skill and agent for contradictions. A reject gets a
  one-line proof row in `## Verified rejects`. Then remove the entry from `## Pending`, and
  commit the changes as `chore(workflow)`.
- A lesson, in either direction, passes 4 checks (Owner ruling 2026-12-02): (1) enforce it
  in code, `.githooks/`, a script or a fast contract test before writing prose, and delete
  the prose once a test enforces it; (2) a measurable quality or speed gain; (3) still true
  on `HEAD` and specific to DentiSys (no fixed bugs, no generic SQL/React/Git basics);
  (4) each added line prunes one it makes redundant.

## Running tests

Owner ruling (2026-11-18): never fix failures one run at a time.
- Run new or changed tests yourself before handing them to a gate, and make a worker
  that writes tests run them too.
- When a suite stops at its first failure (`tests/database/postgres_integration_test.php`
  under `check-postgres.ps1`: `$env:INTEGRATION_CONTINUE_ON_FAIL = '1'`), switch it to record every failure for that run, read
  the whole list, fix everything in one pass, then run the normal gate once to confirm.
  Keep it on for every retry until no failure is left (or retry the one file in the
  running container with `docker compose exec web php ...`); only the confirming run
  goes without it.
- While fixing one included file of that suite (e.g. a failing test written before the
  fix), run `check-postgres.ps1 -Only <name>` (`grade_change` for
  `tests/database/grade_change_integration.php`): the same fresh stack, the PHP suite up to
  and including that file (earlier files run too, as its setup), no smoke or live
  Playwright, and no pass stamp; about 2 minutes instead of 10. Never use it as the
  gate: the full run still confirms before any commit.

Order of a gate run (Owner ruling 2026-11-30):
1. `docker info --format '{{.ServerVersion}}'` first. If Docker is down, finish all work
   that needs no Docker and list the gates not run in the report; do not wait.
2. Fast sweep before any slow gate: `npx tsc -b` and `npm test` in `frontend/`; `php -l`,
   every `tests/backend/*_test.php`, `tests/database/academic_notifications_migration_test.php`
   and the documentation contract in one `docker compose run --rm --no-deps ... web sh -lc`
   call with the same five read-only mounts and the same `$phpChecksScript` as `check.ps1`
   (`xargs -0 -n1 -P4`; without the `frontend` mount, contract tests that read `frontend/src`
   skip those checks and still pass); each new or changed mocked spec with
   `scripts/test-e2e.ps1 e2e/<spec>.spec.ts` (port 15174, `--strictPort`: one e2e run at a
   time; `E2E_USE_DIST=1` only right after a `frontend` build of the current edits).
   An `e2e/live/`-only change needs only `check-postgres.ps1`: the last `check.ps1` pass
   carries forward (`$CheckIgnoredPaths` in `scripts/test-stamp.ps1`).
3. Run the gates on the final uncommitted files, with no stray untracked files (the
   stamp hashes the working tree, untracked files included): `check-postgres.ps1` first
   when it is needed, then `check.ps1`. A failure is fixed before anything is committed.
4. Commit exactly those files, then confirm `.git/dentisys-pass/` holds the stamps for
   `HEAD^{tree}`.
- A Playwright failure in `check-postgres.ps1`: read
  `test-results/e2e-live/<case>/error-context.md` (and its `trace.zip`) before any rerun;
  never rerun a 10-minute gate hoping it was a flake. Mocked runs write to
  `test-results/e2e-mocked/`.

## Fixing bugs

A bug is fixed only when a test proves it, not when the code looks right.
1. Check the expected behaviour in `spec.md` first. If the fix changes a decision,
   update `spec.md` in the same commit (with the Owner's OK).
2. Typo, wording and CSS-only bugs skip to step 4: a visual check on the demo is
   enough. For every other bug, reproduce it with a test that fails, at the layer that
   broke: a unit test for logic, `tests/backend` or `tests/database` for server and
   database bugs, `e2e/live/` (real backend) for flows. Never prove a server or
   database bug with the mocked `e2e/*.spec.ts` suite: it fakes the server. If it
   cannot be reproduced, say so and ask; do not fix a guess.
3. Fix it; the same test must now pass. Keep the test.
4. Say "fixed on demo, not yet on production" only after the reporter's exact steps
   pass on the demo site, and name the sha that was checked. Before that, say "fixed in
   code". When the demo cannot reproduce it (real user data, a real camera), say
   "verified on demo except <what>; needs the Owner's check on production". Add the fix
   to the "awaiting promotion" line of the `dentisys-current-state` memory note.
5. After the Owner promotes a sha, remind the Owner to tell the reporter of each fix on
   that line, then clear those entries.

## Git

- Commit when the work is validated and, for anything visible, approved by the Owner.
  Ask before every push. "Push" means push, publish to the demo, test it, then ask:
  merge into the base branch or keep working ([docs/release-guide.md](docs/release-guide.md)
  "Branches and batched promotion"); "push only" means push alone. Never force-push,
  and never switch or merge branches without asking.
- Commits carry no AI trailers (`Co-Authored-By: Claude…`, `Claude-Session: …`,
  "Generated with Claude Code"); in the Owner's sessions they are authored as Light505.
  The hook checks only new commits: a colleague's or cloud session's branch is checked
  before it is merged (`colleague-merge` step 1).
- Don't touch files the Owner has modified but not committed unless the task needs them.
