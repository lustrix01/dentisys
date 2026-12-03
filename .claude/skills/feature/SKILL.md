---
name: feature
description: Build a DentiSys feature or behaviour change from an agreed contract to a validated commit - contract, Owner check, demo when visible, build, tests, real-app review, gates. Use for new data, a new workflow, an API change, a change to how a screen behaves (flows, dialogs, saving, permissions), or any backlog item that is more than a bug fix or a look change, even if the user doesn't say "skill" or "feature". Bugs follow "Fixing bugs" in CLAUDE.md; looks only follow ui-fix-demo.
---

# Feature or behaviour change

The Owner decides what DentiSys does; Claude makes it real without surprises. Every feature starts from a contract the Owner agreed, and nothing visible is committed before the Owner has seen the real built screens. `AGENTS.md`, `spec.md` and `CLAUDE.local.md` win over this file.

## 1. Contract

- Read only the `spec.md` sections the feature touches, and the nearest existing page or endpoint that does the same kind of job (`docs/frontend.md` "Page patterns" for screens).
- Idea first: in plain words, name the product tension and 2–3 high-level options with their trade-offs (privacy, ease of use), no HTTP codes or columns yet. Wait for the Owner to pick a direction.
- Then write the contract in chat: the rule in one sentence; per-role behaviour; data and migration (additive); API fields, errors and examples; each screen part and the existing part it copies; what the audit log records; spec lines it conflicts with, with the exact amendment proposed.
- Before showing the contract, check: anything users manage on their own (presets, templates) gets its own create, edit and delete, not only a side effect of another save; every response uses the sibling controller's envelope (`{status: 'ok', ...}`); each form covers an empty list, prefill overwriting typed text, and role or course-type guards (a Lecture-only course cannot take Laboratory items, `GRD-003`); drafted labels and messages already follow `UI-001` (no contractions, `Laboratory` not `Lab`, label casing as in "Page patterns").
- Keep the contract to what the Owner decides and the builder cannot look up: name the part each element copies, not its class strings (those go in the builder brief), and do not restate the demo, test or gate routines of this skill and `CLAUDE.md`.
- Ask the Owner to run `/grill-me` on the draft contract before any code, for every feature, unless the Owner says in chat that this one doesn't need it. Claude never decides to skip it. Settle every product question before code; facts are Claude's to look up.

## 2. Proposal demo (only when something is visible)

- How it looks: `ui-fix-demo` Stage 1 options.
- How it behaves: a behaviour demo made from real-app screenshots (below). The Owner approves it before building.
- Several backlog items batched for one approval: one demo for all of them.

## 3. Build and test

- Who writes what: `CLAUDE.local.md` "Working with subagents". Subagents get disjoint file lists, the contract verbatim, and for UI the exact classes to copy.
- Tests at the layer that holds the logic: unit tests for frontend logic, `tests/backend` for server rules, `tests/database` for queries and migrations, the mocked `e2e/*.spec.ts` for screens, `e2e/live/` for flows that need the real backend. Tests that assert old behaviour are updated to the agreed behaviour, never weakened.
- Before running new or changed tests (and in every test-writer brief):
  - When visibility, permissions or grading/retention rules change, search all `tests/backend/*_test.php`, `tests/database/` and `e2e/live/*.spec.ts` for the affected endpoints and update every test that asserts the old rule.
  - Check raw SQL in tests against the migrations: column names, NOT NULL and CHECK constraints. Known ones: `courses` uses `name` (not `course_name`) with `semester` and `grading_config`; an `attendance_sessions` row with `opening_time` must also satisfy `ck_attendance_sessions_timing_order` (`present_cutoff_time`, `late_cutoff_time`, `class_end_time`) and its lifecycle columns; delete a `students` row and its `user_accounts` row in one transaction, because the deferred trigger `trg_students_identity_link` checks after both are gone.
  - PHP: assert a null value with `array_key_exists`, never `$a['k'] ?? 'x'`; scope `notifications` queries by title or dedup prefix when a type is shared; never pass courses still referenced by `grading_configs` to `integration_retire_fixture_classes()`.
  - Errors: match the backend error `code` (for example `ATTENDANCE_SESSION_NOT_EDITABLE`), not a bare HTTP 409, so sibling 409 flows keep working. When a dropdown or read source changes, check its save-side validation too. Text: `reject_control_chars()` (`backend/app/validation.php`) refuses `\r`; browser textareas already send `\n`, so only tests, scripts and imports must not send `\r\n`; an unmapped 422 shows the backend message plus " Review the information and try again." (`apiClient.ts`); seed data changes go in `database/seeds/generate_development_demo.py`, never by hand in `development-demo.sql`.
  - Mocked E2E and unit wiring: register a new `/api/...` route in `e2e/fixtures.ts` (`KNOWN_API_PATHS`, `GET_ONLY_API_PATHS`, `responseFor`); mocked `/api/faculty/classes` entries carry a numeric `csId`, not only `id`; mock `scheduled` attendance sessions on a far-future date (`2099-10-02`), never today with fixed times.
  - Live E2E: names are stored in Title Case (`AtRisk` becomes `Atrisk`); assert the stored form. An `afterEach` that archives a class with a possible pending remedial falls back from `cancelled` to `submit` + `finished` (CLS-003).
