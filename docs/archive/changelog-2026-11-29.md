# Production changelog: 2026-11-29 (combined release)

Promoted sha `2156313af2c9` (branch `lighthal9-responsive`).
Previous production sha `ee1db3b5e84e` (2026-11-29, unlogged at the time; included below).
Last logged production sha `87d4e08c54c0` ([changelog-2026-11-24-swarm1124.md](changelog-2026-11-24-swarm1124.md)).
No database migrations across either release.

---

## Release 2: `2156313af2c9` (2026-11-29 — current promotion)

### Every role

- **Person-name tables sort by last name** (commit `f76aacbd`).
  - Person-name columns now sort by canonical last name, then first name, middle name, and display name, with compound-surname (`Dela Cruz`, `De la Cruz`, `San Jose`) and prefix/suffix fallback handling.
  - Applied across all 8 client-side person-name tables (Faculty Attendance Monitoring, Secretary Attendance List, My Classes & Rosters, Email Management, Faculty Reports, Retention Monitoring, Grade Computation, and Faculty Invitations) and Superadmin **People & Accounts** on PostgreSQL (`person_identities` `last_name`, `first_name`, `middle_name`).

### Faculty

- **Roster import preview sort and Select all scroll** (commit `4bc32c78`). Preview rows now follow a 4-tier stable sort (errors first, unselected flagged rows, other unselected rows, selected rows last), and **Select all** scrolls the preview list to the top.
- **Attendance session edit guard** (commit `4bc32c78`). **Edit session parameters** is hidden on active and non-scheduled sessions; the Edit Session Modal locks cleanly on `ATTENDANCE_SESSION_NOT_EDITABLE` while keeping `409 CONFLICT` schedule-overlap retries working.
- **Roll-call toolbar and ruled-table alignment** (commit `4bc32c78`). **Overridden** and **Recorded by** filters now sit to the left of **Mark all unrecorded as present**. Status, standing, stage, and remarks pill columns are centered across ruled tables, and Remedial Progression **Actions** cells are right-aligned.
- **Live assessment attendance sessions** (commit `4bc32c78`). Added `GET /api/faculty/attendance/sessions`, merged live non-revoked sessions into the assessment modal picker, and validated `POST /api/faculty/assessments` against non-revoked `attendance_sessions` (with legacy `attendance_records` fallback).

### Student

- **Retention Monitoring locked Midterm % and View exam** (UI-003, commits `4bc32c78`, `2156313a`).
  - Submitted periods-mode classes now return and show the locked Midterm % snapshot on Student Retention Monitoring while keeping Midterm Advisory retired after submission.
  - Added an **Actions** column with a bordered **View exam** button (and a neutral dash on overall-mode rows).

---

## Release 1: `ee1db3b5e84e` (2026-11-29 — previous unlogged promotion)

### Every role

- **Table and phone-card standard rollout (T1, T2, T3)** (UI-001, commits `f6352971`, `2c9f8978`..`c2a1fe50`, `b4388426`..`d4bb3e84`).
  - Adopted the ruled table standard (`.data-table-ruled`) with role-coloured top rules, header tints, vertical column dividers, right-aligned tabular numbers, and role-spine phone cards below `640 px` (tables remain tables with horizontal scroll from `640 px` up).
  - **Superadmin / Dean**: Course Catalog (`f6352971`, purple) and shared Email History (`958b0ff5`, purple on Admin).
  - **Faculty**: My Classes & Rosters, Attendance Monitoring, Retention Monitoring, Email Management (including Email History), Reports & Export, and Grade Computation (`2c9f8978`..`c2a1fe50`, clinical green `.data-table-ruled-clinical`), including iPad 820 fit fixes and dark-mode contrast fixes for disabled remedial buttons and report remarks/attendance pills (`9ee81213`).
  - **Audit Trail (all roles)**: Ruled table from `640 px` in the viewer's role colour (Superadmin/Dean purple, Faculty green, Secretary blue `.data-table-ruled-blue`) with role-spine phone cards below `640 px` (`d7aa2ce8`).
  - Reports: [report-tables-2026-11-27.md](report-tables-2026-11-27.md), [report-tables-faculty-2026-11-27.md](report-tables-faculty-2026-11-27.md), [report-tables-polish2-2026-11-27.md](report-tables-polish2-2026-11-27.md).

### Faculty

- **Grades & Assessment Summary CSV export and Full Matrix row highlight** (GRD-002 / UI-002, commit `5d1488f6`).
  - Added surname-sorted **Export CSV** (A–Z by `LASTNAME`, ALL CAPS names, `1.0–5.0` / `INC` / blank grades, blank `REMARKS`, `NOTE` with `lack activity` for missing scores or incomplete/remedial reason, UTF-8 BOM, formula guard) alongside Export Excel and Export PDF.
  - Selecting a student row in **Full Matrix View** highlights the full row across pinned and scrolling columns; clicking again unselects it; clicking inside a score input leaves the highlight unchanged.
