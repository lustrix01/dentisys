# DentiSYS Product Specification

> Authoritative product decisions and behavioral guardrails for DentiSYS.

## 0. Authority

`spec.md` defines approved DentiSYS product behavior.

Agents MUST read the relevant sections before planning or implementing work that affects them.

### Status

* **CURRENT** — implemented behavior that must be preserved unless explicitly changed.
* **APPROVED** — Owner-approved behavior; may not yet be implemented.
* **DEFERRED** — known future work; implementation is not authorized by this status alone.
* **OPEN** — unresolved; agents MUST NOT decide it independently.

### Change control

* The Owner is the final authority for this specification.
* Agents MUST NOT modify, remove, reinterpret, or supersede any rule in `spec.md` without explicit Owner approval.
* A task that conflicts with `spec.md` does **not** automatically authorize changing the specification.
* If implementation requires a spec change, STOP and consult the Owner first.
* Agents may propose an exact spec amendment, but MUST NOT apply it before approval.
* If code/documentation and `spec.md` disagree, report the conflict rather than silently choosing one.

## SPEC-001 — Uncertainty and decision capture
**Status: CURRENT**

If an agent is unsure about product behavior, requirements, scope, or an existing specification decision, it MUST ask the Owner rather than guess.

After the Owner resolves the uncertainty, any durable product decision or guardrail MUST be recorded in `spec.md`.

Do not record temporary implementation details that do not establish durable product behavior.

All `spec.md` changes still require explicit Owner approval before being applied.

Required conflict format:

```text
SPEC CHANGE REQUIRED
Affected rule: [ID]
Current rule: [current behavior]
Requested behavior: [new behavior]
Conflict: [why both cannot remain true]
Proposed spec change: [exact change]
Implementation impact: [affected behavior]
Owner approval required before proceeding.
```

### Document boundaries

`spec.md` records durable product behavior and decisions.

Do not fill it with:

* source-file descriptions;
* implementation steps;
* temporary bugs;
* low-level architecture;
* speculative future requirements;
* development history.

Use:

* `spec.md` — product contract and decisions;
* `docs/features.md` — implementation status;
* `docs/roadmap.md` — planned work and sequencing;
* code/tests — implementation details;
* `AGENTS.md` — repository working rules.

---

# 1. Product Boundary

## SYS-001 — Roles

**Status: CURRENT**

DentiSYS has five application roles:

* Associate Dean (internal database `role = 'superadmin'`, routes `/associate-dean/*`)
* Admin (Dean)
* Faculty
* Secretary
* Student

There is exactly one Associate Dean account and exactly one Dean account. The Associate Dean is non-teaching staff and never holds another role. Permissions come from the roles; there is no per-person permission. The Associate Dean account is created initially by the system administrator's server script (`account-admin.php create-associate-dean` / `bootstrap-leadership`), which emails it a set-password link, and its email changes only by that script. The Associate Dean hands the Dean role to a Faculty member in the app, and the Dean hands the Associate Dean role to an active Faculty member from Dean Profile, never while a term is in progress (ADM-001).

Roles, permissions, approval, eligibility, and authorization are controlled by DentiSYS.

External identity providers MUST NOT assign or elevate DentiSYS roles.

## SYS-002 — Preserve unrelated behavior

**Status: CURRENT**

A feature change MUST preserve unrelated existing functionality unless the Owner explicitly approves the behavioral change.

A task does not implicitly authorize:

* feature removal;
* unrelated refactoring;
* UI redesign;
* route/API changes;
* role changes;
* workflow changes.

## SYS-003 — Simplicity

**Status: CURRENT**

Implement the simplest solution that satisfies the approved specification.

Do not introduce architecture, abstractions, or extensibility solely for hypothetical future requirements.

---

# 2. Authentication and Identity

## AUTH-001 — Supported primary authentication

**Status: APPROVED**

DentiSYS supports two normal primary authentication methods:

1. institutional email + DentiSYS password;
2. Google Sign-In.

Google Sign-In supplements password authentication; it does not replace it.

Owner-approved amendment (2026-12-16): All roles, including the Associate Dean (`role = 'superadmin'`), sign in through the shared `/login` page (password and Google Sign-In when enabled). The Associate Dean retains mandatory authenticator 2FA setup on first sign-in and 7-day Remember me stays disabled for the Associate Dean; the former `/superadmin/sign-in` split gate is removed.

An eligible Google-linked account MUST remain usable through email + password.

Conceptually:

```text
Password ─┐
          ├─> DentiSYS account -> MFA decision -> DentiSYS session
Google ───┘
```

## AUTH-002 — One DentiSYS account

**Status: APPROVED**

Password and Google authentication MUST resolve to the same logical DentiSYS account.

Google integration MUST NOT create a second parallel account when the institutional identity already belongs to an existing DentiSYS account.

Google identity linking MUST prevent silent reassignment of an existing Google identity to another DentiSYS account.

## AUTH-003 — Google identity verification

**Status: APPROVED**

Google identity MUST be verified by the backend before DentiSYS authentication succeeds.

A browser-supplied email alone is not sufficient authentication.

Google authentication MUST use a stable provider identity when persistently linking a Google account to DentiSYS.

Google verification proves identity only; DentiSYS remains responsible for authorization and account eligibility.

## AUTH-004 — Institutional domains

**Status: APPROVED**

DentiSYS accepts only official `@bicol-u.edu.ph` addresses for account identity, Student records, invitations, sign-in, password recovery and outgoing application email. Existing database records and active enrollments are not rewritten; a non-BU address cannot be used for a new or updated identity, class enrollment, activation, invitation, sign-in, recovery or outgoing email until corrected to an official address.

Both password-based and Google-assisted workflows MUST obey this policy.

History: original multi-domain allowlist; 2026-11-09 single official domain only. Records: docs/archive/.

## AUTH-005 — Password authentication

**Status: CURRENT**

Email + password authentication remains a supported first-party DentiSYS authentication method.

Google support MUST NOT:

* remove password login;
* make existing passwords unusable;
* remove password hashes;
* remove password recovery/reset;
* make Google-linked accounts passwordless.

Owner-approved amendment (2026-11-13): Every flow that creates, changes or resets a password requires 8–32 Unicode code points after NFC normalization, including at least one uppercase letter, one lowercase letter, one digit and one special character. Password confirmation and current/new comparisons use the normalized values. Newly set, changed and reset user passwords use Argon2id (19 MiB memory, 2 iterations, 1 lane). Existing bcrypt hashes remain verifiable at sign-in; they are not silently rehashed because bcrypt ignores bytes after 72 and cannot establish which suffix the user intended. Accounts move to Argon2id when their password is next set or reset. Placeholder hashes and MFA recovery-code hashes are unchanged. The 32-code-point maximum is an Owner-selected cap, stricter than NIST SP 800-63B's recommendation to permit at least 64 characters; the tradeoff is reduced support for longer passphrases. The cap applies only when a password is set, changed or reset.

## AUTH-006 — MFA

**Status: CURRENT**

DentiSYS uses optional authenticator-app/TOTP MFA with recovery codes.

Password and Google authentication MUST converge on the same existing MFA boundary.

```text
Password ─┐
          ├─> optional TOTP/recovery -> session
Google ───┘
```

Google Sign-In MUST NOT bypass required DentiSYS MFA.

The Associate Dean may reset a Faculty, Student or Dean account's 2FA (ADM-001); the reset ends the account's sessions and emails the person. 2FA is required for the Associate Dean: it is set up at the first sign-in before any page opens and cannot be turned off. Only the system administrator's server script resets it, when the Associate Dean has lost both its authenticator and its recovery codes. A user with 2FA, the Associate Dean included, may tick "Remember this device for 30 days" on the 2FA code step at sign-in (not when using a recovery code); that browser then skips the code at sign-in for 30 days from that moment, never the password or Google step, and one browser remembers one account at a time. A remembered device stops working on password change or reset, 2FA reset, turning 2FA off or on, recovery-code regeneration, sign-out everywhere, deactivation, an email move, a Dean handover or "Forget my trusted devices" in Profile.

Email-code authentication/MFA is retired and MUST NOT be reintroduced unless explicitly approved.

## AUTH-007 — Sessions

**Status: CURRENT**

DentiSYS remains responsible for application sessions after primary authentication.

Existing session behavior includes:

* server-issued access credentials;
* refresh credentials;
* refresh rotation/revocation;
* persisted authentication sessions;
* logout/revocation;
* account/token invalidation behavior; a deactivated account's sessions are ended and its sign-in refused until reactivation (ADM-001).

The browser's session-refresh request MUST be allowed to complete when the page reloads, navigates or closes (e.g. `fetch` `keepalive`), so a rotation the server committed is not lost by the client. Presenting an already-used refresh token is treated as reuse and revokes the session, except within the existing short concurrent-refresh window (409 `REFRESH_IN_PROGRESS`).

Owner-approved amendment (2026-11-11): A session expires after 30 minutes without user activity, while the existing seven-day absolute session lifetime remains the maximum. The server checks the idle limit on authenticated requests and refresh, updates `auth_sessions.last_seen_at` while the session is active, and revokes the session and its refresh tokens when refresh finds it idle-expired. The frontend tracks user activity across open tabs, signs the user out at the idle limit, and clears authentication immediately when the server rejects an expired session. Access-token expiry alone refreshes the access token while the session is still active; it does not sign out an active user.

Owner-approved amendment (2026-11-20; relabeled 2026-12-16): At sign-in, any user except the Associate Dean may tick "Remember me for 7 days". A remembered session has no idle limit, and its refresh cookie lasts until the seven-day absolute lifetime ends. An unremembered session keeps the 30-minute idle limit, and its refresh cookie is a browser-session cookie, so closing the browser ends it. The Associate Dean's sessions are never remembered. Every action that ends sessions also ends a remembered session.

Google credentials MUST NOT replace the DentiSYS application-session model.

## AUTH-008 — Authentication provenance

**Status: APPROVED**

DentiSYS may record how the primary authentication occurred.

Recognized authentication sources include:

* `password`
* `google`
* `development_mock`

Authentication source is provenance, not authorization.

`password` and `google` are both real authentication sources.

`development_mock` remains development-only.

## AUTH-009 — Development mock identity

**Status: CURRENT**

Development mock Student authentication MUST remain isolated from real authentication.

Production or production-like behavior MUST NOT silently accept development mock identity.

Adding Google authentication MUST NOT weaken existing mock-identity safeguards.

## AUTH-010 — Existing-account Google linking
**Status: APPROVED**

An existing DentiSYS account MUST NOT be silently linked to a Google identity based only on a matching email address.

On first Google sign-in for an existing unlinked account:

1. DentiSYS verifies the Google identity and approved institutional domain.
2. DentiSYS may locate the existing account using the verified institutional email.
3. The user MUST confirm ownership of that DentiSYS account using the existing DentiSYS password.
4. Existing MFA MUST also be completed when enabled.
5. Only after successful ownership confirmation may the verified Google `sub` be bound to the DentiSYS account.

After binding:

- future Google sign-ins use the stored Google `sub`;
- email + password login remains supported;
- a different Google `sub` MUST NOT silently replace the existing binding.

---

# 3. Registration and Account Lifecycle

## REG-001 — Invitation-only Faculty and Student onboarding

**Status: APPROVED**

There is no public Faculty or Student signup. A Faculty account may be established only through an Admin-authorized invitation. A Student account may be established only through an Associate Dean-authorized invitation (from People & Accounts, tied to the canonical active Student record without requiring prior class enrollment) or a Faculty-authorized invitation (from an assigned class roster, tied to the canonical Student record and active enrollment). Before using a batch Student invitation action, staff review a confirmation that shows the recipient count and scope, including when only one eligible recipient remains.

The invitation authorizes account establishment. Google MUST NOT create an invitation or independently begin account creation; Google may be linked only after activation (REG-003). Secretary appointment remains governed by REG-006.

Owner decision (2026-10-28): Faculty and Student invitations expire 7 days after they are sent; reissuing starts a new 7 days.

Owner decision (2026-11-15; amended 2026-12-16): the Associate Dean (ADM-001) may send, resend, or revoke Student invitations; a resent Faculty-issued invitation keeps the original Faculty authorization and class, while an Associate Dean-issued invitation is tied directly to the canonical active Student record (`related_cs_id = NULL`) and starts a new 7 days.

A join code or link (CLS-004) lets an active Student ask to join a class; it never creates or activates an account.

## REG-002 — Password-backed invitation acceptance

**Status: CURRENT**

Faculty and Student invitation acceptance MUST require creation of a DentiSYS password. Existing institutional email validation and role-specific identity and eligibility requirements remain authoritative.

## REG-003 — Google linking after activation

**Status: APPROVED**

Invitation acceptance is password-only. Faculty and Students create their DentiSYS password to activate the account.

Google Sign-In may be linked only after activation, from the user's profile. Linking follows the AUTH-010 ownership confirmation (password, plus MFA when enabled) and requires the verified Google email to match the account's institutional email. A completed Google-linked account MUST support both Google Sign-In and institutional email + DentiSYS password.

## REG-004 — Google cannot bypass account controls

**Status: APPROVED**

Successful Google verification MUST NOT by itself:

* create an invitation or authorized account by itself;
* grant a role;
* approve an account;
* activate an account;
* bypass an invitation;
* establish Student eligibility;
* bypass required invitation acceptance or password creation.

Existing role-specific lifecycle rules remain authoritative.

## REG-005 — Faculty invitation lifecycle

**Status: CURRENT**

Only an Admin may invite a Faculty member. The Dean invitation itself is the Faculty approval. A valid invitation acceptance with required identity setup and password creation MUST make the Faculty account Active; no separate approval step follows. A person without a valid Faculty invitation MUST NOT create a Faculty account.

## REG-006 — Secretary lifecycle

**Status: CURRENT**

A Class Secretary is a Student appointed to a class section. Faculty appoint a Student of their own current-year section. A Student may be appointed Class Secretary of more than one current-year section, including sections of different Faculty. Each section has at most one Secretary, counting active and pending appointments together. The appointment uses the Student's existing DentiSYS account. If the Student has no account yet, one invitation both activates the Student account (the Student sets a password) and records the appointment. Before a batch appointment, Faculty review a confirmation showing the selected Student/class entries and explaining that Students without accounts will receive invitations. Faculty may remove an appointment; removing or ending one appointment leaves the others, and the account returns to plain Student access only when no current appointment remains. An appointment ends automatically when its section is archived or its school year ends. Unenrolling a Student from a section also removes them as that section's Class Secretary; their appointments in other sections are unaffected.

History: 2026-09-29 one section per Secretary; 2026-10-18 several sections allowed; 2026-10-22 unenrolling ends the appointment. Records: docs/archive/.

Google authentication MUST NOT bypass the invitation/activation requirement.

## REG-007 — Student identity

**Status: CURRENT**

Only the Associate Dean (from People & Accounts, tied to the canonical active Student record without requiring prior class enrollment) or an authorized Faculty member (from an assigned class roster) may invite a Student. The invitation MUST be tied to the canonical Student record. Student account access remains tied to that identity and active-status eligibility checks at invitation and acceptance; Faculty-issued invitations also require active enrollment in the issuing class. A Student email alone MUST NOT authorize onboarding. After valid invitation acceptance, eligibility checks, and password creation, the Student account becomes Active.

Google cannot substitute for the authorized invitation or Student eligibility; it may be linked only after activation (REG-003).

## REG-008 — One identity kind per person

**Status: APPROVED**

A person holds one kind of DentiSYS identity: either a Student (who may also be appointed Class Secretary) or a staff member (Faculty, the Dean/Admin, or the Associate Dean). An email that belongs to a Faculty, Dean or Associate Dean account cannot be used for a Student record, a Student invitation, or a Secretary appointment. An email that belongs to a Student record or a Student or Secretary account, or that belongs to the Dean or the Associate Dean, cannot be invited as Faculty.

## REG-009 — Account email is permanent after activation

**Status: APPROVED**

A user cannot change their own login email. Before activation, a pending invitation's email may be corrected: by the Dean for Faculty invitations, and by the Associate Dean for Student records (`not_invited` or `invited`); changing an `invited` Student's email invalidates live activation links. Faculty cannot create or edit Student records or emails. After activation, an account's email changes only by a move to a new email (ADM-001): the Associate Dean moves a Faculty, Student or Dean account, and the system administrator moves the Associate Dean's account with the server script. The old address is retired and can never be used again.

