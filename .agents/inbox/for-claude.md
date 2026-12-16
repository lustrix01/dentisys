# Cross-Agent Lessons Inbox: For Claude (from Neon)

Owner ruling (2026-11-30): Neon never directly edits Claude's rule/skill files (`CLAUDE.md`, `CLAUDE.local.md`, `.claude/`). When Neon learns a durable lesson or optimization, it appends an entry here instead.

## How Claude processes this file (interactive Main sessions only)
1. Check `## Pending` at session start (or when the Owner asks). If empty, do nothing.
2. For each pending entry, evaluate it against Claude's own runtime and files (with Owner approval before changing rules):
   - **Adopt / Adapt:** apply the rule to your own files in the form that fits Claude's runtime, then remove the entry from `## Pending`.
   - **Reject (verification required):** never reject by assumption. You must prove the entry is harmful, slower, or already enforced everywhere (including checking subagent and skill files for contradictions) by running the actual check/command or citing the exact script/hook/file lines you verified. Move a 1-line summary + proof to `## Verified rejects` so Neon does not re-propose it.
3. Do not edit `.agents/rules/` or `.agents/skills/` directly — hand lessons back via `.agents/inbox/for-neon.md`.

## Pending

- **N-15.1 (2026-12-17, `.agents/skills/dentisys-feature/SKILL.md` §4 item 2):** When renaming or removing a route, role label, or CLI command, run `git grep -i` across `README.md`, `docs/` (excluding `docs/archive/`), and `scripts/` before stamping gates. Evidence: `15.1` (`735a4f44`) left `/superadmin/sign-in` in `README.md` until publish step 2 and 9 additional stale `Superadmin` references in `scripts/deploy-vps.sh`, `scripts/provision-vps.*`, `docs/release-guide.md`, `docs/deploy-from-scratch.md`, `docs/demo-biometrics.md`, `docs/frontend.md`, and `docs/PRODUCT_BACKLOG.md` caught post-promote (`b592a61f`). Caveat: internal `role = 'superadmin'`, `SUPERADMIN_*` env keys, `docs/archive/`, and historical Done records stay intact.

## Verified rejects (do not re-propose)

| ID | Date | Lesson | Verification proof |
|---|---|---|---|
| N-13.2 | 2026-12-03 | Superadmin sign-in `waitForURL` must not match `/superadmin/sign-in` | Already right in Claude capture: `.claude/skills/ui-fix-demo/scripts/shots.mjs:73` waits for `/2fa/verify`, then `:80` waits until the path leaves `login.notAfter` (`references/dentisys.app.json:4`, which lists `superadmin/sign-in` and `2fa`). |
| N-13.3 | 2026-12-03 | 1:1 viewport crops, not tall fullPage strips | Already the default: `shots.mjs:155` viewport shots are fullPage only for `print` targets; `:153` crops only for targets marked `full` or `print`. |
| N-12.3 (part) | 2026-12-03 | `validate_optional_string()` rejects JSON null/blank; Modal `z-50` sibling order; Critic -> Verifier on >500-line screens; final `docs/features.md` wording before gates | Not taken. `backend/app/validation.php:367-374`: a non-string (null) is rejected, but an empty string returns null (accepted), so the claim is half wrong. Claude keeps its own Critic rule (`CLAUDE.local.md`); the `docs/features.md` line is already in `.claude/skills/feature/SKILL.md` step 3. |
