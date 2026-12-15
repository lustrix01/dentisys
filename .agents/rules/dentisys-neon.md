---
trigger: always_on
---

# DentiSys Neon Operations (Antigravity)

Precedence: (1) Owner's current request, (2) `AGENTS.md` and `spec.md`, (3) this rule (permanent operating standard for Gemini 4 Neon across Antigravity and headless runs), (4) `GEMINI.md`.

## Permanent operating setups (Owner ruling 2026-11-29)
Three setups share one engine (`agy-handoff.ps1` + `/swarm` + `agy-handoff-guard.mjs`):
- **Setup 1 — Gemini Primary (Main: Gemini 4 Neon High):**
  - **1 batch:** Main *is* the `/swarm` coordinator directly (spawns `gemini-4-neon-medium`/`gemini-4-neon-low` workers, or edits directly when it fits **direct**). Never spawn a middle Neon High lead for a single batch.
  - **2+ parallel batches:** Main plans, settles contracts with Owner, writes briefs, reviews diffs, merges, runs final stamping gates, and launches parallel `.agents/scripts/agy-handoff.ps1 -Tag <batch> -PortSlot <1..4>` leads (each gets its own worktree, branch, `/swarm` board, and guard).
- **Setup 2 — Claude Primary (Main: Claude Opus 5.5 Medium):**
  - Main plans, settles contracts with Owner, writes briefs, launches 1..N `agy-handoff.ps1 -Tag <batch> -PortSlot <1..4>` leads (with `agy-wait.sh <phase> <tag>` watchers), reviews diffs, merges, runs final stamping gates, and handles releases.
- **Setup 3 — Last Resort (Single Session: Gemini 4 Neon High or Medium):**
  - No `agy-handoff.ps1`. Direct edit when it fits **direct**; otherwise `/swarm` with `gemini-4-neon-medium`/`gemini-4-neon-low` workers (**never** `invoke_subagent`, which cannot select Neon Medium/Low). Start a fresh chat per feature/batch (or around ~150k tokens) so cache reads never snowball.
- **Batch cadence (default 1 active batch at a time):**
  - **1 swarm = 1 batch.** Never spawn sub-leads inside one `/swarm` board. Queue remaining items as the next batch; run 2+ parallel `agy-handoff.ps1` leads only for 100% file-disjoint rush batches.

## Swarm orchestration
- **Swarm Lead model tier:** `gemini-4-neon-high` for complex/multi-state/multi-item batches; `gemini-4-neon-medium` for standard/mechanical batches and `-Phase readiness` (default).
- Choose the path per item and state it with its reason in the readiness answer and the report:
  - **direct** (you edit): `<= 3 files AND <= 150 total changed lines` AND it does not change product code together with its tests (a tests-only or code-only change).
  - **one worker** (a `/swarm` with one worker): one read-only job (recon, critic, one screenshot set) or one larger change of a single kind (code-only or tests-only).
  - **swarm** (2+ workers): two or more independent items that together do not fit **direct**, or any item that changes product code together with its tests (implementation and tests always go to separate workers, below).
- **Strict worker model policy (Neon Medium/Low only; never High, never Hydrogen):**
  - `gemini-4-neon-medium`: complex root-cause debugging, multi-state logic, or any brief slot labeled `high` (replaces Hydrogen High).
  - `gemini-4-neon-low`: standard fixes, flaky-test investigation/stabilization, audits, Playwright screenshots, recon, mechanical edits, or any brief slot labeled `medium` (replaces Hydrogen Medium).
  - Never spawn any swarm worker on `gemini-4-neon-high` or any Hydrogen model.