## REG-010 — First Dean account

**Status: APPROVED**

On a database with no Dean/Admin account, the first Dean invitation is created from deployment configuration (the first-admin email and name). The invitee sets their password through the normal invitation flow. This mechanism does nothing once any Dean/Admin account exists.

---

# 4. Authorization and Security

## SEC-001 — DentiSYS authorization

**Status: CURRENT**

Authentication establishes identity.

DentiSYS remains authoritative for:

* RBAC;
* account status;
* role;
* approval;
* activation;
* Student eligibility;
* application permissions.

An authenticated external identity is not automatically an authorized DentiSYS user.

## SEC-002 — RBAC

**Status: CURRENT**

Existing role-based access control MUST remain enforced independently of authentication source.

Google-authenticated users receive no additional privilege solely because Google authenticated them.

## SEC-003 — Password reset

**Status: CURRENT**

Password reset remains supported because password authentication remains supported for all normal DentiSYS accounts, including Google-linked accounts.

## SEC-004 — Rate limiting and audit

**Status: CURRENT**

Existing authentication rate limiting MUST be preserved when additional authentication paths are added. Every authentication path MUST write the sign-in and security audit events defined in SEC-005.

New authentication paths SHOULD use the same security boundaries where applicable rather than creating parallel security systems.

Password sign-in MUST retain its limit of 100 requests per IP address per 60 seconds. It MUST also allow no more than five failed password attempts for the same normalized institutional email within a 15-minute window; once the fifth failure is reached, further password sign-in attempts for that email MUST be blocked for 15 minutes. Attempts for unknown email addresses count under the same rule, using a one-way hash of the normalized email as the rate-limit key. Successful password verification clears the failure counter. Wrong-password and unknown-account responses MUST remain indistinguishable. A rate-limited sign-in response MUST include a human-readable retry time and a `Retry-After` header.

## SEC-005 — Audit logging

**Status: CURRENT**

Owner decision (2026-10-17): The audit trail answers, for any recorded action, who did what to which record, when, from where, and what it was before. It serves disputes about grades and attendance, security incidents, accountability for authority, and proof of integrity. It is not usage analytics, debugging output or a click history; an event that serves none of these uses is not written. The approved event list, labels and visibility per event are in `docs/contracts/audit-logging.md` section 5; changing that list requires Owner approval like this section.

Writing. Audit rows already stored are never changed or deleted. Each row is written in the same transaction as its change; if it cannot be written, the change is cancelled. An update that changes nothing writes no row. A change records before and after values of the fields that changed, and a deletion keeps the deleted values. Rows keep the HMAC chain seal, the append-only guard and redaction: passwords, tokens, 2FA secrets, recovery codes, biometric material, precise Student GPS coordinates and similarity scores are never stored. Each row stores the actor's name, email and role at the time, the IP address and the browser. Descriptions use readable names; internal IDs stay in the target fields. Refused access is not logged. Rows are kept indefinitely until a retention period is approved.

Not written: refresh-token rotation, the Google "link required" step, and the start of authenticator setup. Refresh-token reuse, every sign-in, link and 2FA outcome remain audited. Written in addition: wrong authenticator or recovery codes at sign-in, and recovery-code regeneration, never storing the codes. A wrong password or code at Show names writes `identity_check_failed`; a successful Show names, Hide names and the 15-minute timeout are not written.

Grading. A score save writes one row listing each changed score and remark with old and new values, cleared scores with their old value, and each period or final grade that moved as a result; the automatic recompute after a save writes no row of its own, and if it fails the scores and their row still save. The Recompute button writes one row listing changed grades, and none when no grade changed. Deleting an assessment keeps every deleted score in its row.

Batches. When one click or one system job changes many records (roster import, invite all, Secretary invitations, Midterm Advisory and Remedial notice emails, mark all Present, end-of-term biometric deletion and deletion of inactive Students), each record gets its own sealed row and all of them share one batch ID; every screen shows the batch as one expandable row.

Visibility. Faculty, Secretaries and the Dean see only rows their own account did (My Activity). Students have no audit screen. The Superadmin sees an overview: people and accounts, roles, settings and terms, security events (failed sign-ins, 2FA and password changes, token reuse), biometric consent and deletions, and everything the Superadmin's own account did. The Superadmin does not see other people's successful sign-ins, and lists class work (scores, assessments, grade weights, recomputes, attendance records and sessions, Excused requests, retention entries) read-only in its Audit Trail (ADM-001). Sign-in, sign-out and 2FA rows of the viewer's own account are behind a Sign-ins filter, off by default. These rules apply to rows already stored as well; old rows get readable labels and are not grouped. Class Attendance Activity is a class-records screen and is unchanged.

Display. Every audit screen shows When (Asia/Manila), Who, What, Record, Change and a status badge, grouped under day headers. The details panel, the same for every role on rows they may see, shows when, who, what, record, from where, status, reason and a Field / Before / After table. Filtering, sorting and paging run on the server over all rows the viewer may see, 50 per page, with search (including inside batches), area, date presets and range, status, role (Superadmin), class (Faculty), the Sign-ins filter and Clear filters. The Superadmin view shows attention cards for failed sign-ins, security alerts and 2FA turned off. Export and print follow the same columns, filters and visibility. Below 640 px each entry is a card under the day headers with its status badge at the top right, showing When, Who, What, Record and Change, with its Details button. From 640 px to 1279 px the UI-001 responsive rule applies: same columns, the table scrolls inside its own box with When pinned. Owner decision (2026-11-03).

Integrity. A read-only chain check runs in the PostgreSQL gate and after each demo deploy and reports the first broken row; a break found on the first run against an existing database is recorded as the starting point.

---

# 5. Current Product Features

## GRD-001 - Assessment transmutation

**Status: CURRENT**

Assessments may optionally enable grade transmutation. The fixed transformation is `(score ÷ maximum score) × 50 + 50`. There are no editable institution or assessment bounds. Legacy database bound columns remain for compatibility and are ignored by calculations; compatibility API responses return 50% and 100%.

Owner-approved amendment (2026-11-14), T1: a new assessment created in the Faculty assessment dialog starts with transmutation enabled; Faculty may turn it off. A new assessment in a category named "Attendance" (not case-sensitive, ignoring surrounding spaces) starts with transmutation off instead; Faculty may turn it on. Existing assessments keep their stored setting.

Raw assessment points remain authoritative historical scores and are never replaced by a transmuted result. Linking an enabled assessment to an attendance session is optional. A link identifies one attendance session of the assessment's class by session date and a nonblank session code. Without a link, the fixed transformation applies to the raw score and attendance is not considered. With a link, attendance is considered as described below. If the linked session is revoked, the assessment is treated as unlinked.

For an enabled assessment, present, late, and excused attendance apply the fixed transformation:

```text
effectivePercentage = (score / maximumScore) * 50 + 50
```

Absent attendance produces an effective percentage of 0%. While the linked session has not yet ended, a student with no attendance record is incomplete. After the session ends, unresolved students are resolved to Absent (see ATT-003), so the result is 0%. Disabled assessments continue using the normal raw percentage. Attendance corrections affect subsequent effective-grade computation without modifying the stored raw score. Assessment-linked transmutation remains separate from the existing independent attendance grading component.

---

## GRD-002 - Period grading and editable presets

**Status: CURRENT**

Faculty grading configurations remain scoped to the Faculty member, course, semester, and school year.

New, unconfigured offerings present an editable, unsaved Lecture/Laboratory
period grading preset defined in GRD-003. Preset values become authoritative
only after a successful server save; Faculty may customize all weights and
categories within the structure required for the course (GRD-003).

Faculty may customize each component's categories and weights for each period.
All new or updated period grading configurations must use the structure
required for the course in GRD-003. Each component-period category list, the
Lecture/Laboratory contributions where both exist, and the Midterm/Finals contributions
must each total exactly 100%, using the existing supported decimal precision.

Preset values become authoritative only after a successful server save. Existing saved configurations must never be replaced automatically by preset values.

A saved combined period configuration for a lecture-only course opens as an editable Lecture-only draft (GRD-003).

Assessments must reference valid categories for their offering and grading period. Existing assessment identifiers, category references, raw scores, and assessment maximum scores must be preserved.

Existing single-list configurations continue using their current calculation until explicitly converted through a validated operation. Migration must not silently change recorded grades.

For period configurations, the overall percentage is the Midterm percentage multiplied by its contribution plus the Finals percentage multiplied by its contribution. A positively weighted period without sufficient results remains incomplete; it must not silently become zero or be omitted.

Every class offering must have a saved grade-weight configuration before assessments are created or grades are computed. There is no fallback formula. A class without saved weights is reported as "grade weights required", and its existing results are preserved. Category weights must be greater than 0. The Grade Weights editor is shared by all sections of an offering. On first save, existing unlinked assessments are linked to categories by name, ignoring case and simple plurals ("Quiz" matches "Quizzes"); assessments that cannot be matched are assigned to a category by the Faculty member before the save completes.

Until a course's grade weights are saved once, the Grade Weights banner reads "BU Dental Medicine Default Grade Weights"; after the first save it reads "BU Dental Medicine Schema Active".

Saving configuration does not automatically rewrite persisted grade results. An authorized recomputation applies the saved configuration while preserving raw scores and GRD-001 transmutation behavior.

In period configurations, any authoritative Attendance-source category uses
authoritative attendance data and replaces the additional independent attendance
contribution, preventing double-counting. Assessment-linked transmutation remains
governed separately by GRD-001. The default categories in GRD-003 use assessment
scores; they do not add an authoritative Attendance-source category automatically.

Faculty defines one inclusive attendance date range for Midterm and one for Finals for each offering. Each start date must be on or before its end date; Midterm must end before Finals starts. Gaps are allowed. Attendance is assigned using its recorded session date, and records outside both ranges do not contribute to period attendance. Missing ranges or unresolved attendance keep the affected result incomplete. Saving changed dates does not rewrite recorded results; changes apply through explicit recomputation.

Grade displays and exports must distinguish authoritative Midterm, Finals, and overall results. Unavailable period results must not be replaced with the overall grade.

Students see their own period and final grades, not individual assessment scores.

Grade sheets, class lists and report exports are Excel (.xlsx) files in the Dean's official layouts; see docs/contracts/official-exports.md. Class lists also offer a styled PDF with the same class header details and roster columns; Faculty save the PDF from the browser print dialog. Students can export their Attendance Logs, as shown after search, filters and sort, to Excel and PDF.
Grade Computation's Export Excel uses one combined Comprehensive Grade Sheet matrix. Its PDF prints two landscape pages, one for Midterm and one for Finals, keeping Lecture and Laboratory together on each page. To keep the PDF readable, assessment groups show earned Score with the maximum in the heading; each category ends with Average % and Weighted results; period and overall grade equivalents are shown with the relevant results. The PDF omits assessment-level % and Transmuted columns; Excel retains the complete matrix. The workbook has one `Grade Sheet` worksheet with no separate LEC, LAB, TFG, or DATA sheets. See docs/contracts/official-exports.md X2–X13 and X33.

The Grade Computation tab for this workbook is labeled **Grade Sheet**, with the page heading **Comprehensive Grade Sheet**.

Faculty Reports → Grades & Assessments exports only the selected Grades & Assessment Summary table as one Excel worksheet, a matching PDF, or a surname-sorted CSV file. Excel and PDF include all rows matching the active school-year, class, and search filters in the current table sort order, not only the current page. The ledger uses the Class Grade Ledger Report header, class/term/faculty/student-count details, separate Student No. and Student Name columns, and grouped Midterm/Finals component headings when available. PDF includes the Dean seal and Faculty signature. Grade values and remarks match the screen; no assessment matrix, retention list, attendance register, or analytics section is added. The CSV export includes all rows matching the active filters sorted alphabetically A–Z by surname with columns `#`, `ID NUMBER`, `LASTNAME`, `FIRSTNAME MIDDLENAME` (uppercase), `MIDTERM`, `TENTATIVE FINAL`, `FINAL` (1.0–5.0 grade equivalents, `INC` when incomplete, blank when pending), `REMARKS` (blank), and `NOTE` (`lack activity` for missing assessment scores, else the incomplete or remedial reason, or blank when complete). This table export is separate from the official Grade Computation workbook export, which uses one combined `Grade Sheet` worksheet. Grade-sheet score import is retired. See docs/contracts/official-exports.md X28.

The Faculty Reports retention tab is labeled “Retention & Remedials” and includes the retention list and remedial exports. Faculty Reports and Dean Reports also export, for one class, an attendance sheet for the whole term, and, for a school year, a remedial summary of every enrollment that entered remedial; see docs/contracts/official-exports.md X31 and X32.
In Faculty Reports → Attendance, the date picker shows the selected class's attendance-session dates and allows selection only on dates that have a session.

History: 2026-09-28 saved weights required; 2026-10-12 default banner; 2026-10-27 to 2026-10-29 Excel, student view, reports and class-list PDF; 2026-11-10 lecture-only draft moved to GRD-003. Records: docs/archive/.

---

## GRD-003 - Separate Lecture and Laboratory grading

**Status: APPROVED**

Separate Lecture/Laboratory grading is mandatory for all new or updated period
grading configurations on authorized current-year offerings, except lecture-only
courses. Grade Weights must
not offer a combined/split structure selector or conversion back to combined
period lists. The configuration remains shared by its sections and scoped to the
Faculty member, course, semester and school year.

Grouped grading has Lecture and Laboratory components. Faculty sets positive
contribution percentages totaling exactly 100%. One offering-level component
ratio applies to both Midterm and Finals. Course units do not determine this
ratio. Existing Midterm/Final contributions remain separately editable.

Each component has its own Faculty-editable category list for each period.
Each component-period list must total exactly 100%, and each category weight
must be positive. Category names may repeat across components; names must be
unique within a component and period. Assessments reference a valid category
and resolve unambiguously to its component and period.

A component percentage uses the existing category assessment and transmutation calculations within that component. Each period percentage is its Lecture percentage multiplied by the Lecture contribution plus its Laboratory percentage multiplied by the Laboratory contribution. Overall percentage is the resulting Midterm and Finals percentages combined using the saved term contributions. Rounding follows UI-003 (official BUCDM grade sheet calculation). Ungrouped calculation behavior remains unchanged.

Missing results in a positively weighted category, component or period keep the dependent grade incomplete. Missing grades must never become zero or cause renormalization. Existing GRD-001 transmutation and attendance completeness rules remain unchanged. Retention status is computed as in UI-003; grouped weights must not redefine retention policy.

A Lecture/Laboratory course may have a grading category named Attendance. Categories added in Grade Weights are always assessment-source, Attendance included: Faculty add an assessment to it and enter a score of their own judgment, like any other category. Transmutation is set per assessment as in GRD-001. A configuration saved earlier with an authoritative Attendance-source category keeps computing that category from attendance records within the inclusive period date ranges (Present, Late and Excused count 100%, Absent 0%; unresolved attendance keeps the grade pending), with at most one such category per period across both components; Grade Weights no longer creates one. Attendance is not a grading category for lecture-only courses (below). Separate Lecture/Laboratory attendance calculations are outside this amendment.

Existing overall and ungrouped period configurations, assessment and category identifiers, raw scores, history and saved grades remain preserved. Existing configurations continue their saved calculation until explicitly converted; historical offerings remain view-only. Updating an existing ungrouped period configuration for a Lecture/Laboratory course requires explicit validated conversion to Lecture/Laboratory grading. Faculty must assign existing categories and resolve ambiguous assessment mappings before conversion can be saved; the system must not guess mappings, replace existing categories with defaults, or rescale saved weights automatically. For a lecture-only course, Grade Weights opens an existing combined period configuration as an editable Lecture-only draft that needs no conversion action: the draft uses the Lecture defaults below with Midterm 50% and Finals 50%, the Attendance grade category is removed from it, and Faculty reassign assessments of removed categories before saving. The saved combined calculation remains active until Faculty saves the Lecture-only draft. The save must not rewrite recorded scores; recorded assessment scores and attendance records are preserved, and current-term grades follow the existing save-triggered recomputation behavior. Conversion from grouped grading back to combined period lists is no longer supported.

Grade Weights, assessment selection, server computations, Faculty/Student
ledgers and applicable grade exports must identify Lecture and Laboratory
component results separately from Midterm, Finals and overall results. GWA
conversion remains at the existing course-result level; no new independent
Lecture/Laboratory transcript GWA is introduced.

