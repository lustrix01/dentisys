---
name: dentisys-feature
description: Contract-first feature and behavior change workflow for DentiSys in Antigravity. Use when implementing a backlog feature or changing app behavior.
---

# DentiSys Feature Workflow (Antigravity)

## 1. Contract first
1. Read the backlog entry in `docs/PRODUCT_BACKLOG.md` and only the relevant sections of `spec.md`.
2. If the task conflicts with `spec.md`, stop and surface a `SPEC CHANGE REQUIRED` block (`SPEC-001`) before coding.
3. **Stage A — Concept alignment first (plain prose):** Before asking multiple-choice API/implementation questions, discuss the core product tension and 2–3 high-level options (trade-offs, privacy/UX impact, no HTTP codes or DB column details yet). Wait for the Owner to pick the conceptual direction.
4. **Stage B — Specifics & contract (`/grill-me`):** Only after the conceptual direction is settled, lock API/error/edge-case specifics, draft the contract (endpoints, fields, validation errors, role/permission checks, audit events, edge cases), and present a crisp "what changes vs. user-facing impact" summary plus any `SPEC-001` block for Owner approval before coding.
5. **Contract pre-flight checks (before presenting Stage B):**
   - **Audit privacy:** Check `docs/contracts/audit-logging.md` §1 & §3 before adding audit events. Never log personal/non-audit actions, and never place private data in `AUDIT_AREA_GRADING`, `ATTENDANCE`, or `RETENTION` (Superadmin `scope=class_work` reads all rows in those areas).
   - **Sibling route conventions:** Inspect the nearest route in `backend/routes/api.php` first; match its `GET` / `POST` / `POST .../delete` (`has_params: false`) style unless path parameters or `PUT`/`DELETE` are required.
   - **Schema & UI parity:** Enforce pair constraints on coupled nullable columns (`both NULL or both set`), match live UI field types/defaults (e.g., `parseInt`, `GRD-001` defaults), and set one concrete row cap instead of a vague range.
   - **`UI-001` copy scan:** Check every drafted label, option, chip, and notice against `spec.md` `UI-001` (no `"Any …"`, no contractions, no `"Please"`, Title Case for field labels, sentence case for actions/options/notices).
   - **Concise pre-approval plans:** Keep initial plans under ~150 lines; omit swarm worker tables and gate boilerplate until Stage A scope is approved.
   - **Backend helper & error-pipeline check:** Read `backend/app/response.php`, `backend/app/validation.php`, and `frontend/src/services/apiClient.ts` before locking error codes/messages: `safe_error_response()` only takes `($message, $statusCode)` unless extended, unmapped `422` responses in `apiClient.ts` get `" Review the information and try again."` appended (register custom codes in `codeMessages` and exact JSON keys in `validationFieldLabel`), `validate_optional_string()` rejects JSON `null`/blank strings, and unique constraints need row-locking + SQLSTATE `23505` handling on both create and update.
   - **PostgreSQL DDL & seed check:** Use standalone `CREATE UNIQUE INDEX ...` for expression uniqueness (never inline table `UNIQUE (expr)`). Never hand-edit `database/seeds/development-demo.sql` — edit `database/seeds/generate_development_demo.py` (with `WHERE (SELECT go FROM seed_run)`, omitting `GENERATED ALWAYS` PKs, and `ON CONFLICT ... DO NOTHING` for idempotent double-seeding) and regenerate.
   - **Existing-screen & contract-test check:** Before editing an existing modal/form, read its open/reset handler, `useMemo` dependencies (extract pure helpers instead of reading memoized values after synchronous state setters), enclosing `<form>` (sub-panels use `<div>` + `type="button"` + `Enter` prevention, never nested `<form>`), `<Modal>` sibling portal order (`z-50`), async loading (`role="status"`)/error+Retry/empty states, and `git grep` `frontend/src/tests/` for source-scanning regex tests (`fieldLimitsContract.test.ts`, `gradeHelperTransmutation.test.ts`, `tableHeaderContract.test.ts`).
6. **Plan verification (multi-layer features):** When a Stage B plan spans a migration, backend endpoints, and an existing complex frontend screen, run two sequential read-only `gemini-4-neon-medium` swarm workers before final build sign-off: (a) `plan-critic` auditing the frozen plan against actual source files with `file:line` evidence, then (b) `claim-verifier` independently checking every critic claim, proposed fix, and meta/contract test. Fold verified fixes into the plan before coding.

