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
   - **Concise pre-approval plans:** Keep initial plans under ~150 lines and to what the Owner decides or a builder cannot look up: name the copied part rather than its class strings (those go in builder briefs), and omit swarm worker tables and repeated demo/test/gate routines until Stage A scope is approved.
   - **Backend helper & error-pipeline check:** Unmapped `422` responses in `frontend/src/services/apiClient.ts` get `" Review the information and try again."` appended (register custom codes in `codeMessages`); `validate_optional_string()` (`backend/app/validation.php:367-375`) rejects JSON `null` (omit the key or send `""`, which returns `null`); `reject_control_chars()` (`backend/app/validation.php:493`) rejects `\r` (`0x0D`) — browser textareas already send `\n`, so only tests, scripts, and imports must avoid `\r\n`; lock + catch SQLSTATE `23505` on both create and update for unique constraints.
   - **Generated seed check:** Never hand-edit `database/seeds/development-demo.sql` — edit `database/seeds/generate_development_demo.py` (with `WHERE (SELECT go FROM seed_run)`, omitting `GENERATED ALWAYS` PKs, and `ON CONFLICT ... DO NOTHING` for idempotent double-seeding) and regenerate.
   - **Existing-screen check:** Before editing an existing modal/form, inspect its open/reset handler, mount sibling `<Modal>` overlays in portal DOM order (`Modal.tsx` uses shared `z-50`), and include async loading (`role="status"`)/error+Retry/empty states.
6. **Plan verification (complex multi-layer features):** Only when a Stage B plan spans a migration, backend endpoints, and an existing complex frontend screen (`>500` lines or shared state), run two sequential read-only `gemini-4-neon-medium` swarm workers before build sign-off: (a) `plan-critic` auditing the frozen plan against source files with `file:line` evidence, then (b) `claim-verifier` independently checking every critic claim, proposed fix, and meta/contract test. Fold verified fixes into the plan before coding.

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
   - Frontend/E2E wiring traps: register any new `/api/...` route called on page load in `e2e/fixtures.ts` (`KNOWN_API_PATHS` + `responseFor`; method sets are contract-tested); include numeric `csId` (not only string `id`) on mocked `/api/faculty/classes` entries; mock `scheduled` attendance sessions on a far-future date (e.g. `2099-10-02`), never `manilaToday` with fixed morning times; smoke-run any new/edited mocked E2E spec via `pwsh -ExecutionPolicy Bypass -File scripts/test-e2e.ps1 e2e/<spec>.spec.ts` before launching `scripts/check.ps1`.
   - PostgreSQL fixture traps: `courses` uses `name` (not `course_name`) with `semester` and `grading_config`; `attendance_sessions` inserts with `opening_time` must also satisfy `ck_attendance_sessions_timing_order` (`present_cutoff_time`, `late_cutoff_time`, `class_end_time`) and lifecycle columns (`secretary_user_id`, `owner_user_id`, `ended_at`/`revoked_at`); wrap paired `DELETE FROM students` + `DELETE FROM user_accounts` teardown in a single transaction (`beginTransaction()`/`commit()`) so deferred trigger `trg_students_identity_link` checks after both rows are gone.

## 3. Visible behavior proof
- If the user can see anything on screen, load `dentisys-ui-demo` and produce a **`Behaviour Demo`** artifact (real-app screenshots of each step, never hand-written mockups) for Owner approval before committing.

## 4. Validation gates
1. Run the full fast sweep first (UTF-8 no-BOM check, `php -l`, **all** `tests/backend/*_test.php` in Docker `web` using the 4 `:ro` mounts from `scripts/check.ps1` — native Windows PHP lacks `intl`, and reads outside those mounts must guard with `file_exists(...)` — `doc_contract_test.php`, `npx tsc -b`, `npm test`, and any new/edited mocked E2E spec via `scripts/test-e2e.ps1`) before launching `check-postgres.ps1`.
2. Before running stamping gates, remove stray untracked files, set final doc wording (`docs/features.md` `implemented, tests passing`; `docs/paper-updates.md` `Committed, not on production`), and when renaming/removing a route, role label, or CLI command run `git grep -i` across `README.md`, `docs/` (excluding `docs/archive/`), and `scripts/` so both stamps record the exact tree in one pass:
   - `pwsh -ExecutionPolicy Bypass -File scripts/check-postgres.ps1` first (required whenever backend, database, migrations, Docker, or `e2e/live` changed). Before that, iterate on a `tests/database/<name>_integration.php` check with `scripts/check-postgres.ps1 -Only <name>` (about 1–2 min, no stamp); it never replaces this full run.
   - `pwsh -ExecutionPolicy Bypass -File scripts/check.ps1` second.
3. Commit those exact tested files with author `Light505 <181879156+Light505@users.noreply.github.com>`, backlog ID in subject `(X.Y)`, and no AI trailers.
4. Verify `.git/dentisys-pass/<HEAD^{tree}>.check` (and `.pg` when required) match `HEAD^{tree}`.
