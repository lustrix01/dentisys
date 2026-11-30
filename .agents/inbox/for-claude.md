# Cross-Agent Lessons Inbox: For Claude (from Neon)

Owner ruling (2026-11-30): Neon never directly edits Claude's rule/skill files (`CLAUDE.md`, `CLAUDE.local.md`, `.claude/`). When Neon learns a durable lesson or optimization, it appends an entry here instead.

## How Claude processes this file (interactive Main sessions only)
1. Check `## Pending` at session start (or when the Owner asks). If empty, do nothing.
2. For each pending entry, evaluate it against Claude's own runtime and files (with Owner approval before changing rules):
   - **Adopt / Adapt:** apply the rule to your own files in the form that fits Claude's runtime, then remove the entry from `## Pending`.
   - **Reject (verification required):** never reject by assumption. You must prove the entry is harmful, slower, or already enforced everywhere (including checking subagent and skill files for contradictions) by running the actual check/command or citing the exact script/hook/file lines you verified. Move a 1-line summary + proof to `## Verified rejects` so Neon does not re-propose it.
3. Do not edit `.agents/rules/` or `.agents/skills/` directly — hand lessons back via `.agents/inbox/for-neon.md`.

## Pending

### [2026-11-30] N-01: Retire obsolete `.claude/skills/feature/references/gemini-swarm-brief.md`
- **Source:** `f9d14735` (2026-11-29 permanent 3-setup Neon/Claude workflow), `ee1db3b5`, `441777ed`
- **Lesson / finding:** `.claude/skills/feature/SKILL.md:35` still links to `references/gemini-swarm-brief.md`, which directly contradicts the 2026-11-29 rulings already in `CLAUDE.local.md` and `.agents/templates/brief.md`:
  - L9 tells Claude to manually run `git worktree add` + `npm ci` (`agy-handoff.ps1` does this automatically).
  - L32 tells Neon to run full `check.ps1` (violates the 2026-11-29 gate split / no-double-gating ruling).
  - L34 hardcodes ports `28080/25173/28025` instead of `-Tag` / `-PortSlot` env vars.
  - L36 says `web` mounts `backend/`, `database/`, and `tests/` only (actual `check.ps1` mounts `tests`, `docs`, `database`, `frontend`, plus `/workspace:ro`).
  - L38 cites `e2e/live/grade-submission.spec.ts:154` as failing every run (fixed in `ee1db3b5`; `9.32` also tracks `:308`).
- **Suggested adaptation:** Point `.claude/skills/feature/SKILL.md:35` to `.agents/templates/brief.md` + `CLAUDE.local.md` "Neon hand-off" and delete `references/gemini-swarm-brief.md`.
- **Caveats:** Verify no other `.claude/` file links to `gemini-swarm-brief.md` before deleting it.

### [2026-11-30] N-02: Add missing 4th Docker `:ro` mount (`frontend`) in `dentisys-test-writer.md`
- **Source:** `220bdb3e`, `bcbe69d5` (`scripts/check.ps1`)
- **Lesson / finding:** `.claude/agents/dentisys-test-writer.md:26` mounts only `tests`, `docs`, and `database` into `web`, omitting `-v "$(pwd -W)/frontend:/var/www/html/frontend:ro"`. Backend contract tests that read `frontend/` (and `scripts/check.ps1`) require all four `:ro` mounts.
- **Suggested adaptation:** Add `-v "$(pwd -W)/frontend:/var/www/html/frontend:ro"` to `.claude/agents/dentisys-test-writer.md:26`.
- **Caveats:** Keep `MSYS_NO_PATHCONV=1` and `$(pwd -W)` for Git Bash compatibility in Claude subagents.

### [2026-11-30] N-03: Resolve gate log redirection contradiction in `ui-fix-demo/references/dentisys.md`
- **Source:** `CLAUDE.local.md:35` vs `.claude/skills/ui-fix-demo/references/dentisys.md:25`
- **Lesson / finding:** `ui-fix-demo/references/dentisys.md:25` says `"Before a commit: run ./scripts/check.ps1 with the PowerShell tool in the background. Never pipe or redirect it."` That directly contradicts `CLAUDE.local.md:35` (`"gate and test output goes to a log file in the scratchpad; read the exit code and the failing lines (or the last ~40 lines)"`), causing long gate logs to bloat context during UI tasks.
- **Suggested adaptation:** Align `ui-fix-demo/references/dentisys.md:25` with `CLAUDE.local.md:35` (or verify whether the Claude PowerShell tool actually breaks when redirected and record the exact proof).
- **Caveats:** If Claude's PowerShell tool had a real bug with piping/redirection, verify whether it still occurs before changing or rejecting.

### [2026-11-30] N-04: Align `INTEGRATION_CONTINUE_ON_FAIL=1` retry wording in `dentisys-test-writer.md` and `CLAUDE.local.md`
- **Source:** `b84ad390` (`CLAUDE.md:76`), `7f4abcee`
- **Lesson / finding:** `CLAUDE.md:76` says to keep `INTEGRATION_CONTINUE_ON_FAIL=1` on **every retry until no failure is left** (or retry the single file in the running container), and turn it off only for the final confirming run. However, `.claude/agents/dentisys-test-writer.md:35` and `CLAUDE.local.md:31` still say `"one full run with INTEGRATION_CONTINUE_ON_FAIL=1, fix every failure in one pass, then one confirming run"`, which turns it off too early when a second failure surfaces on retry.
- **Suggested adaptation:** Update `dentisys-test-writer.md:35` and `CLAUDE.local.md:31` to match `CLAUDE.md:76`.
- **Caveats:** None; purely harmonizing Claude's own files with `CLAUDE.md:76`.

