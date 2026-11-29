<?php

declare(strict_types=1);

// PostgreSQL integration tests for Item 5:
// - GET /api/faculty/attendance/sessions?csId=<id>
// - POST /api/faculty/assessments attendance session linkage validation

$fasSuffix = strtoupper(bin2hex(random_bytes(3)));
$fasFacultyId = (int) $pdo->query("SELECT user_id FROM user_accounts WHERE login_email = 'faculty@bicol-u.edu.ph'")->fetchColumn();
$fasTermRow = $pdo->query(
    "SELECT semester, school_year, term_code
       FROM class_sections
      WHERE LOWER(status) = 'active' AND archive_reason IS NULL
      ORDER BY cs_id ASC
      LIMIT 1"
)->fetch(PDO::FETCH_ASSOC);
expect_true($fasFacultyId > 0 && is_array($fasTermRow), 'Item 5 setup: demo faculty and active term exist');

$fasSemester = (string) $fasTermRow['semester'];
$fasSchoolYear = (string) $fasTermRow['school_year'];
$fasTermCode = (string) ($fasTermRow['term_code'] ?? ($fasSchoolYear . '-' . $fasSemester));

// Use a fresh course with no grading_configs so POST /api/faculty/assessments needs no gradingCategoryId.
$fasInsertCourse = $pdo->prepare(
    "INSERT INTO courses (course_code, name, units, semester, grading_config)
     VALUES (?, ?, 3.0, ?, '{}'::jsonb)
     RETURNING course_id"
);
$fasInsertCourse->execute(['FAS-' . $fasSuffix, 'FAS Integration Course ' . $fasSuffix, $fasSemester]);
$fasCourseId = (int) $fasInsertCourse->fetchColumn();

$fasInsertClass = $pdo->prepare(
    "INSERT INTO class_sections
        (cs_name, course_id, instructor_user_id, semester, school_year, year_level,
         lab_room, lec_room, block, status, term_code, created_at)
     VALUES (?, ?, ?, ?, ?, 2, 'FAS Lab', 'FAS Lec', 'A', 'Active', ?, CURRENT_TIMESTAMP(6))
     RETURNING cs_id"
);
$fasInsertClass->execute(['FAS Live Sessions ' . $fasSuffix, $fasCourseId, $fasFacultyId, $fasSemester, $fasSchoolYear, $fasTermCode]);
$fasCsId = (int) $fasInsertClass->fetchColumn();

$fasInsertClass->execute(['FAS Other Class ' . $fasSuffix, $fasCourseId, $fasFacultyId, $fasSemester, $fasSchoolYear, $fasTermCode]);
$fasOtherCsId = (int) $fasInsertClass->fetchColumn();

// Auth, role, validation, and ownership checks for GET /api/faculty/attendance/sessions
[$fasUnauthStatus] = integration_http_get_json('/api/faculty/attendance/sessions?csId=' . $fasCsId, '');
expect_same(401, $fasUnauthStatus, 'GET /api/faculty/attendance/sessions returns 401 unauthenticated');

[$fasAdminStatus] = integration_http_get_json('/api/faculty/attendance/sessions?csId=' . $fasCsId, $adminAccessToken);
expect_same(403, $fasAdminStatus, 'GET /api/faculty/attendance/sessions returns 403 for non-Faculty');

[$fasMissingCsStatus] = integration_http_get_json('/api/faculty/attendance/sessions', $seedFacultyAccessToken);
expect_same(422, $fasMissingCsStatus, 'GET /api/faculty/attendance/sessions returns 422 when csId is missing');

[$fasInvalidCsStatus] = integration_http_get_json('/api/faculty/attendance/sessions?csId=abc', $seedFacultyAccessToken);
expect_same(422, $fasInvalidCsStatus, 'GET /api/faculty/attendance/sessions returns 422 when csId is invalid');

[$fasDeniedStatus, $fasDeniedBody] = integration_http_get_json('/api/faculty/attendance/sessions?csId=99999999', $seedFacultyAccessToken);
expect_same(403, $fasDeniedStatus, 'GET /api/faculty/attendance/sessions returns 403 for unassigned/unknown class');
expect_same('FACULTY_SECTION_ACCESS_DENIED', $fasDeniedBody['code'] ?? null, 'GET /api/faculty/attendance/sessions returns FACULTY_SECTION_ACCESS_DENIED');

