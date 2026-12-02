# Brief: <batch name> (Neon Swarm Lead), <YYYY-MM-DD>

Written by Main (Setup 1 Neon High or Setup 2 Claude) with the Owner for a headless Gemini 4 Neon Swarm Lead
(`gemini-4-neon-high` for complex/multi-state batches; `gemini-4-neon-medium` for standard/mechanical batches).
Items: <ids> from [the backlog](../PRODUCT_BACKLOG.md). Every product question in this brief is settled: it is
the agreed contract. Main reviews, merges, and runs the final stamping gates.

## Setup (done by `agy-handoff.ps1`; do not redo)

- Worktree `<absolute path>` on branch `<branch the Owner named>`, from `<base branch>` at `<sha>`.
  `npm ci` has run in the root and in `frontend/`. It is your workspace root.
- Isolation slot: tag `<tag>`, port slot `<0..4>`, Compose project `dentisys-integration-<tag>`,
  ports from `DENTISYS_BACKEND_PORT` / `DENTISYS_FRONTEND_PORT` / `DENTISYS_MAILPIT_PORT` / `DENTISYS_VITE_PORT`.
- Docker: <up / down>. If down, skip Docker checks and list them in the report.
- Parallel peer work: <none / branch and the files it owns; never touch those files>.

## Rules

1. `.agents/rules/dentisys-neon.md` applies in full, with `AGENTS.md` and `CLAUDE.md`.
2. Choose the path per item (direct / one worker / swarm) as that rule says, unless the item below fixes a
   worker table. Start workers only with `/swarm` and `gemini-4-neon-medium` or `gemini-4-neon-low`;
   never `invoke_subagent`.
3. Every command runs from the workspace root with repo-relative paths, e.g.
   `node --experimental-strip-types --test frontend/src/tests/<file>.test.ts`,
   `node frontend/node_modules/typescript/bin/tsc -b frontend`. Never `cd` first.
4. Visible changes: only those an item names, copying the "Page patterns" part it names with its exact
   class strings. Anything else that seems needed goes under "Doubts".
5. Never ask mid-run (nobody can answer). Readiness pass: return every doubt, make no edits. Build pass:
   leave any doubtful item untouched, list the exact question under "Doubts (not acted on)", and continue.
6. Guarded headless run (`.agents/scripts/agy-handoff-guard.mjs`): work only on the batch branch/worktree;
   never push, merge into `lighthal9-responsive`/`lumbang_final`, read secrets (`.env`/`~/.dentisys`/`~/.ssh`),
   run `git config` (author is already set), or edit `spec.md`/rule/hook files (put needed changes under Doubts).
7. Headless conventions: learning is on request only (never run `/learn` on your own); for `frontend/src`
   `.tsx`/`.css` commits add `Demo: none - Main shows the real-app Before/After at the merge`; UI wording must
   use exact current page/tab/control labels; list any test pinning odd current behavior under "Known gaps".

## Items

### <id> <title>
- **Contract:** <what changes, fields, errors, exact wording, examples>.
- **Files:** <owned files; for a fixed worker table: worker | role | files | model id>.
- **Proof:** <the test that must fail before and pass after, at the right layer>.
- **Done when:** <observable result>.

## Gates (once, on the final batch tree after every worker is merged `--no-ff`)

1. **Fast sweep (always):** `node frontend/node_modules/typescript/bin/tsc -b frontend`,
   `npm --prefix frontend test`, `php tests/documentation/doc_contract_test.php`, `php -l` +
   every `tests/backend/*_test.php` in Docker `web` with the 4 `:ro` mounts from `scripts/check.ps1` (`tests`,
   `docs`, `database`, `frontend`; native Windows PHP lacks `intl`) when backend changed, and any changed mocked E2E spec on `DENTISYS_VITE_PORT`.
2. **Isolated PostgreSQL gate (only when backend, database, migrations, auth, or `e2e/live` changed):**
   `pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/check-postgres.ps1 -ComposeProject $env:DENTISYS_COMPOSE_PROJECT -BackendHttpPort $env:DENTISYS_BACKEND_PORT -FrontendHttpPort $env:DENTISYS_FRONTEND_PORT -MailpitUiPort $env:DENTISYS_MAILPIT_PORT`
   (`$env:INTEGRATION_CONTINUE_ON_FAIL = '1'` for the first run, then one clean confirming run).
   While fixing a `tests/database/<name>_integration.php` check, iterate with the same command plus
   `-Only <name>` (about 1–2 min, no stamp, no live Playwright); only the full run above is the gate.
3. Do **not** run full `scripts/check.ps1` in this worktree — Main runs the official stamping gates once on
   the merged tree.

## Report (the only handoff)

Write `docs/archive/report-<batch>.md` with the `dentisys-handoff` skill, section 4b, and commit it on the
batch branch.
