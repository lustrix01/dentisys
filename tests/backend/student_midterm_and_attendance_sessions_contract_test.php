<?php

declare(strict_types=1);

$root = dirname(__DIR__, 2);
$studentController = (string) file_get_contents($root . '/backend/controllers/StudentAcademicController.php');
$routes = (string) file_get_contents($root . '/backend/routes/api.php');
$facultyController = (string) file_get_contents($root . '/backend/controllers/FacultyController.php');

function assert_true(bool $condition, string $message): void
{
    if (!$condition) {
        fwrite(STDERR, "FAIL: {$message}\n");
        exit(1);
    }
}

// Item 2: StudentAcademicController computes Midterm from locked/published scores on submitted classes
// while keeping Midterm Advisory retired (published=false, isAtRisk=false) and preserving snapshot
// behavior for unsubmitted classes.
assert_true(
    str_contains($studentController, "faculty_watchlist_midterm(\$pdo, \$row + ['enrollment_id' => \$enrollmentId], \$readCache, true)"),
    'StudentAcademicController must call faculty_watchlist_midterm(..., true) when grades are submitted'
);
assert_true(
    str_contains($studentController, 'grade_release_midterm_entry_from_snapshot($row, $enrollmentId, $pdo, $readCache)'),
    'StudentAcademicController must keep grade_release_midterm_entry_from_snapshot() when grades are not submitted'
);
assert_true(
    str_contains($studentController, "'published' => \$gradesSubmitted ? false : (bool) (\$midterm['published'] ?? false)"),
    'StudentAcademicController must force midtermEvaluation.published=false when grades are submitted'
);
assert_true(
    str_contains($studentController, "'isAtRisk' => !\$gradesSubmitted"),
    'StudentAcademicController must force midtermEvaluation.isAtRisk=false when grades are submitted'
);

// Item 5: GET /api/faculty/attendance/sessions route registration
assert_true(
    preg_match("/'method'\s*=>\s*'GET',\s*'path'\s*=>\s*'\/api\/faculty\/attendance\/sessions',\s*'handler'\s*=>\s*'handle_faculty_attendance_sessions_get'/s", $routes) === 1,
    'backend/routes/api.php must register GET /api/faculty/attendance/sessions -> handle_faculty_attendance_sessions_get'
);

// Item 5: handle_faculty_attendance_sessions_get() contract
$sessionsFnStart = strpos($facultyController, 'function handle_faculty_attendance_sessions_get(): void');
assert_true($sessionsFnStart !== false, 'FacultyController must define handle_faculty_attendance_sessions_get()');
$sessionsFnNext = strpos($facultyController, "\nfunction ", (int) $sessionsFnStart + 10);
$sessionsFnBody = $sessionsFnNext !== false
    ? substr($facultyController, (int) $sessionsFnStart, $sessionsFnNext - (int) $sessionsFnStart)
    : substr($facultyController, (int) $sessionsFnStart);

assert_true(
    str_contains($sessionsFnBody, 'faculty_verify_auth($pdo, $config)'),
    'handle_faculty_attendance_sessions_get must enforce faculty_verify_auth'
);
assert_true(
    str_contains($sessionsFnBody, "'csId'") && str_contains($sessionsFnBody, '422'),
    'handle_faculty_attendance_sessions_get must validate csId and return 422 on invalid/missing csId'
);
assert_true(
    str_contains($sessionsFnBody, 'FACULTY_SECTION_ACCESS_DENIED') && str_contains($sessionsFnBody, '403'),
    'handle_faculty_attendance_sessions_get must enforce class ownership with 403 FACULTY_SECTION_ACCESS_DENIED'
);
assert_true(
    str_contains($sessionsFnBody, 'attendance_sessions_end_overdue($pdo, $config, attendance_session_request_context())'),
    'handle_faculty_attendance_sessions_get must call attendance_sessions_end_overdue'
);
assert_true(
    str_contains($sessionsFnBody, "WHERE cs_id = ? AND status <> 'revoked'")
    && str_contains($sessionsFnBody, 'ORDER BY session_date DESC, started_at DESC, session_id DESC'),
    'handle_faculty_attendance_sessions_get must exclude revoked sessions and order newest first'
);

// Item 5: POST /api/faculty/assessments attendance linkage validation
assert_true(
    str_contains($facultyController, "FROM attendance_sessions s\n                      WHERE s.cs_id = ? AND s.session_date = ? AND s.session_code = ?\n                        AND s.status <> 'revoked'")
    || (str_contains($facultyController, 'FROM attendance_sessions s') && str_contains($facultyController, "s.status <> 'revoked'") && str_contains($facultyController, 'UNION ALL')),
    'POST /api/faculty/assessments must accept non-revoked attendance_sessions rows even without attendance_records'
);
assert_true(
    str_contains($facultyController, 'FROM attendance_records ar')
    && str_contains($facultyController, "AND rs.status = 'revoked'"),
    'POST /api/faculty/assessments must reject revoked sessions even if legacy attendance_records exist'
);
assert_true(
    str_contains($facultyController, "safe_error_response('Attendance session is not available for the assessment class.', 422)"),
    'POST /api/faculty/assessments must return 422 Attendance session is not available for the assessment class.'
);

echo "PASS: Student midterm on submitted classes and faculty attendance sessions contracts verified.\n";
