# 15.7 (a) Course Outcomes: agreed contract (2026-12-07)

Status: agreed by the Owner with `/grill-me` on 2026-12-07; every recommendation accepted (Q1–Q16, listed at the end). Paused by the Owner the same day until the Owner meets with colleagues. To resume: build exactly this contract (feature skill from step 2, the proposal demo); no new `/grill-me`. Nothing is built and `spec.md` is unchanged until the feature commit.

## Rule (one sentence)
The Dean's Reports & Analytics page gets a Course Outcomes tab that shows, for each course in each term, how the Students of its submitted sections ended: how many Passed (1.0–2.4), went to Remedial (2.5–4.9) or got 5.0, the average final grade, and how far apart the sections' averages are.

## Roles
- Dean: sees the tab, filters it, exports it.
- Superadmin, Faculty, Secretary, Student: no access (the `/api/admin/reports/*` routes are Dean-only today; 15.1 keeps grades away from the Superadmin).

## What counts
- Classes: all class sections except Cancelled and Created-by-mistake (same exclusion as Grade Submissions, GRD-004).
- Only submitted sections count toward grades and rates (GRD-004, UI-003). Unsubmitted sections appear only in "Sections: 2 of 3 submitted".
- Values: the published course grade, the same one Retention Reports shows today (`COALESCE(egb.final_gwa, e.final_gwa)`). A grade change waiting for the Dean is not counted until approved.
- Outcome comes from the recorded course grade (UI-003: "flags a failing retention by the recorded course grade"): 1.0–2.4 Passed, 2.5–4.9 Remedial, 5.0 Irregular reenrollment.
- Remedial counts the Student at grade time; "n cleared" (remedial or cost recovery passed) is a sub-figure inside Remedial, not a separate outcome.
- A Student in a submitted section without a final grade counts as "No grade": shown, excluded from rates.
- Unenrolled Students (`enrollments.status = 'Archived'`, set by Faculty unenroll) are not counted.
- Rates: count ÷ graded Students, whole percent (.5 rounds up). Rates may total 99–101%.
- Average grade: plain mean of the recorded course grades, 2 decimals. Section spread: highest section average minus lowest, shown only with 2+ sections that have grades.

## Data
Reads existing tables only: `class_sections` (course_id, semester, school_year, year_level, archive_reason, grades_submitted_at, instructor_user_id), `courses` (course_code, name, year_level), `enrollments` + `enrollment_grade_breakdowns` (final_gwa, retention_state), `enrollment_remedial_attempts` / `enrollment_cost_recovery` (cleared). No migration.

## API
`GET /api/admin/reports/course-outcomes?schoolYear=<2026-2027|current|all>` (Dean auth, same school-year resolver as `/api/admin/reports/summary`). Semester, year level and course search filter on the client.

Response (sibling envelope):
```json
{
  "status": "ok",
  "schoolYear": "2026-2027",
  "currentSchoolYear": "2026-2027",
  "availableSchoolYears": ["2026-2027", "2025-2026"],
  "courses": [{
    "courseId": 12, "courseCode": "DENT 101", "courseTitle": "Dental Anatomy",
    "schoolYear": "2026-2027", "semester": "1ST", "yearLevel": 1,
    "sectionsTotal": 3, "sectionsSubmitted": 2,
    "graded": 58, "noGrade": 0,
    "passed": 42, "remedial": 13, "cleared": 4, "irregular": 3,
    "averageGrade": 2.22,
    "sectionSpread": { "lowest": 2.08, "highest": 2.36 },
    "sections": [
      { "csId": 49, "sectionName": "DENT 101-A", "facultyName": "Ana Cruz", "submitted": true,
        "graded": 30, "noGrade": 0, "passed": 24, "remedial": 5, "cleared": 2, "irregular": 1, "averageGrade": 2.08 },
      { "csId": 50, "sectionName": "DENT 101-B", "facultyName": "Ben Reyes", "submitted": true,
        "graded": 28, "noGrade": 0, "passed": 18, "remedial": 8, "cleared": 2, "irregular": 2, "averageGrade": 2.36 },
      { "csId": 51, "sectionName": "DENT 101-C", "facultyName": "Ana Cruz", "submitted": false,
        "graded": 0, "noGrade": 0, "passed": 0, "remedial": 0, "cleared": 0, "irregular": 0, "averageGrade": null }
    ]
  }]
}
```
- `averageGrade` is null when `graded` is 0; `sectionSpread` is null with fewer than 2 graded sections.
- No Student name, number or email is in the response.

Errors:
- Not signed in / not the Dean: the existing `admin_verify_auth` 401 / 403.
- Bad `schoolYear`: the existing 422 from `academic_resolve_school_year_filter`.
- Server error: 500 "Internal server error."; the tab shows the page's existing error notice.