- Update the current-reference docs the change affects (`AGENTS.md` "Documentation") in the same commit, and `spec.md` only with the Owner's approval. Each backlog id gets a `docs/features.md` line ending `— backlog <id>`; a look-only item gets none and its commit says so (`scripts/release-items.ps1 -LookOnly` at release).
- Work handed to Neon (Gemini): fill [.agents/templates/brief.md](../../../.agents/templates/brief.md) into `docs/archive/brief-<batch>.md`; the run, the worktree setup and the gate split follow `.agents/rules/dentisys-neon.md` and the "Neon hand-off" section of `CLAUDE.local.md`.
- Review every diff against the contract; look for shared callers and the second copy of student pages (`frontend/src/pages/student/RealStudentSurfaces.tsx`).

## 4. Real-app review

The proposal demo approved the idea; the Owner now approves the real built screens. Looks: `ui-fix-demo` Stage 2 at the same link. Behaviour: real screenshots of the running app (local stack) for each scenario, light and dark, phone and desktop, republished to the behaviour demo's link. Wait for explicit approval.

## 5. Gates and commit

- Gate order from `CLAUDE.md` "Running tests": fast sweep, then on the uncommitted final files `./scripts/check-postgres.ps1` (when backend, database, authentication, sidecar, Docker or `e2e/live` files changed) before `./scripts/check.ps1`; commit only after both pass.
- One commit per feature: `feat(<area>): <what users can now do> (<backlog id>)`, with the `Demo:` line when `frontend/src` .tsx/.css changed.
- Push and release only when the Owner says so: `docs/release-guide.md`.
- Rewrite the `dentisys-current-state` memory note.

## Behaviour demo

A private Artifact page made only from real screenshots of the running local stack, never a hand-written imitation of DentiSys screens (Owner ruling 2026-11-18: a hand-made page does not prove how screens look). Build the change first in the working tree or as a throwaway patch, then shoot and build the page with the `ui-fix-demo` path (`shots.mjs`, `build-demo.py`):
- **Before / After** from real shots of the same screen;
- scenario cards: short "Try it" steps and "what you will see", each step captioning a real screenshot of that moment (dialog open, value typed, saved, error shown);
- where saving is involved, a shot of the saved result after a reload;
- a table of what is changing, each item marked agreed / needs your OK / recommendation.

Keep `<meta name="dentisys-demo" content="behaviour">` in its head (`.claude/hooks/guard-demo-page.mjs` refuses a page without it). One demo per screen, republished at the same link as the proposal changes.

## Shape of the conversation

- Each message starts with the state: which step, what is done, what is next.
- Each pause for the Owner ends with exactly one question.
