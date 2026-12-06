# DentiSys specifics

Repo `C:\Users\decha\Desktop\Github\dentisys`. Rules in `AGENTS.md` and `CLAUDE.local.md` win over this file. The last full series was `docs/archive/ui-polish-2026-10.md`: read it for the rulings and the lessons.

## Run
- Stack: Docker Desktop must be running (it can be stopped after a reboot). Start it with `docker compose up -d`. The app is at `http://localhost:5173` and the Vite dev server hot-reloads, so code edits show without a rebuild.
- App config for the scripts: `references/dentisys.app.json`. It uses the seeded dev accounts only. Never read `~/.dentisys/demo.env` passwords into chat.
- Device audit: `npm run audit:devices` from the repo root. The spec is `audit/device-audit.spec.ts`; the devices are in `audit/devices.json` (shared with `shots.mjs`). Output goes to `audit-output/`, which is gitignored; keep scratch scripts there too. Filter with env vars:
  - `AUDIT_TIER=quick|core|full` (2 / 11 / 17 devices; default full);
  - `AUDIT_DEVICES="iPhone 393,Desktop 1920"` (names from devices.json);
  - `AUDIT_ROLES=faculty` (public, superadmin, admin, faculty, secretary, student; the Superadmin signs in with a code from the seeded dev authenticator, one per 30 s, so its sign-ins are spaced out);
  - `AUDIT_ROUTES=/grades`;
  - `AUDIT_THEMES=light`;
  - `AUDIT_NO_TABS=1`;
  - `AUDIT_SELECT=CLINIC-4A` (picks the option containing that text in each page's selects first, so tables have rows; the default class is often empty).
- One-page capture for the `ui-review` agent: `UR_ROLE=faculty UR_ROUTE=/reports UR_SELECT=CLINIC-4A npm run audit:ui-review` (spec `audit/ui-review-capture.spec.ts`; Desktop 1920 and iPhone 393 unless `AUDIT_DEVICES` is set). It shoots every tab and every state a control opens or changes, each in light and dark, into `audit-output/ui-review/<role>-<route>/<device>/` with a `manifest.md`. All server writes are blocked during the capture, so it never saves anything. `npm run audit:ui-review-page -- audit-output/ui-review/<role>-<route> [review.md]` turns the agent's report into `review.html`: each defect beside the shots its "Seen:" codes name, plus every state in light and dark (a script, no model).
- Devices: `audit/devices.json`. Core is one device per app width band (320, 360, 375, 393, 480, 744, 820, 1032, 1366, 1470, 1920); iPad mini 744 gets the phone layout (<768). When a `max-[Npx]` rule or the 768 phone check changes, update the bands there.
- Shots of states that a step creates or destroys (open a draft, send, approve, discard): run separate `shots.mjs` calls per target and device, with a small API script between them that sets the state; shoot the read-only states first and reset the data between the Before and After runs, because a Before step that writes (old code accepting a send, a discard) changes what After starts from (2026-11-30: a Before discard removed the approved state and it had to be recreated).
- Git Bash turns "/route" args into Windows paths (also container paths in `docker compose exec`). Prefix commands with `MSYS_NO_PATHCONV=1`.
- Capture against the real backend (`shots.mjs`). The access token lives only in memory and survives a reload thanks to the backend's refresh cookie. In a fully mocked capture (no backend), `page.goto()` after login therefore shows a blank page: navigate client-side instead (`history.pushState` + `popstate`). Use mocked capture only when Docker truly cannot run.
- Second-copy pages: real student accounts use `frontend/src/pages/student/RealStudentSurfaces.tsx`, not the prototype `pages/student/*.tsx`. A change to one copy usually needs the other.

## Gates
- While iterating: `npx tsc -b` from `frontend/`.
- Before a commit: run `pwsh -NoProfile -File ./scripts/check.ps1 *> "<scratchpad>\check.log"` with the PowerShell tool in the background, as a child `-File` process (an in-process `& script *> log` dies on Node's stderr warning). Read the exit code and the failing lines (or the last ~40 lines); open the whole log only on failure.

## Standing Owner rulings (UI)
- Keep items on their old line by tightening padding or gaps. Never split a label. Move a whole group down only when it cannot fit.
- Tabs that don't fit wrap whole tabs to a second row. Exceptions: Student My Classes tabs and the Scores view toggle stay side by side.
- Codes, IDs and chips never break. Tables scroll sideways inside their card.
- Stat-tile labels wrap only between words, and values never wrap.
- Casing: follow spec.md UI-001 "Owner decision (2026-11-06): Interface casing". Short form: names of places/fields (page, card, section and dialog titles, tabs, sidebar items, column headers, form labels) are Title Case; everything else (buttons, links, chips, status values, hints, tooltips, toasts, errors, message headings like "No scores yet") is sentence case. Roles, Midterm/Finals/Lecture/Laboratory, DentiSys/BU/Google, ID/PDF/CSV and 1st/2nd Semester are always capitalised; a page, tab or button name quoted in other text keeps its own casing ("Open in Retention Monitoring"). Never type ALL CAPS (CSS does it); only the printed class list header is in capitals.
- Capitals (2026-11-20, after Owhie's merge): CSS capitals (`uppercase`) only where they do a job: table column headers, the printed class list, and the emphasised action button of a dialog that needs it, together with its red highlight (retiring a class: Cancel · RETIRE; also DELETE, CONFIRM). The Owner chose this for users after research showed design systems use colour alone; the text stays typed in normal case and CSS does the capitals. Every other label, chip, heading, form label and button uses its normal casing. Places still in capitals elsewhere are a backlog batch, not fixed on the side.
- Desktop 1920 stays pixel-identical unless it is broken there.
- No hand-made imitation demos of DentiSys screens (2026-11-18): every demo uses real screenshots of the running app, because a copy does not prove how screens look.
- New features fit into the page as if they were always there (2026-11-16): a toolbar button that opens a dialog (with a count badge when something waits), settings inside the existing Edit dialog, a side card that copies the neighbouring side card exactly. Never a new full-width card or bar stacked above a page's main table or list.
- A status that stays on screen for most of the term (e.g. "Midterm advisory not published") goes into its toolbar button (label, count badge, ▾ menu), never into a card or bar of its own between the toolbar and the tabs (2026-11-23, 12.13 Midterm advisory bar: "awkward and cluttering"). Bars stay for short-lived states that need action (submitted with Withdraw, grade change draft).
- New controls use the role's colour (`docs/frontend.md` "Selected colour") and the same height and corner radius as the buttons beside them in the same card; on phones (393) a change adds no header or banner chrome above the main content (2026-11-23, lessons from 12.12 and 12.13).
- Improve inside today's layout (2026-11-07). Restructuring pages for consistency's sake was rejected ("before was easier on the eyes").
- One control per job on a toolbar (2026-11-17): Reports keep one Excel and one PDF control; a tab with several reports turns each into a ▾ menu instead of adding buttons.
- Open menus and popovers never print: their panel carries `no-print` (2026-11-18).
- A status in a table with a pinned first column may wrap on phones when one line cannot fit beside the pinned column even after swiping (2026-11-19, Faculty Retention "Remedial exam scheduled": one line from 480 px up, phones wrap). Readable beats one line; measure the room before forcing `nowrap`.
- No dropdown to pick one student or record where the page already has a search bar (2026-11-20, 13.6): the search box narrows the rows instead. A dropdown filter of students was counter-productive before.
- Bulk actions on grouped lists sit in each group's header, not in a bar above the list (2026-11-23, 14.2 Secretary requests): "Approve selected" / "Reject selected" greyed out until a row is ticked, "Approve all" / "Reject all" once every row in the group is ticked, each behind a confirmation dialog.
- Time entry is the clock-style wheel (`components/TimePicker.tsx`), never a grid of tap buttons.
- Demo shots keep the page's existing toolbar in frame, or the Owner reads the toolbar as removed.
- A demo shows each device's whole screen (2026-11-20, iPad Pro 13 looked cut): only print and full-page shots are trimmed to their top; `build-demo.py` never crops a viewport shot.
- Proposed controls stay as close to today's look as possible: no extra information folded into a control's text (a picker showing "CLINIC-4B · Section #22" was rejected as clutter); add a minimal affordance such as a ▾ instead.
- When the Owner reviews only some pages, their verdict covers only those: show each other page instead of reverting or changing it on their behalf.
- Justify each change honestly, and say when a page needs no change.
- Colours:
  - Dead Tailwind classes become whatever renders today's look.
  - Small grey text is `text-slate-500 dark:text-slate-400`, except placeholders, disabled text and icons.
  - Tailwind 3.4 has no 150/202/205/350/450/550/650/750/850 shades.
- Table style (2026-11-27, Course Catalog pilot, "it got worse"): rejected all four of tinted accent chips behind codes, flat icon buttons without their grey boxes, tighter rows with centred numbers and a two-line Classes cell, and phone cards that fold the values into one wrapped labelled line without the status chip. A sideways-scrolling table on phones was dropped too (393 px showed only code and title, no actions).
- Tables (2026-11-27, Owner's words): tables "felt like looking through a spaghetti wiring. Just plugged in to make things work at first, then left and forgotten." The complaint is inconsistency between pages, worst on phones where Faculty tables turn into cards that differ page to page; fine-looking desktop tables still count. Fix it with one shared table and phone-card standard used everywhere, not by restyling one page.
- Table standard (2026-11-27): the Owner chose Neon's Option B (`.data-table-ruled`: purple top rule, tinted header, column dividers, purple hover bar; phone cards with a purple left spine, status chip top-right, shaded 2×2 metric box, boxed actions bottom-right) over the denser minimal Option A: "A might look minimalistic, but it's going to be a hassle for the users to look at." Readability for users beats minimalism.
- Tables over cards (2026-11-27, Owner's words): "Table form is always better ... the tables allow easier navigation, also allows proper sorting, sure the cards look nicer, but it will be bothersome for the user to scroll down and find a person." Use a table unless cards are really necessary: cards only below 640 px; from 640 px up a table that does not fit scrolls sideways inside its own box (spec.md UI-001). Faculty uses Faculty green (`.data-table-ruled-clinical`), not purple.
- Hidden data needs a designed look, not characters (2026-12-06, 15.2): rows of `D***, J***` were rejected as an excel spreadsheet full of asterisks, and a Show control in the top bar or toolbar, away from the hidden names, as hard to find. Put the reveal control where the hidden thing is.
- Look demos come only from `assets/template.html` via `build-demo.py`. Reuse one link per series (Stage 1 options and Stage 2 final share it).

## Ship (only when the Owner says push/deploy)
Follow `docs/release-guide.md` steps 2–7, with live checks of the changed spots in step 6.