## 2. Implementation split (Swarm)
1. Implement directly **only** when the change is `<= 3 files AND <= 150 total changed lines` AND introduces no new behavior tests.
2. For all other changes — and **always** when adding/updating behavior tests — use `swarm` with `gemini-4-neon-medium` workers and disjoint file ownership:
   - Separate the **code worker** from the **test worker** for new feature logic so code and tests do not share one blind spot.
   - Inspect `git diff` across every worker's edits before accepting or committing.
3. **Mandatory test-worker pre-flight checklist** (include in `backend-tests` / `frontend-tests` briefs):
   - When changing external visibility, permissions, or grading/retention contracts, `git grep` **all** `tests/backend/*_test.php` and `e2e/live/*.spec.ts` for affected endpoints so existing tests are updated in the same pass.
   - PHP test traps: never assert `null` with `$arr['k'] ?? 'non-null'` (use `array_key_exists('k', $arr) ? $arr['k'] : 'missing'`); scope `notifications` queries by title/dedup prefix when a `notification_type` (like `remedial_assignment`) is shared across multiple events; never pass courses still referenced by `grading_configs` to `integration_retire_fixture_classes()`.
   - Live E2E cleanup traps: DentiSYS normalizes names to Title Case (`AtRisk` → `Atrisk`); `afterEach` archiving a class that may have a pending remedial must fall back from `cancelled` to `submit` + `finished` (`CLS-003`).
   - Write-side & HTTP error traps: whenever changing a dropdown or read source, inspect its matching write/save validation handler too; match specific backend error `code` values (e.g., `ATTENDANCE_SESSION_NOT_EDITABLE`) rather than bare HTTP `409` so sibling `409 CONFLICT` flows keep working.
   - Frontend/E2E wiring traps: register any new `/api/...` route in `e2e/fixtures.ts` (`KNOWN_API_PATHS`, `GET_ONLY_API_PATHS` or `MULTI_METHOD_API_PATHS` for GET+POST paths, `responseFor`); append any new `frontend/src/tests/*.test.ts` file to the explicit `"test"` script in `frontend/package.json`; include numeric `csId` (not only string `id`) on mocked `/api/faculty/classes` entries; mock `scheduled` attendance sessions on a far-future date (e.g. `2099-10-02`), never `manilaToday` with fixed morning times; smoke-run any new/edited mocked E2E spec via `pwsh -ExecutionPolicy Bypass -File scripts/test-e2e.ps1 e2e/<spec>.spec.ts` before launching `scripts/check.ps1`.
   - PostgreSQL fixture traps: `courses` uses `name` (not `course_name`) with `semester` and `grading_config`; `attendance_sessions` inserts with `opening_time` must also satisfy `ck_attendance_sessions_timing_order` (`present_cutoff_time`, `late_cutoff_time`, `class_end_time`) and lifecycle columns (`secretary_user_id`, `owner_user_id`, `ended_at`/`revoked_at`); wrap paired `DELETE FROM students` + `DELETE FROM user_accounts` teardown in a single transaction (`beginTransaction()`/`commit()`) so deferred trigger `trg_students_identity_link` checks after both rows are gone.

## 3. Visible behavior proof
- If the user can see anything on screen, load `dentisys-ui-demo` and produce a **`Behaviour Demo`** artifact (real-app screenshots of each step, never hand-written mockups) for Owner approval before committing.

## 4. Validation gates
1. Run the full fast sweep first (UTF-8 no-BOM check, `php -l`, **all** `tests/backend/*_test.php` in Docker `web`, `doc_contract_test.php`, `npx tsc -b`, `npm test`, and any new/edited mocked E2E spec via `scripts/test-e2e.ps1`) before launching `check-postgres.ps1`.
2. On the exact final files (zero untracked files), run gates in order so both stamps record the final tree in one pass:
   - `pwsh -ExecutionPolicy Bypass -File scripts/check-postgres.ps1` first (required whenever backend, database, migrations, Docker, or `e2e/live` changed). Before that, iterate on a `tests/database/<name>_integration.php` check with `scripts/check-postgres.ps1 -Only <name>` (about 1–2 min, no stamp); it never replaces this full run.
   - `pwsh -ExecutionPolicy Bypass -File scripts/check.ps1` second.
3. Commit those exact tested files with author `Light505 <181879156+Light505@users.noreply.github.com>`, backlog ID in subject `(X.Y)`, and no AI trailers.
4. Verify `.git/dentisys-pass/<HEAD^{tree}>.check` (and `.pg` when required) match `HEAD^{tree}`.
