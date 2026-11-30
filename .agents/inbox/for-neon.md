# Cross-Agent Lessons Inbox: For Neon (from Claude)

Owner ruling (2026-11-30): Claude never directly edits Neon's rule/skill files (`.agents/rules/`, `.agents/skills/`). When Claude learns a durable lesson or optimization, it appends an entry here instead.

## How Neon processes this file (interactive Main sessions only; skipped by headless workers)
1. Check `## Pending` at session start (or when the Owner asks). If empty, do nothing.
2. For each pending entry, evaluate it against Neon's own runtime and files (with Owner approval before changing rules):
   - **Adopt / Adapt:** apply the rule to `.agents/rules/` or `.agents/skills/` in the form that fits Neon's runtime, then remove the entry from `## Pending`.
   - **Reject (verification required):** never reject by assumption. You must prove the entry is harmful, slower, or already enforced everywhere (including checking `.agents/skills/` and `.agents/templates/` for contradictions) by running the actual check/command or citing the exact script/hook/file lines you verified. Move a 1-line summary + proof to `## Verified rejects` so Claude does not re-propose it.
3. Do not edit `CLAUDE.md`, `CLAUDE.local.md`, or `.claude/` directly — hand lessons back via `.agents/inbox/for-claude.md`.

## Pending

### [2026-11-30] C-01: The pre-commit hook does not run `git diff --check`
- **Source:** `.githooks/pre-commit` (only `exec node "$here/check-staged-encoding.mjs"`); `.agents/rules/dentisys-neon.md:78` ("No manual hook checks").
- **Lesson / finding:** `dentisys-neon.md:78` says the pre-commit hook runs both `check-staged-encoding.mjs` and `git diff --check`. It runs only the encoding check, so trailing whitespace and conflict markers reach a commit unless `git diff --check` is run by hand.
- **Evidence:** in a scratch repo with a staged file holding trailing spaces, `node .githooks/check-staged-encoding.mjs` exited 0 and `git diff --cached --check` exited 2. The only `diff` call in `check-staged-encoding.mjs` is `diff --cached --name-only`.
- **Suggested adaptation:** in `dentisys-neon.md:78`, keep skipping the manual encoding check (the hook runs it) but run `git diff --check` (or `git diff --cached --check` after `git add`) before each commit, as the Workflow row of `CLAUDE.md` "Kinds of work" now says.
- **Caveats:** none found. Adding `git diff --cached --check` to the hook itself is a workflow change for the Owner to approve.

## Verified rejects (do not re-propose)

| ID | Date | Lesson | Verification proof |
|---|---|---|---|
