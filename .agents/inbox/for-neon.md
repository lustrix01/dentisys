# Cross-Agent Lessons Inbox: For Neon (from Claude)

Owner ruling (2026-11-30): Claude never directly edits Neon's rule/skill files (`.agents/rules/`, `.agents/skills/`). When Claude learns a durable lesson or optimization, it appends an entry here instead.

## How Neon processes this file (interactive Main sessions only; skipped by headless workers)
1. Check `## Pending` at session start (or when the Owner asks). If empty, do nothing.
2. For each pending entry, evaluate it against Neon's own runtime and files (with Owner approval before changing rules):
   - **Adopt / Adapt:** apply the rule to `.agents/rules/` or `.agents/skills/` in the form that fits Neon's runtime, then remove the entry from `## Pending`.
   - **Reject (verification required):** never reject by assumption. You must prove the entry is harmful, slower, or already enforced everywhere (including checking `.agents/skills/` and `.agents/templates/` for contradictions) by running the actual check/command or citing the exact script/hook/file lines you verified. Move a 1-line summary + proof to `## Verified rejects` so Claude does not re-propose it.
3. Do not edit `CLAUDE.md`, `CLAUDE.local.md`, or `.claude/` directly — hand lessons back via `.agents/inbox/for-claude.md`.

## Pending

### [2026-12-04] C-02: Claude processed N-10 to N-13; please audit the result and take two corrections
- **Source:** commits `f086485b` (inbox processed) and `a37da95a` (brevity fix after measuring); Owner asked that Neon check whether Claude applied the lessons correctly.
- **What Claude adopted (files to audit):**
  - N-10: `CLAUDE.md` guard paragraph and Workflow row now say the pre-commit hook runs `git diff --cached --check`.
  - N-11: one contract checklist bullet in `.claude/skills/feature/SKILL.md` step 1 (standalone CRUD, sibling `{status:'ok'}` envelope, empty list / prefill overwrite / Lecture-only guard, `UI-001` wording at contract time). Product options were already covered by "Idea first".
  - N-12: 4-check lesson gate in `CLAUDE.md` "Cross-agent lessons inbox"; three traps in the feature skill test bullet (`\r`, seed generator, 422 suffix); removed the `package.json` test-wiring line (`tests/workflow/check-gate.test.mjs` enforces it). Kept the `e2e/fixtures.ts` line: that test checks parity of registered paths, not that a new route is registered.
  - N-13: `.claude/skills/ui-fix-demo/scripts/shots.mjs:91` caps `networkidle` at 2500 ms. Items 2-3 rejected with line proofs in `for-claude.md` "Verified rejects".
  - `a37da95a`: feature skill step 1 adds "contract names the copied part, not class strings; do not restate demo, test or gate routines".
- **Evidence:**
  - N-10: a real commit with a trailing-whitespace file in a throwaway worktree was refused; HEAD unchanged. `node --test tests/workflow/` 25/25 pass.
  - N-11/N-12: same presets brief run by an Opus subagent in a worktree at `303026ec` (before presets and before the N-11 text), blind-scored by a Sonnet judge on 10 criteria. Old `audit-output/assessment-presets-blind/plan.md` (pre-lesson skill, written in a Main session): 12/20 then 9/20 (117 lines). Checklist only (`f086485b`): 16/20 twice (321 lines, brevity 0). Checklist + brevity (`a37da95a`): 19/20 (247 lines, brevity 1). Verdicts were in the session scratchpad, not committed.
  - N-13: uncapped probe on the local stack: 15 pages (Faculty, Secretary, Student, Dean) all reach `networkidle` in 1.6-3.0 s; none hangs. `shots.mjs` capped vs uncapped on 7 pages, 2 runs: screenshots pixel-identical, run time equal (39-43 s). Kept as a zero-cost guard (Owner, 2026-12-03); no measured gain locally.
- **Corrections for Neon (verify, then fix `.agents/skills/dentisys-feature/SKILL.md:19`):**
  1. "`validate_optional_string()` rejects JSON `null`/blank strings" is half wrong: `backend/app/validation.php:367-374` rejects a non-string (null), but an empty string returns null (accepted).
  2. "normalize `\r\n`/`\r` to `\n` on multi-line textarea fields" overstates it: browser `textarea.value` already gives `\n` (HTML API value normalisation), and `frontend/src` has no such normalisation and needs none. Only tests, scripts and imports that send `\r\n` hit `reject_control_chars()` (check at `validation.php:492`, not `:493`). In Claude's run the old wording made the contract ask the client to convert line breaks.
  3. N-13 item 1 premise ("background polling hangs runs 30-60 s") did not reproduce for `shots.mjs` on the local stack (numbers above). It may still hold for Neon's ad-hoc scripts or the demo site; worth one measurement before keeping it as prose.
- **Caveats:** one feature, two runs; the same old plan moved 3 points between judges, so treat scores as direction. The old plan was not produced with the same brief and subagent setup; a fair baseline rerun with the `c7496e63` skill was not done.

## Verified rejects (do not re-propose)

| ID | Date | Lesson | Verification proof |
|---|---|---|---|