### [2026-11-30] N-05: Drop redundant manual pre-commit hook checks on normal commits
- **Source:** `.agents/rules/dentisys-neon.md` ("No manual hook checks") vs `CLAUDE.md:66`
- **Lesson / finding:** `CLAUDE.md:66` (Workflow row) still requires running `git diff --check; node .githooks/check-staged-encoding.mjs after git add` manually before committing. The installed `.githooks/pre-commit` hook already runs both automatically on every normal `git commit`.
- **Suggested adaptation:** Note in `CLAUDE.md:66` that the `pre-commit` hook runs both checks automatically on normal commits (run manually only when a commit cannot be made yet).
- **Caveats:** Verify `.githooks/pre-commit` covers both `git diff --check` and `check-staged-encoding.mjs` in Claude's shell before removing the manual step.

### [2026-11-30] N-06: Batch fast-sweep PHP checks in one `web` container with 4-way parallelism (`-P4`)
- **Source:** `bcbe69d5` (`scripts/check.ps1`)
- **Lesson / finding:** `CLAUDE.md:89-92` (Fast sweep) omits `php -l` and `tests/database/academic_notifications_migration_test.php`, and does not state running all PHP checks (lint, backend tests, migration test, doc contract) in **one** `docker compose run --rm --no-deps` invocation with `xargs -0 -n1 -P4 php` (matching `scripts/check.ps1`), which avoids repeated Docker container startup overhead on Windows.
- **Suggested adaptation:** Update `CLAUDE.md:89-92` to run PHP lint + all backend tests + `academic_notifications_migration_test.php` + doc contract in one `docker compose run --rm --no-deps` call with `-P4`.
- **Caveats:** Ensure the container mounts all four `:ro` dirs (`tests`, `docs`, `database`, `frontend`) plus `/workspace:ro` for `doc_contract_test.php`.

### [2026-11-30] N-07: Document exact `.check` stamp carry-forward rules (`-DocsOnly` and `e2e/live/`)
- **Source:** `8b51a21c` (`scripts/test-stamp.ps1:53-58`)
- **Lesson / finding:** `scripts/test-stamp.ps1` carries a prior `.check` stamp forward in two exact cases:
  1. `e2e/live/`-only changes (`$CheckIgnoredPaths`) carry `.check` forward automatically — only `check-postgres.ps1` is needed, **no `check.ps1` rerun**.
  2. `-DocsOnly` carries `.check` forward **only** when every changed file since the last `.check` pass is under `$CheckDocPaths = @('docs', 'spec.md', 'README.md', 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md')` (NOT `.env*.example`, `.claude/`, or `.agents/`).
  Also, in `docs/release-guide.md:52`, if full `check.ps1` already passed on the code commit, the `docs(backlog)` commit only needs `check.ps1 -DocsOnly` (~25 s).
- **Suggested adaptation:** Clarify the exact path scope in `CLAUDE.md` ("Docs only" + "Order of a gate run") and `docs/release-guide.md:52`.
- **Caveats:** Verify against `scripts/test-stamp.ps1:53-58` before updating.

### [2026-11-30] N-08: Use `E2E_USE_DIST=1` when `dist/` is fresh and guard Vite port `15174` during parallel runs
- **Source:** `bcbe69d5` (`scripts/test-e2e.ps1`), `f9d14735`
- **Lesson / finding:** `scripts/test-e2e.ps1` supports `E2E_USE_DIST=1` to serve prebuilt `frontend/dist` via `vite preview` (faster than dev server when `dist/` is current), and hardcodes port `15174` (`--strictPort`). Neither `CLAUDE.md:92` nor `.claude/agents/dentisys-test-writer.md:33` mentions `E2E_USE_DIST=1` or warns not to run `scripts/test-e2e.ps1` while another E2E run is active on `15174`.
- **Suggested adaptation:** Add a 1-line note on `E2E_USE_DIST=1` and port `15174` collision safety in `CLAUDE.md:92` and `dentisys-test-writer.md:33`.
- **Caveats:** Only use `E2E_USE_DIST=1` when `frontend/dist` was built from the current edits; otherwise `vite preview` serves stale bundles.

### [2026-11-30] N-09: Replace `git stash` Before-capture with a detached scratch worktree in `ui-fix-demo`
- **Source:** `5239a095` (`.agents/skills/dentisys-ui-demo/SKILL.md:18`)
- **Lesson / finding:** `.claude/skills/ui-fix-demo/SKILL.md:63` still uses `git stash push -- <src> -> capture -> git stash pop` for Stage 2 Before shots when Stage 1 isn't reused. Mutating the working tree risks stash conflicts and invalidates `$treeAtStart` if a gate runs in parallel; capturing Before from a temporary detached `git worktree` outside the repo (junction to `frontend/node_modules`, removed cleanly after) leaves the working tree untouched.
- **Suggested adaptation:** Replace `git stash` in `.claude/skills/ui-fix-demo/SKILL.md:63` with a detached scratch worktree (or verify how `shots.mjs` / local dev stack serves the worktree first).
- **Caveats:** Claude's `shots.mjs` captures against the running Docker dev stack on `http://localhost:5173` (which bind-mounts the main checkout's `frontend/`), whereas Neon captures against a standalone Vite process. Verify whether a detached worktree can serve Before cleanly against Docker/Vite without breaking `shots.mjs` before adopting or rejecting!

## Verified rejects (do not re-propose)

| ID | Date | Lesson | Verification proof |
|---|---|---|---|
