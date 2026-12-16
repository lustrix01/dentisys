# DentiSYS Product Backlog

The Owner-approved list of open work, the standing rules every change follows, and a one-line record of finished items. Implemented behaviour is in [spec.md](../spec.md) and [features.md](features.md); the order of work is in the [roadmap](roadmap.md). Who does which kind of work, and how it is validated, is in [AGENTS.md](../AGENTS.md).

The backlog is not exhaustive. The Owner may add, clarify, remove or reprioritise requirements at any time, especially after manual testing. Omissions are not permission to invent behaviour: when uncertain, ask the Owner. Verified defects that are not yet clarified wait in [review-findings.md](review-findings.md) until the Owner moves them here.

Item numbers are permanent; a built item waits in [On the demo, awaiting promotion](#on-the-demo-awaiting-promotion) until the Owner promotes it, then moves to [Done](#done) with its number.

---

# Priority (above the backlog)

Owner, 2026-11-23. Full text of each item is in its section below; P1–P3 (2026-11-19) are in Done.

**Highest** (agreed with the users and the Owner on 2026-11-23): 14.1 to 14.10, all on production (2026-11-24).

**Not yet prioritised** (the Owner ranks these next): 9.28, 12.11, 12.14, 12.15, 15.3 to 15.7.

---

# 1. Standing rules

- **Interface:** follow spec UI-001. New screens reuse the shared shell, sidebar/header, Card, table, modal, alert and form patterns; no role-specific shells, second design system or unrelated redesign.
- **Authoritative data (2.1, 6.1):** users, names, courses, sections, enrollments, assignments, invitations, grades, assessments, attendance, remedials, retention, notifications, audit events and operational settings come from the backend and PostgreSQL. Pure UI preferences (open/closed state, theme, collapsed sidebar) may stay in the browser. Mock fixtures stay isolated to automated tests, disposable integration environments and explicit development fixtures. Never reintroduce mock classes, grades, attendance or retention data on a Student, Faculty, Secretary or Dean screen. Gated prototype paths (`frontend/src/pages/student/studentGates.ts`) and development providers (`frontend/src/services/developmentProviders.ts`) remain; when a feature touches one, convert that feature only: find the browser or mock storage, the authoritative tables and the existing API, add the smallest backend contract needed, move the frontend to it, and keep deterministic test fixtures. No site-wide rewrite.
- **Manual-test data (2.2):** manual testing runs on database data, and every action can be checked in PostgreSQL. The development seed (`database/seeds/development-demo.sql`, accounts in [demo-accounts.md](demo-accounts.md)) and the integration fixtures (`tests/fixtures/live-stack.sql`) are kept realistic across all roles (Faculty, Students, courses, sections, assignments, enrollments, assessments, scores, attendance, invitation and retention states); a change that adds a data state the seed lacks extends the seed in the same commit.
- **Live Google verification (9.5):** automated Google tests are mocked. Live sign-in in a real browser is Owner-controlled; never request or store Owner credentials. If live testing finds a defect, scope the fix then.
- **iPhone checks (10.3):** every UI change that affects phones runs the Playwright WebKit iPhone sweep as part of its device check, and the Owner does a real-iPhone pass at 320 and 390 px per release. A real-device cloud is used only for a device-only bug.
- **Migrations:** ordered and additive, each tied to an approved requirement; no speculative or generic tables.
- **Definition of done:** database-backed data, role and ownership permissions, approved validation, required audit events and notifications, passing automated and integration tests, desktop and mobile checks, current-reference docs updated, and no change to unrelated behaviour. For data-changing workflows, confirm the database actually changed.
- **Email in tests:** testing must never email real or real-looking addresses: automated tests use mocks or Mailpit only, and manual checks need `EMAIL_PROVIDER=mailpit`, or `custom` with an `EMAIL_TEST_ALLOWLIST` of Owner-controlled addresses.

---

# 9. Known issues

- **9.28** Capitals (Owner ruling 2026-11-20, `ui-fix-demo/references/dentisys.md`): CSS capitals stay only on table column headers, the printed class list and the emphasised red action button of a dialog that needs it (Cancel · RETIRE, DELETE, CONFIRM). The Owhie merge removed them from 44 small labels; a recount on 2026-12-06 found about 247 places outside table headers and printing that still use them (small labels above a value, form labels, chips, headings), and the emphasised dialog buttons do not have them yet. One `ui-fix-demo` batch with its own demo; update `docs/frontend.md` "Page patterns" with the rule.

---

# 12. Next features (Owner, 2026-11-15)

Requested by the Owner. Each starts with the contract (fields, errors, examples) and the Owner's `/grill-me`, and any spec change needs the Owner's approval first.

- **12.11** Optional (Owner, 2026-11-23): Student UI and API support to withdraw biometric consent as an immediate pause (stops biometric check-in and face updates while keeping `.sface` locked until Superadmin approves a revocation request or the Student restores consent), distinct from 12.9 normal revocation requests (where `.sface` remains usable while pending). Needs migration relaxing `ck_biometric_active_reference`, contract, `/grill-me`, `BIO-002` update, and UI demo.
- **12.14** Optional (Owner, 2026-11-23): Follow-up UI responsiveness, theme/color alignment, and control placement polish pass for 12.12 and 12.13 (Grade Computation Midterm lifecycle banner, confirmation modals, Retention Monitoring / Email Management signposts, and Student Pending cards) to match site theme and improve mobile/desktop ergonomics. Needs a Before/After UI demo (`ui-fix-demo` / `Stage 2 Final Demo`) when scheduled.
- **12.15** Approved (Owner, 2026-12-06; first listed 2026-11-29): remove the unused `enrollments.clinic_hours_completed` database column and its read-only backend API projections (UI displays and exports were already removed). Two releases, because a rollback ships images only and today's images read the column: (1) remove every read and write (`AdminController`, `FacultyController`, `StudentAcademicController`, the frontend `clinicHoursCompleted` type and context field, the development seed and its generator, and the test fixtures) and promote it; (2) once that sha is the production rollback target, a new migration drops the column. Part 1 is done in code (2026-12-07) and waits for promotion. The seed generator still draws the unused `hours` value, so the seeded random stream stays the same.
- **12.5** Dropped (Owner, 2026-11-15): check-out with geofencing. In a classroom a Student who leaves is noticed, and a second check would double the time attendance takes; face enrolment flags (12.2) cover the real abuse.

---

# 13. User evaluation (IT Faculty and client, 2026-11-18)

The full report text, what DentiSYS did at the time, the gaps and the analysis are in [the evaluation record](archive/user-evaluation-2026-11.md).

Nothing open: 13.4, 13.10 and 13.11 were removed on 2026-12-06 ([cleanup record](archive/backlog-cleanup-2026-12-06.md)); the rest are in Done.

---

# 14. User reports (2026-11-23)

Reported by users on production, reviewed by them and the Owner on 2026-11-23. Check whether each is still open before starting it.

Nothing open: every item is on production (see Done).

---

# 15. Final defense panel (2026-12-03)

System suggestions from the final defense panel, with the Owner's first rulings (2026-12-06). Each starts with the contract and the Owner's `/grill-me`; every spec change needs the Owner's approval first. Manuscript and client-agreement notes from the same panel are outside this repository.

- **15.1** Associate Dean role and class creation ownership (panel items 1 & 3; Option 1 approved by Owner 2026-12-16; polish batch A1–A4 built 2026-12-16): relabeled every user-facing Superadmin title, role badge, sign-in heading, error/email message, audit role label, and demo display name (`Dev Associate Dean`) to **Associate Dean** while keeping internal `role = 'superadmin'`, `/api/admin/*` paths, and `superadmin@bicol-u.edu.ph` login email unchanged (no schema migration required); moved all 11 Associate Dean frontend routes to `/associate-dean/*` and unified sign-in on `/login` (removing `/superadmin/sign-in` and `/superadmin/*` while keeping mandatory 2FA on first sign-in); added `create-associate-dean`, `create-dean`, `move-associate-dean-email`, `reset-associate-dean-2fa`, and `bootstrap-leadership` to `account-admin.php`; added Associate Dean handover on Dean Profile (`/admin/profile`); moved manual **Create class**, one-shot **Import class** (registering missing Students, creating the class, enrolling selected Students, and optionally sending activation emails in one upload), full **Edit**, **Archive** (`finished`/`cancelled`/`mistake`), and **Restore** onto the Associate Dean **Classes** page (`POST /api/admin/classes`, `/update`, `/archive`, `/restore`; removed `POST /api/faculty/classes`), while Faculty retains Schedules & Rooms-only **Edit**, `finished`-only **Archive**/**Restore**, and existing-class **Import roster**. Spec `SYS-001`, `AUTH-001`, `AUTH-006`, `AUTH-007`, `REG-001`, `REG-007`, `REG-008`, `REG-009`, `ACA-002`, `IMP-001`, `CLS-002`, `CLS-003`, `ADM-001`, `ID-002`, and `ROOM-001` updated.
- **15.3** Grade submission opening date. Owner ruling: each term (ACA-002) gets a "Grade submission opens" date next to the existing deadline; before it, Submit is refused and shows the opening date, as iBU does. Changes GRD-004's "at any time". Open for the contract: who sets it until 15.1 exists, and whether withdraw and grade changes are affected.
- **15.4** Geofence presence. The panel asked how DentiSys makes sure Students are inside the classroom during attendance, since GPS is coarse indoors and can be spoofed (ATT-002, BIO-009 accepted limits). Owner ruling: find related literature first; no design before it. First findings (2026-12-06, no design chosen): [literature notes](archive/geofence-presence-literature-2026-12-06.md).
- **15.5** Rooms with a preset geofence radius. Rooms already store an optional location and radius that fill the session form (ROOM-001); geofence still starts off. Open: whether geofence turns on by default when the chosen room has a saved location.
- **15.6** Privacy statement on face data. The consent text already says the protected reference is deleted at the end of each semester (BIO-002, BIO-005). Open: stronger wording in the consent, or a separate Privacy Statement page stating complete deletion of facial data every semester.
- **15.7** Reports for administrative decisions. The panel asked for more reports that help the Dean decide. Owner ruling (2026-12-07): build all four proposed Dean reports, each with its own contract and `/grill-me`: (a) Course Outcomes: per course and term, students, pass / Remedial / 5.0 rates, average grade and the spread between sections of one course; (b) Students at Risk: Students Remedial or At-Risk at Midterm in 2 or more courses, or under a set attendance rate, names hidden as in 15.2; (c) Faculty Submission Record: per Faculty member and term, classes, students, grades submitted on time or late, grade changes requested and approved; (d) Term Trends: term over term by year level, Remedial rate, 5.0 rate, average grade and attendance rate. Suggested order: (a), (b), (c), (d). Paused by the Owner (2026-12-07) until the Owner meets with colleagues; (a) has an [agreed contract](archive/course-outcomes-contract-2026-12-07.md) (`/grill-me` done) and resumes from its proposal demo; (b)–(d) have no contract yet.
- **15.9** Failing inline grade label, Failed retention status / Re-enroll action, and per-student privacy reveal (panel items 6 & 7 + 15.2 upgrade; built in code 2026-12-15, awaiting demo and promotion): displayed 5.0 status reads "Failed" everywhere (internal `'irregular_reenrollment'` unchanged), Grade Computation and Faculty Reports show "RE-ENROLL" in Remarks on 5.0 rows, and Faculty and Student Retention Monitoring show a "Re-enroll" action explaining in-person re-enrollment outside DentiSYS; failing 5.0 grades display "Failed" inline across all roles' screens while passing and remedial 1.0–3.0 grades stay numeric, Student `GradePill` omits the redundant Passing/Cutoff/Deficient sub-pill, and hovering/focusing/tapping any grade reveals plain rating-number steps and numeric equivalents without `%` on rating numbers (exports, prints, raw score inputs, Grade Computation breakdown columns and aggregate averages stay numeric); clicking one hidden student name or email verifies identity once per 15-minute idle window and reveals only that student with a per-student Hide button, while the header retains Show all names / Hide all names. Spec `GRD-004`, `UI-001` and `UI-003` updated.
- **15.10** Superadmin Student ownership and Faculty restrictions (panel item 5; built in code 2026-12-16, awaiting demo and promotion): removed `POST /api/faculty/students` and `PUT /api/faculty/students/{student_id}`, removed Edit Student and manual Student registration from Faculty Classes & Rosters (replaced with searchable multi-select **Add Students to Class** respecting `UI-001` and read-only match-by-Student-Number Roster Import), and added Superadmin **Add Student**, **Import Students** (official PDF/CSV skipping existing Student Numbers), `Not invited` status, single/batch class-less Student invitations (`related_cs_id = NULL`), pre-activation Student editing, and post-activation audited Year Level editing on People & Accounts (moving to Associate Dean in 15.1). Spec `REG-001`, `REG-007`, `REG-009`, `ID-002`, `ADM-001`, and `IMP-001` updated.
- **15.11** Grade Computation Excel export & import round-trip (panel item 4; built in code 2026-12-16, awaiting demo and promotion): restored the 5th sub-tab **Import Grade Sheet** on active unsubmitted classes (hidden on past, archived, and submitted classes with server `GRD-004` `academic_class_section_is_closed` 409 lock), added dual-format `.xlsx` auto-detection supporting both DentiSYS's exported Comprehensive Grade Sheet (matching by Student Number first, then Name) and the official BUCDM multi-sheet workbook, and applied `UI-001` Student Name Privacy (`StudentName`, `NamesToggle`, and verified picker) in the import preview. Spec `IMP-001` updated.

---

# On the demo, awaiting promotion

Built and running on the demo, not yet on production. Each moves to [Done](#done) after the Owner promotes it.

Nothing at the moment.

---

# Done

Full text and Owner decisions of these items: [backlog items closed before 2026-11-14](archive/backlog-done-2026-11.md). Promoted to production on 2026-11-21 (sha c17ad942): [items built on 2026-11-20](archive/backlog-built-2026-11-20.md) [items from the Owhie merge](archive/backlog-built-2026-11-20-owhie.md) and [13.8](archive/backlog-built-2026-11-21.md). Promoted to production on 2026-11-23 (sha 37cf7379): [items from the emergency branch](archive/backlog-built-2026-11-23.md). Promoted to production on 2026-11-24 (sha 1bb190c1): [items from the polish branch](archive/backlog-built-2026-11-24.md), [changelog](archive/changelog-2026-11-24.md). Promoted to production on 2026-11-24 (sha 87d4e08c): [items from the Gemini swarm](archive/backlog-built-2026-11-24-swarm1124.md), [changelog](archive/changelog-2026-11-24-swarm1124.md). Promoted to production on 2026-11-29 (sha 2156313a): [combined changelog (includes ee1db3b5)](archive/changelog-2026-11-29.md). Promoted to production on 2026-12-02 (sha cbd061b2): [items built on 2026-12-02](archive/backlog-built-2026-12-02.md). Promoted to production on 2026-12-05 (sha 58fd3d7c): [item built on 2026-12-05](archive/backlog-built-2026-12-05.md). Promoted to production on 2026-12-06 (sha be95128c): [item built on 2026-12-06](archive/backlog-built-2026-12-06.md). Promoted to production on 2026-12-06 (sha c876b580): [15.2 built on 2026-12-06](archive/backlog-built-2026-12-06-15.2.md). Closed or removed in the 2026-12-06 cleanup (9.19, 9.20, 9.21, 9.33, 9.35, 12.6, 12.7, 13.4, 13.10, 13.11): [full text and reasons](archive/backlog-cleanup-2026-12-06.md).

- **9.34** Select text cut mid-word: fixed in code (2026-12-07), not yet on production. Every closed `<select>` in the app now ends with an ellipsis when its text does not fit (one `@layer base` rule in `frontend/src/index.css`), so the Faculty class pickers and the Email Management Course picker no longer read "Dental Orientation and Et" on phones or "Dental O" on desktop; selects whose text fits are unchanged and the open list keeps full titles. Owner chose the ellipsis over code-and-section only, then widened it to every select. [Demo](https://claude.ai/artifact/7z3xtJvg2dB5eZRqvpmCKo), [changelog](archive/select-ellipsis-2026-12.md).
- **9.36** Flaky 2FA recovery-code integration check: fixed in the test only (2026-12-07). `tests/database/trusted_devices_integration.php` signed in with the previous 30-second step (offset -1) and then sent the current one; a step boundary during the request made the first code two steps old, outside the server's one-step window. Each account's two codes now use the current step, then the next (offset +1), which stays inside the window and is always later than the last accepted step. No runtime change.
- **9.32** Midterm advisory menu after Publish: closed 2026-12-06 as not reproducible. The full `check-postgres.ps1` run on `c7da86e6` passed both `e2e/live/grade-submission.spec.ts` tests, which reopen the menu after Publish and after Update advisory; the old failures most likely came from the test's `div` card locator, since changed to `article`. The unmerged app fix `2a1f3daf` on `lighthal9-polish-tables` was not applied.
- **9.33** Faculty Reports school-year select fits "(Current)" (widened to `xl:w-64`; `6cd90ccd`).
- **9.35** Faculty Reports remark and attendance pills have dark-mode colours.
- **9.21** Flaky mocked tests: closed 2026-12-06; the last two passed 25 of 25 runs. A new flaky test gets its own item.
- **9.19, 9.20** Production `devops` password and the real-phone Face Registration check: handled by the Owner.

- **15.2** Student name privacy (frosted bars on staff grade, roster and report screens until Show names; spec UI-001 "Student name privacy"; `c4c4fb7d`).
- **15.8** Names surname-first in people lists (`DELA CRUZ, Juan Miguel Jr.`, spec UI-001 "Names in lists"; `12fc6586`).
- **12.17** Identity check before Faculty Submit grades and Dean Approve grade change (`GRD-004`; `ef6d2aec`).
- **12.16** Personal Faculty assessment presets (`GRD-005`, migration 074; `ee9dc903`).
- **9.37** Dean Grade Submissions `Approve` button uses Dean purple (`accent`) and `Change Requests` tab badge uses amber `countTone` (`d01f41b3`).
- **9.38** Faculty Grade Change banner styles `Discard` as rose outline (`draft` and `pending`) and `Pull back` as Faculty primary green filled (`d01f41b3`).
- **9.39** Discarding a follow-up grade-change draft preserves the prior `approved` / `rejected` banner, and the approved banner shows submitted + approved dates with `Request another grade change` (`d01f41b3`).
- **9.40** Dean Reports & Analytics removes the leftover Superadmin-only biometric revoke button and modal, keeping Face Check-In read-only (`d01f41b3`).
- **9.41** Student and Secretary sign-in (direct and 2FA) returns to `/student/classes?join=<CODE>` (including hyphenated codes) with Join a Class prefilled; non-student roles clear it (`d01f41b3`).
- **9.42** Faculty Assessment Presets modal keeps a single `New preset` button when 0 presets exist (`d01f41b3`).

- **9.27** The page you are on is plain text in the breadcrumb; the crumbs above it are links (78b33bb).
- **9.31** After a class switch in Grade Computation with no edits, a sidebar link leaves the page and closing the tab asks nothing (1b21689).
- **9.21** (part) Flaky tests fixed: `grade-release-gates.spec.ts:120`, `roster-import.spec.ts:58` and `:157` (f193cf8, 6fb61fe).
- **14.1** Faculty main action buttons use #338037 (`clinical-600`) at rest (06bb1a1).
- **14.2** Secretary requests: Approve selected and Reject selected in each group header; the page-wide select-all and Approve selected are gone (06bb1a1).
- **14.3** Retention Monitoring Send advisory and Send remedial notices are links to the matching Email Management tab; the row checkboxes are gone (fd41be4).
- **14.4** Reports & Export, Retention & Remedials lists only students in retention or remedial in the selected school year (676b03e).
- **14.5** Student Attendance Logs export to Excel and PDF, with the rows as shown (1fe64d0).
- **14.6** Change Faculty reason: 8 to 240 characters, shown in the label and checked by the server (06bb1a1).
- **14.7** My Classes card header: the course label never wraps (06bb1a1).
- **14.8** The sign-in page explains a class join link (06bb1a1).
- **14.9** Six new in-app notices per role, NTF-002 (351c0b0).
- **14.10** A school year, course or class chosen in one page's filter carries to the user's other pages with that filter, every role, until sign-out (9f7dc12).
- **9.25** The remaining reason dialogs (Superadmin Audit Trail revoke, grade change Send for Dean approval, Dean Reject Grade Change) show the 8-character minimum and check it on click.
- **9.29** Grade Weights title no longer runs under Reload on phones; the Assessments sticky header no longer covers the class picker.
- **9.30** Dean Grade Submissions falls back to the classes' own term dates when Academic Terms has no matching row.
- **12.9** Face revocation needs a reason and Superadmin approval; non-matching face updates are blocked (F2); repeat revocations are flagged (F3); Superadmin Face Enrolments page (migration 072).
- **12.10** Withdrawing biometric consent can no longer delete an enrolled face without approval.
- **12.12** Final grades and Retention Status appear outside Grade Computation only after Submit grades (migration 073).
- **12.13** Midterm advisory publish, update and unpublish from a `Midterm advisory` menu next to Submit grades. Commit c0468c3.
- **9.23** A malformed recovery code on the 2FA sign-in page fails as a wrong code ("Invalid recovery code.", 400) instead of a server error. Commit bb2bdbe.
- **9.24** 2FA "Remember this device for 30 days" at sign-in (migration 069), with "Forget my trusted devices" in Profile. Commit 112b338.
- **9.26** "Remember me for 7 days" on `/login` (migration 070); unticked sessions end when the browser closes; never for the Superadmin. Commit c410bc6.
- **12.8** The Superadmin signs in only at `/superadmin/sign-in`; `/login` refuses it and its page refuses every other role. Commit f0a171e.
- **13.6** (review part) Past Sessions tab in the Faculty Sessions dialog: ended sessions newest first with their counts, a From–To filter and revoked sessions behind a switch; a card opens its roll call; past-school-year and Finished classes open Sessions with only this tab (UI-005). Commit ff6f6e1.
- **9.22** Layout batch: shorter desktop header with a 44 px Home breadcrumb target, collapsed sidebar labels fit at iPad 820, Audit Trail role on its own line at 320 px, Faculty Reports Retention & Remedials as phone row cards (with 13.3's 320 px column). Owhie merge 5210a14.
- **9.25** (Secretary part) The attendance change request labels its reason "Reason (at least 8 characters)"; Send for approval stays clickable and a short reason shows the error. Owhie merge 5210a14.
- **13.3** Report generation, rest: Dean and Faculty reports and exports count each course enrollment with its own grade, the attendance sheet and remedial summary exports, and the follow-ups approved 2026-11-19. Owhie merge 5210a14 closes its last open part (9.22).
- **13.5** Faculty Retention Monitoring puts the grade right after Student on all three tabs; At-Risk Students and Remedials tick rows and open Email Management with them preselected (Send advisory / Send remedial notices). Owhie merge 5210a14.
- **13.6** (hint part) Start Session says "You can change the date and time." Owhie merge 5210a14.
- **13.7** Confirmations before every one-click data change that had none: single-row Approve / Reject of requests, join requests and join switches (automatic approval on warns that anyone with the code joins without review), Save grade weights, Superadmin restores. Owhie merge 5210a14.
- **13.8** Grade submission, deadlines and Dean approval (GRD-004, migration 071): Faculty submit a class's grades (24-hour withdraw), the class locks with its shared grade weights, grade changes go through a draft the Dean approves or rejects on the new Grade Submissions page (Superadmin read-only), and each term has a deadline on Academic Terms. Contract: [grade-submission.md](contracts/grade-submission.md). Commit 8dca163.
- **P3** Owhie's `owhie-responsive` (exports, confirmations, session scheduling) merged with `lighthal9-superadmin`, six Owner rulings applied; `lighthal9-responsive` moves to that merge. Record: [owhie-exports-sessions-merge-2026-11.md](archive/owhie-exports-sessions-merge-2026-11.md).
- **P2** Superadmin pages checked on the device list (11 core devices, light and dark): no sideways scroll or cut-off text; phone card labels on People & Accounts, Face Enrolment Flags and Course Catalog use the readable small-text grey. Layout findings shared with the Dean are 9.22.
- **P1** Superadmin Classes with live records: every Faculty member's real classes and rosters, read-only, with one action, Change Faculty (grade weights copied to the new Faculty member). Contract: [superadmin-classes.md](contracts/superadmin-classes.md).
- **13.9** Dean and Superadmin as separate roles and accounts: the Dean keeps Dashboard, Reports & Analytics, Faculty Invitations and My Activity; the Superadmin (one account, created by the server script, 2FA required at the first sign-in) gets setup, accounts, the audit trail and the Dean handover. Contract: [dean-superadmin-split.md](contracts/dean-superadmin-split.md).
- **9.14** Notice banner, empty state and loading state standards on the Faculty, Secretary and Student pages (small dashboard panels keep a one-line message).
- **9.15** People & Accounts phone cards wrap emails only before "@".
- **9.16** Superadmin account actions: sign out everywhere, reset 2FA, revoke face enrollment, Invited people with resend and revoke, People and Course Catalog Excel export.
- **9.17** People & Accounts course and class-section filters (this school year).
- **9.18** Pinned header row and first column on every screen table.
- **12.1** Account management in Superadmin mode: move a Faculty or Student account to a new email (compromised mailboxes) and correct names; retired emails; a server script for the one-Dean handover. The Dean and the Superadmin stay one account and permissions stay tied to the roles (Owner rulings 2026-11-15). Contract: `docs/contracts/roles.md`.
- **12.2** Face enrolment flags: Update my face (matching updates raise nothing), faces expire at term end again (Owner, 2026-11-16), and a Dean-only Face Enrolment Flags page for re-enrolment within 30 days of the Student's own withdrawal (F1) and updates whose new face does not match (F2); nothing is blocked. Contract: `docs/contracts/face-reenrolment.md`.
- **12.3** Simpler session setup: Windows-style clock picker for the four session times, Start session filled from the class's current or next meeting (opens 15 minutes early; class grace periods Present +30, Late +45 from the opening), cutoffs and face/geofence under More settings, and Sessions from the Weekly Schedule (auto-sessions for the next 7 days, labelled Auto; turned on in the class Edit dialog). Spec ATT-001 and ATT-008; contract: `docs/contracts/session-creation.md`.
- **12.4** Join a class by code: each class has a code and link that only its Faculty see and share (hidden on the class card with an eye button; Join code button on the roster with New code, Code On, Auto-Approve and the join requests); Students join from My Classes after seeing which class the code belongs to; Faculty approve or reject. Spec CLS-004; contract: `docs/contracts/class-join-code.md`.
- **3.1** Read-only profiles with a Change Name action for every role.
- **3.2** Authenticator confirmation for name changes.
- **4.1** Dean My Activity: dropped; the Audit Trail role filter covers it.
- **4.2** Dean Dashboard: server-backed metrics, no Quick Actions block (tested).
- **4.3** Faculty invitation rows start with a read-only View action; the Invitation Details dialog shows name, email, status, sent and expiry dates and the invitation's email history, with no token or link.
- **4.4** Dean Settings: no Course Component Ratios or Retention Standard setting (tested).
- **4.5–4.7** Superadmin mode (spec ADM-001, [contract](contracts/superadmin.md)): Dean / Superadmin switch; Audit Trail class work; Course Catalog edit, retire and restore (migration 060); People & Accounts deactivate and reactivate.
- **4.9** Dean / Superadmin regroup (spec ADM-001): the Dean view keeps Dashboard, Reports & Analytics and Classes; Superadmin mode gets an Overview plus People & Accounts, Faculty Invitations, Course Catalog, Academic Terms, Rooms and the only Audit Trail; Course Catalog and People & Accounts filters (People filters run on the server); Page patterns standards for page header, notice banner, empty and loading states.
- **4.8** Invitation Details matches email history by invitation id (migration 059 stores it on each invitation email), falling back to the address for older emails.
- **5.1** Faculty Dashboard: no repeated Quick Actions or duplicate class figures (tested).
- **5.2** Grade Computation confirms mutations, not interactions: a Save that deletes saved scores asks first, the grade-sheet import asks once with a summary, and leaving the page through an in-app link (or closing the tab) warns only when unsaved scores or grade weights would be lost. Browser Back/Forward is not guarded (needs a data router).
- **5.3** Midterm Watchlist offers no remedial action; the server refuses remedial without a final grade (tested).
- **5.4** Faculty Remedial Record dialog: Student Number, both attempts with Faculty notes and a completion date (set once when the result is recorded, migration 058; older records show Last updated), and the cost-recovery grade, result and date.
- **5.5** Future worksheet dates: sessions can be scheduled or viewed, not recorded.
- **5.6** Attendance roll call lists (Faculty and Secretary) keep a solid sticky header inside their bounded scroll box.
- **5.7** Email Management filters by Course and Class Section; recipients are chosen from the rows, with no individual-student dropdown. Ticked recipients stay ticked when filters change; on desktop the search box sits on its own row.
- **5.8** Email History built from the outbox, one row per send action.
- **5.9** Class archiving gaps: Cancelled and Created-by-mistake classes are excluded from Email Management, school-year lists and offering-wide grading; archived-class messages match the server.
- **5.11** Client requests: cost-recovery remedials implemented; the remove-student error was not reproduced.
- **7.1** Secretary Dashboard: no Quick Actions; status, alerts and pending work remain (tested).
- **7.2** Manual Override filtering: date, then session, then records; revoked sessions view-only.
- **8.1** Field validation: form inputs carry the server limits; assessment title ≤ 255, Student Number 3–50; the server counts characters; server field errors show under the field.
- **8.2** 2FA settings: recovery-code regeneration and turning 2FA off are limited to 10 attempts per 5 minutes per user; regeneration is audited ("Regenerated recovery codes.").
- **9.1** Faculty Dashboard counts only classes still running in the current school year, like the Classes & Rosters Assigned tab.
- **9.2** Grade Computation tab strip on phones: no horizontal scrolling at 320–390 px; the shared section tabs wrap with short names.
- **9.3** Main bundle size (2.3 MB, 565 kB gzipped): the ineffective dynamic import of `apiClient` is fixed; the size is left as is by the Owner; reopen if first load on phones feels slow.
- **9.4** iBU look on every export (navy report-name row, light-blue header rows, white PDF header with a navy rule); the Faculty Reports Grade Summary uses iBU's columns (Student Number, Full Name, Status, Midterm, Tentative, Final, Completion, Notes) with LAST, First names.
- **9.6** November 2026 polish-audit UI follow-ups.
- **9.7** Wording: DentiSYS in everything users see; Student No. in table headers and phone cards, Student Number elsewhere; Student Details; Dean; Faculty. Full Matrix switch reads "Name / Student No. and name". The authenticator app entry keeps "DentiSYS".
- **9.8** Shared tab bar standard (white card bar and grey list switch).
- **9.9** Full Matrix View loads all scores in one request per class; Show computation at every width; the Reports Assessment Scores sheet and PDF print show Score, %, Transmuted, Average % and Weighted.
- **9.10** One small-capitals header style on every table (docs/frontend.md Page patterns; tested).
- **9.11** The shared Email history table becomes stacked cards below 768 px.
- **9.12** Profile security cards use a 16 px inset on phones.
- **9.13** Export wording: a dash for no clinic hours or no score yet (PDF), Midterm Watchlist status Graded / Missing scores / Pending, names LAST, First in every remaining export.
- **10.1** T1 transmutation: fixed formula, optional per assessment, new assessments start with it on.
- **10.2** T4 Full Matrix View unsaved scores kept in the tab and offered back after a forced sign-out.
- **10.4** T8 + T11 grading clarification: course-level remedial, two attempts at 75%, cost recovery.
- **10.5** GoogleLinkCard confirm-password field has the standard show/hide control and a screen-reader label.
- **10.6** The Features page badge reads "PDF / CSV Roster · Excel Grades"; a synthetic partially readable grade-sheet fixture is tested.
- **10.7** Phone pass: Student Retention cards full width; Face Registration "Back to terms" never splits and its ID line is readable in dark mode.
- **10.8** Session cards: the Scheduled date line aligns with its title; View-only checked and correct.
- **10.9** T9 session restored after closing the browser: intended behaviour.
- **10.10** A new assessment in a category named Attendance starts with transmutation off.
- **11.1–11.4** Docs-audit defects: development show-link flags forwarded, single-server start scripts check every required biometric key, timezone/CA/biometric timeouts settable on single-server and VPS, unused watchlist-unlock route removed.
- **11.5** A session whose class end equals its opening time is rejected: "Class end must be after the opening time."
- **13.2** Remedial notices are sent only from Email Management → Remedial; saving a date never emails; Retention offers Preview and send notice (EML-001, 2026-11-18).