## Screen (`/admin/reports`, `DeanReports` in `frontend/src/pages/admin/SystemAudit.tsx`)
| Part | Copies |
|---|---|
| 4th section tab "Course Outcomes" (phone: "Outcomes"), after Attendance Reports | `<Tabs variant="section">` already on the page |
| Filter row: Search courses, School Year, Semester (All / 1st Semester / 2nd Semester / Summer), Year Level (All / 1–n), Export Excel + Print PDF | Student Summaries filter row on the same page; plain export pair (one report) |
| 4 stat cards: Courses, Students Graded, Remedial Rate, 5.0 Rate (for the filtered rows) | Student Summaries stat cards on the same page |
| Table, one row per course and term: Course, Term, Sections, Graded, Passed, Remedial, 5.0, Average, Spread; each count shows "n (p%)"; Remedial adds "n cleared" | "Table bodies" standard (`data-table-ruled`, phone blocks below 640 px), `SortableHeader` |
| Row expands to its sections: Section, Faculty, Submitted / Not submitted, Graded, Passed, Remedial, 5.0, Average | Same table standard; the section rows open in place under the course row (Q14) |
| Empty: "No submitted grades yet" / "Course outcomes appear after Faculty submit a class's grades." ; filters hide all: "No courses match the filters" + Clear filters | "Empty state" standard |

Default order: school year (newest), semester, course code.

## Name privacy (UI-001, 15.2)
The tab and its exports show no Student name, number or email, so nothing is masked and Export / Print do not ask for Show names. Faculty names are not masked (UI-001 covers Students only).

## Exports and audit
- Excel: sheet "Course Outcomes" (one row per course and term) and sheet "Sections" (one row per section), via the existing `buildReportSheet` header block (filter, term, exported by).
- PDF: the same two tables in the page's print layout.
- Audit: the existing "Exported report" / "Generated report PDF" entries, module Reports & Analytics, description naming the outcomes report. Viewing is not audited (same as the other tabs).

## Examples
1. DENT 101, 2026-2027 1st Semester: A submitted (30 graded: 24 / 5 / 1, avg 2.08), B submitted (28: 18 / 8 / 2, avg 2.36), C not submitted. Row: Sections 2 of 3; Graded 58; Passed 42 (72%); Remedial 13 (22%), 4 cleared; 5.0 3 (5%); Average 2.22; Spread 0.28 (2.08–2.36).
2. Section B has a grade change waiting for the Dean: the row keeps the approved grades until the Dean approves.
3. A Student with 2.6 who passed remedial attempt 1: counted in Remedial and in "cleared", not in Passed.
4. DENT 205 with only an unsubmitted section: Sections 0 of 1; Graded 0; rates, Average and Spread show "—".
5. School Year "All": DENT 101 appears once per term it was offered.

## spec.md: approved new paragraph in ADM-001, after "The Dean has Dashboard, Reports & Analytics, …" (Q16; goes in the feature commit with `Spec-approved: 2026-12-07`)
> Course Outcomes. Reports & Analytics has a Course Outcomes tab, seen only by the Dean: for each course and term it shows how many class sections are submitted (Cancelled and Created-by-mistake classes excluded), the Students with a final course grade and those without one, how many finished 1.0–2.4 (Passed), 2.5–4.9 (Remedial, with how many have since cleared) and 5.0, the average final course grade of those Students, and each section with its Faculty member and average, plus the gap between the highest and lowest section average. Only submitted classes count (GRD-004), by the recorded course grade; unsubmitted sections appear only in the submitted count. No Student name or number is shown or exported. Owner decision (2026-12-07, 15.7a).

No existing spec line conflicts. UI-001's masked-screen list names "Reports"; this tab shows no Student names, so it stays consistent.

## Owner decisions (/grill-me 2026-12-07, all as recommended)
1. Passed = 1.0–2.4, Remedial = 2.5–4.9, 5.0 = Irregular reenrollment; header hint "1.0–2.4".
2. Cleared stays inside Remedial as "n cleared".
3. One row per course per term.
4. Section rows show the Faculty name.
5. Unsubmitted sections appear only in "n of m submitted"; no live grades.
6. Own 4th tab "Course Outcomes", phone label "Outcomes".
7. Dean only.
8. Filters: Search courses, School Year (shared), Semester, Year Level; export pair at the right.
9. Stat cards: Courses, Students Graded, Remedial Rate, 5.0 Rate.
10. Average = mean of all graded Students' grades; spread = highest minus lowest section average, only with 2+ graded sections.
11. Rates at any size with the count beside them; "No grade" shown separately, out of rates.
12. Courses with nothing submitted still show, with dashes.
13. Excel: sheets "Course Outcomes" and "Sections"; PDF the same two tables; existing audit entries; no Show names prompt.
14. Course rows expand in place to their sections.
15. Default order: school year newest, semester, course code; sortable Graded, Passed, Remedial, 5.0, Average, Spread (`SortableHeader`).
16. The ADM-001 paragraph above, in the same commit.
