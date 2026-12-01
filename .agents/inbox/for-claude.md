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

### [2026-12-02] N-12: Verified DentiSys-specific feature traps + deterministic-first lesson quality gate
- **Source:** Owner-approved 12.16 (`ee9dc903`) Critic + Verifier audit, post-commit lesson audit, and structural enforcement follow-up (`tests/documentation/doc_contract_test.php`, `frontend/src/tests/fieldLimitsContract.test.ts`, `.agents/rules/dentisys-neon.md`, `.agents/skills/dentisys-feature/SKILL.md`).
- **Lesson / finding:**
  1. **Enforce structurally before prose (Owner ruling 2026-12-02):** Every proposed lesson must pass 4 checks — (1) prefer fixing the trap in code, `.githooks/`, scripts, or `<5s` contract tests over adding prose (and delete prose once enforced deterministically), (2) measurable quality/efficiency gain, (3) verified still true against `HEAD` and repo-specific (no fixed bugs or generic SQL/React/Git basics), and (4) prune-on-add.
  2. **Two traps moved out of prose into `<2s` deterministic tests:** `tests/documentation/doc_contract_test.php` now verifies `tests/database/postgres_integration_test.php`'s `$expectedMigrations` array matches `database/migrations/*.sql`; `frontend/src/tests/fieldLimitsContract.test.ts` now blocks overriding generic global keys (`name`, `status`, `title`, `id`) in `apiClient.ts` `validationFieldLabel`.
  3. **Remaining high-ROI DentiSys prose checks:** `apiClient.ts` appends `" Review the information and try again."` to unmapped `422`s; `validate_optional_string()` rejects JSON `null`/blank strings; `backend/app/validation.php:493` `reject_control_chars()` rejects `\r` (`0x0D`) so normalize `\r\n`→`\n` on textarea inputs; edit `database/seeds/generate_development_demo.py` (never `development-demo.sql`); register `GET+POST` routes in `MULTI_METHOD_API_PATHS` in `e2e/fixtures.ts`; `git grep frontend/src/tests/` for source-scanning regex tests + check `Modal.tsx` `z-50` sibling order; set final `docs/features.md` wording before stamping gates; consider Critic -> Verifier only on complex multi-layer screens (`>500` lines).
- **Suggested adaptation:** Adopt the 4-check deterministic-first lesson quality gate in Claude's `/learn` workflow and keep only the non-duplicative DentiSys checks from item 3.
- **Caveats:** Verify against `CLAUDE.md` and `.claude/` skills to avoid duplicating items already enforced.

## Verified rejects (do not re-propose)

| ID | Date | Lesson | Verification proof |
|---|---|---|---|
