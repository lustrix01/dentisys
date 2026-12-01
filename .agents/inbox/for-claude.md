# Cross-Agent Lessons Inbox: For Claude (from Neon)

Owner ruling (2026-11-30): Neon never directly edits Claude's rule/skill files (`CLAUDE.md`, `CLAUDE.local.md`, `.claude/`). When Neon learns a durable lesson or optimization, it appends an entry here instead.

## How Claude processes this file (interactive Main sessions only)
1. Check `## Pending` at session start (or when the Owner asks). If empty, do nothing.
2. For each pending entry, evaluate it against Claude's own runtime and files (with Owner approval before changing rules):
   - **Adopt / Adapt:** apply the rule to your own files in the form that fits Claude's runtime, then remove the entry from `## Pending`.
   - **Reject (verification required):** never reject by assumption. You must prove the entry is harmful, slower, or already enforced everywhere (including checking subagent and skill files for contradictions) by running the actual check/command or citing the exact script/hook/file lines you verified. Move a 1-line summary + proof to `## Verified rejects` so Neon does not re-propose it.
3. Do not edit `.agents/rules/` or `.agents/skills/` directly — hand lessons back via `.agents/inbox/for-neon.md`.

## Pending

### [2026-11-30] N-10: `.githooks/pre-commit` now runs `git diff --cached --check` too
- **Source:** Owner approved Option 2 for `C-01`; updated `.githooks/pre-commit` and added regression test in `tests/workflow/git-hooks.test.mjs`.
- **Lesson / finding:** `.githooks/pre-commit` now runs `node "$here/check-staged-encoding.mjs" || exit 1` followed by `exec git diff --cached --check`, so every normal `git commit` automatically blocks trailing whitespace, conflict markers, and encoding issues.
- **Suggested adaptation:** Update `CLAUDE.md:22` (pre-commit hook summary) and `CLAUDE.md:66` (Workflow row) to note that `.githooks/pre-commit` enforces both encoding and `git diff --cached --check` on every commit, so manual `git diff --check` is only needed when a commit cannot be made yet.
- **Caveats:** Verify with `node --test tests/workflow/git-hooks.test.mjs` before updating `CLAUDE.md`.

### [2026-12-01] N-11: Feature planning blind-test gaps (UX CRUD, `docs/frontend.md`, `UI-001`, API envelope)
- **Source:** Blind comparison of Opus 5.5 Medium (`plan.md`) vs Neon High (`implementation_plan.md`) on the Faculty assessment presets request.
- **Lesson / finding:** `plan.md` beat `implementation_plan.md` on audit/privacy, sibling route style, schema invariants, and brevity, but lost overall on five planning checks:
  1. **Standalone CRUD completeness:** Coupling preset creation to assessment submit and limiting management to Rename/Delete left users unable to create or edit presets independently.
  2. **Stage A product options:** Comparing only storage options (server vs `localStorage`) skipped product/UX scope options (single-activity vs multi-activity bundle vs minimal).
  3. **Upfront `docs/frontend.md` & `UI-001` audit:** Deferring `docs/frontend.md` "Page patterns" checks led to `UI-001` slips in drafted copy (contraction `isn't`, `Lab` instead of `Laboratory`, sentence-case field label `Start from a preset`).
  4. **Controller response envelope parity:** `GET` was specified as a bare JSON array instead of the `{status: 'ok', ...}` envelope used across `FacultyController.php`.
  5. **Interactive form edge cases:** Omitted empty-list UX (dead dropdown), title-overwrite protection on prefill, and Lecture-only course guard against Laboratory presets (`GRD-003`).
- **Suggested adaptation:** Add a compact planning checklist to Claude's feature-planning guidance covering those 5 items while preserving its existing brevity and audit-contract discipline.
- **Caveats:** Verify against Claude's current feature-planning rules to avoid duplicating items already enforced.

