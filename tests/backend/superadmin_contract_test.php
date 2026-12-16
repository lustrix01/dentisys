<?php

declare(strict_types=1);

// ADM-001 Superadmin mode, DB-free checks (docs/contracts/superadmin.md). The database behaviour is in
// tests/database/superadmin_integration.php.
require_once __DIR__ . '/../../backend/app/validation.php';
require_once __DIR__ . '/../../backend/app/account_identity.php';
require_once __DIR__ . '/../../backend/app/audit_catalogue.php';
require_once __DIR__ . '/../../backend/app/auth_runtime.php';
require_once __DIR__ . '/../../backend/controllers/SuperadminController.php';

function assert_superadmin(bool $condition, string $label): void
{
    if (!$condition) {
        fwrite(STDERR, "FAIL: {$label}\n");
        exit(1);
    }
    echo "PASS: {$label}\n";
}

$routes = (string) file_get_contents(__DIR__ . '/../../backend/routes/api.php');
$controller = (string) file_get_contents(__DIR__ . '/../../backend/controllers/SuperadminController.php');
$faculty = (string) file_get_contents(__DIR__ . '/../../backend/controllers/FacultyController.php');
$audit = (string) file_get_contents(__DIR__ . '/../../backend/app/audit_catalogue.php');
$migration = (string) file_get_contents(__DIR__ . '/../../database/migrations/060_course_retire.sql');

// Routes (13.9 DS-4.1: Superadmin role only, no mode header; the split is in tests/backend/superadmin_split_test.php).
foreach ([
    ['GET', '/api/admin/courses', 'handle_admin_courses'], ['POST', '/api/admin/courses/update', 'handle_admin_courses'],
    ['POST', '/api/admin/courses/retire', 'handle_admin_courses'], ['POST', '/api/admin/courses/restore', 'handle_admin_courses'],
    ['GET', '/api/admin/people', 'handle_admin_people'], ['POST', '/api/admin/people/deactivate', 'handle_admin_people'],
    ['POST', '/api/admin/people/reactivate', 'handle_admin_people'], ['GET', '/api/admin/people/filters', 'handle_admin_people'],
    ['POST', '/api/admin/people/sign-out', 'handle_admin_people'], ['POST', '/api/admin/people/reset-2fa', 'handle_admin_people'],
    ['POST', '/api/admin/people/invitation/resend', 'handle_admin_people'], ['POST', '/api/admin/people/invitation/revoke', 'handle_admin_people'],
    ['POST', '/api/admin/people/students', 'handle_admin_people'], ['POST', '/api/admin/people/students/update', 'handle_admin_people'],
    ['POST', '/api/admin/people/students/invite', 'handle_admin_people'],
] as [$method, $path, $handler]) {
    assert_superadmin(str_contains($routes, "['method' => '{$method}', 'path' => '{$path}', 'handler' => '{$handler}']"), "{$method} {$path} is registered");
}
$withoutHandover = preg_replace('/function handle_admin_associate_dean\b[\s\S]*$/', '', $controller) ?? $controller;
assert_superadmin(substr_count($withoutHandover, 'superadmin_verify_auth($pdo, $config)') >= 4 && !preg_match('/(?<!super)admin_verify_auth\(/', $withoutHandover), 'The courses, people, overview and face flag handlers require the Superadmin role through superadmin_verify_auth, none the Dean role');
assert_superadmin(preg_match('/function handle_admin_associate_dean\b[\s\S]*admin_verify_auth\(\$pdo,\s*\$config,\s*\[\'admin\'\]\)/', $controller) === 1, 'The Associate Dean handover handler requires the Dean role only');
assert_superadmin(!str_contains($controller, 'request_header(') && !str_contains($controller, '$_SERVER'), 'The server reads no mode header (SA5)');

// Migration 060 copies the rooms status pattern and defaults every course to active.
assert_superadmin(str_contains($migration, "status varchar(10) NOT NULL DEFAULT 'active'") && str_contains($migration, "CHECK ((status = 'retired') = (retired_at IS NOT NULL))"), 'Migration 060 adds status and the retired_at pairing check');