// Insert sessions directly (0 rows in attendance_records): ended (older), active (today), revoked, and another class's session.
$fasEndedCode = 'FAS-ENDED-' . $fasSuffix;
$fasEndedStmt = $pdo->prepare(
    "INSERT INTO attendance_sessions
        (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status, opening_time, present_cutoff_time, late_cutoff_time, class_end_time, started_at, ended_at, revoked_at)
     VALUES (?, ?, ?, CURRENT_DATE - 3, ?, 'ended', '08:00', '08:15', '08:30', '10:00', CURRENT_TIMESTAMP(6) - INTERVAL '3 days', CURRENT_TIMESTAMP(6) - INTERVAL '3 days' + INTERVAL '2 hours', NULL)
     RETURNING session_id, session_date::text AS session_date"
);
$fasEndedStmt->execute([$fasCsId, $fasFacultyId, $fasFacultyId, $fasEndedCode]);
$fasEndedRow = $fasEndedStmt->fetch(PDO::FETCH_ASSOC);
$fasEndedSessionId = (int) $fasEndedRow['session_id'];
$fasEndedDate = (string) $fasEndedRow['session_date'];

$fasActiveCode = 'FAS-ACTIVE-' . $fasSuffix;
$fasActiveStmt = $pdo->prepare(
    "INSERT INTO attendance_sessions
        (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status, opening_time, present_cutoff_time, late_cutoff_time, class_end_time, started_at, ended_at, revoked_at)
     VALUES (?, ?, ?, CURRENT_DATE, ?, 'active', '00:01', '00:15', '00:30', '23:59', CURRENT_TIMESTAMP(6), NULL, NULL)
     RETURNING session_id, session_date::text AS session_date"
);
$fasActiveStmt->execute([$fasCsId, $fasFacultyId, $fasFacultyId, $fasActiveCode]);
$fasActiveRow = $fasActiveStmt->fetch(PDO::FETCH_ASSOC);
$fasActiveSessionId = (int) $fasActiveRow['session_id'];

$fasRevokedCode = 'FAS-REVOKED-' . $fasSuffix;
$fasRevokedStmt = $pdo->prepare(
    "INSERT INTO attendance_sessions
        (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status, opening_time, present_cutoff_time, late_cutoff_time, class_end_time, started_at, ended_at, revoked_at)
     VALUES (?, ?, ?, CURRENT_DATE - 1, ?, 'revoked', '08:00', '08:15', '08:30', '10:00', CURRENT_TIMESTAMP(6) - INTERVAL '1 day', NULL, CURRENT_TIMESTAMP(6) - INTERVAL '1 day' + INTERVAL '1 hour')
     RETURNING session_id, session_date::text AS session_date"
);
$fasRevokedStmt->execute([$fasCsId, $fasFacultyId, $fasFacultyId, $fasRevokedCode]);
$fasRevokedRow = $fasRevokedStmt->fetch(PDO::FETCH_ASSOC);
$fasRevokedDate = (string) $fasRevokedRow['session_date'];

$fasOtherCode = 'FAS-OTHER-' . $fasSuffix;
$fasOtherStmt = $pdo->prepare(
    "INSERT INTO attendance_sessions
        (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status, opening_time, present_cutoff_time, late_cutoff_time, class_end_time, started_at, ended_at, revoked_at)
     VALUES (?, ?, ?, CURRENT_DATE, ?, 'ended', '08:00', '08:15', '08:30', '10:00', CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6), NULL)
     RETURNING session_id, session_date::text AS session_date"
);
$fasOtherStmt->execute([$fasOtherCsId, $fasFacultyId, $fasFacultyId, $fasOtherCode]);
$fasOtherRow = $fasOtherStmt->fetch(PDO::FETCH_ASSOC);
$fasOtherDate = (string) $fasOtherRow['session_date'];

[$fasListStatus, $fasListBody] = integration_http_get_json('/api/faculty/attendance/sessions?csId=' . $fasCsId, $seedFacultyAccessToken);
expect_same(200, $fasListStatus, 'GET /api/faculty/attendance/sessions returns 200 for assigned Faculty');
expect_same('ok', $fasListBody['status'] ?? null, 'GET /api/faculty/attendance/sessions returns status=ok');
$fasSessions = $fasListBody['sessions'] ?? [];
expect_same(2, count($fasSessions), 'GET /api/faculty/attendance/sessions returns 2 non-revoked sessions (excludes revoked and other class)');
expect_same($fasActiveCode, $fasSessions[0]['sessionCode'] ?? null, 'Newest session is ordered first');
expect_same((string) $fasActiveSessionId, (string) ($fasSessions[0]['sessionId'] ?? ''), 'Newest sessionId matches');
expect_same($fasEndedCode, $fasSessions[1]['sessionCode'] ?? null, 'Older ended session is ordered second');
expect_same((string) $fasEndedSessionId, (string) ($fasSessions[1]['sessionId'] ?? ''), 'Older sessionId matches');