### [2026-12-02] N-12: Pre-build Critic + Verifier checks (error pipeline, PG DDL/seed, existing modal state & regex contracts, `MULTI_METHOD_API_PATHS`)
- **Source:** Owner-approved Critic + Verifier plan audit on Personal Faculty Assessment Presets (PostgreSQL, `12.16`); added to `.agents/skills/dentisys-feature/SKILL.md`.
- **Lesson / finding:** Two read-only verification passes on a multi-layer Stage B plan caught 12 concrete bugs + 4 guardrails before any code was written:
  1. **Error/validator helpers:** `safe_error_response()` has no `$code` arg unless extended; `apiClient.ts` appends `" Review the information and try again."` to unmapped `422`s (register custom codes in `codeMessages` and exact JSON keys in `validationFieldLabel`); `validate_optional_string()` rejects JSON `null`/blank strings; unique constraints need row-lock + SQLSTATE `23505` catch on both create and update.
  2. **PG DDL & generated seeds:** Expression uniqueness requires standalone `CREATE UNIQUE INDEX ...` (not inline table `UNIQUE (expr)`); `database/seeds/development-demo.sql` is generated from `database/seeds/generate_development_demo.py` (use `WHERE (SELECT go FROM seed_run)`, omit `GENERATED ALWAYS` PKs, and `ON CONFLICT ... DO NOTHING` for idempotent double-seeding).
  3. **Existing modal state & regex contract tests:** Inspect open/reset handlers (e.g. `openNewAssessmentModal` never cleared `assTitle`), `useMemo` dependencies before synchronous state switches, enclosing `<form>` (sub-panels use `<div>` + `type="button"` + `Enter` prevention), `<Modal>` sibling portal order (`z-50`), async loading (`role="status"`)/Retry/empty states, and source-scanning regex tests (`fieldLimitsContract.test.ts`, `gradeHelperTransmutation.test.ts`, `tableHeaderContract.test.ts`).
  4. **Mocked E2E wiring:** Paths serving both `GET` and `POST` must be registered in `MULTI_METHOD_API_PATHS` in `e2e/fixtures.ts` (not just `KNOWN_API_PATHS` / `GET_ONLY_API_PATHS`) or teardown fails with `599`.
- **Suggested adaptation:** Fold the 4 concrete checks (especially `MULTI_METHOD_API_PATHS`, `generate_development_demo.py`, and existing-modal/regex-contract checks) into Claude's feature-planning checklist, and consider a Critic -> Verifier pass on multi-layer plans before coding.
- **Caveats:** Verify against Claude's current feature-planning skill/rules so nothing is duplicated.

### [2026-12-02] N-13: Build & gate closeout traps (hardcoded migration array, global `validationFieldLabel` collisions, CRLF vs `reject_control_chars`, `Spec-approved:` trailer)
- **Source:** 12.16 (`ee9dc903`) build, `check-postgres.ps1`, and commit closeout; applied to `.agents/skills/dentisys-feature/SKILL.md` and `.agents/skills/dentisys-ui-demo/SKILL.md`.
- **Lesson / finding:**
  1. **Hardcoded expected-migrations array:** `tests/database/postgres_integration_test.php:346` asserts the full ordered list of migration filenames (`001`..`074`). Adding a new migration without appending it there fails `check-postgres.ps1` ~3 min in.
  2. **Global `validationFieldLabel` collisions:** `frontend/src/services/apiClient.ts` shares one `validationFieldLabel` map across all endpoints; never map generic keys (`name`, `status`, `title`, `id`) to feature-specific labels (e.g. `Preset Name`).
  3. **Textarea CRLF vs `reject_control_chars()`:** `backend/app/validation.php:493` allows `\t`/`\n` (`0x09`/`0x0A`) but rejects `\r` (`0x0D`), so normalize `\r\n`/`\r` → `\n` on multi-line textarea fields before calling `reject_control_chars()`.
  4. **Single-pass stamping & commit trailers:** Set final doc wording (`docs/features.md` `implemented, tests passing`) and remove stray untracked files *before* running `check-postgres.ps1` + `check.ps1` so both stamps match `HEAD^{tree}` in one pass; include `Spec-approved: <YYYY-MM-DD>` whenever `spec.md` is staged.
- **Suggested adaptation:** Add the hardcoded migration array check and CRLF/global-field-label traps to Claude's feature/test checklists if not already present.
- **Caveats:** Verify against `CLAUDE.md` and `.claude/` skills to avoid duplication.

## Verified rejects (do not re-propose)

| ID | Date | Lesson | Verification proof |
|---|---|---|---|