// Faculty: retired courses leave the picker and cannot be typed again (SA15, SA16).
assert_superadmin(str_contains($faculty, "FROM courses WHERE status = 'active' ORDER BY course_code ASC"), 'The Faculty course picker lists active courses only');
assert_superadmin(str_contains($faculty, "'This course was retired. Ask the Associate Dean to restore it.', 409, 'course_retired'"), 'A retired course (typed code or id) is refused with the Associate Dean message (section 8)');

// Deactivation (SA19-SA23).
$deactivate = substr($controller, (int) strpos($controller, 'function people_end_sessions'), 4200); // the shared helper sits right before people_deactivate
foreach ([
    'people_fetch($pdo, $userId, true)' => 'locks the account row (FOR UPDATE)', 'auth_invalidate_account' => 'bumps token_version', 'auth_revoke_session' => 'revokes every session',
    "'Account deactivated'" => 'uses the session revocation reason', 'archived_at IS NULL' => 'ignores archived classes',
    "'account_deactivated'" => 'writes an audit row',
] as $needle => $what) {
    assert_superadmin(str_contains($deactivate, $needle), "Deactivation {$what}");
}
assert_superadmin(str_contains($controller, "FOR UPDATE OF ua"), 'The account lookup can lock the row');
assert_superadmin(str_contains($controller, "ua.role IN ('student', 'secretary') AND s.student_id IS NOT NULL") && str_contains($controller, "signs in with the Student's own account (REG-006)"), 'A Student who is a Class Secretary is one account, so one deactivation blocks both sign-ins (answer 3)');
assert_superadmin(str_contains($controller, "'isDean'") && !str_contains($controller, "'superadmin' AS kind"), 'DS9: the Dean is listed as a Faculty person with isDean; the Superadmin is never listed');
assert_superadmin(str_contains($controller, "'faculty_has_current_classes'") && str_contains($controller, 'Reassign or archive them first.'), 'A Faculty member with current classes is refused with the list');

// Sign-in message (answer 4).
assert_superadmin((new InactiveAccountException('Disabled'))->getMessage() === 'Account status: Disabled. Contact the Associate Dean.', 'A deactivated account sees the existing message plus "Contact the Associate Dean."');
assert_superadmin((new InactiveAccountException('Pending Activation'))->getMessage() === 'Account status: Pending Activation', 'Other statuses keep their message');

// Audit catalogue: codes, Dean visibility, class-work scope.
foreach (['course_updated' => 'Course changed', 'course_retired' => 'Course retired', 'course_restored' => 'Course restored',
    'account_deactivated' => 'Account deactivated', 'account_reactivated' => 'Account reactivated'] as $code => $label) {
    $info = audit_code_info($code);
    assert_superadmin($info['label'] === $label && $info['deanVisible'] === true, "{$code} is labelled and Dean-visible");
}
assert_superadmin(audit_code_info('account_deactivated')['area'] === AUDIT_AREA_PEOPLE && audit_code_info('course_retired')['area'] === AUDIT_AREA_SETTINGS, 'Account events are People & accounts, course events Settings & terms');
$classWork = array_keys(array_filter(audit_catalogue(), static fn(array $c): bool => in_array($c[1], AUDIT_CLASS_WORK_AREAS, true) && !$c[2]));
assert_superadmin(in_array('assessment_scores_saved', $classWork, true) && in_array('faculty_attendance_change', $classWork, true) && in_array('retention_remedial_save', $classWork, true)
    && !in_array('login_failed', $classWork, true) && !in_array('room_created', $classWork, true), 'Class-work scope is grades, attendance and retention codes only');

