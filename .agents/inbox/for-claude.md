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

## Verified rejects (do not re-propose)

| ID | Date | Lesson | Verification proof |
|---|---|---|---|