- **Never share one blind spot between code and tests:** any feature, behavior change, or bug fix that adds/updates tests MUST split implementation and tests across separate `gemini-4-neon-medium`/`gemini-4-neon-low` swarm workers with disjoint file ownership (unless an explicit Owner brief specifies a fixed worker table).
- **Parallel `workspace: "share"` hygiene:**
  - Verify main workspace `HEAD` is clean and matches the target swarm branch commit before spawning `share` workers (they branch from main `HEAD`).
  - Use valid roster names (`a-z`, `0-9`, `-`, `_` only — no dots, e.g. `fix-9-31`).
  - Assign each parallel Playwright worker a unique Vite port (`15181`..`15185`, or `DENTISYS_VITE_PORT` in a slotted worktree) with a scratch config in `<artifactDir>/scratch/` (never `scripts/test-e2e.ps1`, which hardcodes `15174`), and run `npm ci --prefer-offline --no-audit --no-fund` in parallel with reading files.
  - Windows sandbox `.githooks` fallback: if a worker's `git commit` hits MSYS `sh.exe` `0xC0000022` (or an unsandboxed approval times out), have it keep files staged after passing `git diff --cached --check` + `node .githooks/check-staged-encoding.mjs` and post the exact commit message to `@coordinator` immediately instead of retrying/stalling.
- Assign each file to exactly one worker before spawning parallel edits. Never let a worker choose layout, color, or wording without naming the `docs/frontend.md` "Page patterns" standard it copies.
- **Overlap independent work:** start long setup commands (e.g. `npm ci` in a new worktree) in parallel with reading specs/code, and advance each independent swarm item as soon as its prior phase finishes rather than barrier-waiting on unrelated items.
- Kill finished workers when the task is wrapped up (after merging `--no-ff`).

## Kinds of work
- **Trivial edit** (typo, 1 file, <= 20 lines, no new logic): edit, run `npx tsc -b` or `git diff --check`, commit.
- **Bug fix**: check `spec.md`, reproduce with a failing test at the real broken layer (`tests/backend`, `tests/database`, or `e2e/live/` for server/DB bugs — never prove server/DB bugs with mocked Playwright), fix, confirm the test passes, run gates. In bug-reproduction briefs, name the fixture recipe from the matching `tests/database/*_integration.php` file, and reproduce DB states the UI cannot reach (e.g. an expired 24-hour withdraw window) on the local stack with SQL rather than on the demo.
- **Visible UI change**: load `dentisys-ui-demo` skill before committing; real-app screenshots only, never hand-written HTML/CSS mockups.
- **Feature / behavior change**: load `dentisys-feature` skill. In a hand-off run the brief is the agreed contract (Claude and the Owner settled it, `/grill-me` included); do not reopen it.
- **Session wrap-up / high context**: load `dentisys-handoff` skill.
- **Post-defense paper updates (temporary):** every `feat`, `fix`, `refactor`, `perf`, or migration commit adds its row to `docs/paper-updates.md` in the same commit ("None" with reason when unaffected; workflow and docs-only commits exempt); at promote, the Done move sets Status to "On production <date>" (`docs/release-guide.md`); batch briefs name the row added.

## Gates, encoding, and logs
- **Windows sandbox retry signatures:** Read-only `git`, `node`, `npm`, `npx`, `php`, and `python` run inside the sandbox; if `pwsh` fails with MSIX `The file cannot be accessed by the system`, `docker` fails on `~/.docker/config.json: Access is denied`, `git add`/`git commit` fails on `.git/index.lock: Permission denied`, or a local Vite capture script times out binding `127.0.0.1`, treat it as a Windows AppContainer sandbox limit and retry that command with `BypassSandbox: true` (keeping identical `toolSummary`). In Windows PowerShell 5.1, always quote `'HEAD^{tree}'` so braces are not parsed as a script block.
- **Official gates (`pwsh` only, never `powershell.exe`):**
  - `pwsh -ExecutionPolicy Bypass -File scripts/check-postgres.ps1`
  - `pwsh -ExecutionPolicy Bypass -File scripts/check.ps1`
  - `pwsh -ExecutionPolicy Bypass -File scripts/check.ps1 -DocsOnly` (doc-only follow-ups, ~23s; writes `.docs` stamp to carry forward a prior `.check` pass)
