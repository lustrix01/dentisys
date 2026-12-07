# Paper updates after the defense

The capstone paper was defended on 2026-12-03. This list holds every system change made after the defense, so the paper can be updated later from one place. Owner ruling (2026-12-07).

Temporary rule, until the Owner says the paper is updated: every `feat`, `fix`, `refactor`, `perf` or migration commit adds its row here in the same commit. Then this file moves to `docs/archive/` and the lines that point to it are removed. A change with nothing for the paper still gets a row that says "None" and why. Workflow (`chore(workflow)`) and docs-only commits need no row. When a change is promoted, its Status becomes "On production" with the date ([release guide](release-guide.md) "After a promote").

| Item | Commits | Status | What changed for users | Paper parts to check |
|---|---|---|---|---|
| 12.17 Identity check for grade decisions | `ef6d2aec`, `ed78ef50` | On production 2026-12-05 (`ed78ef50` on 2026-12-06) | Faculty Submit grades and Dean Approve grade change now ask for the account password, or the authenticator code when 2FA is on. 10 wrong tries per user in 5 minutes are refused; each wrong try is in the audit trail with the class name. | Grade submission and grade change approval process, security features, flow diagrams of submit and approve, screenshots of both dialogs |
| 15.8 Names surname-first in people lists | `12fc6586` | On production 2026-12-06 | Every table, list, picker and card of people shows names as `DELA CRUZ, Juan Miguel Jr.`, matching the exports. | Screenshots of any screen with a list of people, interface description of names |
| 15.2 Student name privacy (defense panel suggestion) | `c4c4fb7d` | On production 2026-12-06 | On Faculty, Dean and Superadmin screens with Student grades, attendance, retention status or rosters, each Student name and email shows as a locked frosted bar. Show names asks for the password or authenticator code; names stay shown for 15 minutes without activity or until Hide names. Exports and prints keep full names. | Data privacy and security discussion, screenshots of every staff grade, roster, report and dashboard screen, user manual steps for Show names |
| 9.36 Flaky 2FA recovery-code test | `dbbecca6` | Committed, not on production | None: test only. | None |
| 12.15 part 1 Clinic hours field removed from the API | `3505ba0a` | Committed, not on production | None: no screen showed it. | None now. Part 2 drops the `clinic_hours_completed` column: then the ERD and data dictionary |
| Midterm advisory menu closing after Publish | `8d29f513` | Committed, not on production | The menu stays open after Publish, as documented. | None: restores the documented behaviour |
| 9.34 Select ellipsis | `53b72cd6` | Committed, not on production | A closed dropdown whose text does not fit ends with "…" instead of a cut word. | None: screenshots taken later show the "…" |