The supplied syllabus defines the editable, unsaved default for new, unconfigured offerings: Lecture 60%, Laboratory 40%; Lecture categories Term Exam 50%, Quiz 20%, Outputs 20%, Participation 10%; Laboratory categories Practical Exam 50%, Laboratory Exercises 30%, Quiz 10%, Recitation 10%; Midterm 50%, Finals 50% (the Dean-confirmed split, for Lecture/Laboratory and lecture-only courses alike). The same starting component category lists apply to both Midterm and Finals. Faculty may edit these values while preserving the separate component structure and all three 100% totals. Defaults are shown automatically without an Apply syllabus example action. Existing saved configurations and recorded grades must never be replaced automatically by default values; saved configurations keep their own split.

Lecture-only courses. A course with Lecture units above 0 and Laboratory units of 0 is lecture-only; course units are the only source. Courses without recorded units keep Lecture/Laboratory grading, and Grade Weights points the Faculty to Classes & Rosters to set them. Laboratory-only courses keep Lecture/Laboratory grading. A lecture-only configuration has one Lecture category list per period and no component contributions; its default is the Lecture category list above (Term Exam 50%, Quiz 20%, Outputs 20%, Participation 10%) with Midterm 50% and Finals 50%. Attendance is not a grading category for lecture-only courses: attendance records remain in Attendance Monitoring and do not contribute to the course grade. Its period grade is the Lecture period grade, and its course grade is round(Midterm × Midterm share + Final × Final share), rounded once. Removing Laboratory units is blocked while any current-term offering of the course has Laboratory assessments; otherwise, and when Laboratory units are added, the saved configuration keeps its calculation until the Faculty's next Grade Weights save, which must use the new structure. Past school years are not affected. Saved scores are never deleted or rescaled, and grades change only through authorized recomputation. Lecture/Laboratory course behavior is unchanged. Detailed rules: docs/contracts/lecture-only-grading.md.

History: 2026-10-12 Attendance source selector removed; 2026-10-26 lecture-only courses; 2026-10-27 default split 50/50 (was 30/70); 2026-11-10 no Attendance category for lecture-only. Records: docs/archive/.

---

## GRD-004 - Grade submission and Dean approval
**Status: APPROVED**

Owner decision (2026-11-20; amended 2026-11-23 for 12.12 and 12.13; amended 2026-12-15 for 15.9): Faculty submit a class's grades once, at any time, after a confirmation that lists students with missing scores and students entering Remedial or Failed; submitting is refused while an attendance session is open. Submitting a class's grades (Faculty) and approving a grade change (Dean) each require re-entering the account password, or the current authenticator code when authenticator 2FA is on; recovery codes are not accepted. Wrong attempts are rate-limited per user and each one is audited. Final course grades and Retention Status become visible to Students, the Dean, Retention Monitoring, Faculty Reports and Email Management only after grades are submitted; Faculty continue seeing live computed previews inside Grade Computation. "Remedial required" and "Remedial no longer required" in-app notifications are sent on submission (and when a Dean-approved grade change moves a student into or out of Remedial), never during score auto-save. For 24 hours after each submission Faculty may withdraw it without approval, even if a remedial attempt was already recorded; saved remedial attempts are never deleted and restore automatically on re-submission. A submitted class is view-only like an archived class (CLS-003): sessions, attendance, assessments, scores and the roster are locked, no session opens or is created for it, and the grade weights of that Faculty member's course and term are locked for all of its sections; remedial and cost recovery results stay recordable while submitted with no open grade change, and are refused while a class is unsubmitted, withdrawn or has an open grade change. Each term has a submission deadline (ACA-002); a class not submitted by the end of that date is Late, and a submission after it is Submitted late; nothing locks automatically.

For classes using Midterm and Final periods, Faculty publish computed Midterm grades and At-Risk status via **Publish Midterm advisory** after a confirmation listing At-Risk students and missing Midterm scores (allowed once at least one student has a computed Midterm grade, including zero At-Risk). Midterm scores stay editable; edits after publishing keep the published Midterm snapshot unchanged until Faculty click **Update advisory** (or **Unpublish**). Publishing or updating sends in-app notices to newly At-Risk students and cleared notices when a previously flagged student moves out of At-Risk; unchanged students are not re-notified, Unpublish sends no notice, and emails stay Faculty-initiated under EML-001.

After the 24 hours, Faculty change grades only through a grade change: the class opens as a draft that Students, Class Secretaries, reports and the Dean do not see; Faculty may change scores, assessments and attendance records of existing sessions, but not grade weights, sessions or the roster; then they send it for Dean approval with one reason. Sending is refused while the draft changes no student's scores, attendance or grade. A class has at most one grade change at a time; until the Dean decides, Faculty may pull it back to draft or discard it. The Dean approves or rejects the whole grade change; rejecting needs a reason and discards it; approving applies it and locks the class again with no new withdraw period. After approval, Faculty see "Grade change approved on <date>" until their next grade change. The Dean is notified in-app when a grade change arrives; the Faculty member is notified in-app and by email of the decision and its reason; Students are notified in-app on approval when the change moves them into or out of Remedial (2.5–4.9), and with a "Grade changed" notice whenever their grade changed (NTF-002). Submitting, withdrawing, publishing/updating/unpublishing Midterm advisory, sending, pulling back, discarding, approving, rejecting and changing a deadline are audited; the decided grade change keeps each changed student's old and new values.

The Dean's Grade Submissions page lists the term's classes with their submission status (Cancelled and Created-by-mistake classes excluded), a count of Late classes from earlier terms, and the pending and decided grade changes. The Superadmin sees it read-only. Classes of past school years count as submitted from the release of 13.8. Details: `docs/contracts/grade-submission.md` and `docs/contracts/grade-release-gates.md`.

---

## GRD-005 - Personal assessment presets

**Status: APPROVED**

Owner decision (2026-12-02, backlog 12.16): Faculty may save up to 30 personal assessment presets in PostgreSQL, scoped strictly to their own instructor account. A preset stores optional form defaults (title template, grading period, paired category component and name, maximum score, transmutation preference, and instructions) and prefills the Create New Assessment Activity dialog without bypassing server-authoritative assessment validation (ACA-001, GRD-001 to GRD-003). Applying a preset preserves any title Faculty already typed, supports optional sequential auto-numbering for the active class and period when blank, never maps a Laboratory preset onto a Lecture-only course, never alters existing assessments, never stores target class/section, due date, or attendance session links, and is not written to the audit trail.

---

## EML-001 - Faculty notices to students

**Status: APPROVED**

Faculty may send Midterm Advisory and Remedial notices to their students using the institutional email template. Email Management has five tabs: Student invitations, Secretary, History, Midterm Advisory and Remedial. Faculty At-Risk and Privacy Consent notices are not offered. When the email mode is `custom`, every outgoing email is delivered to Mailpit, and only recipients on the configured allowlist also receive it by real email; Faculty notices to other recipients are recorded in history as "Suppressed (test mode)". In `mailpit` mode all email goes to Mailpit only; in `smtp` mode all email is delivered normally.

Email Management recipient lists can be narrowed by course, class section, school year, and search. There is no individual-student filter dropdown; Faculty select recipients from the displayed rows.

A Midterm Advisory remains Faculty-initiated: Faculty select eligible enrolled Students, preview the personalized message and recipient list, then explicitly send. No Midterm Advisory is sent automatically when eligibility changes. It may be sent only to a current-school-year enrollment presently on the server-calculated Midterm Watchlist under UI-003; it is informational, contains no numeric grade, and advises the Student to contact the Faculty member. A Remedial notice is never sent automatically. Faculty send it from Email Management → Remedial: they select students with a current-school-year pending attempt that has a scheduled date, preview the personalized message and recipient list, then explicitly send. The notice includes the course, attempt number and current scheduled date. Each attempt shows whether a notice was sent for its current date. The server revalidates eligibility and uses the canonical Student institutional email at send time. Existing email delivery modes and allowlist behavior apply to both notice types. Sending Midterm Advisory or Remedial notice emails writes one sealed Retention audit row per selected enrollment (grouped under one batch ID per send click, SEC-005), visible in the Faculty member's My Activity and the Superadmin's read-only class-work Audit Trail; it does not create duplicate Student in-app notifications (which are sent on Midterm advisory publish/update under GRD-004 and on remedial updates under NTF-002). On mobile, the recipient lists use stacked blocks and tabs wrap without horizontal page scrolling. Retention Monitoring links to the Midterm Advisory and Remedial tabs without selecting students; after a remedial is scheduled, its notice link preselects that student.

History: 2026-10-12 three tabs, At-Risk and Privacy Consent notices removed; 2026-11-10 Midterm Advisory and Remedial tabs; 2026-11-18 Remedial notices sent only from Email Management; 2026-11-24 Retention links without selecting students; 2026-12-03 Midterm Advisory and Remedial notice email sends audited in My Activity (SEC-005). Records: docs/archive/.

---

## NTF-001 - Class enrollment notifications

**Status: APPROVED**

When authorized Faculty creates or reactivates a class enrollment, DentiSYS creates a persisted in-app notice for each active Student/Secretary account canonically linked to that Student. An email match does not establish a recipient. Enrollment, audit and notification commit or roll back together. An already-active enrollment creates no new notice. Each class/account pair receives at most one enrollment notice, including subsequent reactivations. A Student without an active linked account receives no notice, and account activation does not replay missed notices.

---

## NTF-002 - In-app notices per role

**Status: APPROVED**

Owner decision (2026-11-23). DentiSYS sends an in-app notice only when the recipient must act, or when someone else changed something about them; never for the recipient's own action. Each notice is created with the change that causes it, at most once per event, and only for an active linked account. Each role receives these notices:

- **Student:** enrolled in a class; class cancelled; class restored; join request not approved; midterm advisory; midterm advisory cleared; remedial required; remedial no longer required; remedial update; cost recovery result; face revocation request approved; face revocation request rejected; face check-in enrolment revoked; appointed Class Secretary; final grades released; grade changed after an approved grade change; class Faculty changed.
- **Class Secretary:** the Student notices, plus appointment removed; attendance request approved; attendance request rejected.
- **Faculty:** attendance change requested by the Class Secretary; room booking overlap; a room their class uses was changed; grade change approved or rejected; class moved to another Faculty member; class assigned to them; join request waiting.
- **Dean:** grade change awaiting approval.
- **Superadmin:** face revocation request waiting; face enrolment flagged.

---

The following capabilities are currently part of DentiSYS and MUST NOT be removed as incidental scope.

| Capability                              | Status   |
| --------------------------------------- | -------- |
| Password authentication                 | CURRENT  |
| Authenticator-app MFA + recovery codes  | CURRENT  |
| Password reset                          | CURRENT  |
| RBAC                                    | CURRENT  |
| Access/refresh sessions and rotation    | CURRENT  |
| Authentication/session audit behavior   | CURRENT  |
| Authentication rate limiting            | CURRENT  |
| Faculty invitation and activation       | CURRENT  |
| Secretary invitation and activation     | CURRENT  |
| Student identity/invitation/activation  | CURRENT  |
| Academic workflows                      | CURRENT  |
| Attendance workflows                    | CURRENT  |
| Reporting                               | CURRENT  |
| Email history and notification delivery | CURRENT  |
| Google Sign-In                          | APPROVED |
| Google linking after activation (REG-003) | APPROVED |
| Multi-domain institutional allowlist    | RETIRED  |
| Bicol University email restriction      | CURRENT  |

Detailed implementation status belongs in `docs/features.md`, not here.

---

# 6. Data and Runtime Invariants

## DATA-001 — Database

**Status: CURRENT**

PostgreSQL is the active DentiSYS database.

MariaDB material under the repository archive is historical and not active runtime state.

Schema/reference-data changes use additive ordered migrations.

Applied shared migrations MUST NOT be rewritten.

Persisted database volumes MUST NOT be deleted or reset without explicit Owner approval.

## RUN-001 — Supported development runtime

**Status: CURRENT**

The supported local development runtime is Docker Compose.

Current stack:

* React/Vite frontend;
* plain PHP API with Composer dependencies;
* PostgreSQL;
* Mailpit;
* the biometric sidecar (YuNet and SFace through OpenCV; BIO-003, BIO-007);
* optional development-only pgAdmin.

Do not introduce an alternative local runtime without explicit approval.

## RUN-002 — Deployment status

**Status: CURRENT**

Local development is supported.

The same-host single-server configuration is an unfinished private-LAN prototype, not a supported production deployment process.

Separate application/database-server deployment is not implemented.

Do not treat existing prototype deployment files as production readiness.

The approved VPS demonstration deployment (DEL-001) is the only supported non-local deployment. The private-LAN single-server prototype remains available and unchanged.

## RUN-003 — Secrets

**Status: CURRENT**

Secrets MUST remain outside version control.

Runtime secrets/configuration are supplied through the approved environment/configuration paths.

---

# 7. Repository Preservation

## REP-001 — Legacy material

**Status: APPROVED**

Meaningful legacy or historical project material SHOULD be preserved through archiving rather than permanent deletion when practical.

Already well-contained archives SHOULD remain untouched unless there is a concrete reason to change them.

## REP-002 — Cleanup threshold

**Status: APPROVED**

Repository cleanup SHOULD only be performed when it provides meaningful maintenance, clarity, or context benefits.

Do not delete files merely to reduce file count or repository size.

Disposable generated artifacts, meaningless scaffolding, or exact redundant copies may be removed when the benefit justifies the change.

---

# 8. Approved Requirements and Deferred Implementation

The biometric, attendance, and Secretary requirements in this section are approved product decisions and are implemented as a research prototype (Owner decision 2026-09-29). Real Student deployment still requires the BIO-002 institutional privacy/consent review. Technical selections explicitly marked deferred remain unresolved until team research and later Owner approval. Existing CURRENT rules and unrelated approved behavior remain in force.

## BIO-001 — Attendance-only purpose and identity boundary

**Status: APPROVED**

**Implementation: research prototype implemented**

Facial biometrics is used only for attendance verification. It MUST NOT be used for DentiSYS login, password replacement, account authentication replacement, Student identity discovery, civil or institutional identity proofing, classroom-wide recognition, or general-purpose face recognition.

The Student MUST already be authenticated to their own DentiSYS account. Biometric verification answers only whether the live face matches the protected reference enrolled for that authenticated Student. It MUST use strict 1:1 verification.

DentiSYS MUST NOT perform 1:N identification, search all Students, identify an unknown face, return another Student as a possible match, perform classroom-wide identification, or search the Student population for duplicate faces. If another person accesses a Student account and enrolls their own face, biometrics does not discover or establish that person's actual identity. This is an intentional privacy boundary.

Facial detection MUST use the YuNet face detector through OpenCV. Facial verification MUST use the SFace face-recognition model through OpenCV, comparing face embeddings. SFace MUST remain restricted to strict authenticated-Student 1:1 verification and MUST NOT be used for 1:N identification or Student discovery.

## BIO-002 — Student enrollment, consent, and manual alternative

**Status: APPROVED**

**Implementation: research prototype implemented**

Only the Student may enroll, revoke, or re-enroll their own facial biometric through their authenticated account. Faculty and Secretary MUST NOT enroll another Student. Admin may revoke a Student's enrollment and request or require re-enrollment, but MUST NOT perform replacement enrollment for the Student.

Explicit, voluntary Student consent MUST precede any biometric capture or processing. A valid enrollment becomes active automatically after consent, eligibility, capture-quality, liveness/PAD, and applicable provider checks pass. Faculty, Secretary, or Admin approval is not required for routine successful enrollment; a routine approval queue is excluded.

Students may refuse biometric processing before enrollment. An enrolled Student may request revocation of their facial biometric by submitting a reason (8–240 characters) for Superadmin approval; the enrollment remains usable for attendance while the request is pending, the Student may cancel a pending request, and Superadmin approval physically deletes the protected reference. Once enrolled, a Student cannot delete or withdraw their biometric reference directly through the consent API; direct consent-withdrawal requests for an active enrollment are refused and must use the Superadmin-reviewed revocation request workflow (pre-enrollment consent refusal remains allowed without affecting any template). Refusal or inability to use biometrics MUST NOT block DentiSYS access, normal Student functionality, or legitimate attendance credit. Authorized manual attendance, with Secretary-assisted manual attendance as the primary fallback, MUST remain available for refusal, revocation, inability to enroll, repeated failure, camera or accessibility limitations, geofence limitations, and unavailable biometric infrastructure.

