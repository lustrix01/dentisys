---
trigger: always_on
---

# DentiSys Neon Operations (Antigravity)

Precedence: (1) Owner's current request, (2) `AGENTS.md` and `spec.md`, (3) this rule (permanent operating standard for Gemini 4 Neon across Antigravity and headless runs), (4) `GEMINI.md`.

## Permanent operating setups (Owner ruling 2026-11-29)
Three setups share one engine (`agy-handoff.ps1` + `/swarm` + `agy-handoff-guard.mjs`):
- **Setup 1 — Gemini Primary (Main: Gemini 4 Neon High):**
  - **1 batch:** Main *is* the `/swarm` coordinator directly (spawns `gemini-4-neon-medium`/`gemini-4-neon-low` workers, or edits directly when it fits **direct**). Never spawn a middle Neon High lead for a single batch.
  - **2+ parallel batches:** Main stays light (plans, settles contracts with Owner, writes briefs, reviews diffs, merges, runs final stamping gates) and launches parallel `.agents/scripts/agy-handoff.ps1 -Tag <batch> -PortSlot <1..4>` leads in background tasks — one worktree, branch, isolated `/swarm` board, and guard hook per batch.
- **Setup 2 — Claude Primary (Main: Claude Opus 5.5 Medium):**
  - Main plans, settles contracts with Owner, writes briefs, launches 1..N `agy-handoff.ps1 -Tag <batch> -PortSlot <1..4>` leads (with `agy-wait.sh <phase> <tag>` watchers), reviews diffs, merges, runs final stamping gates, and handles releases.
- **Setup 3 — Last Resort (Single Session: Gemini 4 Neon High or Medium):**
  - No `agy-handoff.ps1`. Direct edit when it fits **direct**; otherwise `/swarm` with `gemini-4-neon-medium`/`gemini-4-neon-low` workers (**never** `invoke_subagent`, which cannot select Neon Medium/Low). Start a fresh chat per feature/batch (or around ~150k tokens) so cache reads never snowball.