$overview = audit_read_params([], 'superadmin');
assert_superadmin($overview['scope'] === 'overview' && $overview['facultyId'] === '' && $overview['studentId'] === '', 'The Superadmin query defaults to the overview');
$work = audit_read_params(['scope' => 'class_work', 'area' => 'Grading', 'facultyId' => '3', 'classId' => '9', 'studentId' => '12'], 'superadmin');
assert_superadmin($work['scope'] === 'class_work' && $work['area'] === 'Grading' && $work['facultyId'] === '3' && $work['classId'] === '9' && $work['studentId'] === '12', 'Class-work scope takes the area and the Faculty, class and Student filters');
assert_superadmin(audit_read_params(['scope' => 'class_work', 'facultyId' => '3'], 'faculty')['scope'] === 'overview', 'Other roles can never ask for class-work scope');
assert_superadmin(audit_read_params(['scope' => 'class_work', 'facultyId' => '3'], 'admin')['scope'] === 'overview', 'The Dean can no longer ask for class-work scope (DS7)');
assert_superadmin(audit_read_params(['facultyId' => '3', 'studentId' => '5'], 'superadmin')['facultyId'] === '', 'The class-work filters are ignored in the overview');
foreach ([['scope' => 'everything'], ['scope' => 'class_work', 'facultyId' => 'x'], ['scope' => 'class_work', 'studentId' => '0'], ['area' => 'Grading']] as $bad) {
    try {
        audit_read_params($bad, 'superadmin');
        assert_superadmin(false, 'Rejects ' . json_encode($bad));
    } catch (ValidationException) {
        assert_superadmin(true, 'Rejects ' . json_encode($bad));
    }
}
assert_superadmin(str_contains($audit, "e.action_code IN ({\$classWorkCodes})"), 'Class-work scope replaces the visibility filter with the class-work codes');

// JSON shapes.
$course = course_json(['course_id' => '12', 'course_code' => 'DENT 101', 'name' => 'Dental Anatomy', 'units' => '3.0', 'lecture_units' => '2.0', 'lab_units' => '1.0',
    'status' => 'active', 'retired_at' => null, 'class_count' => '4', 'current_class_count' => '2']);
assert_superadmin($course['id'] === 12 && $course['units'] === 3.0 && $course['labUnits'] === 1.0 && $course['classCount'] === 4 && array_key_exists('retiredAt', $course) && $course['retiredAt'] === null, 'A course carries id, units, usage counts and a null retiredAt');
$legacy = course_json(['course_id' => '2', 'course_code' => 'A', 'name' => 'B', 'units' => '3.0', 'lecture_units' => null, 'lab_units' => null,
    'status' => 'retired', 'retired_at' => '2026-11-14 01:00:00', 'class_count' => '0', 'current_class_count' => '0']);
assert_superadmin($legacy['lectureUnits'] === null && $legacy['status'] === 'retired' && str_starts_with((string) $legacy['retiredAt'], '2026-11-14T09:00:00'), 'An older course keeps a null lecture/lab split; retiredAt is Manila time');
$person = people_json(['user_id' => '7', 'display_name' => 'Dr. A', 'login_email' => 'a@x.test', 'kind' => 'faculty', 'status' => 'Disabled', 'disabled_at' => null,
    'two_factor' => true, 'last_activity_at' => null, 'student_number' => null], [['csId' => 1, 'label' => 'DENT-1A', 'schoolYear' => '2026-2027', 'current' => true]]);
assert_superadmin($person['status'] === 'deactivated' && $person['twoFactor'] === true && $person['classes'][0]['current'] === true && !array_key_exists('enrolledClasses', $person), 'A Faculty person lists classes and a Disabled account reads as deactivated');
$student = people_json(['user_id' => '8', 'display_name' => 'S', 'login_email' => 's@x.test', 'kind' => 'student', 'status' => 'Active', 'disabled_at' => null,
    'two_factor' => false, 'last_activity_at' => null, 'student_number' => '2026-1', 'year_level' => '2'], []);
assert_superadmin($student['studentNo'] === '2026-1' && $student['yearLevel'] === 2 && $student['enrolledClasses'] === [] && !array_key_exists('classes', $student), 'A Student person has a student number, yearLevel, and enrolled classes');

// 9.16 / 9.17: account actions, invitations and filters (docs/contracts/superadmin.md Part D).
foreach (['mfa_reset_by_dean' => ['2FA reset', AUDIT_AREA_SECURITY], 'sessions_ended_by_dean' => ['Signed out everywhere', AUDIT_AREA_PEOPLE],
    'student_invitation_resent_by_dean' => ['Student invitation resent', AUDIT_AREA_PEOPLE], 'student_invitation_revoked_by_dean' => ['Student invitation revoked', AUDIT_AREA_PEOPLE]] as $code => [$label, $area]) {
    $info = audit_code_info($code);
    assert_superadmin($info['label'] === $label && $info['area'] === $area && $info['deanVisible'] === true, "{$code} is labelled, in its area and Dean-visible");
}
assert_superadmin(AUDIT_ATTENTION_CARDS['mfaTurnedOff'] === ['mfa_revoked', 'mfa_reset_by_dean'] && str_contains($audit, "'mfa_revoked','mfa_reset_by_dean')"), 'A Dean 2FA reset counts in the 2FA turned off attention card');
$invited = people_json(['user_id' => '9', 'display_name' => 'Inv', 'login_email' => 'i@x.test', 'kind' => 'student', 'status' => 'Pending Activation', 'is_invited' => true, 'disabled_at' => null, 'two_factor' => false,
    'last_activity_at' => null, 'student_id' => '4', 'student_number' => '2026-9', 'year_level' => '3', 'face_enrolled' => true, 'invited_at' => '2026-11-01 00:00:00', 'invitation_expires_at' => '2026-11-08 00:00:00'], []);