The consent disclosure MUST state the attendance-only purpose; the biometric material processed; that raw facial images are not retained; that a protected reference is retained and expires every semester; revocation request, Superadmin review, and deletion behavior; who may access enrollment status; the manual attendance alternative; and that revocation does not erase historical attendance. This scope applies to adult university Students.

Before real Student deployment, final privacy and consent wording MUST be reviewed and approved by the research team, adviser, relevant University authority, and University Data Protection Officer. This named review is the required institutional gate for real Student deployment; real deployment remains deferred until that gate and the remaining technical approvals in BIO-007 are complete.

For the DEL-001 demonstration deployment, only DentiSYS team members enroll facial biometrics. Enrolling volunteer Students requires the BIO-002 institutional review, or a later Owner-approved amendment.

## BIO-003 — Temporary captures, protected reference, and infrastructure boundary

**Status: APPROVED**

**Implementation: research prototype implemented**

Raw photographs, enrollment images, camera frames, verification images, and failed captures MUST NOT be retained after processing, including in development or debugging artifacts. Temporary facial images MAY exist only as necessary for capture-quality evaluation, liveness/PAD, template generation, and 1:1 verification, and MUST be discarded after processing. Normal enrollment MUST require 20 usable facial samples and MAY accept at most 30 usable samples during one enrollment operation. Failed quality or liveness samples MUST NOT count. Raw enrollment samples MUST be discarded after protected-reference generation or an aborted enrollment.

Of the biometric material, only the protected reference required for future 1:1 verification may be retained. Retained facial references (SFace embeddings) are distinct from raw imagery and MUST be stored in dedicated biometric storage excluded from ordinary application/database backups. Normal UI and API access MUST NOT retrieve raw references, templates, embeddings, or equivalent biometric material.

After collection by the authorized Student-owned browser/device, biometric data MUST remain within infrastructure controlled by the DentiSYS deployment. The browser/device is an authorized capture endpoint and MAY hold a capture temporarily for transmission, but it MUST NOT persist biometric material beyond the active operation. Biometric processing MUST NOT be delegated to an unapproved third-party or cloud provider. The intended research deployment may use one server and a logically separate biometric component whose boundary permits later relocation to separate infrastructure without changing product behavior. This rule does not select a container, service protocol, database, filesystem, object store, or other storage engine.

All biometric captures, temporary facial images, protected references, and temporary location data transmitted between a Student device, DentiSYS, and the biometric component MUST use protected transport before real Student deployment.

## BIO-004 — Biometric information protection rationale

**Status: APPROVED**

**Implementation: research prototype implemented**

Protected biometric references MUST be protected at rest and in transit, against unauthorized retrieval and modification, and through appropriately restricted access. The design MUST consider confidentiality, integrity, privacy, renewability, and revocability because a compromised biometric characteristic cannot simply be changed like a password.

The design rationale MUST explicitly reference ISO/IEC 24745:2022, Information security, cybersecurity and privacy protection — Biometric information protection. The reference does not claim ISO certification, formal compliance, or audited conformance. Protected facial reference data MUST be encrypted at rest using AES-256-GCM. The encryption key MUST be server-controlled and MUST NOT be committed to Git, stored in the ordinary database, exposed through APIs, or sent to browser clients. PostgreSQL MAY contain biometric-profile metadata and an opaque protected-object reference, but MUST NOT contain raw photos or an unprotected facial reference. Key-management implementation, KMS/provider, protected-template mechanism, and key-rotation implementation remain deferred under BIO-007.

## BIO-005 — Expiration, revocation, replacement, and loss

**Status: APPROVED**

**Implementation: research prototype implemented**

An enrollment expires every semester. "Semester end" is the end date of the defined term (ACA-002). A Student MUST re-enroll to continue biometric attendance after expiration.

Usable biometric material MUST be invalidated and deleted when the enrollment expires at semester end, a Student's revocation request is approved by the Superadmin, Admin revokes enrollment, the linked Student account is deleted, the Student becomes inactive, or re-enrollment replaces the old enrollment. Re-enrollment MUST replace the previous usable reference; old usable templates MUST NOT be retained for historical audit. An audit record may retain that expiration, revocation, deletion, or replacement occurred without retaining the biometric material.

Biometric templates MUST NOT be included in normal DentiSYS application backups. If biometric storage is lost, Students MUST re-enroll. System-wide disabling of biometrics and deletion of biometric data are separate operations. Incompatible templates from a future biometric engine require Student re-enrollment; template migration is not authorized unless separately approved. Legitimate historical attendance MUST remain preserved.

## BIO-006 — Liveness, capture quality, outcomes, and retries

**Status: APPROVED**

**Implementation: research prototype implemented**

Production biometric attendance MUST use randomized active challenge-response liveness or presentation-attack detection. Challenges MUST be server-generated, short-lived, and single-use. Each enrollment attempt MUST request two distinct randomized actions in randomized order from blink, turn head left, and turn head right. Each attendance attempt MUST request one randomized action from the same set. The browser MAY display the challenge but MUST NOT be authoritative for pass/fail. The DentiSYS biometric component MUST verify the action sequence using temporary frames. MediaPipe Face Landmarker is approved only for landmark, transformation, and blendshape analysis used for liveness; it MUST NOT replace YuNet detection or SFace verification. Raw liveness frames MUST NOT be retained. Numeric liveness, blink, head-pose, and timing thresholds remain deferred.

The system MUST reasonably resist printed facial photographs, a face image displayed on another screen, prerecorded or displayed facial video, and straightforward replay attacks. It MUST continue to support ordinary browser-accessible phone, tablet, and desktop cameras and MUST NOT require depth, infrared, or Face ID-equivalent hardware or claim equivalent assurance.

Capture MUST be rejected when there is no face, more than one face, inadequate visibility, severe blur, unacceptable pose, severe occlusion, or another deferred quality failure. The system MUST provide understandable corrective guidance and MUST NOT automatically choose one face from a multiple-face capture.

Production UI MUST provide readable generic outcomes such as “Face verified” and “Face could not be verified.” Normal users MUST NOT receive raw similarity scores, confidence scores, or biometric vectors. Development diagnostics MAY display transient scores only behind an explicit development configuration flag; scores MUST NOT be persisted as normal client or audit data.

Students may make legitimate retries while biometric attendance remains open. There is no product-level hard retry count. Repeated failure MUST NOT lock the Student account or itself mark the Student Absent. The outcome MUST direct the Student to Secretary or Faculty for manual attendance.

## BIO-007 — Approved and deferred biometric technology selections

**Status: APPROVED**

**Technical selections: APPROVED as stated below; remaining parameters: DEFERRED**

Facial detection MUST use the YuNet face detector through OpenCV. Facial verification MUST use the SFace face-recognition model through OpenCV, comparing face embeddings. SFace MUST be restricted to strict authenticated-Student 1:1 verification; DentiSYS MUST NOT perform 1:N identification, unknown-person identification, nearest-Student discovery, classroom-wide recognition, or searches across Student references.

Haar Cascade detection and LBPH verification are retired: offline calibration on the LFW dataset, run through the DentiSYS pipeline, showed LBPH accepted about 46% of impostor attempts at the provisional rule, and no LBPH threshold rejected impostors while passing genuine users reliably. The enrollment samples are combined into one averaged SFace template, which is the only retained facial reference. LBPH references expired when the switch was deployed, their encrypted files were deleted, and enrolled users re-enrolled.

Biometric processing MUST remain inside the same single-server DentiSYS Docker deployment. The biometric component MAY be logically separable enough for future relocation, but this amendment does not authorize distributed architecture, Kubernetes, a cloud biometric provider, or multi-server deployment.

Normal enrollment MUST require 20 usable facial samples, and at most 30 usable samples MAY be accepted during one enrollment operation. Failed quality or liveness samples MUST NOT count. Raw enrollment samples MUST be discarded after protected-reference generation or an aborted enrollment.

The SFace matching threshold MUST be server-controlled. Calibration MUST use the actual DentiSYS camera, preprocessing, and enrollment pipeline and consider false acceptance and false rejection. End users MUST NOT configure the threshold. One matching frame MUST NOT authorize attendance; repeated consistent matching is required.

The approved face-matching values are a YuNet detection score of at least 0.9, a minimum face size of 120 pixels, a sharpness (Laplacian variance) of at least 60 on the aligned face, an SFace cosine similarity of at least 0.44, and at least 3 matching frames in one attempt, counted among the attempt's frames (for attendance, the 8 forward-facing frames plus the action frame), at least 3 of which must be usable. A frame counts only when exactly one face meets the score and size limits. Enrollment is unchanged (20 to 30 usable samples, above). An attendance attempt uses one randomized action and 8 usable forward-facing frames plus the action frame. These values were calibrated so that no impostor attempt in the calibration set is accepted while at least 95% of genuine attempts pass on a good camera; the 8-frame attendance result of about 94% is accepted by the Owner, since a retry covers the difference. In offline calibration on 200 LFW people (about 185 genuine and 555 impostor attempts per camera profile), the values accepted no impostor attempt and passed about 95% of genuine attempts with up to 30 frames on both the good-camera and older-phone profiles, counting attempts with too few clear frames as not passing; with 8 usable frames they accepted no impostor attempt and passed about 94% of genuine attempts. The LFW set cannot show error rates below about 1 in 1,000. Team re-enrollment, live genuine and impostor tests on the demo server, and live testing on real cameras (which must also confirm that one action still resists printed photographs and on-screen replays) still follow.

History: 2026-10-11 YuNet and SFace replace Haar and LBPH, matching values approved; 2026-10-13 attendance uses 8 frames and one action. Records: docs/archive/.

Liveness/PAD MUST use randomized active challenge-response. Challenges MUST be server-generated, short-lived, and single-use. Each enrollment attempt MUST request two distinct randomized actions in randomized order from blink, turn head left, and turn head right. Each attendance attempt MUST request one randomized action from the same set. The browser MAY display the challenge but MUST NOT be authoritative for pass/fail. The DentiSYS biometric component MUST verify the action sequence using temporary frames. MediaPipe Face Landmarker is approved only for landmark, transformation, and blendshape analysis used for liveness and MUST NOT replace YuNet detection or SFace verification. Raw liveness frames MUST NOT be retained.

Retained facial references (SFace embeddings) MUST be distinct from raw imagery and stored in dedicated biometric storage excluded from ordinary application/database backups. Protected facial reference data MUST be encrypted at rest using AES-256-GCM. The encryption key MUST be server-controlled and MUST NOT be committed to Git, stored in the ordinary database, exposed through APIs, or sent to browser clients. PostgreSQL MAY contain biometric-profile metadata and an opaque protected-object reference, but MUST NOT contain raw photos or an unprotected facial reference. For the current research deployment, loss or intentional replacement of the encryption key MAY invalidate protected references and require Student re-enrollment.

The following remain deferred and MUST NOT be invented or selected by implementation: numeric blink, head-pose, liveness, or timing thresholds; exact internal biometric service protocol; exact filesystem or volume layout; CPU/GPU sizing; future passive PAD; and advanced key-management, KMS, or key-rotation infrastructure.

The remaining deferred parameters require team research, technical validation, and later explicit Owner approval. Any future threshold MUST be selected through validation of the chosen technology and MUST NOT be configurable by Students, Faculty, Secretary, or Admin.

## BIO-008 — Devices, connectivity, mock isolation, and rollout

**Status: APPROVED**

**Implementation: research prototype implemented**

The target is desktop/laptop browsers, Android browsers/devices, and iOS browsers/devices. Students use their own devices. Where supported, they may select an available camera, including front or rear cameras. Verification requires connectivity to the deployed DentiSYS service. There is no offline biometric queue or later local synchronization; if the service cannot be reached, manual attendance applies.

Docker remains the intended deployment model. No specific CPU/GPU is a product requirement, and the current research laptop is not a production requirement. The initial study supports classroom-scale use and multiple classrooms; school-wide event recognition is outside current scope. Verification SHOULD feel responsive, but no fixed maximum time is selected. Normal Faculty dashboard refresh is sufficient; live-update behavior is not required by this specification.

After the BIO-002 institutional privacy/consent review and the remaining technical approvals required by BIO-007 are complete, real biometrics is available by default. Student enrollment and use remain voluntary and require consent. A development biometric mock MAY remain only behind explicit development configuration. Mock and real enrollment MUST remain separate; real biometric failure or unavailable infrastructure MUST fall back to manual attendance and MUST NOT silently use the mock.

Before the BIO-002 review, real biometrics runs only in the two DEL-001 deployments. Demo: for the DEL-001 VPS demonstration deployment, real biometrics MAY be enabled by explicit server configuration (`BIOMETRIC_SIDECAR_ENABLED=true`), so the DentiSYS team can test it. It then behaves as in local development, and only DentiSYS team members enroll (BIO-002 note). Without that setting, real biometrics stays disabled. Production: production is a public test deployment. Accounts come only by invitation from the Dean or Faculty, with an official `@bicol-u.edu.ph` email. Invited Students and Faculty may test DentiSYS there, but it is not used for real attendance, grades or retention decisions, and the site and the face-enrollment consent say so. Real biometrics are on by default in production, with the existing BIO-002 consent, revocation and manual alternative. This stands in for the BIO-002 institutional review for this test deployment only; real institutional use still requires BIO-002.

History: 2026-10-09 demo opt-in; 2026-10-17 production off by default; 2026-11-02 production public test, biometrics on by default. Records: docs/archive/.

## BIO-009 — Audit, information minimization, and accepted limits

**Status: APPROVED**

Meaningful audit events MUST cover consent granted and revoked; enrollment started, succeeded, and failed; re-enrollment; verification failure (a successful verification is evidenced by the attendance-creation event); biometric revocation/deletion; attendance-session creation, timing/configuration changes, closure, and revocation; attendance creation; repeated attendance attempts where relevant; Secretary manual attendance; Faculty correction; Secretary Excused requests; Faculty approval or rejection; and relevant provider or configuration changes. An attendance-session revocation audit event MUST identify the actor and timestamp and MAY include the explanatory reason. Visibility, batching and display of these events follow SEC-005; the Superadmin sees consent changes and biometric deletions, not enrollment attempts or failed verifications.

Audit data MUST NOT contain face images, camera frames, templates, embeddings, provider secrets, credentials, precise Student GPS coordinates, or persistent similarity/confidence scores. An authenticated 1:1 verification failure MAY be associated with the claimed Student account. Biometric match results MUST NOT be persisted in browser storage or other persistent client-side storage.

The study aims to reasonably resist obvious photo, display, video, and replay attacks but does not promise to defeat credential sharing, sophisticated GPS spoofing, sophisticated deepfakes, or compromised Student devices. The design MUST preserve accessibility and MUST NOT make biometric attendance less practical than the manual alternative without later approval. Faculty retains final academic authority over attendance outcomes; a normal successful biometric attendance does not require Faculty approval inside DentiSYS.

Owner decision (2026-11-22, backlog 12.9; supersedes 2026-11-15 12.2): Student face revocation requires an 8–240 character reason and Superadmin approval before deletion; the Student may still check in or cancel while pending, and starting "Update my face" while pending prompts and cancels the pending request. "Update my face" allows matching updates and blocks non-matching faces (discarding the new capture, keeping the existing reference, informing the Student to request a revocation if it is them, and raising a blocked-mismatch flag F2). Reaching 3 approved Student revocation requests in the same term raises a repeat-revocation flag (F3) for the Superadmin (and a 4th+ approved revocation re-raises F3 if an earlier F3 was dismissed); F1 is retired for new events while historical rows stay readable. Approving a Student revocation request auto-closes open F2 flags as revoked and physically deletes the protected reference; external expiry, inactivity, or Superadmin direct revocation auto-cancels any pending request without counting toward F3. The Superadmin reviews requests and flags on one unified Face Enrolments page. Faces are never compared with other Students' faces. Details: `docs/contracts/face-revoke-approval.md`.

Owner decision (2026-11-16): Enrollments expire at term end again (BIO-005); the 12.2 carry-over between terms is withdrawn. The first enrollment of a term has no previous face, so the non-matching-face flag cannot fire then. This risk is accepted: if a blockmate enrolls first, the account owner cannot take attendance, and their own re-enrollment is flagged.

1:N identification, classroom-wide recognition, unknown-person identification, shared kiosk/classroom architecture, biometric login, biometric identity proofing, school-wide event face recognition, advanced GPS anti-spoofing guarantees, guarantees against all sophisticated deepfakes, and guarantees against compromised devices are outside the approved current implementation. Kiosk or classroom architecture may be future research only.

