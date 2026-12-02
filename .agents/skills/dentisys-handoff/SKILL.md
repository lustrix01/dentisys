---
name: dentisys-handoff
description: Session handoff workflow for DentiSys in Antigravity. Use when wrapping up a session, switching chats after a context-nudge, or preparing state for a new Antigravity or Claude session.
---

# DentiSys Session Handoff (Antigravity)

Keep handoffs grounded in git and file facts rather than conversation memory.

## 1. Collect factual state
Run one read-only command to capture:
- Current branch, `HEAD` sha, `git log --oneline <base>..HEAD`
- `git status -s` (any uncommitted files)
- `.git/dentisys-pass/` stamps matching `HEAD^{tree}` (`.check` and `.pg`)

## 2. Route durable rulings to their owning files
- Product decisions belong in `spec.md` (only with explicit Owner approval).
- Workflow/UI rulings belong in their owning doc or rule file — do not leave durable rules only in a handoff note.

## 3. No rolling state note
Main keeps the project state. Your report (section 4b) is the handoff; do not write a state file.

## 4. Optional archive handoff
Only write `docs/archive/HANDOFF_<YYYY-MM-DD>_<topic>.md` when the Owner asks for a committed handoff record (note: committing a doc changes `HEAD^{tree}`, so re-run `pwsh -ExecutionPolicy Bypass -File scripts/check.ps1 -DocsOnly` if publish stamps must stay valid on `HEAD`).

## 4b. Cross-agent handoff (for Main review — Setup 1 Neon High or Setup 2 Claude)
When writing a handoff for another agent that will review, merge, or fix the branch:
- Write a **factual report** of what was done — never imperative "Your Steps" telling the receiving agent how to review or merge.
- Include: worktree/branch/base/item commit SHAs (the report commit follows them), exact files and behavior changed per item, tests added (fail-before / pass-after for a fix or new behaviour; pass-on-current-code for a tests-only item), exact gate commands and results (including stamp hashes or why a stamp was not written), file overlaps with peer branches, and known gaps or pre-existing issues left untouched.
- For a headless Swarm Lead run (`agy-handoff.ps1`), also: **Path chosen** per item (direct / one worker / swarm) with its reason; **Lead & Worker models** (lead model id + each worker's name and model id); **Doubts (not acted on)** with the exact question per item left untouched.
- **Lessons & session chain:** up to 5 bullets of high-cost friction only (`mistake | cost | fix`), carried forward from earlier handoffs in the same task, plus this session's `conversation-id` (and prior `conversation-id`s) so `/learn` can also inspect `transcript.jsonl` at task closeout.

## 5. Report to Owner
1. Confirm the report is written and committed on the batch branch.
2. State in 1 line what a fresh chat might lose (if anything).
3. Give the exact 1-line starter prompt to paste into the new chat (include the prior `conversation-id` and carried-forward `Lessons` bullets, and note to run `/learn` once the full task finishes).