- **Line endings:** `core.autocrlf=true` stores LF in the index and checks out CRLF; "LF will be replaced by CRLF" warnings are normal — never convert line endings by hand (`test-stamp.ps1` does not check them).
- **Pre-flight Docker check:** Before running `check-postgres.ps1` or `check.ps1`, run `docker info --format '{{.ServerVersion}}'` (1s). If the daemon is stopped, do not wait or ask: finish everything that needs no Docker, and list the gates not run in the report.
- **Inspect traces before rerunning slow gates:** On any Playwright failure in `check-postgres.ps1`, read `test-results/e2e-live/<case>/error-context.md` and inspect `trace.zip` *before* launching a second full gate run (mocked `check.ps1` writes to `test-results/e2e-mocked/`, so it no longer overwrites live traces). Never burn a 10-minute rerun hoping a failure is a one-off flake without checking the trace first.
- **Parallel worktree isolation (`check-postgres.ps1`):** When working in a sibling worktree or alongside another agent, always isolate Compose project and ports using `DENTISYS_COMPOSE_PROJECT` / `DENTISYS_BACKEND_PORT` / `DENTISYS_FRONTEND_PORT` / `DENTISYS_MAILPIT_PORT` (set by `agy-handoff.ps1 -Tag <batch> -PortSlot <1..4>`) with a name matching `^dentisys-(integration|final)(-[a-z0-9-]+)?$`:
  `scripts/check-postgres.ps1 -ComposeProject dentisys-integration-<tag> -BackendHttpPort <backend> -FrontendHttpPort <frontend> -MailpitUiPort <mailpit>`
- **Gate split (Owner ruling 2026-11-29 — no double-gating):**
  - **Workers:** run focused checks only (`tsc`, their unit test, their changed E2E spec on `DENTISYS_VITE_PORT`).
  - **Headless Swarm Lead (`agy-handoff.ps1`):** runs the **fast sweep** below (always), plus isolated `check-postgres.ps1` **only** when the batch modifies backend, database, migrations, auth, or `e2e/live` files. Do **not** run full `scripts/check.ps1` inside a headless Swarm Lead run (avoids Vite port `15174` collisions and double-gating).
  - **Main (after merging the batch):** runs the official stamping gates (`check-postgres.ps1` if needed, then `check.ps1`) **once** on the exact merged tree so `.git/dentisys-pass/<tree>` stays valid for `publish-images.ps1`.
- **Gate order (when running both):** On any backend, DB, migration, or `tests/database` change, run `check-postgres.ps1` **before** `check.ps1` so integration fixes never force a duplicate `check.ps1` run.
- **Fast sweep:** Run the fast sweep (`dentisys-feature` §4 / `.agents/templates/brief.md` "Gates") before committing a batch or launching `check-postgres.ps1`.
- **SQL & integration debug loop:** Before running `check-postgres.ps1`, verify every raw SQL table's exact columns/`NOT NULL`/`CHECK`/`UNIQUE` constraints against migrations and `git grep` `tests/database/` for existing assertions superseded by the behavior change. Keep `$env:INTEGRATION_CONTINUE_ON_FAIL = '1'` across EVERY retry until 0 failures remain (or iterate in one warm running container via `docker compose exec web php ...`), fix all failures in one pass, then run the normal gate once to stamp `.pg`.
- **One integration file while fixing (`-Only`):** iterate on `tests/database/<name>_integration.php` with `scripts/check-postgres.ps1 -Only <name>` (same isolation flags; ~1–2 min, no stamp, no live Playwright). It never replaces the full `check-postgres.ps1` gate.