## BIO-010 — Secretary access to own Student self-service

**Status: APPROVED**

**Implementation: research prototype implemented**

A Secretary remains authorized under the Secretary role and enters the Secretary interface by default. That same account keeps all of the person's own Student self-service, including dashboard, classes, grades and retention, attendance, biometric enrollment, revocation, re-enrollment, and profile. The Secretary/Student switch is a sidebar toggle. No second account, second login, simultaneous-role redesign, role inheritance, or new account-linking mechanism is introduced. Secretary privileges MUST NOT permit enrollment for another Student. REG-006’s invitation and activation workflow remains unchanged.

## ATT-001 — Attendance-session authority

**Status: APPROVED**

**Implementation: research prototype implemented**

Faculty may start and manage attendance sessions only for classes they are authorized to manage. Secretary may start and manage sessions only for classes available through the authorized Secretary attendance role. Secretary authority does not grant unrestricted access to every class. Authorization MUST be enforced server-side.

Faculty-created and Secretary-created sessions use the same attendance-session functionality. Both authorized roles may configure the applicable opening time, Present cutoff, Late cutoff, geofence setting, session location, and radius. Session timing is interpreted in the application's `Asia/Manila` timezone; server time is authoritative, and browser/device clocks are never authoritative. The session creation timestamp does not determine when attendance opens.

Faculty and Secretary may queue multiple sessions for today or a future Asia/Manila date, never a past date. Sessions open at the chosen date/time and reject attendance before opening. Overlapping sessions for the same class are rejected across both roles; the message identifies the existing date/time and the Faculty or Secretary who created it.

Only open and scheduled sessions reserve a time period. Ending or revoking a session releases that period for another booking.

An authorized Faculty or Secretary may revoke an attendance session that they are authorized to manage. Revocation immediately closes biometric capture and prevents further attendance submissions. Already-recorded attendance is preserved, and unresolved attendance remains subject to the normal final attendance-resolution lifecycle rather than being automatically marked Absent by revocation. Revocation MUST be recorded in the audit trail with the actor and timestamp; an explanatory reason MAY be recorded. Revocation MUST NOT delete or rewrite existing attendance records.

When a session is created, eligible Students have an attendance state that remains unresolved until attendance is recorded or the attendance-resolution lifecycle resolves it; this requirement does not select a database representation.

Every session has a required class end time at or after the Late cutoff. Times later than the opening time are on the session day; earlier times are on the next day ("next day"), so a session may end after midnight. A session lasts at most 12 hours; a longer session is rejected. A class end equal to the opening time is rejected with "Class end must be after the opening time."

A revoked session is treated as if it never happened. Its attendance records do not count toward attendance rates, attendance categories, transmutation, or reports. No student is resolved to Absent for it. The records and the revocation stay in history and audit.

Every attendance session, created or edited, must have an opening time, Present cutoff, Late cutoff, class end time and a room: one from the room list (ROOM-001), or a typed place ("Other place (custom)…") for anywhere else, including off-site. A session without them is rejected.

A scheduled session may be edited until it opens. Editable fields are the same as at creation except the class section: date, opening time, Present cutoff, Late cutoff, class end time, room, biometric and geofence settings, location, and radius. Faculty may edit scheduled sessions for classes they are authorized to manage, including sessions a Secretary created for that class. A Secretary may edit only scheduled sessions they created. Edits follow the creation rules for timing, past dates, and overlaps; a session does not overlap with itself. Active, ended, and revoked sessions cannot be edited. Each edit is recorded in the audit trail with actor, timestamp, and previous and new values. Editing does not create or change attendance records. These are the server rules; in the current interface only Faculty edit scheduled sessions (the Secretary has no Edit action), and the session date cannot be changed when editing (the edit form shows it read-only).

The edit form opens showing the session's saved values, never blanks or default values. An edit updates only what the user changed. Every field the user did not change (date, times, room, biometric, geofence, location, radius) keeps its saved value; for example, changing the room and turning on biometric leaves geofence as it was, and changing geofence and the room leaves biometric as it was. The edit form sends only the changed fields, and the server keeps the saved value of any field an edit does not send. Geofence starting off (ATT-002) applies only to new sessions.

Before a session is created or edited, DentiSYS looks for overlaps with: (a) an open or scheduled session of another class in the same room; (b) an open or scheduled session of another class with the same Faculty; (c) a weekly meeting of another active class in the same room on that weekday within that class's term. For Faculty and Secretary Start session or Schedule session actions, an overlap with another Faculty's class blocks creation. One pop-up lists each overlap (room, date or weekday, time, class code and title, Faculty name, and whether it is a booked session or a regular schedule), tells the user to contact the listed Faculty member to coordinate a different room or time, and offers only Go back and change details. The session is not created and no overlap notice is sent. When every overlap is with the same Faculty's own classes (a joint session), the pop-up offers Go back (default) and Book anyway instead; nobody is notified, and the confirmation is audited. When editing a scheduled session, the overlap pop-up keeps Go back (default) and Book anyway; after confirmation, the Faculty of each overlapped class gets an in-app notice (no email), and the confirmation is audited. Overlapping sessions of the same class stay rejected. Sessions that only touch (one ends when the next starts) do not overlap. Room names match ignoring case, spaces, dashes and dots. Existing bookings are not rechecked.

The overlap checks, 12-hour limit and room requirement apply to Faculty and Secretary when starting, scheduling or editing a session. Every save checks again. A Start/Schedule overlap with another Faculty's class blocks creation (a joint session with only the same Faculty's classes may be booked anyway); an edit overlap follows the confirmation and notification rules above. Editing a session made before these rules applies them; sessions not edited are not rechecked.

Session time entry (Owner decision 2026-11-16). Start session, Schedule session and Edit session show each of the four times (opening, Present cutoff, Late cutoff, class end) as one field. Selecting a field opens a picker like the Windows Clock alarm: scrolling hour (1–12), minute (00–59) and AM/PM columns that respond to the mouse wheel, swiping, the arrow buttons and the keyboard, and the time may also be typed while the field is selected ("8", "830", "8:05", "1:30p", "19:00"). Phones use the same picker. A class end earlier than the opening is the next day. Every timing rule and message above stays. Controls are at least 44 px and the picker fits a 320 px wide screen without sideways scrolling.

Start session opens filled for the class's weekly meeting happening now, else its next meeting (date, room, opening 15 minutes before the meeting starts, class end at the meeting end; a later date makes it Schedule session), with the class's saved face and geofence choices. Weekly meetings are presets only: Faculty and Secretaries may choose any valid session date regardless of the class's weekly meeting days, and every field stays editable. Each class has grace periods, by default Present until opening + 30 min and Late until opening + 45 min (Owner decision 2026-11-16: for an 8:00 AM meeting, opens 7:45 AM, Present until 8:15 AM, Late until 8:30 AM, as before); when the class's Faculty start, schedule or edit a session with other grace periods, those become the class's grace periods. The cutoffs, face, geofence, map and radius are under More settings, closed by default, with a one-line summary ("Present until 8:15 AM · Late until 8:30 AM · Face on · Geofence off").

History: 2026-10-01 queued sessions; 2026-10-10 to 2026-10-12 edit rules and required times; 2026-11-05 sessions may end after midnight; 2026-11-06 12-hour limit, room required, overlap pop-up; 2026-11-16 tap time picker, one-tap start, class grace periods; 2026-11-18 meeting presets may be used on any valid date, and manual session overlaps with another Faculty's class block creation; 2026-11-19 joint sessions with the same Faculty's own classes may still be booked anyway. Records: docs/archive/.

## ATT-002 — Geofencing and location privacy

**Status: APPROVED**

**Implementation: research prototype implemented**

Geofencing is off by default for new attendance sessions. Authorized Faculty or Secretary may disable it per session, select the session location on an embedded OpenStreetMap map, which can also center on the creator's current location, and configure the permitted radius. The default radius is 100 meters and radius values are configured and stored in meters. The radius MUST be between 50 and 2,000 meters inclusive when a session is created or edited; other values are rejected. The minimum allows for phone GPS error indoors, and the maximum is more than twice the widest span of the BU Legazpi West campus (about 790 m), so a session pinned anywhere on that campus can cover all of it while a mistyped radius cannot cover a whole city. Only map tiles are requested from the tile provider; no Student data is sent to it.

Student coordinates MAY be used temporarily to evaluate whether the Student is inside the permitted radius. Exact Student GPS coordinates MUST NOT be permanently stored and no Student location history may be created. Geofence passed/failed, configured session location and radius, and an audit timestamp may be retained. If enabled geofencing is denied or unavailable, automated biometric attendance cannot complete and manual fallback applies.

Before the face capture, the Student's location is checked against the session location and radius, and the Student is told whether they are inside, how far they are from the session location and the allowed radius. A location fix is used only when its reported accuracy is no worse than the radius and at most 100 meters; otherwise the Student is asked to retry, and after two imprecise attempts is directed to the Class Secretary or Course Instructor for manual attendance. The server repeats the check at submission. Coordinates and accuracy are not stored.

History: 2026-10-11 radius 50 to 2,000 m; 2026-10-12 geofence off by default, map and pre-capture location check. Records: docs/archive/.

## ATT-003 — Attendance timing and final absence resolution

**Status: APPROVED**

**Implementation: research prototype implemented**

A successful biometric attendance during the configured Present window produces Present. The Present window begins at the configured opening time and ends immediately before the configured Present cutoff.

A successful biometric attendance during the configured Late window produces Late. The Late window begins at the Present cutoff and ends immediately before the configured Late cutoff. The configured times are interpreted in `Asia/Manila` using authoritative server time. For example, a session created at 06:00 may open at 08:00, accept Present attendance until 09:00, and accept Late attendance from 09:00 until 12:00. The creation timestamp does not determine the attendance windows.

At the configured Late cutoff, biometric capture closes. Students cannot submit biometric attendance before the opening time or after capture closes, and the UI directs them to Secretary or Faculty. A Student with no resolved attendance remains unresolved; capture closure or session revocation MUST NOT itself automatically create Absent. When the class end time passes, the session ends automatically. Every eligible student with no attendance record is then resolved to Absent. An authorized Faculty member or Secretary may also end the session earlier.

A later authorized correction may change Absent to Excused or another authorized status. A Student may pursue that correction through the existing authorized Faculty/Secretary correction and Excused workflows; this amendment does not create a new Student-facing in-system dispute workflow. Biometric closure, session revocation, and final attendance resolution are separate events.

Owner decision (2026-10-22): A scheduled session that nobody opened still ends at its class end time and resolves every Student without a record to Absent.

## ATT-004 — Unresolved attendance and grading

**Status: APPROVED**

**Implementation: research prototype implemented**

While attendance is unresolved, attendance-dependent grading and transmutation remain pending. GRD-001 MUST consume a resolved attendance status and MUST NOT infer Absent or zero merely because an attendance record is missing or unresolved.

Once attendance resolves, the existing approved GRD-001 behavior applies. Later authorized corrections MUST affect subsequent effective-grade computation without changing the stored raw score. One attendance session may link to multiple assessments where existing class, date, and session-code rules allow it. GRD-001’s formula and unrelated grading rules remain unchanged.

Owner-approved amendment (2026-10-22): In the attendance part of a grade, Late counts the same as Present (100); Excused is also 100 and Absent 0.

## ATT-005 — Duplicate prevention and attendance provenance

**Status: APPROVED**

**Implementation: research prototype implemented**

Each Student has one authoritative attendance result per attendance session. A successful biometric verification is valid only for one active attendance session/request and MUST NOT be reused for another request or session. A later successful attempt in the same session returns an understandable already-recorded outcome and creates no duplicate authoritative attendance row. Repeated attempts may be audited.

Biometric verification and attendance are separate concepts. Attendance preserves how it was established, such as biometric, Faculty manual, or Secretary manual. Correcting attendance MUST preserve the original biometric outcome and the correction history. Revoking or deleting biometric material MUST NOT delete legitimate historical attendance; historical attendance may retain its verification method without retaining biometric material.

## ATT-006 — Manual correction and Excused workflow

**Status: APPROVED**

**Implementation: research prototype implemented**

Successful automated biometric attendance requires no Faculty approval. Faculty may directly correct attendance through authorized attendance-management functionality, including when a Student contacts Faculty directly.

Every Secretary manual attendance change, whether a first mark (Present, Late, Absent, Excused) or a change to an existing record, is a request that only the class's Faculty may approve or reject; this includes an Excused request when a Student contacts the Secretary about an excuse. Secretary MUST NOT finalize Excused through a generic manual override. Until approved, the record stays as it was, and a rejection leaves the current attendance status unchanged. When the session ends, a student whose request is still pending is resolved to Absent like any unrecorded student; a later approval changes that record. A Secretary cannot change an attendance record whose Excused status comes from a Faculty-approved Excused request; the Secretary attendance list shows "Approved by Faculty" instead of the change action, and only Faculty can change it.

Once a class's grades are submitted (GRD-004), a Secretary attendance request for it is refused; requests pending from before may be decided by Faculty only during the 24-hour withdraw period.

Before a Faculty manual attendance mark or correction is saved, DentiSYS asks for confirmation showing the Student, session date, current status when one exists, new status, and reason.

Faculty review Secretary requests in a Secretary requests tab on the Attendance Monitoring page. The tab lists requests from all the Faculty's classes, grouped by session, with filters for student name or ID, class, status and requested change. Faculty can approve or reject all requests of a session, or select requests (including all requests the filters show) and approve them; approving more than one asks for confirmation first. The roll-call request chip and the Faculty Dashboard pending badge open the tab.

For attendance rates, Excused and Late count as attended, the same as Present.

History: 2026-10-22 approved Excused locked for Secretary; 2026-10-28 every Secretary change is a request; 2026-11-06 Secretary requests tab. Records: docs/archive/.

Students contact Secretary or Faculty outside DentiSYS. Current scope has no Student-facing in-system excuse or dispute submission, no supporting-document upload requirement, and no specified dispute deadline. Manual correction audit MUST preserve the old status, new status, actor, timestamp, reason where applicable, and the original biometric outcome.

## ATT-007 — Student upcoming sessions

**Status: APPROVED**

Students see scheduled and open attendance sessions for their own active class enrollments on the Daily Attendance page. By default this covers today and the next 7 days, with an option to view all upcoming sessions. Revoked and ended sessions are not listed. Times are shown in Asia/Manila; countdowns use server time, are informational only, and never decide attendance. Listing a session does not change attendance eligibility or timing. On Daily Attendance, "Take attendance" on an open session starts the check-in for that session and scrolls to its location or camera step; if face registration is not active, it asks the student to register their face, with an option to cancel.

## ATT-008 — Sessions from the weekly schedule

**Status: APPROVED**

Owner decision (2026-11-16); contract: docs/contracts/session-creation.md.

A class's Faculty may turn on Create sessions from the weekly schedule. The class keeps its choices: face on or off, and geofence on or off with a radius (50–2,000 m, ATT-002). A geofenced auto-session uses its meeting room's saved location; geofence cannot be turned on while one of the class's meeting rooms has no saved location. Only the class's Faculty turn the setting on or off or change its choices; Secretaries keep running sessions as today.

While it is on, DentiSYS keeps one scheduled session for each weekly meeting of the class in the next 7 days (Asia/Manila), created at turn-on and topped up daily, up to the end of the class's term and never for an archived class. Each is an ordinary scheduled session with that meeting's date, times and room and the class's grace periods, created by the class's Faculty and labelled "Auto" in Sessions. Faculty edit or revoke it like any scheduled session (holidays included; there is no holiday calendar). A revoked auto-session is not created again, and an edited one keeps its edit. A meeting that overlaps a session the class already has is skipped.

Turning it on checks the class's meetings in the next 7 days against other classes under ATT-001 (a)–(c). Any overlap shows the overlap pop-up with Go back and Turn on anyway; Turn on anyway notifies each overlapped class's Faculty in-app and is audited. An auto-session created later that overlaps another class is still created, and the Faculty of both classes get an in-app notice listing the overlap.

Turning it off revokes the class's auto-sessions that have not opened; open and past sessions stay. Changing the weekly schedule while it is on first warns "This changes N upcoming sessions." with Go back and Save; on Save, unedited upcoming auto-sessions follow the new schedule, those of removed meetings are revoked, and added meetings get their sessions at once.

