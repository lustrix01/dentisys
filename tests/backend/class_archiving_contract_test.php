<?php

declare(strict_types=1);

// Static contract checks for CLS-003 class archiving.
$root = dirname(__DIR__, 2);
$read = static fn(string $f): string => (string) file_get_contents("{$root}/{$f}");
$check = static function (bool $ok, string $label): void {
    if (!$ok) {
        fwrite(STDERR, "FAIL: {$label}\n");
        exit(1);
    }
    echo "PASS: {$label}\n";
};
$fn = static function (string $src, string $name): string {
    $start = (int) strpos($src, "function {$name}(");
    $next = strpos($src, "\nfunction ", $start + 1);
    return substr($src, $start, ($next === false ? strlen($src) : $next) - $start);
};

$faculty = $read('backend/controllers/FacultyController.php');
$routes = $read('backend/routes/api.php');
$migration = $read('database/migrations/050_class_archiving.sql');
$visible = "(cs.archive_reason IS NULL OR cs.archive_reason = 'finished')";

$check(str_contains($migration, 'archive_reason TEXT NULL') && str_contains($migration, "'finished', 'cancelled', 'mistake'")
    && str_contains($migration, '(archive_reason IS NULL) = (archived_at IS NULL)'), 'migration 050 adds paired archive columns with CHECKs');
$check(str_contains($routes, "'/api/faculty/classes/archive'") && str_contains($routes, "'handle_faculty_class_restore'") && str_contains($routes, "'/api/admin/classes/archive'") && str_contains($routes, "'/api/admin/classes/restore'"), 'faculty and associate dean archive and restore routes are registered');

$change = $fn($faculty, 'faculty_class_archive_change');
foreach ([
    'csId and reason are required.', 'Only the Associate Dean can cancel a class or mark it created by mistake.', 'Only the Associate Dean can restore a cancelled or mistake-archived class.', 'Class is not assigned to this faculty member.',
    'Past school-year classes are archived automatically.', 'This class is already archived.', 'End the open attendance session before archiving.',
    'This class is not archived.',
] as $message) {
    $check(str_contains($change, $message), "archive handler keeps the message: {$message}");
}
$check(str_contains($change, 'faculty_owned_class_id(') && str_contains($change, 'academic_school_year_is_current('), 'archive checks ownership and the current school year');
$check(str_contains($change, "'class_archive'") && str_contains($change, "'class_restore'"), 'archive and restore are audited');
$check(str_contains($change, 'secretary_end_appointment_role(') && str_contains($change, "status = 'scheduled'"), 'archive ends the Secretary appointment and revokes scheduled sessions');
$check(str_contains($change, 'notification_create_idempotent('), 'cancelling notifies Students');
$check(str_contains($read('backend/app/audit_catalogue.php'), "'class_archive' =>") && str_contains($read('backend/app/audit_catalogue.php'), "'class_restore' =>"), 'audit catalogue labels both actions');

$year = $read('backend/app/academic_year.php');
$check(str_contains($year, 'function academic_class_section_is_archived(') && str_contains($fn($year, 'academic_class_section_is_past'), 'academic_class_section_is_archived('),
    'archived classes are view-only wherever past classes are');

$list = $fn($faculty, 'handle_faculty_classes_get');
$check(str_contains($list, "'archiveReason'") && str_contains($list, "'archivedAt'") && str_contains($list, "'isArchived'"), 'class list returns archive fields');
foreach (['handle_faculty_class_update', 'handle_faculty_class_enroll_students', 'handle_faculty_class_unenroll_student'] as $handler) {
    $check(str_contains($fn($faculty, $handler), 'academic_class_section_is_closed('), "{$handler} refuses archived classes");
}
$check(!str_contains($faculty, 'function handle_faculty_student_create'), 'handle_faculty_student_create is removed');
$check(str_contains($read('backend/controllers/StudentAuthController.php'), 'academic_class_section_is_closed('), 'Student invitations refuse archived classes');

$remedial = $fn($faculty, 'handle_faculty_retention_remedial_save') . $fn($faculty, 'handle_faculty_retention_cost_recovery_save');
$check(substr_count($remedial, "['cancelled', 'mistake']") === 2, 'remedial and cost recovery are blocked only for cancelled or mistake classes');

$studentRows = $fn($read('backend/controllers/StudentAcademicController.php'), 'student_academic_class_rows');
$check(str_contains(str_replace("\'", "'", $studentRows), $visible) && str_contains($studentRows, "'archiveReason'"), 'Student classes hide cancelled/mistake and expose Finished');
foreach (['backend/app/student_auth.php', 'backend/app/attendance_sessions.php', 'backend/controllers/StudentBiometricController.php', 'backend/app/academic_year.php', 'backend/controllers/AdminController.php'] as $file) {
    $check(str_contains(str_replace("\'", "'", $read($file)), $visible) || str_contains($read($file), 'hx.archive_reason IN'), "{$file} hides cancelled/mistake classes");
}
$check(substr_count($faculty, $visible) >= 10, 'Faculty dashboard, students, attendance, grading, retention and reports hide cancelled/mistake classes');
$check(str_contains($year, 'Archived classes are view-only.') && str_contains($year, 'function academic_view_only_message('), 'one helper picks the archived or past-year refusal text');
$check(substr_count($faculty . $read('backend/controllers/SecretaryController.php') . $read('backend/app/attendance_sessions.php'), 'academic_view_only_message(') >= 20, 'view-only refusals use the helper');
$check(str_contains($list, "'scheduledSessionCount'") && str_contains($list, "'secretaryName'"), 'class list returns scheduledSessionCount and secretaryName');
$check(str_contains($fn($read('backend/app/class_meetings.php'), 'class_meetings_conflict'), 'archived_at IS NULL'), 'archived classes no longer block rooms or times in the schedule conflict check');

// 5.9: grading setup works per offering, so it must skip assessments of cancelled/mistake classes (Finished stays).
$check(substr_count($fn($faculty, 'faculty_grading_snapshot'), $visible) === 2 && str_contains($fn($faculty, 'faculty_grading_legacy_assessment_mappings'), $visible), 'grading snapshot and legacy mappings skip cancelled/mistake class assessments');
$check(substr_count($fn($faculty, 'faculty_grading_save_configuration'), $visible) === 7, 'grading configuration save skips cancelled/mistake class assessments in all seven checks');
$check(str_contains($fn($faculty, 'handle_faculty_email_send'), $visible), 'Email Management refuses Students whose only classes are cancelled/mistake');
$check(substr_count($read('backend/controllers/AdminController.php'), "school_year IS NOT NULL AND (archive_reason IS NULL OR archive_reason = 'finished')") === 2, 'Dean school-year lists skip years with only hidden classes');

// 9.1: the Faculty Dashboard counts the current school year like Classes & Rosters' Assigned tab (no Finished); past years keep Finished.
$dash = $fn($faculty, 'handle_faculty_dashboard_kpis');
$check(str_contains($dash, "cs.archive_reason = 'finished' AND UPPER(cs.school_year) IS DISTINCT FROM UPPER(:current_year)") && substr_count($dash, '{$classVisible}') === 2,
    'dashboard student and class counts exclude Finished classes of the current school year only');
$check(str_contains($dash, 'AND cs.archive_reason IS NULL') && !str_contains($dash, "AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')"),
    'dashboard at-risk count follows the same classes');