assert_superadmin($invited['status'] === 'invited' && $invited['invitation']['expired'] === true && $invited['invitation']['sentAt'] === '2026-11-01T08:00:00+08:00'
    && $invited['studentId'] === 4 && $invited['yearLevel'] === 3 && $invited['faceEnrolled'] === true && $invited['twoFactor'] === false && $invited['lastActivityAt'] === null, 'An invited Student carries the invitation, studentId, yearLevel and faceEnrolled');
$notInvited = people_json(['user_id' => null, 'display_name' => 'New Student', 'login_email' => 'n@x.test', 'kind' => 'student', 'status' => null, 'is_invited' => false, 'disabled_at' => null, 'two_factor' => false,
    'last_activity_at' => null, 'student_id' => '5', 'student_number' => '2026-10', 'year_level' => '1', 'face_enrolled' => false], []);
assert_superadmin($notInvited['status'] === 'not_invited' && $notInvited['userId'] === null && $notInvited['studentId'] === 5 && $notInvited['yearLevel'] === 1, 'A not_invited Student has null userId and status not_invited');
assert_superadmin(!array_key_exists('invitation', $student) && $student['faceEnrolled'] === false, 'An active person has no invitation block');
foreach (["'sign-out' => people_sign_out", "'reset-2fa' => people_reset_2fa", "'afterCommit'", "'two_factor_off'", "'no_pending_invitation'", "'invitation_class_unavailable'"] as $needle) {
    assert_superadmin(str_contains($controller, $needle), "The controller handles {$needle}");
}

// Round 2 (UI-001 wording, docs/contracts/superadmin.md section 12).
assert_superadmin(str_contains($routes, "'/api/admin/overview', 'handler' => 'handle_admin_overview'"), 'GET /api/admin/overview is routed');
$name = static fn(string $suffix): string => account_identity_composed_name(['prefix' => '', 'firstName' => 'Roberto', 'middleName' => 'Lim', 'lastName' => 'Santos', 'suffix' => $suffix]);
assert_superadmin($name('DMD') === 'Roberto Lim Santos, DMD' && $name('DMD, PhD') === 'Roberto Lim Santos, DMD, PhD' && $name('DMD PhD') === 'Roberto Lim Santos, DMD PhD', 'Academic degrees get a comma before them');
assert_superadmin($name('Jr.') === 'Roberto Lim Santos Jr.' && $name('Sr') === 'Roberto Lim Santos Sr' && $name('III') === 'Roberto Lim Santos III' && $name('IV') === 'Roberto Lim Santos IV' && $name('') === 'Roberto Lim Santos', 'Jr., Sr., II-V and no suffix get no comma');
assert_superadmin(account_identity_composed_name(['prefix' => 'Dr.', 'firstName' => 'Ana', 'middleName' => null, 'lastName' => 'Cruz', 'suffix' => null]) === 'Dr. Ana Cruz', 'A prefix without a suffix is unchanged');
$m061 = (string) file_get_contents(__DIR__ . '/../../database/migrations/061_name_degree_comma.sql');
assert_superadmin(str_contains($m061, 'identity_composed_name') && str_contains($m061, 'identity_legacy_values_conflict') && str_contains($m061, 'ua.display_name = concat_ws'), 'The migration recomposes only names that equal the old composition');
assert_superadmin(!str_contains($audit, 'Face enrolment') && !str_contains($audit, 'face enrolments') && str_contains($audit, "'Face enrollment deleted'"), 'Audit labels use US spelling');
foreach (["'yearLevel'", "'invitation'", "'studentNo'", "'lastActivity'", "NULLS LAST", "'yearLevels'"] as $needle) {
    assert_superadmin(str_contains($controller, $needle), "The people list handles {$needle}");
}