No auto-session is created, and no scheduled session opens, for a class whose grades are submitted or that has an open grade change (GRD-004).

## DEL-001 — Image publishing and deployment

**Status: APPROVED (demonstration scope)**

Two VPS environments are approved, on any VPS provider (currently AWS EC2 Singapore, one account), for testing by the DentiSYS team and invited volunteer Faculty and Students. **Demo** (this DEL-001 deployment): it is not a production deployment and not the BIO-002 real Student deployment. Claude builds and pushes `:demo` images through a dedicated GitHub bot account that can write only the demo image packages, and may operate the demo VPS, including a loopback-only test entrance reached by SSH tunnel. **Production**: a separate VPS set up with the same scripts and hardening, running separate image packages (`dentisys-*-prod`, tag `:prod`), with pgAdmin off by default; real biometrics follow BIO-008. Production images are never rebuilt: after the Owner and Claude both approve the demo, the Owner promotes the exact demo images of the approved commit with one script. Claude has no access to the production VPS, its credentials or the `-prod` packages. Both servers use their automatic `<ip>.sslip.io` address for now; production will move to its own domain later, which needs no amendment. Server requirements, versions, hardening and domains are in docs/hosting-requirements.md. Colleagues work up to pushing their own branch; only the Owner's PC merges, publishes images and operates the demo.

Approved infrastructure, and nothing beyond it:

* Traefik as the only public entry point (ports 80 and 443), with HTTP redirected to HTTPS and Let's Encrypt certificates for one hostname (the server's `<ip>.sslip.io` address or its own domain; changing the hostname needs no amendment).
* Application images (web, frontend, biometric) published to GitHub Container Registry under the Owner's account, built and pushed from the Owner's PC from a tested commit (demo images by Claude through the bot account; production images by the Owner's promotion script). No CI/CD pipeline.
* Watchtower updating only the labeled DentiSYS application containers. A release that adds database migrations MUST be deployed with the deploy script or the database sync script, each of which backs up the database before migrating; Watchtower alone MUST NOT be relied on for such a release.
* A deploy script, a nightly PostgreSQL backup that the Owner can copy off the server, host firewall guidance (SSH, 80, 443 only), a runbook, and an optional host hardening script that applies the Owner's hardening guide (steps 1–6) exactly as written, except that the server provider's key replaces `ssh-copy-id` and the sudo account (`devops` by default) keeps a forwarding exception limited to the pgAdmin and Mailpit loopback ports.

PostgreSQL, Mailpit and the biometric component stay internal to Docker. pgAdmin runs on the VPS by default for demonstration and verification, and can be switched off in the server environment (`PGADMIN_ENABLED=false`). It is bound to the server's loopback address and reached only through an SSH tunnel. The Mailpit UI, which runs only when `EMAIL_PROVIDER=custom`, is reached the same way. Neither is exposed through Traefik or any public port. Secrets live only in the server's environment file, never in Git or in images. Separate application/database servers, Kubernetes, other cloud services and public database access remain out of scope.

Do not add other cloud infrastructure, TLS, deployment automation, registry configuration, CI/CD, or related infrastructure unless explicitly scoped and approved.

A development-only, self-signed HTTPS mode for testing on phones over the local network is permitted. It is not deployment TLS and does not authorize deployment infrastructure.

History: 2026-10-09 demonstration deployment; 2026-10-14 demo and production VPS with a bot account; 2026-11-02 any provider, sslip.io address. Records: docs/archive/.

---

# 9. Open Decisions

An **OPEN** item cannot be resolved by an agent without Owner input.

Only add an item here when an implementation is blocked by a real unresolved product decision or an explicitly deferred technical selection requiring Owner approval.

Do not invent speculative open questions.

Current open decisions and deferred technical selections:

* BIO-007: numeric blink, head-pose, liveness, and timing thresholds; exact internal biometric service protocol; exact filesystem or volume layout; CPU/GPU sizing; future passive PAD; and advanced key-management, KMS, or key-rotation infrastructure.

These technical items remain unresolved. Listing them does not select or approve any technology. The biometric product requirements in §8 are approved.

---

# 9A. Contract Boundaries

## ACA-002 - Defined academic terms
**Status: APPROVED**

Owner decision (2026-10-10; relabeled 2026-12-16): The Associate Dean defines academic terms (Dean until 2026-11-18, ADM-001). A term is a school year plus a semester (`1ST`, `2ND` or `Summer`) with a start date and an end date. The end date MUST be after the start date; each school year and semester has at most one term; terms in the same school year MUST NOT overlap. Dates are calendar dates in the operational timezone (Asia/Manila), and a term ends at the end of its end date. The Associate Dean may copy the previous school year's terms, shifted by one year, and then adjust them. A term used by any class MUST NOT be deleted. Every term change is audited.

Each term has a grade submission deadline (GRD-004), by default the end date plus 14 days; the Associate Dean may set it to any date on or after the end date. Changing it is audited.

The Associate Dean may create a class only in a defined term of the current school year (CLS-002); the class's semester and school year come from that term. Existing classes link to the term with the same semester and school year. A class's own stored term dates apply only when no matching defined term exists.

When the term containing today will end within 14 days and the following term has no dates, the Associate Dean Overview shows an in-app reminder to define it. No email is sent.

Biometric enrollment expiry (BIO-005) is the latest term end date among the Student's active classes. When the Associate Dean changes a term's end date, unexpired enrollments for that term follow the new date. If the new end date has already passed, the Associate Dean sees how many enrollments will expire before saving, and those enrollments expire at the next expiry run. Enrollment is refused when the Student's active classes have no term or every one of those terms has ended.

## CLS-001 - Faculty class-section editing
**Status: CURRENT**

Faculty may edit authorized class-section fields through audited server-side APIs. Course catalog identity and protected term identity remain controlled; Faculty class-section editing MUST NOT change the course identity, semester, or school year. Lecture-room, laboratory-room, and schedule concepts remain distinct.

Each lecture/laboratory meeting stores its weekday, start time and end time separately; different days may use different times. Existing schedules are preserved.

Saving a class schedule is blocked when one of its meetings overlaps, on the same weekday, a meeting of another active class section in the same school year and semester (Summer is its own semester) that either uses the same room (any Faculty) or has the same instructor (any room). A meeting that starts exactly when another ends does not overlap. Rooms have their own schedules, and an instructor cannot teach two classes at the same time. Saving a class schedule whose meeting overlaps an open or scheduled session of another class in the same room, or of another class with the same instructor, shows the session overlap pop-up (ATT-001) and does not block.

History: 2026-10-01 separate meeting times; 2026-10-13 schedule conflict block; 2026-11-06 same term only, session overlap pop-up. Records: docs/archive/.

## ID-001 - Split Student identity
**Status: CURRENT**

Canonical Student identity stores first name, optional middle name, and last name as separate persisted fields. APIs may expose a compatibility display name, but MUST NOT persist or overwrite the entire name as one Student field.

Owner decision (2026-10-28): First, middle and last names contain letters, spaces, hyphens, apostrophes and periods, and at least one letter. Accented letters such as ñ are allowed. The server saves names in their usual capitalization ("NAme" → "Name"). In a prefix or suffix, known words get their usual capitalization (`jr` → `Jr.`, `phd` → `PhD`) and other text is kept as typed. Sex is Male or Female, chosen from a list; an unrecognized value in an import file is left blank for the Faculty to choose. Contact is optional and must be a Philippine mobile number, saved as `09XXXXXXXXX`. Student numbers have no required pattern and are kept as typed, except that line breaks and control characters are rejected. Course codes and blocks are saved in uppercase. Course titles and rooms only have extra spaces removed. Existing values that fit these rules were converted once (including upper-casing existing course codes and blocks); other values stay as they are until someone changes them.

## ACA-001 - Server-authoritative academic decisions
**Status: CURRENT**

Retention and grading decisions remain server-authoritative through the existing backend APIs. Client-local state, fabricated grades, and fallback subjects MUST NOT become authoritative academic decisions.

---

## IMP-001 - Student roster and grade sheet imports
**Status: APPROVED**

The Associate Dean owns canonical Student creation and bulk Student import from the BU College of Dental Medicine "Official List of Enrolled Students" PDF or CSV on People & Accounts (skipping already-registered Student Numbers without overwriting existing records), as well as one-shot class creation from an official Class List PDF (**Import class**) on the Associate Dean **Classes** page (picking an active Faculty member, registering selected missing Students, atomically enrolling matched and newly registered Students, and optionally sending class-less activation invitations via opt-in checkbox). Faculty roster import (**Import roster**) matches parsed rows read-only by Student Number against existing registered Students to enroll them into one of the Faculty member's existing assigned current-year classes; Faculty cannot create classes or create/edit Student information.

Grade Computation includes the **Import Grade Sheet** tab on active, unsubmitted classes (hidden on past, archived, and submitted classes and enforced by server `GRD-004` locks). It auto-detects and imports raw scores from both DentiSYS's exported Comprehensive Grade Sheet `.xlsx` (matching Students by Student Number first, then Name) and the official BUCDM multi-sheet workbook `.xlsx` (`LEC` / `LAB` sheets), without altering Grade Weights, turning blanks into zero, or overwriting saved scores without confirmation. Student names in the import preview follow `UI-001` Student Name Privacy (`StudentName` frosted bars, `NamesToggle`, and identity verification before exposing roster names in unmatched pickers). Detailed rules: docs/contracts/official-imports.md.
Preserve complete Student numbers and supplied identity/contact values. Do not invent missing emails or year levels, overwrite existing Student identities, or silently resolve ambiguous name splits. Require preview and target-class confirmation before saving. Flag possible crossed-out rows and leave them unselected until reviewed; marking detection is best effort and the Faculty must review the source. Resolve existing Students through server identities and preserve permissions, historical-class restrictions, audit history, account eligibility and separate invitation authority. Process the original file locally and send only selected Student fields to existing APIs.

On the Associate Dean **Classes** page, **Import class** parses an official BU Class List PDF header to prefill Create Class fields (course, section, year level, Lecture and Laboratory units, academic term, and meetings); the Associate Dean chooses an active Assigned Faculty member, confirms or corrects every field, selects matched registered Students and any unregistered Students to register & enroll in one upload (with inline review/editing for unregistered rows and an unchecked-by-default option to send activation invitations to newly registered Students), and creates the class, missing Students, and initial enrollments atomically. Creating a class requires selecting a defined term in the current school year that has not ended. On Faculty **My Classes & Rosters**, **Import roster** and **Import Students** enroll matched registered Students only into existing assigned current-year classes; if no existing class matches an uploaded PDF header, Faculty may pick one of their existing classes or are informed `"No matching class found. Ask the Associate Dean to create this class first."` An official PDF header that differs from the selected class remains a warning for Faculty review.

On an official class-list PDF, a name split is ambiguous when the name has no comma, a suffix (Jr., Sr., II–V), a surname particle (such as Dela, De Los, San) or three or more given names. Only ambiguous splits are flagged for the Faculty's review; other names follow the rule that the last given word is the middle name. Select all students ticks rows without errors that are neither flagged for name review nor possible crossed-out rows; those stay unselected until the Faculty ticks each one after checking the source. Students correct their own name after activation through Change Name.

History: 2026-10-26 official layouts; 2026-10-27 create class from file; 2026-10-29 Import Students modal; 2026-11-02 only ambiguous name splits flagged. Records: docs/archive/.

Each selected import row MUST supply a complete Student number, first name,
last name and a valid official `@bicol-u.edu.ph` email. Extract supplied emails from supported source files; missing or
invalid emails MUST block that row until corrected in preview. Never fabricate
an email or overwrite an existing Student's email; invitation sending remains
a separate authorized action.

# 9B. UI and normalized-data amendment - 2026-09-24

**Status: APPROVED by the Owner's explicit request to amend the specification using UI Changes.pdf (2026-09-24). Implemented.**

## UI-001 - Canonical interface and priority

**Status: Implemented.** The `owhie_backend` interface migration and the related normalization are complete (`a7582d8`). Later interface changes are governed by the requirement that covers them.

The complete `owhie_backend` interface is the visual and interaction baseline, supplemented by the nine-page `UI Changes.pdf`. It replaces earlier visual baselines and functional-first priorities. Scope includes every role, route, navigation item, form, table, dialog, style, asset, and responsive state, not only the illustrated screens.

Below 1280 px wide (phones, tablets and small laptops), every control, card and text MUST stay inside its box. From 640 px up, columns and data formats MUST match desktop (never merged, reordered or dropped), and a table that does not fit scrolls inside its own box. Desktop (1280 px and wider) keeps its layout. Tables are preferred over blocks because they keep sorting and scanning for a person easy: below 640 px, a data list that does not fit shows each row as a stacked block instead of a table that scrolls sideways; from 640 px up it stays a table. Pages not yet on the table standard (Student, Secretary) still switch at 768 px until their rollout. This applies to all Student and Secretary data tables, and to the Student Dashboard enrolled subjects (which also uses blocks at 1024–1279 px), Student Attendance Logs, the Faculty and Secretary roll calls, the Faculty roster, the Reports grade summary, the Email Management invitation lists, the Audit Trail, and the three Faculty Retention Monitoring lists (Retention Status, Remedial Progression, Midterm Watchlist). A block shows every field and action of the desktop row in the desktop data format. It MAY put the row's name or date first, show two related fields on one line (for example date · time, or course code · course name), and leave out a field that has no value for that row (shown as "—" on desktop). Where a block field has no visible label, it carries a label for screen readers; grade values in the Retention Monitoring blocks carry a short visible label. When the user has not chosen, the sidebar starts collapsed to icons on screens 768-1023 px wide; a saved open or collapsed choice wins. In the collapsed sidebar each icon shows a short name under it, and the full name also appears on keyboard focus.

Interface wording: buttons that start an attendance session say "Start session" (a future date says "Schedule session") and the session list is "Sessions", on Faculty and Secretary pages alike; a class with no grade yet shows the state "No grade yet" in a neutral grey pill, while a missing grade value reads "Pending"; school-year filters use "S.Y."; sign-in and password-reset forms label the field "University Email"; the roll-call filter for rows without attendance reads "Not recorded" on both roll calls.

Interface casing. Text that names a place or a field uses Title Case: page titles, card and section headings, dialog titles, tabs, sidebar items, table column headers and form field labels (the same field has the same words in a form and in a table). Everything else uses sentence case: buttons, links, menu items, chips, pills and status values, placeholders, hints, tooltips, screen-reader labels, toasts, errors, empty states, confirmation text and option text. A heading that reads as a message (it would take a full stop, such as "Check your email" or "No assigned classes found") is sentence case. Role names (Superadmin, Faculty, Secretary, Dean, Student), names (DentiSYS, Bicol University, BU, Google), the grading periods and components (Midterm, Finals, Lecture, Laboratory) and abbreviations (ID, PDF, CSV, 2FA) are always capitalised; other terms are lowercase inside sentences ("school year", "class section"), except that a page, tab or button name mentioned in other text keeps its own casing ("Open in Retention Monitoring", "Check the Archived Classes tab"). Semester names (1st Semester, 2nd Semester, Summer) are always capitalised. The product name shown to users is "DentiSYS"; developer documents and code keep "DentiSYS". In Title Case, a, an, the, and, or, of, to, in, on, for, by, at, with, per and vs stay lowercase unless first or last; both halves of a hyphenated word are capitalised ("Check-In Time"); a bracketed note stays lowercase ("Middle Name (optional)"). Text is never typed in ALL CAPS; a style that shows capitals does it with CSS. The one exception is the printed class list, whose capitalised header copies the official form. This sets only casing; the words chosen in the wording rule above stay.

Interface wording rules. Owner decision (2026-11-15): the product name is written DentiSYS everywhere. On screens a school year is "S.Y. 2026–2027" ("AY" only in the official iBU exports). Spelling is US English ("enrollment"). Table headers say "Student No."; form labels and detail fields say "Student Number". A filter's "all" option reads "All <plural noun>" in sentence case (All statuses, All courses), never "Any …". Errors and notices are formal: no "Please" and no contractions; they say what happened and what to do ("Could not load accounts. Select Retry."). Names put a comma before academic degrees ("Roberto Lim Santos, DMD"), not before Jr., Sr. or II–V. The own-activity page of Faculty and Secretaries is "My Activity". On-screen dates use the short month ("Nov 15, 2026 · 10:48 AM"); native date pickers follow the browser.

Filters carry across pages. Within one sign-in and browser tab, a school year, course or class section chosen in a page's filter carries to the same user's other pages that have that filter, Dashboards included. Search, sort, status filters and tabs stay on their page. "All" never replaces the class chosen on a page that always shows one class. A page that does not have the carried value applies what fits (school year, then course) and uses its own default for the rest. Clear clears the choice on every page. Signing out or closing the browser tab forgets it.

Names in lists. Person names in any table, list, picker or card of people read `SURNAME, First Middle Suffix` (surname in capitals, no title) in surname order, on screen and in exports. A name that labels another kind of row (the Faculty of a class, the actor in the Audit Trail, who sent a request) or sits in a greeting, header or sentence reads in natural order with its title. A name stored without separate parts is shown as stored. Search matches either order. Owner decision (2026-12-06, 15.8).

Student name privacy. On the Faculty, Dean and Superadmin screens that show Students' grades, scores, attendance, retention status or roster (Grade Computation, Retention Monitoring, Reports, Dashboard, Classes and Rosters, Attendance Monitoring, Email Management, Grade Submissions), every Student name shows as one fixed-width frosted bar with a lock, never letters or the real name blurred, and the Student's email the same way. Selecting a single hidden Student's name or email bar asks for the account password, or the current authenticator code when authenticator 2FA is on, sharing the GRD-004 attempt limit, and reveals only that selected Student's name and email with an inline per-student Hide button to re-hide that Student immediately; selecting another Student within the same 15-minute verified window reveals only that Student immediately without re-prompting. The name column header carries Show all names / Hide all names, verifying identity when unlocking all and hiding all revealed Students at once without re-prompting. Student numbers, grades and row order do not change, and search still matches full names. Revealed names and the verified window stay active across tabs of that sign-in until Hide all names, 15 minutes without activity, or sign-out, which clear all individual reveals, bulk mode and the verified flag. Exports and prints carry full names; while unverified, Export and Print ask to verify identity first. Masking guards the screen against bystanders; the server still sends names to staff allowed to see them, and a Student who knows a student number can still match a row. Owner decision (2026-12-06, 15.2; amended 2026-12-15, 15.9).

The source branch defines the interface, not automatic approval of its backend semantics. Explicit requirements below govern PDF/source differences. Unaffected authentication, permissions, privacy, history preservation, Docker/PostgreSQL, and authoritative-data rules remain in force. Unresolved behavior remains OPEN. Visual parity is not functional completion or proof of persistence.

History: 2026-10-13 never merged below 1280 px; 2026-11-03 phone blocks below 768 px and wording rules; 2026-11-06 casing; 2026-11-15 wording rules; 2026-11-11 all Student and Secretary tables; 2026-11-13 Retention Monitoring lists; 2026-11-24 filters carry across pages; 2026-12-06 names in lists surname-first. Records: docs/archive/.

## UI-002 - Score entry, deadlines, and weights (PDF pages 1-3)

Provide Single Activity View and Full Matrix View, including course/class filters, for entering one activity or multiple student/activity scores. Both ultimately use the same authoritative score records.

Full Matrix View always pins the student columns at the left edge while the matrix scrolls sideways; Student No. and Full Name stay separate columns. At 640 px and wider a "Keep visible while scrolling: Name / Student No. and name" switch (default Name) chooses whether only Full Name, or Student No. and Full Name, stay pinned. Below 640 px only the Full Name column stays pinned, in a narrower column that wraps, and the switch is hidden. At 1280 px and wider Student No. is 120 px and Full Name 220 px wide. Below 1280 px the matrix grows to the screen height (at least 600 px). Selecting a student row highlights the full row across pinned and scrolling columns so Faculty can track the student being graded; selecting the same row again unselects it, and clicking inside a score input leaves the current highlight unchanged.

Full Matrix View has a "Show computation" switch, shown at every width, off by default and remembered per browser. When it is on, each categorised assessment shows Score, % (score ÷ maximum × 100) and Transmuted. Transmuted is the value used in the category average: the transmuted percentage, the same % when transmutation is off, or "Absent (0)" when an absence on the linked session zeroes it. Each category shows "Average %" (formerly "Total") and its Weighted contribution. No points total is shown. Period results stay at the end of each period. Assessments not in a category show scores only. The values are the server's computation of saved scores; the switch changes no grade.

Full Matrix View keeps a tab-only copy (browser session storage, per user and class) of scores typed but not yet saved. If the session ends by force, then after signing back in in the same tab the matrix offers "Restore" or "Discard" for the kept scores that still differ from the saved ones. Restored scores are ordinary unsaved edits. The user's own Sign out and closing the tab discard the copy.

History: 2026-10-13 pin switch below 1280 px; 2026-11-03 phone and tablet pin rules; 2026-11-14 desktop pin, Show computation at every width, session-storage copy. Records: docs/archive/.

Allow a blank due date for activities without a deadline. The Owner clarified on 2026-09-24 that activity due dates MAY overlap, including multiple activities in one class and activities across classes, Faculty, and courses. This corrects the PDF's no-overlap instruction; no collision restriction or uniqueness constraint applies to due dates. A blank due date is allowed; GRD-001's optional attendance link is unaffected.

Explain overall Midterm/Final contributions and each period's category weights clearly, identify the target offering, and show totals. Preserve GRD-002's calculation, saved-configuration, and 100% validation rules; screenshot examples do not override saved values.

## UI-003 - Midterm Watchlist and retention status (PDF pages 4 and 6)

Retention uses final grades, scores, and applicable approved BUCDM policy. Clickable Policy Status displays the student's current stage and progression through the BUCDM retention flow. Distinguish midterm warning from final retention decisions. Do not approve numeric thresholds or policy tracks solely from screenshot examples; unresolved policy-to-stage mapping must be clarified before authoritative wiring.

The Faculty retention page labels its computed final-grade view "Retention Status". The Faculty-facing tab and section heading for the separate early warning list read "At-Risk Students"; internally, the list remains the Midterm Watchlist.

The 2.50 course-grade trigger is fixed college policy, is not an Admin setting, and applies to completed final course grades; on the BUCDM table it means 84% or below. Missing or incomplete grades remain unresolved. Completed final course grades 2.5 through 4.9 are eligible for DentiSYS remedial attempts, for every course type. A grade of 5.0 is not eligible: re-enrollment is handled in person outside DentiSYS, the displayed retention status is "Failed" (derived from the grade without changing saved records or schema), and the row action reads "Re-enroll", opening details explaining that in-person re-enrollment outside DentiSYS is required. DentiSYS records the first and second remedial attempts separately and offers no third. Each attempt passes at a raw score of 75% or higher, and Pass/Fail is derived from the stored percentage. Below 75% on attempt 1 permits attempt 2; failure of attempt 2 moves the student to cost recovery. Before a Faculty records a remedial result or cost-recovery grade, DentiSYS asks for a final confirmation showing the Student, class, entered value, and resulting progression. Every course type shows remedial remarks. Cost recovery accepts a final grade from 1.0 to 5.0 in one-decimal increments; 1.0–2.4 passes and 2.5–5.0 fails; excess precision is rejected when submitted. Remedial and cost-recovery outcomes never replace the original course grade. The Faculty Remedial Record shows each attempt's notes and a completion date that is set once, when the result is recorded.

Retention status comes only from system calculations: Active, Remedial (final grade 2.50 or worse, except that 5.0 shows "Failed"), Cleared, and Archived. Externally (Students, Dean Dashboard and Reports, Faculty Retention Monitoring, Faculty Reports and Email Management), final course grades and Retention Status apply only to submitted classes (GRD-004); Faculty keep live computed previews inside Grade Computation. Faculty cannot set or override Retention Status by hand. Warning and Critical are retired. Existing manual overrides reverted to the computed status; the audit log keeps their history. The Admin At-Risk Count is students who are Remedial (submitted classes) or At Risk on a published Midterm Watchlist.

Faculty see "At-Risk Students" and Students see "Midterm Advisory". Neither locks Midterm scores. Both activate for a class once Faculty publish its Midterm advisory (GRD-004), read from the published Midterm snapshot (where the student's Midterm assessments are graded and the Midterm grade, using the professor's Midterm category weights and lecture/laboratory split, is 2.5 or worse / 84% or below), and remain active until the class's Final grades are submitted. While unsubmitted and before Midterm advisory is published, Students see "Pending" for computed Midterm percentage and no Midterm Advisory while still seeing individual Midterm assessment scores. A flagged student shows "At Risk". There are no risk levels (High, Low and others are not shown), no assumed-assessment projection, and no Risk column on the Retention Watchlist; Reports show At Risk or nothing. Per course, once the class's Final grades are submitted (GRD-004), the course leaves the Midterm Watchlist and Midterm Advisory; it appears on the Retention Watchlist only if it is Remedial. Once Final grades are submitted for a periods-mode course, Students also see their computed Midterm percentage even if Midterm advisory was never published earlier; submitting does not publish a Midterm advisory or send Midterm At-Risk notices. Other courses still before Final submission are unaffected. Student and Faculty dashboard midterm counts use the same rule as the midterm tabs. Missing or insufficient assessment data remains Pending/Unavailable. The Advisory is informational and never assigns remediation or changes the final-grade 2.50 trigger.

The Dean's official BUCDM grade sheet is the calculation authority for every Faculty. (1) A category percentage is the plain average of its assessments' effective percentages (GRD-001 transmutation applies per assessment); maximum points do not weight the average. (2) A component's period grade is the weighted sum of its category percentages, rounded to a whole percent (.5 rounds up). (3) With Lecture and Laboratory, a period grade is round(Lecture period grade × Lecture share + Laboratory period grade × Laboratory share), and the course grade is round(round(Midterm × Midterm share) + round(Final × Final share)). For a lecture-only course the period grade is the Lecture period grade and the course grade is round(Midterm × Midterm share + Final × Final share), rounded once (GRD-003). (4) A whole percent converts to a grade with this table: 99–100 = 1.0, 98 = 1.1, 97 = 1.2, 96 = 1.3, 95 = 1.4, 94 = 1.5, 93 = 1.6, 92 = 1.7, 91 = 1.8, 90 = 1.9, 89 = 2.0, 88 = 2.1, 87 = 2.2, 86 = 2.3, 85 = 2.4, 84 = 2.5, 82–83 = 2.6, 80–81 = 2.7, 78–79 = 2.8, 76–77 = 2.9, 75 = 3.0 (passing). Below 75% is 5.0 for Midterm, Final and course grades. Server and client use the same conversion. (5) On all roles' screens, failing 5.0 grades display "Failed" inline while passing and remedial 1.0–3.0 grades stay numeric, and hovering, focusing or tapping any grade reveals its plain rating-number calculation steps and numeric grade equivalent without `%` on rating numbers (e.g. "83.77 → 84 → 2.5", "68.42 → 68 → 5.0", or "2.5"); Excel/PDF exports, printouts, raw score inputs, Grade Computation breakdown columns and aggregate averages remain numeric. (6) A missing score keeps the dependent grade incomplete and never becomes zero; the Midterm Watchlist and Advisory use these grades; grades saved in closed school years stay as recorded.

A stored course grade is recomputed automatically, in the same save, when Faculty delete an assessment, save the grading setup of that class, or re-enroll a previously unenrolled Student; a re-enrolled Student keeps their earlier scores and remedial history and their grade and retention status are recomputed from them. Past school-year classes are not recomputed. The Dean report flags a failing retention by the recorded course grade, not by re-converting the percentage with the current table. No existing grade, remedial outcome or cost-recovery outcome is bulk-recalculated or rewritten to apply the current calculation and remedial rules; new writes and future computations use them. A read-only review report identifies stored remedial attempts against 5.0 grades, remedial outcomes inconsistent with the 75% threshold, cost-recovery rows affected by the one-decimal/2.4 boundary, and assessments with legacy custom bounds. Preserved history is not backfilled.

Transmutation remains optional per assessment and uses the fixed formula in GRD-001. Attendance handling remains: Absent is 0%; Present, Late and Excused use the formula; unresolved linked attendance and missing scores remain incomplete; no link or a revoked session means attendance is not considered. Admin and Faculty cannot edit transmutation bounds. Legacy bounds remain stored for compatibility and do not affect calculations; compatibility responses report 50% and 100%.

In Single Activity View, an Auto-save toggle controls automatic saving. The setting is remembered in this browser across page reloads and starts on until Faculty change it. When it is on, scores save after 10 seconds without typing, and also when Faculty switch assessment or view, leave the page, or press Save; when it is off, only the Save button saves. Full Matrix View always auto-saves the same way. Clearing a saved score is applied only by a manual Save (Save Scores Sheet or Save All Matrix Scores); until then the field is highlighted in amber and the Save button shows "(N to clear)". A save requested while another save is running runs right after it, and a manual Save stays manual. The browser warns before Faculty leave the page with unsaved or failed scores, including during the 10-second wait.

In Single Activity View, switching assessment, class or course while scores are unsaved (Auto-save off, or a cleared saved score awaiting Save) asks "Discard unsaved scores?"; Cancel keeps the current assessment and its typed scores.

Changing the period or category filter so the current assessment leaves the list asks "Discard unsaved scores?" while scores are unsaved; Cancel keeps the filter. The search box never switches the assessment while scores are unsaved; the current assessment stays selected and is listed as "Current:".

The save chip next to Save Scores Sheet and Save All Matrix Scores shows the save state: "Saving...", "Save failed", "Unsaved changes" or "All changes saved".

In Single Activity View and Full Matrix View, auto-save saves every valid score and holds back only scores that are negative or over the assessment maximum; those stay red and unsaved until fixed. A manual Save still refuses while any score is invalid.

History: 2026-09-26 to 2026-10-09 remedial rules, risk levels and provisional conversion; 2026-10-12 no lock, auto-save rules; 2026-10-17 BUCDM table, no risk levels, computed retention, 10-second auto-save; 2026-10-22 recompute triggers; 2026-10-26 official grade sheet calculation; 2026-11-13 remedial clarification, no bulk recalculation; 2026-11-14 Remedial Record notes and completion date; 2026-11-23 grade release gates and Midterm advisory publish snapshot; 2026-11-29 submitted periods-mode courses show computed Midterm percentage even without prior Midterm advisory publish. Records: docs/archive/.

## UI-004 - Email and invitations (PDF pages 5, 7-8)

All email-entry controls default to `@bicol-u.edu.ph`, allowing local-part-only entry. Only `@bicol-u.edu.ph` is accepted (AUTH-004): a complete address from any other domain, including `gmail.com`, is rejected; email fields may still accept a local part and append the official domain. Preserve addresses and prevent duplicated suffixes.

History: original multi-domain wording; 2026-11-09 single official domain only. Records: docs/archive/.

Faculty invitations follow the PDF's structured name fields, institutional email, clear send action, searchable status, and supported lifecycle actions. The Owner's five-part name requirement below supplements the screenshot's subset. Invitation authority, activation, password, and MFA rules remain unchanged.

## UI-005 - Attendance and Secretary context (PDF pages 7-9)

Adopt the source Attendance Monitoring interface, consolidating Start Attendance Session and Session History within it, with class and relevant attendance filters. Reproduce the Secretary/Student toggle and reduced sidebar. The toggle retains the same account and canonical Student identity under BIO-010; it grants no new role or access to another Student.

Use the source start-session presentation with PDF-directed improvements. Existing ATT rules still govern timing, geofence, ownership, correction, history, and Excused approval. A source delete/relaunch control does not authorize erasing attendance history or reusing verification.

Attendance Monitoring shows an Assigned Classes grid and a Worksheet for the selected class (the roll call of student attendance), plus a "New attendance session" action placed apart from every session list. A session modal has three tabs: Current Session; Upcoming Sessions with countdowns, where upcoming sessions have Edit and Revoke; and Past Sessions, newest first, each with its Present, Late, Absent and Excused counts (Not recorded when above 0) and a From–To date filter. Revoked sessions appear there only behind a switch, and choosing a session opens its roll call. For a class whose grades are submitted (GRD-004) or one archived as Finished, the modal shows only Past Sessions and every roll call is view-only. The Secretary's session modal keeps two tabs. Session timing uses exact times only (quick choices are removed); timing validation is unchanged. The Secretary uses the same structure in the blue palette.

History: 2026-10-10 Sessions and Roll call views; 2026-10-12 Assigned Classes grid, Worksheet, two-tab session modal; 2026-11-20 Past Sessions tab (13.6). Records: docs/archive/.

## CLS-002 - Current-year creation and historical classes (PDF page 9)

Only the Associate Dean (`role = 'superadmin'`, `POST /api/admin/classes`, `POST /api/admin/classes/update`) may create classes and edit class metadata (course, course title, section/block, year level, and units), and only for the current school year assigned to an active Faculty member (`POST /api/faculty/classes` is removed). Faculty class editing (`POST /api/faculty/classes/update`) is restricted strictly to Schedules/Meetings and Rooms on their own current-year active classes; attempts to modify course, section, year level, or units from Faculty are refused with HTTP 403. Past-school-year classes whose grades are submitted (GRD-004) are view-only; a class whose grades are not submitted stays editable until they are: Faculty cannot edit them, add students, or perform other mutations through those historical class surfaces. This narrows CLS-001's editing permission to eligible current-year classes. Obtain the current year from authoritative configuration, not the browser clock. The Owner selected 2026-2027 as the current school year on 2026-09-24. Any historical correction exception requires a separately approved rule. Class creation additionally requires a defined term (ACA-002) that has not already ended (Asia/Manila).

History: 2026-11-06 no class in a term that has already ended; 2026-12-16 class creation moved from Faculty to Associate Dean (Backlog 15.1). Records: docs/archive/.

## CLS-003 - Class archiving

Owner decision (2026-10-22; amended 2026-12-16): The Associate Dean may archive any current-school-year class section as Finished, Cancelled, or Created by mistake (`POST /api/admin/classes/archive`) and restore any current-school-year archived class section (`POST /api/admin/classes/restore`). Faculty may archive a current-school-year class section they teach as Finished only (`POST /api/faculty/classes/archive` refuses Cancelled and Created by mistake with HTTP 403) and may restore only a class section archived as Finished (`POST /api/faculty/classes/restore` refuses Cancelled and Created by mistake with HTTP 403).

Archiving requires one reason: Finished, Cancelled, or Created by mistake. Past-school-year class sections whose grades are submitted (GRD-004) are archived automatically as Completed when the school year ends; an unsubmitted class section stays active until its grades are submitted; Faculty cannot archive, restore, or change the reason of a past-school-year class section. A class archived as Finished is also shown as Completed.

Completed class sections remain visible to their Students with grades, attendance, and remedial history, under past or archived classes. Cancelled and Created-by-mistake class sections are hidden from Students and Class Secretaries and are excluded from attendance, retention monitoring, and Dean reports.

Every archived class section is view-only under the same rules as historical classes (CLS-002). Archiving never deletes or changes enrollments, scores, grades, attendance, remedial records, or audit history.

Archiving is refused while an attendance session for the class section is open. A class section with a pending remedial may be archived only as Finished. Archiving as Finished requires the grades to be submitted (GRD-004), and archiving is refused while a grade change is open. Restoring a class section archived as Finished keeps its grades submitted.

Faculty may restore a class section they archived during the current school year. Restoring returns it to an active, editable class section. Archiving and restoring are recorded in the audit log with the actor, the class section, and the reason.

Faculty Classes & Rosters separates Active and Archived class sections. The Archived view shows Completed class sections apart from Cancelled and Created-by-mistake ones.

Owner decisions (2026-10-22, CLS-003 contract): Remedial and cost recovery results remain recordable for a class section archived as Finished. Archiving revokes the class section's scheduled attendance sessions and ends its Class Secretary appointment; restoring brings back neither. Enrolled Students are notified when a class section is archived as Cancelled and when such a class section is restored. Finished may be chosen at any time in the current school year. Cancelled and Created-by-mistake class sections appear to Faculty only in the Archived view and the audit log.

Owner decision (2026-11-19; amended 2026-12-16): The Associate Dean's Classes screen lists every Faculty member's class sections (Active and Archived, all school years; Cancelled and Created-by-mistake apart from Completed) with their rosters, and supports **Create class**, **Import class** (from an official BU Class List PDF with one-shot missing-Student registration, enrollment, and optional activation emails), **Edit**, **Archive** (Finished, Cancelled, Created by mistake), **Restore**, and **Change Faculty**. Change Faculty moves an active class section of the current school year, also during its term, to another active Faculty member (not the Dean), one class at a time and with a reason. It is refused while an attendance session for that class is open. The class keeps its students, grades, attendance, scheduled and automatic sessions, Class Secretary and join code, and its grade weights are copied to the new Faculty member; it is refused when the new Faculty member already has their own grade weights for that course and term. The new Faculty member gets full access, and the class leaves the previous Faculty member's classes and reports; their past actions stay in the audit log. Both Faculty members get an in-app notice and an email (a failed email does not undo the change), the Class Secretary and the class's Students get an in-app notice (NTF-002), and the change is audited. Faculty retains schedule/room editing, Finished-only archiving and restoring, and existing-class roster import (CLS-001, CLS-003). Details: `docs/contracts/superadmin-classes.md`.

## CLS-004 - Join a class by code

**Status: APPROVED**

Owner decision (2026-11-16); contract: docs/contracts/class-join-code.md.

Each current class has one join code: 6 characters from letters and digits without look-alikes (no 0, O, 1, I or L), shown as "K7M-4QX", and a join link that opens Join a class with the code filled in, signing in first when needed. Only the class's Faculty see, copy and share the code and link (Owner decision 2026-11-16: Class Secretaries do not). Each class card on My Classes & Rosters shows the code hidden, with a button to reveal it and a Copy button; the roster's Join code button holds the link, the settings and the join requests. Only the class's Faculty make a New code (the old code and link stop working at once) or turn the code off and on. A code stops working when the class's term ends or the class is archived. Faculty share the code and link with Students themselves; DentiSYS sends no email with them.

A signed-in active Student enters the code under Join a class on My Classes, on phone and desktop. The code never creates an account: a person without one still needs the invitation (REG-001). A Student already actively enrolled sees "You are already in this class."; one with a pending request sees "Your request to join is waiting for the Faculty." Before joining, once a full code is entered, the dialog shows the class it belongs to (course code and title, section, Faculty, semester and S.Y.) so the Student can check it; looking up a wrong code counts as a wrong try (Owner decision 2026-11-16). Before submission, a confirmation repeats the class identity and explains that class settings may enroll the Student immediately or send the request to the Faculty for approval. On Join, DentiSYS creates a join request with the Student's number and name; My Classes shows it as "Waiting for approval", and the class's Faculty see it on the roster as "Wants to join" with Approve and Reject. Only the class's Faculty decide. Approve enrolls the Student like adding them to the roster, with the NTF-001 notice; Reject removes the request and gives the Student an in-app notice. A per-class Auto-approve switch, off by default and changed only by the Faculty, approves requests at once.

A wrong, turned-off or replaced code, and the code of a class whose term ended or that is archived, give "That code does not match an open class." Ten wrong codes within 15 minutes for one account give "Too many tries. Wait 15 minutes."

## ADM-001 - Associate Dean (internal role `superadmin`)

**Status: CURRENT**

Owner decision (2026-11-18; amended 2026-12-16): the Associate Dean (stored internally as `role = 'superadmin'` with routes `/associate-dean/*` and API paths `/api/admin/*`) is its own role and account (SYS-001). The Dean views analytics and reports, invites Faculty, and can hand over the Associate Dean role from Dean Profile; the Associate Dean sets up the system, creates/edits/archives/restores/assigns classes, and manages accounts.

The Dean has Dashboard, Reports & Analytics, Faculty Invitations, My Activity (only the Dean's own actions, SEC-005), Profile and Settings.

The Associate Dean has Overview, People & Accounts, Classes (with Create class, Import class, and Change Faculty), Grade Submissions (read-only), Course Catalog, Academic Terms, Rooms, Face Enrolments (revoke requests and flags, BIO-009), the System Audit Trail, Profile and Settings. Its Profile works like the Dean's, except that its email is read-only and its authenticator 2FA is required: it sets 2FA up at its first sign-in and cannot turn it off. The Overview shows the pending face revocation requests and open face enrolment flags, the latest audit events and, in Needs Attention, pending face revocation requests and a reminder when the next term has no dates.

Class-work audit. The Associate Dean Audit Trail also lists class work (scores, assessments, grade weights, recomputes, attendance records and sessions, Excused requests, retention entries) with Faculty, class, Student and date filters and before/after values. It is read-only, and opening it is not itself audited. The Dean's My Activity and Dashboard never show class work.

Course Catalog. The Associate Dean edits a course's code, title and units and may retire and restore a course. Retired courses leave active course pickers and cannot be typed again when creating a class; trying to use a retired course tells the caller to restore it first. Retired courses stay on every existing class section. New course codes may still be added when creating a class. Removing Laboratory units follows GRD-003 (blocked while a current class has Laboratory assessments). Courses are never deleted. Changes are audited.

People & Accounts. The Associate Dean sees Faculty (with each member's class sections), the Dean (listed with the Faculty) and Students, and may deactivate or reactivate a Faculty or Student account. Deactivation blocks every sign-in (the sign-in screen says "Contact the Associate Dean."), ends all sessions, keeps every record and is audited with a reason. Deactivating a Student who is a Class Secretary also blocks the Secretary sign-in, and reactivating the Student restores both. A Faculty member who has a class section in the current school year cannot be deactivated; the Associate Dean sees the classes that block it. Reactivation restores sign-in with the existing password and 2FA. The Associate Dean cannot deactivate the Dean; the Dean role moves only by a handover. The Associate Dean may also move a Faculty, Student or Dean account to a new email, after checking the person's university ID in person, and correct a Faculty, Student or Dean name; both are audited with a reason. Details: `docs/contracts/roles.md`.

The Associate Dean may also sign a person out everywhere without deactivating; reset a person's authenticator 2FA, which removes the authenticator and recovery codes, signs them out everywhere and emails them, after which they sign in with their password and may set 2FA up again; and revoke a Student's face enrollment (BIO-002). On the Students tab, the Associate Dean owns canonical Student creation (**Add Student**), bulk import from official BU Class List PDF/CSV (**Import Students**, skipping existing Student Numbers without overwriting), `Not invited` status visibility and filtering, single and batch Student activation invitations without requiring prior class enrollment, pre-activation Student editing (5-part name, BU email, year level, and Student Number; changing an `Invited` Student's email invalidates live links), and post-activation audited Year Level editing with a required reason (Student Number is locked after activation). Pending invitations appear in People & Accounts as Invited, where the Associate Dean may resend or revoke them. Filters include course and, for Students, class section, both counting this school year's classes. The People and Course Catalog lists export to Excel.

Dean and Associate Dean handover. The Associate Dean may sign the Dean out, reset the Dean's 2FA, move the Dean to a new email, correct the Dean's name, and hand the Dean role to an active Faculty member, choosing whether the outgoing Dean stays as Faculty or is deactivated; a handover is refused while a term is in progress or while the new Dean has a class whose term has not ended. Symmetrically, the Dean may hand the Associate Dean role from Dean Profile (`/admin/profile`, `GET /api/admin/associate-dean`, `POST /api/admin/associate-dean/handover`) to an active Faculty member who has no active current-term classes, choosing whether the outgoing Associate Dean returns to Faculty or is deactivated; refused while a term is in progress. In both handovers, both people are signed out everywhere (sessions and trusted devices revoked) and emailed, and the handover is audited with a reason (`dean_transferred` / `associate_dean_handover`).

Details: `docs/contracts/superadmin.md`, `docs/contracts/superadmin-classes.md`, and `docs/contracts/dean-superadmin-split.md`.

History: 2026-10-28 Dean grade-change view, catalog control and deactivation backlogged; 2026-11-14 Superadmin mode decided and built; 2026-11-15 setup pages and the only Audit Trail moved into Superadmin mode, then Faculty Invitations, Course Catalog, Academic Terms and Rooms moved back to the Dean view with an activity-only Dean Audit Trail; 2026-11-15 account actions, invitations, course and class filters and exports added. Records: docs/archive/.; 2026-11-18 Superadmin became its own role and account, with Classes, Course Catalog, Academic Terms and Rooms; the Dean keeps analytics, reports and Faculty Invitations; 2026-12-16 user-facing Superadmin role relabeled to Associate Dean (keeping internal `role = 'superadmin'` and `/superadmin/*` routes) and class creation moved from Faculty to Associate Dean (Backlog 15.1).

## ID-002 - Structured names and 3NF

Extend ID-001 to applicable person and invitation records: persist Prefix, First Name, Middle Name, Last Name, and Suffix separately. Prefix, Middle Name, and Suffix may be absent. Compose display names from those fields rather than maintaining another independently editable identity. Preserve canonical links across accounts, Students, Secretaries, Faculty, and invitations.

Normalize affected persistent data to 3NF: atomic attributes, declared candidate keys, no partial dependencies on composite keys, and no transitive dependencies of non-key attributes. Name splitting alone does not establish 3NF. Inventory the complete UI's composite inputs and repeated facts; separate entities and relationships according to their functional dependencies. Do not split arbitrary text or add lookup tables without a real domain relationship.

Use additive ordered migrations and explicit backfill/compatibility handling. Never guess an ambiguous legacy name split: preserve the original for reconciliation. Preserve identifiers, enrollment, raw scores, grades, attendance, audit history, and persisted volumes. No database reset or destructive cleanup is approved.

**Self-service name changes.** Each role (Associate Dean, Dean, Faculty, Secretary, Student) changes only its own five-part name, from its own profile, through a dedicated Change Name action; the rest of the profile is read-only. When authenticator-app MFA is enabled, a current authenticator code is required before the change is saved; recovery codes are not accepted for this confirmation, and failed attempts are rate limited. Self-service requests that include institutional email, account ID, role, Student number, institutional identifiers, class or Faculty assignments, or other relationship-critical keys are rejected rather than ignored; those remain changeable only through the authorized role's own management tools. Faculty cannot create or edit Student names or profiles; before activation, the Associate Dean may edit a Student's five-part name, email, year level, and Student Number, and after activation the Associate Dean uses audited Edit name, Move to new email, and Edit year level.

## ROOM-001 - Managed rooms
**Status: APPROVED**

The Associate Dean manages the list of rooms: name (unique, ignoring case and extra spaces), category and an optional location and radius. Faculty, Associate Dean, and Secretaries pick rooms from this list. Choosing "Other place (custom)…" opens a popup for the custom room or location name; the selected custom name stays visible beside the dropdown and can be edited from the popup. Classes and sessions keep the room name they saved. Picking a listed room with a saved location fills the session location and radius; geofence stays off until turned on (ATT-002). Every room change is audited.

Room categories are their own list. The Associate Dean may create, rename, retire, restore and delete categories. A room is added to, or restored into, an active category. A category can be retired only after all its rooms are retired, and deleted only when it has no rooms. The starting list is CDM-1, CDM-2 and CDM-3 in the category Lecture/Laboratory; classes that used earlier starting rooms keep them as typed rooms. Retiring or renaming a category sends no notice.

Renaming: only an active room can be renamed. A rename changes classes of the current and future school years, their class meetings, and sessions not yet opened. Sessions already opened, and everything in past school years, keep the old name. Each affected Faculty gets one in-app notice.

Retiring and deleting: a retired room cannot be picked, or typed as a custom room, and is removed from room lists. A room is in use while a class whose term has not ended, its class meetings, or a session not yet opened uses it. When a room is retired, each Faculty with such classes or sessions gets one in-app notice listing them. The class and session edit forms cannot be saved until a retired room is changed; roster, attendance, grades and starting sessions keep working. A scheduled session in a retired room still opens on time, and Faculty and Secretary see a warning. Attendance corrections on sessions that already opened are not affected. A retired room can be restored; restoring changes nothing back and sends no notice. A retired room can be deleted only when it is not in use; past classes and sessions keep its name. Retiring, deleting and renaming a room in use always ask for confirmation first. Room notices go to the class's Faculty only.

History: 2026-11-05 Dean-managed rooms; 2026-11-06 categories, rename rules, retire and delete rules replaced. Records: docs/archive/.

---

# 10. Specification Change Protocol

Before changing behavior governed by this file:

1. Identify the affected specification ID(s).
2. Determine whether the request is compatible.
3. If compatible, preserve all unaffected rules.
4. If incompatible, STOP and request an Owner decision.
5. Show the exact proposed `spec.md` amendment.
6. Apply the amendment only after explicit Owner approval.
7. Then implement the approved behavior.

No coding agent may autonomously update `spec.md`.

A new feature is not complete if its approved behavior contradicts this specification.

---