- **Batch cadence (default 1 active batch at a time):**
  - **1 swarm = 1 batch.** Never spawn sub-leads inside a single shared `/swarm` board (shared posts bloat every worker's context).
  - Default to **1 active batch at a time** and queue remaining items as the next immediate batch. Launch 2+ parallel `agy-handoff.ps1 -Tag <batch> -PortSlot <1..4>` leads only for rush batches whose files are 100% disjoint (each gets its own isolated worktree and `/swarm` board).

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

## Gates, encoding, and logs
- **Windows sandbox retry signatures:** Read-only `git`, `node`, `npm`, `npx`, `php`, and `python` run inside the sandbox; if `pwsh` fails with MSIX `The file cannot be accessed by the system`, `docker` fails on `~/.docker/config.json: Access is denied`, `git add`/`git commit` fails on `.git/index.lock: Permission denied`, or a local Vite capture script times out binding `127.0.0.1`, treat it as a Windows AppContainer sandbox limit and retry that command with `BypassSandbox: true` (keeping identical `toolSummary`). In Windows PowerShell 5.1, always quote `'HEAD^{tree}'` so braces are not parsed as a script block.
- Never use Windows PowerShell 5.1 (`powershell.exe`) for file writes or gate stamp writes. Use native `write_file`/`edit_file` (UTF-8 no BOM, preserve CRLF) and run official gates with `pwsh`:
- **Line endings:** this repo has `core.autocrlf=true`: the index stores LF and checkout writes CRLF, so a new file written with LF is stored correctly. "LF will be replaced by CRLF" warnings are normal; never convert line endings by hand (`test-stamp.ps1` does not check them).
  - `pwsh -ExecutionPolicy Bypass -File scripts/check-postgres.ps1`
  - `pwsh -ExecutionPolicy Bypass -File scripts/check.ps1`
  - `pwsh -ExecutionPolicy Bypass -File scripts/check.ps1 -DocsOnly` (doc-only follow-ups, ~23s; writes `.docs` stamp to carry forward a prior `.check` pass)
- **Pre-flight Docker check:** Before running `check-postgres.ps1` or `check.ps1`, run `docker info --format '{{.ServerVersion}}'` (1s). If the daemon is stopped, do not wait or ask: finish everything that needs no Docker, and list the gates not run in the report.
- **Inspect traces before rerunning slow gates:** On any Playwright failure in `check-postgres.ps1`, read `test-results/e2e-live/<case>/error-context.md` and inspect `trace.zip` *before* launching a second full gate run (mocked `check.ps1` writes to `test-results/e2e-mocked/`, so it no longer overwrites live traces). Never burn a 10-minute rerun hoping a failure is a one-off flake without checking the trace first.
- **Parallel worktree isolation (`check-postgres.ps1`):** When working in a sibling worktree or alongside another agent, always isolate Compose project and ports using `DENTISYS_COMPOSE_PROJECT` / `DENTISYS_BACKEND_PORT` / `DENTISYS_FRONTEND_PORT` / `DENTISYS_MAILPIT_PORT` (set by `agy-handoff.ps1 -Tag <batch> -PortSlot <1..4>`) with a name matching `^dentisys-(integration|final)(-[a-z0-9-]+)?$`:
  `scripts/check-postgres.ps1 -ComposeProject dentisys-integration-<tag> -BackendHttpPort <backend> -FrontendHttpPort <frontend> -MailpitUiPort <mailpit>`
- **Gate split (Owner ruling 2026-11-29 — no double-gating):**
  - **Workers:** run focused checks only (`tsc`, their unit test, their changed E2E spec on `DENTISYS_VITE_PORT`).
  - **Headless Swarm Lead (`agy-handoff.ps1`):** runs the **fast sweep** below (always), plus isolated `check-postgres.ps1` **only** when the batch modifies backend, database, migrations, auth, or `e2e/live` files. Do **not** run full `scripts/check.ps1` inside a headless Swarm Lead run (avoids Vite port `15174` collisions and double-gating).
  - **Main (after merging the batch):** runs the official stamping gates (`check-postgres.ps1` if needed, then `check.ps1`) **once** on the exact merged tree so `.git/dentisys-pass/<tree>` stays valid for `publish-images.ps1`.
- **Gate order (when running both):** On any backend, DB, migration, or `tests/database` change, run `check-postgres.ps1` **before** `check.ps1` so integration fixes never force a duplicate `check.ps1` run.
- **Fast sweep (mandatory before committing a batch or launching `check-postgres.ps1`):** Run in one pass: (1) check UTF-8 without BOM on changed files (no line-ending work: see "Line endings" above), (2) `php -l` + **every** `tests/backend/*_test.php` inside `docker compose run --rm --no-deps` on `web` with the same four `:ro` mounts as `scripts/check.ps1` (`tests`, `docs`, `database`, `frontend`; native Windows PHP lacks `intl` for `password_change_test.php`, and reads outside those mounts like `spec.md` or `biometric-sidecar/` must guard with `file_exists(...)`), (3) `php tests/documentation/doc_contract_test.php`, (4) `tsc` + `npm test` in `frontend/`, and (5) any new/edited mocked E2E spec using a unique Vite port (`DENTISYS_VITE_PORT` or `15181`..`15185`; use `scripts/test-e2e.ps1` only when no other E2E run is active).
- **SQL & integration debug loop:** Before running `check-postgres.ps1`, verify every raw SQL table's exact columns/`NOT NULL`/`CHECK`/`UNIQUE` constraints against migrations and `git grep` `tests/database/` for existing assertions superseded by the behavior change. Keep `$env:INTEGRATION_CONTINUE_ON_FAIL = '1'` across EVERY retry until 0 failures remain (or iterate in one warm running container via `docker compose exec web php ...`), fix all failures in one pass, then run the normal gate once to stamp `.pg`.
- **One integration file while fixing (`-Only`):** while writing or fixing a `tests/database/<name>_integration.php` check, iterate with `scripts/check-postgres.ps1 -Only <name>` (same isolation flags as above; with `$env:INTEGRATION_CONTINUE_ON_FAIL = '1'` when you want every failure): a fresh stack, the PHP suite up to and including that file, no smoke or live Playwright, about 1–2 minutes instead of 10. It writes no stamp and never counts as the gate: the full `check-postgres.ps1` still runs once on the final files. A name with no stop point exits 1; add `integration_only_after('<name>')` after its `require`.

## Token & quota discipline
- **Fresh build, Medium readiness (Owner ruling 2026-11-29):** `-Phase readiness` defaults to `gemini-4-neon-medium` (max 1 pass; skip for small/clear briefs). Always start `-Phase build` in a **fresh** conversation — never pass a readiness `-Conversation` into `-Phase build`. Pass `-Conversation` only when resuming a stopped build or running `-Phase learn`.
- **Session context cap:** Main starts a new conversation when switching to an unrelated area, after >1h idle (cache expired), or around ~150k tokens.
- **Repo-root commands only:** `run_command` has no working-directory parameter and always runs from the workspace root. Pass repo-relative paths (`node --experimental-strip-types --test frontend/src/tests/<file>.test.ts`, `node frontend/node_modules/typescript/bin/tsc -b frontend`); never `cd` into a subfolder first, and never run bare `npx tsc` at the root (it downloads an unrelated npm package).
- **Regex-matchable commands (avoid permission re-prompts):** Keep `run_command` strings clean for Antigravity `command(regex:<tool> .*)` rules (no `;` chains, no `$VAR`/`$LASTEXITCODE`, no `$(...)`, and no `pwsh -Command "..."` wrappers). Write multi-step or redirected commands into `<artifactDir>/scratch/*.ps1` (or `.mjs`) via `write_file` and invoke `pwsh -ExecutionPolicy Bypass -File <path>` or `node <path>`. Note on Windows PowerShell: `unsandboxed(...)` is deprecated, bare `command(<tool>)` and `command(<tool> *)` do not match arguments, both allowlist and denylist need `command(regex:...)` (e.g. `command(regex:git push($| .*))`), and external `settings.json` edits require restarting `agy`.
- **Redirect gate logs:** To keep gate output out of chat context without breaking command prefix matching, write a 2-line `<artifactDir>/scratch/run-gate.ps1` wrapper that runs `scripts/check.ps1` or `scripts/check-postgres.ps1` redirected to `<artifactDir>/scratch/*.log` and prints `EXIT=$LASTEXITCODE`, then run `pwsh -ExecutionPolicy Bypass -File <script>` and read only `EXIT` + failing lines / last ~30 lines.
- **Limit multimodal PNGs in coordinator:** Have the `gemini-4-neon-low` demo worker open and verify **every** PNG via `read_file` with exact `scrollWidth <= innerWidth` metrics; coordinator opens only the 4–6 highest-risk PNGs (mobile 393, modals, primary After screens).
- **Avoid premature commits (single-pass tree stamping):** When Main runs official stamping gates, run `check-postgres.ps1` then `check.ps1` on the exact final uncommitted files (with zero untracked files), then commit those exact files and verify `.git/dentisys-pass/<tree>.pg` and `.check` match `HEAD^{tree}` in one pass.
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

## Boundaries (enforced in headless Swarm Lead & worker runs)
- Never push, never read or copy `.env`, `~/.dentisys` or `~/.ssh`, and never run code whose purpose is to get around the guard (`.agents/scripts/agy-handoff-guard.mjs`). Owner ruling 2026-11-26.
- Start workers only with `/swarm` and the model id `gemini-4-neon-medium` or `gemini-4-neon-low`; never `invoke_subagent` (its `Model` cannot select Neon medium/low). The guard refuses anything else.
- Work only on the batch branch and worktree the brief names. Never merge into `lighthal9-responsive` or `lumbang_final`, and never touch demo VPS or `promote-prod.ps1`.
- Commit as `Light505 <181879156+Light505@users.noreply.github.com>` with no AI trailers and full `.githooks/` compliance. The repo config already sets this author; never run `git config` to check it (the guard refuses it).
- Never edit `spec.md`, `AGENTS.md`, `CLAUDE*.md`, `.agents/`, `.githooks/` or `.claude/` during a guarded run (the guard refuses). A needed spec or rule change goes in the report under "Doubts" with the exact proposed line; Main applies it after the Owner's OK.

## Headless Swarm Lead runs (`agy-handoff.ps1`)
Applies when started by Setup 1 (Main Neon High) or Setup 2 (Main Claude):
- **Learning is on request only.** Never run a learn pass, a /learn skill or a rule change on your own. When Main asks you to learn from a run, return ranked proposals only (mistake, evidence, file, exact line); change no file. The Owner picks which ones Main applies.
- **Never ask mid-run.** Nobody can answer. Readiness pass (plan mode, default `gemini-4-neon-medium`): return every doubt; make no edits. Build pass (fresh conversation): a doubt that still appears means that item is left untouched and listed under "Doubts (not acted on)" with the exact question; continue with the other items. Never act on a guess.
- **Commit lines** (`.githooks/check-commit-msg.mjs`): no AI trailers; a `fix:` commit stages its test file or has `Test: none - <reason>`; a `feat:` subject names the backlog id, e.g. `(13.3)`; any `frontend/src` `.tsx`/`.css` change has `Demo: none - Main shows the real-app Before/After at the merge` (or the offline HTML demo filename reviewed by Owner). A refused commit: fix the message, never bypass the hook.
- **Wording names what exists:** a notice, button or help text that points to a page, tab or control uses its exact current label (check the route or component before writing it).
- **Docs follow behaviour:** a behaviour change updates the current docs it contradicts (`docs/` outside `docs/archive/`, contracts, README) in the same commit; a contradicting `spec.md` line goes under "Doubts".
- **Report surprises:** a test that pins a current result that looks wrong or odd (e.g. kept surrounding whitespace, a blank treated as valid) lists the input and output under "Known gaps" in the report. Do not change the code unless the item says so.
- **Report** (`dentisys-handoff` skill, section 4b) adds: "Path chosen" per item with its reason, "Lead & Worker models" (lead model id + each worker's name and model id), and "Doubts (not acted on)".