// 12.1 Account management (docs/contracts/roles.md): routes, migration, audit codes, retired-email guards, the server script.
foreach (['move-email', 'name'] as $r121) {
    assert_superadmin(str_contains($routes, "['method' => 'POST', 'path' => '/api/admin/people/{$r121}', 'handler' => 'handle_admin_people']"), "POST /api/admin/people/{$r121} is registered");
}
assert_superadmin(str_contains($controller, "'move-email' => people_move_email") && str_contains($controller, "'name' => people_edit_name"), 'The people handler dispatches move-email and name');
$m062 = (string) file_get_contents(__DIR__ . '/../../database/migrations/062_retired_emails.sql');
assert_superadmin(str_contains($m062, 'CREATE TABLE retired_emails') && str_contains($m062, 'email      CITEXT') && str_contains($m062, 'PRIMARY KEY') && str_contains($m062, 'REFERENCES user_accounts'), 'Migration 062 adds retired_emails (case-insensitive unique email, user_id, retired_at, reason)');
foreach (['account_email_moved' => 'Account moved to a new email', 'account_name_changed_by_dean' => 'Name corrected', 'dean_transferred' => 'Dean role handed over', 'email_unretired' => 'Retired email released'] as $code => $label) {
    $info = audit_code_info($code);
    assert_superadmin($info['label'] === $label && $info['area'] === AUDIT_AREA_PEOPLE && $info['deanVisible'] === true, "{$code} is labelled, People & accounts and Dean-visible");
}
foreach (['email_taken', 'email_retired', 'email_unchanged', 'move_not_allowed', 'name_unchanged', "Confirm that you checked this person's university ID in person.", "'Moved to a new email'", 'google_subject = NULL', "'account_email_moved'", "'account_name_changed_by_dean'", "'Set your DentiSYS password'"] as $needle) {
    assert_superadmin(str_contains($controller, $needle), "The move and name code handles {$needle}");
}
$retiredGuards = [
    'app/auth_runtime.php' => 'email_is_retired', 'controllers/PasswordResetController.php' => 'email_is_retired', 'controllers/GoogleAuthController.php' => 'email_is_retired',
    'controllers/FacultyInvitationController.php' => 'email_assert_not_retired', 'controllers/SuperadminController.php' => 'email_assert_not_retired',
    'controllers/SecretaryController.php' => 'email_assert_not_retired', 'controllers/StudentAuthController.php' => 'email_assert_not_retired',
];
foreach ($retiredGuards as $file => $needle) {
    assert_superadmin(str_contains((string) file_get_contents(__DIR__ . '/../../backend/' . $file), $needle), "{$file} refuses retired emails");
}
$script = (string) file_get_contents(__DIR__ . '/../../backend/bin/account-admin.php');
foreach (["'move-email'", "'unretire-email'", 'Type YES to continue', "'email_unretired'", "'role' => 'system'", 'account_move_email('] as $needle) {
    assert_superadmin(str_contains($script, $needle), "account-admin.php has {$needle}");
}
assert_superadmin(!str_contains($script, "'transfer-dean'"), 'account-admin.php no longer has transfer-dean (13.9 D14: the handover is in the app)');
$parts = people_json(['user_id' => '7', 'display_name' => 'Dr. A', 'login_email' => 'a@x.test', 'kind' => 'faculty', 'status' => 'Active', 'disabled_at' => null, 'two_factor' => false, 'last_activity_at' => null,
    'name_parts' => '{"prefix":"Dr.","firstName":"Ana","middleName":null,"lastName":"Cruz","suffix":"DMD"}'], []);
assert_superadmin($parts['nameParts'] === ['prefix' => 'Dr.', 'firstName' => 'Ana', 'middleName' => null, 'lastName' => 'Cruz', 'suffix' => 'DMD'], 'A person carries nameParts for the Edit Name dialog');
assert_superadmin($person['nameParts'] === ['prefix' => null, 'firstName' => null, 'middleName' => null, 'lastName' => null, 'suffix' => null], 'A person without a name row has all-null nameParts');