// POST /api/faculty/assessments: linking to a non-revoked attendance_sessions row with 0 attendance_records succeeds!
[$fasLinkOkStatus, $fasLinkOkBody] = integration_http_json('/api/faculty/assessments', $seedFacultyAccessToken, [[
    'classId' => (string) $fasCsId,
    'title' => 'FAS Linked Quiz ' . $fasSuffix,
    'type' => 'Quiz',
    'gradingPeriod' => 'Midterm',
    'maxScore' => 20,
    'weight' => 10,
    'attendanceSessionDate' => $fasEndedDate,
    'attendanceSessionCode' => $fasEndedCode,
]]);
expect_same(200, $fasLinkOkStatus, 'POST /api/faculty/assessments accepts non-revoked attendance_sessions row with 0 attendance_records (' . json_encode($fasLinkOkBody) . ')');

// Add a legacy attendance_records row for the REVOKED session, then verify POST /api/faculty/assessments still rejects it!
$fasStudentId = (int) $pdo->query("SELECT student_id FROM students ORDER BY student_id ASC LIMIT 1")->fetchColumn();
$fasEnrollStmt = $pdo->prepare("INSERT INTO enrollments (student_id, cs_id, status, date_enrolled) VALUES (?, ?, 'Active', CURRENT_DATE) RETURNING enrollment_id");
$fasEnrollStmt->execute([$fasStudentId, $fasCsId]);
$fasEnrollmentId = (int) $fasEnrollStmt->fetchColumn();
$pdo->prepare(
    "INSERT INTO attendance_records (enrollment_id, session_date, session_code, status, verification_method)
     VALUES (?, ?, ?, 'present', 'manual')"
)->execute([$fasEnrollmentId, $fasRevokedDate, $fasRevokedCode]);

[$fasRevokedStatus, $fasRevokedBody] = integration_http_json('/api/faculty/assessments', $seedFacultyAccessToken, [[
    'classId' => (string) $fasCsId,
    'title' => 'FAS Revoked Quiz ' . $fasSuffix,
    'type' => 'Quiz',
    'gradingPeriod' => 'Midterm',
    'maxScore' => 20,
    'weight' => 10,
    'attendanceSessionDate' => $fasRevokedDate,
    'attendanceSessionCode' => $fasRevokedCode,
]]);
expect_same(422, $fasRevokedStatus, 'POST /api/faculty/assessments rejects revoked session even when legacy attendance_records exist');
expect_same('Attendance session is not available for the assessment class.', $fasRevokedBody['message'] ?? null, 'Revoked session rejection message matches contract');

// Linking to a session belonging to another class is rejected with 422.
[$fasOtherStatus, $fasOtherBody] = integration_http_json('/api/faculty/assessments', $seedFacultyAccessToken, [[
    'classId' => (string) $fasCsId,
    'title' => 'FAS Cross-Class Quiz ' . $fasSuffix,
    'type' => 'Quiz',
    'gradingPeriod' => 'Midterm',
    'maxScore' => 20,
    'weight' => 10,
    'attendanceSessionDate' => $fasOtherDate,
    'attendanceSessionCode' => $fasOtherCode,
]]);
expect_same(422, $fasOtherStatus, 'POST /api/faculty/assessments rejects session belonging to another class');
expect_same('Attendance session is not available for the assessment class.', $fasOtherBody['message'] ?? null, 'Cross-class session rejection message matches contract');

// Clean up disposable fixtures
$pdo->prepare('DELETE FROM assessments WHERE cs_id IN (?, ?)')->execute([$fasCsId, $fasOtherCsId]);
$pdo->prepare('DELETE FROM attendance_records WHERE enrollment_id = ?')->execute([$fasEnrollmentId]);
$pdo->prepare('DELETE FROM enrollments WHERE enrollment_id = ?')->execute([$fasEnrollmentId]);
$pdo->prepare('DELETE FROM attendance_sessions WHERE cs_id IN (?, ?)')->execute([$fasCsId, $fasOtherCsId]);
integration_retire_fixture_classes($pdo, [$fasCsId, $fasOtherCsId], [$fasCourseId]);

echo "PASS: Faculty attendance sessions and assessment linkage integration coverage completed.\n";
