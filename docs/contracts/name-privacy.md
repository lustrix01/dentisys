# Student name privacy contract (backlog 15.2)

Spec: `spec.md` UI-001 "Student name privacy" and SEC-005 "Not written". Owner decision 2026-12-06 (contract after `/grill-me`, look after ui-fix-demo Stage 1).

## Rule

On the staff screens that show Students' class records, each Student name (and email) is hidden until the staff member selects Show names and confirms it is them. Grades, scores, student numbers and row order stay visible. The purpose is the screen: a Student standing near a Faculty screen cannot read classmates' names next to their grades.

## Screens

| Role | Covered | Not covered |
|---|---|---|
| Faculty | Grade Computation (all tabs, Full Matrix View, the Submit grades and Publish Midterm advisory dialogs), Retention Monitoring, Reports, Dashboard (at-risk list), Classes and Rosters (roster and join requests), Attendance Monitoring (including excused requests), Email Management (recipients, emails, preview) | My Activity, Profile |
| Dean (`admin`) | Grade Submissions (grade change detail) | People and Accounts, Audit Trail, other pages |
| Associate Dean (`role = 'superadmin'`) | Grade Submissions (read-only) | other pages |
| Student, Class Secretary | none (Student pages and the roll call show names as before) | |

Faculty names (the Faculty of a class) are not Student names and stay visible.

## Hidden look

- Each hidden Student name is one fixed-width frosted bar with a lock: blurred placeholder text, never the real name blurred, so the bar gives away no length or shape. Accessible name: "Name hidden. Select to show names".
- A Student email on a hidden row uses the same bar ("Email hidden. Select to show names").
- A name inside a sentence (confirmation dialog, toast, email preview) uses a short inline bar.
- Search still matches full names; the matching rows stay hidden.

## Show and Hide

- Selecting any hidden name, or Show names on the name column header (on phone card lists: under the search box), opens Confirm It Is You ("Enter your password to show student names.", button Show names). Faculty green for Faculty, accent colour for the Dean and Associate Dean.
- The check is the GRD-004 identity check: the account password, or the current authenticator code when authenticator 2FA is on; recovery codes are refused. It shares the Submit grades and Approve counter: 10 wrong attempts per user per 5 minutes.
- One successful check shows names on every covered page, in every tab of that browser sign-in. The control then reads Hide names; there is no countdown and no message on timeout.
- Names hide again on Hide names (in any tab, hides all tabs), after 15 minutes without activity (the same activity that counts for the 30-minute idle sign-out; a remembered 7-day sign-in hides too), and on sign-out. A page reload inside the 15 minutes keeps them shown.
- State lives in the browser only (`localStorage` `dentisys_student_names_shown`, read with `dentisys_auth_last_activity_at`). The server still sends full names to staff allowed to see them: hiding guards the screen against bystanders, not against the account holder, and a Student who knows a student number can still match a row.

## Exports and prints

Exports and prints keep full names (official forms, printed class list). While names are hidden, Export and Print first open Confirm It Is You; after a successful check the export or print runs and names stay shown. Cancel runs nothing.

## API

`POST /api/auth/identity-check` (Faculty, Dean, Associate Dean; other roles 403).

| Input | Output |
|---|---|
| `{"purpose": "show_names", "password": "..."}` or `{"purpose": "show_names", "code": "123456"}` | `200 {"status": "ok"}` |

Errors, as [grade-submission.md](grade-submission.md): 400 "Request body required." or an unknown `purpose`; 403 `PASSWORD_REQUIRED` "Enter your password to continue." · `TWO_FACTOR_REQUIRED` "Enter your current authenticator code to continue." · `INVALID_PASSWORD` "Incorrect password." · `INVALID_TWO_FACTOR_CODE` "Invalid or already used authenticator code."; 429 `RATE_LIMITED` "Too many attempts. Wait 5 minutes, then try again."

No data changes and no migration.

## Audit

- A wrong password or code writes `identity_check_failed` (Failed; action `show_names`, which kind, never the value; target the actor's own account, no class). See [audit-logging.md](audit-logging.md) section 5.1.
- A successful Show names, Hide names and the 15-minute timeout are not written (viewing, not a change; SEC-005).
