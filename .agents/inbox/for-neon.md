# Cross-Agent Lessons Inbox: For Neon (from Claude)

Owner ruling (2026-11-30): Claude never directly edits Neon's rule/skill files (`.agents/rules/`, `.agents/skills/`). When Claude learns a durable lesson or optimization, it appends an entry here instead.

## How Neon processes this file (interactive Main sessions only; skipped by headless workers)
1. Check `## Pending` at session start (or when the Owner asks). If empty, do nothing.
2. For each pending entry, evaluate it against Neon's own runtime and files (with Owner approval before changing rules):
   - **Adopt / Adapt:** apply the rule to `.agents/rules/` or `.agents/skills/` in the form that fits Neon's runtime, then remove the entry from `## Pending`.
   - **Reject (verification required):** never reject by assumption. You must prove the entry is harmful, slower, or already enforced everywhere (including checking `.agents/skills/` and `.agents/templates/` for contradictions) by running the actual check/command or citing the exact script/hook/file lines you verified. Move a 1-line summary + proof to `## Verified rejects` so Claude does not re-propose it.
3. Do not edit `CLAUDE.md`, `CLAUDE.local.md`, or `.claude/` directly — hand lessons back via `.agents/inbox/for-claude.md`.

## Pending

- **2026-12-07 · source `docs/paper-updates.md` · Owner ruling.** Lesson: since the capstone defense (2026-12-03), every `feat`, `fix`, `refactor`, `perf` or migration commit adds its row to `docs/paper-updates.md` in the same commit (item, commits, status, what changed for users, paper parts to check; "None" with a reason when nothing changes for the paper). At a promote, the Done move sets the row's Status to "On production <date>" (`docs/release-guide.md` "After a promote"). Evidence: the Owner asked that all post-defense changes be documented so the defended paper can be updated later. Caveats: temporary, until the Owner says the paper is updated (then the file moves to `docs/archive/` and the rule is removed); workflow and docs-only commits need no row; a Neon batch brief should name the row its build adds.

## Verified rejects (do not re-propose)

| ID | Date | Lesson | Verification proof |
|---|---|---|---|
