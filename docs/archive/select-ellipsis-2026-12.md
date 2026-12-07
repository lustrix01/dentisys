# Select ellipsis (backlog 9.34), 2026-12

## Commits

- `fix(ui)`: every closed select ends with an ellipsis instead of cutting a word (9.34).
- `chore(workflow)` 7865b0ec: an options demo opens on the first device that changes when Desktop 1920 is marked `expect: same`.

## What the user sees now

- A closed `<select>` whose text does not fit ends with "…" instead of a cut word, in every role. The Faculty class pickers (Reports, Grade Computation, Email Management, Retention Monitoring) read "DENT101 · 1A · Dental Orientation a…" at iPhone 393, and the Email Management Course picker reads "DENT101 · De…" in its narrow desktop pill.
- Selects whose text fits look the same as before. The open list keeps every full title.

## Rulings

- The Owner chose the ellipsis (option A) over showing only code and section on phones (option B).
- The Owner widened it from the four class pickers to every similar select. One rule in `frontend/src/index.css` (`@layer base`: overflow hidden, `text-overflow: ellipsis`, nowrap) does this; a select can opt out with a utility class.

## How it was checked

- The reported case (DNUTRI 222) had already been shortened by the section de-duplication of 2026-11-29; DENT101 (the longest real title) still cut, so it was the test class.
- Real-app shots at 11 widths (320 to 1920) plus iPhone 393 dark for five pickers, Before from HEAD and After with the rule; `verify.py` 0 fail.
- Design review: pass. It toggled the rule on and off on 28 routes in five roles at 320, 393 and 1920 and found no select moved or resized.
- Not checked: Safari on a real iPhone (Chromium emulation only).
- [Demo](https://claude.ai/artifact/7z3xtJvg2dB5eZRqvpmCKo).

## Lessons

- A backlog item filed before a later fix needs its reported case rechecked first: the DNUTRI case no longer reproduced, a longer title did.
- A shared class string is shared by sibling pickers too: a search-and-replace on it also changed the School year and Course pickers. Check every match before capturing.
- When the same defect fits a whole element type, one base rule beats per-page edits: one line of CSS instead of 113 selects.
