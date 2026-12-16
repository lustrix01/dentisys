<?php

declare(strict_types=1);

function assert_faculty_class_contract(bool $condition, string $label): void
{
    if (!$condition) {
        fwrite(STDERR, "FAIL: {$label}\n");
        exit(1);
    }
    echo "PASS: {$label}\n";
}

$controller = file_get_contents(__DIR__ . '/../../backend/controllers/FacultyController.php');
$routes = file_get_contents(__DIR__ . '/../../backend/routes/api.php');
assert_faculty_class_contract(is_string($controller) && is_string($routes), 'Faculty contract sources are readable');

$handlerStart = strpos($controller, 'function handle_faculty_class_update(): void');
$handlerEnd = strpos($controller, 'function handle_faculty_class_available_students(): void', $handlerStart);
assert_faculty_class_contract($handlerStart !== false && $handlerEnd !== false, 'Faculty class update handler exists');
$handler = substr($controller, $handlerStart, $handlerEnd - $handlerStart);

assert_faculty_class_contract(
    str_contains($routes, "'path' => '/api/faculty/classes/update'")
        && str_contains($routes, "'handler' => 'handle_faculty_class_update'"),
    'Faculty class update route is registered'
);
assert_faculty_class_contract(str_contains($handler, 'faculty_verify_auth'), 'Class updates require server-side faculty authentication');
assert_faculty_class_contract(str_contains($handler, 'WHERE cs_id = ? AND instructor_user_id = ?'), 'Class updates enforce instructor ownership in SQL');
assert_faculty_class_contract(str_contains($handler, 'FOR UPDATE'), 'Class updates lock the owned row in the transaction');
assert_faculty_class_contract(str_contains($handler, 'beginTransaction') && str_contains($handler, 'audit_finish_operation'), 'Class updates are transactional and audited');
assert_faculty_class_contract(str_contains($handler, 'lec_room = ?') && str_contains($handler, 'lab_room = ?'), 'Lecture and laboratory rooms remain separate fields');
assert_faculty_class_contract(str_contains($handler, 'Schedule is not a persisted class-section field'), 'Non-persisted schedule input is rejected');
assert_faculty_class_contract(str_contains($handler, 'courses'), 'Class updates handle course records');
assert_faculty_class_contract(str_contains($handler, 'Semester and school year cannot be changed when editing a class.') && !str_contains($handler, "\$updates[] = 'semester = ?'"), 'Class updates reject semester and school-year changes even before grading');
assert_faculty_class_contract(str_contains($handler, 'faculty_class_has_grades'), 'Course and term changes are blocked once scores or grades exist');
assert_faculty_class_contract(str_contains($handler, 'academic_require_current_school_year'), 'A class can only move within the current school year');
assert_faculty_class_contract(str_contains($handler, 'course_title = ?') && !str_contains($handler, 'UPDATE courses SET name'), 'Course titles are per class and never rename the shared catalog course');
assert_faculty_class_contract(str_contains($controller, "'schedule' => null"), 'Class reads do not derive schedule from room values');

// Recipient selection must never turn an email match into an identity link.
assert_faculty_class_contract(!str_contains($controller, 'function handle_faculty_student_create('), 'handle_faculty_student_create handler is removed');
assert_faculty_class_contract(!str_contains($controller, 'function handle_faculty_student_update('), 'handle_faculty_student_update handler is removed');
assert_faculty_class_contract(!str_contains($controller, 'function handle_faculty_class_create('), 'handle_faculty_class_create handler is removed');
assert_faculty_class_contract(preg_match("/'method' => 'POST',\s*'path' => '\/api\/faculty\/classes'/", $routes) === 0, 'POST /api/faculty/classes route is removed');
assert_faculty_class_contract(preg_match("/'method' => 'GET',\s*'path' => '\/api\/faculty\/classes'/", $routes) === 1, 'GET /api/faculty/classes route remains registered');
assert_faculty_class_contract(preg_match("/'method' => 'POST',\s*'path' => '\/api\/admin\/classes'/", $routes) === 1, 'POST /api/admin/classes route is registered');
foreach (['handle_faculty_class_enroll_students'] as $name) {
    $start = strpos($controller, 'function ' . $name . '(): void');
    assert_faculty_class_contract($start !== false, $name . ' handler exists');
    $end = strpos($controller, "\nfunction ", $start + 1);
    $source = $end === false ? substr($controller, $start) : substr($controller, $start, $end - $start);
    $queryStart = strpos($source, '$studentUserStmt =');
    assert_faculty_class_contract($queryStart !== false, $name . ' selects canonical recipients');
    $queryEnd = strpos($source, '$recipientUserIds', $queryStart);
    $recipientSelection = substr($source, $queryStart, $queryEnd - $queryStart);
    assert_faculty_class_contract(
        str_contains($recipientSelection, 's.student_account_user_id = u.user_id')
        && str_contains($recipientSelection, 's.user_id = u.user_id')
        && str_contains($recipientSelection, 'u.role')
        && str_contains($recipientSelection, 'LOWER(u.status)')
        && !str_contains($recipientSelection, 'login_email')
        && !str_contains($recipientSelection, 'bu_email'),
        $name . ' enrollment notices use active canonical accounts, never matching emails'
    );
}

echo "ALL FACULTY CLASS CONTRACT TESTS PASSED\n";
