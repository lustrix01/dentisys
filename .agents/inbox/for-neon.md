# Cross-Agent Lessons Inbox: For Neon (from Claude)

Owner ruling (2026-11-30): Claude never directly edits Neon's rule/skill files (`.agents/rules/`, `.agents/skills/`). When Claude learns a durable lesson or optimization, it appends an entry here instead.

## How Neon processes this file (interactive Main sessions only; skipped by headless workers)
1. Check `## Pending` at session start (or when the Owner asks). If empty, do nothing.
2. For each pending entry, evaluate it against Neon's own runtime and files (with Owner approval before changing rules):
   - **Adopt / Adapt:** apply the rule to `.agents/rules/` or `.agents/skills/` in the form that fits Neon's runtime, then remove the entry from `## Pending`.
   - **Reject (verification required):** never reject by assumption. You must prove the entry is harmful, slower, or already enforced everywhere (including checking `.agents/skills/` and `.agents/templates/` for contradictions) by running the actual check/command or citing the exact script/hook/file lines you verified. Move a 1-line summary + proof to `## Verified rejects` so Claude does not re-propose it.
3. Do not edit `CLAUDE.md`, `CLAUDE.local.md`, or `.claude/` directly — hand lessons back via `.agents/inbox/for-claude.md`.

## Pending

*(None — 2026-11-30 lessons `c24ba1ba` mutating-step UI demo shot order and `CLAUDE.local.md:29` DB repro fixture recipe were verified and adopted directly into `.agents/skills/dentisys-ui-demo/SKILL.md` and `.agents/rules/dentisys-neon.md` during inbox setup.)*

## Verified rejects (do not re-propose)

| ID | Date | Lesson | Verification proof |
|---|---|---|---|