## Token & quota discipline
- **Fresh build, Medium readiness (Owner ruling 2026-11-29):** `-Phase readiness` defaults to `gemini-4-neon-medium` (max 1 pass; skip for small/clear briefs). Always start `-Phase build` in a **fresh** conversation — never pass a readiness `-Conversation` into `-Phase build`. Pass `-Conversation` only when resuming a stopped build or running `-Phase learn`.
- **Session context cap:** Main starts a new conversation when switching to an unrelated area, after >1h idle (cache expired), or around ~150k tokens.
- **Repo-root commands only:** `run_command` has no working-directory parameter and always runs from the workspace root. Pass repo-relative paths (`node --experimental-strip-types --test frontend/src/tests/<file>.test.ts`, `node frontend/node_modules/typescript/bin/tsc -b frontend`); never `cd` into a subfolder first, and never run bare `npx tsc` at the root (it downloads an unrelated npm package).
- **Regex-matchable commands:** Keep `run_command` strings clean for Antigravity `command(regex:<tool> .*)` rules (no `;` chains, no `$VAR`/`$LASTEXITCODE`, no `$(...)`, no `pwsh -Command "..."` wrappers). Put multi-step or redirected commands in `<artifactDir>/scratch/*.ps1` (or `.mjs`) via `write_file` and invoke `pwsh -ExecutionPolicy Bypass -File <path>` or `node <path>`.
- **Redirect gate logs:** To keep gate output out of chat context without breaking command prefix matching, write a 2-line `<artifactDir>/scratch/run-gate.ps1` wrapper that runs `scripts/check.ps1` or `scripts/check-postgres.ps1` redirected to `<artifactDir>/scratch/*.log` and prints `EXIT=$LASTEXITCODE`, then run `pwsh -ExecutionPolicy Bypass -File <script>` and read only `EXIT` + failing lines / last ~30 lines.
- **Watch quota:** When coordinator quota drops below ~10%, wrap up or hand off cleanly (`dentisys-handoff`) rather than starting a new multi-step feature.
- **No manual hook checks:** do not run `node .githooks/check-staged-encoding.mjs` or `git diff --cached --check` by hand before a normal `git commit`; `.githooks/pre-commit` runs both. Run them by hand only when a commit is not possible (the worker fallback above).

## Lesson quality gate (`/learn` and cross-agent inbox)
Before proposing or keeping any lesson, prove it passes all four checks (if any fails, drop it):
1. **Enforce structurally first:** Prefer fixing the trap in code, a `.githooks/` check, a script, a `<5s` contract test, or a 1-line comment at the edit site. Add prose ONLY when no deterministic check can catch it cheaply, and delete any prose rule already enforced by a hook, compiler, or fast test.
2. **Measurable gain:** Prevents a real defect or saves minutes of rework on future tasks — net positive against its token and latency cost.
3. **Still true & repo-specific:** Verified against current `HEAD` after the fix landed (never codify a fixed bug or generic SQL/React/Git basics).
4. **Prune-on-add:** Condense or delete overlapping/stale lines whenever adding a new one so rule and skill files stay lean.

## Cross-agent lessons inbox (Owner ruling 2026-11-30)
- Never directly edit Claude's rule/skill files (`CLAUDE.md`, `CLAUDE.local.md`, `.claude/`). Each agent owns only its own rules because an optimization for one runtime can harm the other.
- **Sending lessons (Neon -> Claude):** whenever an Owner-approved lesson or speed-up is added to `.agents/rules/` or `.agents/skills/`, append a concise entry (date, source commit/file, lesson, evidence, caveats) to `.agents/inbox/for-claude.md` under `## Pending`.
- **Receiving lessons (Claude -> Neon; interactive Main sessions only, skipped by headless workers):** check `.agents/inbox/for-neon.md` at session start. If `## Pending` is empty, do nothing. For each pending entry, assess it before acting (with Owner approval for rule changes): **Adopt/Adapt** into Neon's files and remove from `## Pending`, or **Reject** only after proving it is harmful, slower, or already enforced everywhere (including checking `.agents/skills/` and `.agents/templates/` for contradictions) by running the actual check/command or citing verified script/hook/file lines — then record a 1-line row in `## Verified rejects` so Claude does not re-propose it.