- **Midterm Advisory sent status fix** (commit `1600773c`). Fixed `handle_faculty_retention_get()` closure capture so sent Midterm Advisory emails report **Sent** instead of staying **Not sent**.
- **Deduplicated class section labels** (commit `1600773c`). Stripped repeated course-code prefixes from section labels across My Classes, Retention Monitoring, Email Management, Grade Computation, and Reports.
- **My Classes cards reworked** (commits `1eb8d39e`, `1600773c`). Replaced translucent `.glass` cards with solid white/slate cards with a green left spine, and moved **Edit** and **Archive** to compact boxed icon buttons beside the status chip in the top-right header so **Add Student** and **View roster** sit on one footer row.
- **Secretary requests reworked** (commits `b4388426`, `c62a51b9`, `d4bb3e84`). Grouped into one card per session with flat rows inside, ruled clinical table from `640 px`, green-spine phone cards below `640 px`, and removed the repeated `"Reason:"` prefix in values.

### Student and Dean

- **Clinical hours displays removed and Student overview trimmed** (commits `1600773c`, `54855afa`).
  - Removed **Overall Grade** and **Clinical Hours** KPI cards from Student Dashboard Academic Progress Overview (leaving Enrolled Classes, Attendance Rate, and Retention Alerts).
  - Removed unused clinical hours chips and columns from Student **My Classes** (current, archived, and other school-year enrollments) and Dean **Reports → Retention** (on-screen table and print PDF). Optional database column removal is tracked as backlog `12.15`.

### Deployment and behind the scenes

- **Superadmin creation at VPS setup and provisioning hardening** (SYS-001 / DEL-001, commits `daff762d`, `321b3906`, `64ce954f`). New servers create the Superadmin during `provision-vps.ps1` / `deploy-vps.sh` using `account-admin.php create-superadmin --skip-if-exists`; setup verifies Gmail SMTP login before touching the server, handles older web images cleanly, and falls back if `ssh-keyscan` returns no key on rebuilt instances. Reports: [report-provision-superadmin-2026-11-28.md](report-provision-superadmin-2026-11-28.md), [report-provision-hardening-2026-11-28.md](report-provision-hardening-2026-11-28.md).
- **Hosting docs updated to AWS EC2 Singapore** (DEL-001, commits `dd9cf817`, `dd18af5b`, `0bd613b5`).
- **Tests** (commits `a08c73e0`, `59212f77`, `796ad9b7`, `ee1db3b5`). Added Philippine mobile and name-affix edge-case tests; scoped live grade-submission card chip lookup to the `<article>` element.

---

## What users notice right after the promotion

- Tables across Course Catalog, all Faculty pages, Email History, Secretary requests, and Audit Trail now use the accent-ruled table layout from `640 px` up and compact spine cards on phones below `640 px`.
- Person-name tables across the app sort alphabetically by last name rather than first name.
- Faculty can export a surname-sorted CSV from Grades & Assessment Summary, highlight full rows in Full Matrix View, link assessments to live attendance sessions, and see accurate **Sent** status for Midterm Advisories.
- Students see their locked Midterm % and a **View exam** action on submitted periods-mode classes in Retention Monitoring, and no longer see unused Clinical Hours displays.

## Database and rollback

- **No database migrations** between `87d4e08c54c0` and `2156313af2c9` (`git diff 87d4e08c..2156313a -- database` is empty).
- Rollback to the previous production release: `.\scripts\promote-prod.ps1 -Sha ee1db3b5e84e` (or `.\scripts\promote-prod.ps1 -Sha 87d4e08c54c0` for the 2026-11-24 release).

## Verification status

This changelog was written from the commit history between `87d4e08c54c0` and `2156313af2c9`, the commit messages, and the linked archive reports.

- **Local gates on `2156313af2c9` (2026-11-29)**:
  - `scripts/check.ps1` passed on exact commit tree `9d3ea463a4b7` (`390/390` mocked Playwright tests, frontend unit tests, PHP backend checks, docs contract).
  - `scripts/check-postgres.ps1` passed on matching server-side files (`957740482f4b`, zero server-side diff to `HEAD`).
- **Demo VPS on `2156313af2c9` (2026-11-29)**:
  - Published `web`, `frontend`, and `biometric` as `sha-2156313af2c9` and `:demo`; Watchtower deployed all containers healthy (`wait-deploy` passed).
  - `scripts/demo-test.ps1` passed: `4/4` role sign-in and reload checks (admin, faculty, secretary, student) and `AUDIT CHAIN OK (55 events, last sequence 55)`.
- **Production VPS on `2156313af2c9` (2026-11-29)**:
  - Owner promoted `2156313af2c9` (`scripts/promote-prod.ps1 -Sha 2156313af2c9`) and ran `scripts/demo-test.ps1 -Prod`; both passed.
- **Not clicked through individually on the demo**: each individual feature screen from the batches; they were reviewed on real-app HTML demos before commit.

## Not in production yet

- Nothing that changes the app. Commits after `2156313af2c9` on `lighthal9-responsive` are docs only (this changelog and the backlog record).
