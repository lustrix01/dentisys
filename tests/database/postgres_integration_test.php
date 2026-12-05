<?php

declare(strict_types=1);

$root = getenv('REPO_ROOT') ?: dirname(__DIR__, 2);
$host = getenv('DB_TEST_HOST') ?: 'db';
$port = (int) (getenv('DB_TEST_PORT') ?: 5432);
$name = getenv('DB_TEST_NAME') ?: 'dentisys';
$user = getenv('DB_TEST_USER') ?: 'dentisys';
$pass = getenv('DB_TEST_PASS') ?: 'local-development-password';

require_once $root . '/backend/app/config.php';
require_once $root . '/backend/vendor/autoload.php';
require_once $root . '/backend/app/database.php';
require_once $root . '/backend/app/jwt.php';
require_once $root . '/backend/app/audit.php';
require_once $root . '/backend/app/auth.php';
require_once $root . '/backend/app/auth_runtime.php';
require_once $root . '/backend/app/mfa.php';
require_once $root . '/backend/app/mfa_runtime.php';
require_once $root . '/backend/app/trusted_devices.php';
require_once $root . '/backend/app/ratelimit.php';
require_once $root . '/backend/app/validation.php';
require_once $root . '/backend/app/academic_year.php';
require_once $root . '/backend/app/security.php';
require_once $root . '/backend/app/attendance_sessions.php';
require_once $root . '/backend/app/account_identity.php';
require_once $root . '/backend/app/student_auth.php';
require_once $root . '/backend/app/student_biometrics.php';
require_once $root . '/backend/app/audit_catalogue.php';
require_once $root . '/backend/app/face_flags.php';
require_once $root . '/backend/app/google_auth.php';
require_once $root . '/backend/controllers/GoogleAuthController.php';
require_once $root . '/backend/controllers/FacultyInvitationController.php';
require_once $root . '/backend/controllers/StudentAuthController.php';
require_once $root . '/backend/controllers/HealthController.php';
require_once $root . '/backend/controllers/FacultyController.php';
require_once $root . '/backend/controllers/StudentAcademicController.php';

/**
 * Remove disposable fixture classes and courses. Audit events are immutable
 * and may reference a class (scope_cs_id); such a class is archived, as the
 * application would, and its course is kept.
 */
function integration_retire_fixture_classes(PDO $pdo, array $csIds, array $courseIds): void
{
    $audited = $pdo->prepare('SELECT 1 FROM audit_events WHERE scope_cs_id = ? LIMIT 1');
    foreach ($csIds as $csId) {
        $audited->execute([(int) $csId]);
        if ($audited->fetchColumn() !== false) {
            $pdo->prepare("UPDATE class_sections SET status = 'Archived' WHERE cs_id = ?")->execute([(int) $csId]);
        } else {
            $pdo->prepare('DELETE FROM class_sections WHERE cs_id = ?')->execute([(int) $csId]);
        }
    }
    foreach ($courseIds as $courseId) {
        $pdo->prepare('DELETE FROM courses WHERE course_id = ? AND NOT EXISTS (SELECT 1 FROM class_sections WHERE course_id = ?)')
            ->execute([(int) $courseId, (int) $courseId]);
    }
}

// INTEGRATION_CONTINUE_ON_FAIL=1: a failed check prints FAIL and the run goes on; the full FAIL list is printed and the
// run exits 1 at the end. Use it once to collect every failure instead of fixing them one run at a time; gates run without it.
$GLOBALS['integration_failures'] = [];
if (getenv('INTEGRATION_CONTINUE_ON_FAIL') === '1') {
    register_shutdown_function(static function (): void {
        if ($GLOBALS['integration_failures'] === []) return;
        fwrite(STDERR, "\n" . count($GLOBALS['integration_failures']) . " FAILED CHECKS:\n- " . implode("\n- ", $GLOBALS['integration_failures']) . "\n");
        exit(1);
    });
}

// INTEGRATION_ONLY=<name> (e.g. grade_change): a fix-time shortcut that stops the run right after <name>_integration.php.
// The main file and every included file before it still run, because later files reuse their fixtures and helpers.
// check-postgres.ps1 -Only <name> sets it and writes no pass stamp: a partial run never counts as the gate.
$integrationOnly = (string) getenv('INTEGRATION_ONLY');
if ($integrationOnly !== '' && !is_file(__DIR__ . "/{$integrationOnly}_integration.php")) {
    fwrite(STDERR, "INTEGRATION_ONLY={$integrationOnly}: no tests/database/{$integrationOnly}_integration.php\n");
    exit(1);
}

function integration_only_after(string $name): void
{
    if (getenv('INTEGRATION_ONLY') !== $name) return;
    echo "INTEGRATION_ONLY={$name}: stopped after {$name}_integration.php; later checks were skipped. This is not a gate run.\n";
    exit(0); // the INTEGRATION_CONTINUE_ON_FAIL shutdown handler still turns recorded failures into exit 1
}

function expect_true(bool $condition, string $label): void
{
    if (!$condition) {
        fwrite(STDERR, "FAIL: {$label}\n");
        if (getenv('INTEGRATION_CONTINUE_ON_FAIL') !== '1') exit(1);
        $GLOBALS['integration_failures'][] = $label;
        return;
    }
    echo "PASS: {$label}\n";
}

function expect_same(mixed $expected, mixed $actual, string $label): void
{
    expect_true($expected === $actual, $label . ' (expected ' . var_export($expected, true) . ', got ' . var_export($actual, true) . ')');
}

function integration_period_date(array $configuration, string $period, string $edge): ?string
{
    $periodKey = strtolower($period);
    $range = $configuration['attendanceDateRanges'][$periodKey] ?? null;
    if (!is_array($range) || !array_key_exists($edge . 'Date', $range)) {
        return null;
    }
    return $range[$edge . 'Date'] !== null ? (string) $range[$edge . 'Date'] : null;
}

function integration_period_result(array $result, string $period): ?array
{
    $periodKey = strtolower($period);
    return is_array($result['periods'][$periodKey] ?? null) ? $result['periods'][$periodKey] : null;
}

function integration_period_percentage(array $result, string $period): ?float
{
    $periodResult = integration_period_result($result, $period);
    if ($periodResult === null) {
        return null;
    }
    return array_key_exists('percentage', $periodResult) && $periodResult['percentage'] !== null
        ? (float) $periodResult['percentage']
        : null;
}

function integration_find_enrollment_result(array $body, int $enrollmentId): ?array
{
    foreach (($body['results'] ?? []) as $result) {
        if (is_array($result) && (string) ($result['enrollmentId'] ?? '') === (string) $enrollmentId) {
            return $result;
        }
    }
    return null;
}

function integration_http_method_json(string $method, string $path, string $accessToken, array $payload): array
{
    $headers = "Content-Type: application/json\r\nAccept: application/json\r\n";
    if ($accessToken !== '') {
        $headers .= "Authorization: Bearer {$accessToken}\r\n";
    }
    $context = stream_context_create([
        'http' => [
            'method' => $method,
            'header' => $headers,
            'content' => json_encode($payload, JSON_THROW_ON_ERROR),
            'ignore_errors' => true,
            'timeout' => 10,
        ],
    ]);
    $body = @file_get_contents('http://127.0.0.1' . $path, false, $context);
    $status = 0;
    foreach ($http_response_header ?? [] as $headerLine) {
        if (preg_match('/^HTTP\/\S+\s+(\d{3})/', $headerLine, $match)) {
            $status = (int) $match[1];
            break;
        }
    }
    return [$status, is_string($body) ? (json_decode($body, true) ?: []) : []];
}

function integration_http_json(string $path, string $accessToken, array $payload): array
{
    return integration_http_method_json('POST', $path, $accessToken, $payload);
}

function integration_http_put_json(string $path, string $accessToken, array $payload): array
{
    return integration_http_method_json('PUT', $path, $accessToken, $payload);
}

function integration_http_get_json(string $path, string $accessToken): array
{
    $context = stream_context_create([
        'http' => [
            'method' => 'GET',
            'header' => "Accept: application/json\r\nAuthorization: Bearer {$accessToken}\r\n",
            'ignore_errors' => true,
            'timeout' => 10,
        ],
    ]);
    $body = @file_get_contents('http://127.0.0.1' . $path, false, $context);
    $status = 0;
    foreach ($http_response_header ?? [] as $headerLine) {
        if (preg_match('/^HTTP\/\S+\s+(\d{3})/', $headerLine, $match)) {
            $status = (int) $match[1];
            break;
        }
    }
    return [$status, is_string($body) ? (json_decode($body, true) ?: []) : []];
}

function integration_mailpit_json(string $path): array
{
    $context = stream_context_create([
        'http' => [
            'method' => 'GET',
            'header' => "Accept: application/json\r\n",
            'ignore_errors' => true,
            'timeout' => 10,
        ],
    ]);
    $body = @file_get_contents('http://mailpit:8025' . $path, false, $context);
    return is_string($body) ? (json_decode($body, true) ?: []) : [];
}

function integration_http_async_json(string $path, string $accessToken, array $payload)
{
    $socket = @stream_socket_client('tcp://127.0.0.1:80', $errno, $errstr, 2);
    if (!is_resource($socket)) {
        throw new RuntimeException("Unable to open asynchronous HTTP socket: {$errstr} ({$errno})");
    }
    stream_set_blocking($socket, false);
    $body = json_encode($payload, JSON_THROW_ON_ERROR);
    $request = "POST {$path} HTTP/1.1\r\n"
        . "Host: 127.0.0.1\r\n"
        . "Connection: close\r\n"
        . "Content-Type: application/json\r\n"
        . "Accept: application/json\r\n"
        . "Authorization: Bearer {$accessToken}\r\n"
        . 'Content-Length: ' . strlen($body) . "\r\n\r\n"
        . $body;
    $offset = 0;
    $deadline = microtime(true) + 2;
    while ($offset < strlen($request)) {
        $written = @fwrite($socket, substr($request, $offset));
        if ($written === false) {
            fclose($socket);
            throw new RuntimeException('Unable to write asynchronous HTTP request.');
        }
        if ($written > 0) {
            $offset += $written;
            continue;
        }
        if (microtime(true) >= $deadline) {
            fclose($socket);
            throw new RuntimeException('Timed out writing asynchronous HTTP request.');
        }
        usleep(1000);
    }
    return $socket;
}

function integration_http_async_read($socket): array
{
    stream_set_blocking($socket, true);
    $response = stream_get_contents($socket);
    fclose($socket);
    $status = 0;
    if (preg_match('/^HTTP\/\S+\s+(\d{3})/m', $response, $match)) {
        $status = (int) $match[1];
    }
    [, $body] = array_pad(explode("\r\n\r\n", $response, 2), 2, '');
    return [$status, $body !== '' ? (json_decode($body, true) ?: []) : []];
}

$pdo = create_pdo([
    'db' => [
        'host' => $host,
        'port' => $port,
        'name' => $name,
        'user' => $user,
        'pass' => $pass,
    ],
]);

$expectedMigrations = [
    '001_baseline_schema.sql',
    '002_seed_rbac.sql',
    '003_seed_system_settings.sql',
    '004_postgresql_runtime_compatibility.sql',
    '005_student_identity_authentication.sql',
    '006_google_sign_in_phase_1.sql',
    '007_assessment_transmutation.sql',
    '008_invite_only_onboarding.sql',
    '009_persistent_attendance_sessions.sql',
    '010_authoritative_grade_weights.sql',
    '011_student_biometric_attendance.sql',
    '012_restore_faculty_invitation_token_purpose.sql',
    '013_period_grading_configuration.sql',
    '014_grading_period_memberships.sql',
    '015_period_attendance_ranges_and_sources.sql',
    '016_academic_notifications.sql',
    '017_faculty_structured_name.sql',
    '018_student_structured_name.sql',
    '019_class_watchlist_unlock.sql',
    '020_3nf_identity_academic_facts.sql',
    '021_fix_normalization_decimal_backfill.sql',
    '022_canonical_grading_period_writes.sql',
    '023_canonical_identity_writes.sql',
    '024_reconcile_missing_identity_copies.sql',
    '025_allow_structured_student_enrichment.sql',
    '026_validate_attendance_enrollment_updates.sql',
    '027_provisional_course_remedial_threshold.sql',
    '028_authoritative_course_grade_threshold.sql',
    '029_remedial_attempt_progression.sql',
    '030_relax_assessment_transmutation_link.sql',
    '031_course_components_and_class_titles.sql',
    '032_remedial_cost_recovery.sql',
    '033_canonical_class_semester.sql',
    '034_retention_status_override.sql',
    '035_fixed_retention_trigger.sql',
    '036_scrub_secretary_invitation_tokens.sql',
    '037_attendance_record_corrections.sql',
    '038_remedial_attempt_notes.sql',
    '039_attendance_session_class_end_time.sql',
    '040_email_outbox_suppressed_status.sql',
    '041_attendance_excused_requests.sql',
    '042_secretary_same_student_account.sql',
    '043_class_meetings.sql',
    '044_scheduled_attendance_sessions.sql',
    '045_lecture_laboratory_grading.sql',
    '046_academic_terms.sql',
    '047_email_outbox_action.sql',
    '048_computed_retention_only.sql',
    '049_audit_chain_baseline.sql',
    '050_class_archiving.sql',
    '051_lecture_only_grading.sql',
    '052_secretary_attendance_requests.sql',
    '053_field_normalization.sql',
    '054_rooms.sql',
    '055_overnight_sessions.sql',
    '056_room_history.sql',
    '057_room_categories.sql',
    '058_remedial_completed_at.sql',
    '059_email_outbox_invitation.sql',
    '060_course_retire.sql',
    '061_name_degree_comma.sql',
    '062_retired_emails.sql',
    '063_face_enrolment_flags.sql',
    '064_biometric_active_without_expiry.sql',
    '065_class_session_defaults.sql',
    '066_class_join_codes.sql',
    '067_auto_sessions.sql',
    '068_superadmin_role.sql',
    '069_mfa_trusted_devices.sql',
    '070_auth_session_remember.sql',
    '071_grade_submission.sql',
    '072_face_revoke_requests.sql',
    '073_grade_release_gates.sql',
    '074_faculty_assessment_presets.sql',
];
$appliedMigrations = $pdo->query('SELECT version FROM _schema_migrations ORDER BY version')->fetchAll(PDO::FETCH_COLUMN);
expect_same($expectedMigrations, $appliedMigrations, 'PostgreSQL migrations are applied in the expected order');
$retentionPolicyValue = $pdo->query(
    "SELECT setting_value FROM system_settings WHERE setting_key = 'retention_policy'"
)->fetchColumn();
$retentionPolicy = is_string($retentionPolicyValue) ? json_decode($retentionPolicyValue, true, 512, JSON_THROW_ON_ERROR) : [];
expect_same('GTE', $retentionPolicy['initial_trigger_operator'] ?? null, 'Migration 027 records the inclusive course-grade trigger operator');
expect_same(2.5, (float) ($retentionPolicy['retention_threshold'] ?? 0), 'Migration 028 establishes retention_policy.retention_threshold as the canonical course-grade trigger');
$gradingDefaultsValue = $pdo->query(
    "SELECT setting_value FROM system_settings WHERE setting_key = 'grading_defaults'"
)->fetchColumn();
$gradingDefaults = is_string($gradingDefaultsValue) ? json_decode($gradingDefaultsValue, true, 512, JSON_THROW_ON_ERROR) : [];
expect_same(2.5, (float) ($gradingDefaults['retention_gwa_threshold'] ?? 0), 'Migration 028 synchronizes the grading-default compatibility threshold');

// Exercise the upgrade path from a pre-028 mismatch without changing the
// disposable database state. Saved grade/outcome fields are snapshotted before
// the additive migration and must be byte-for-byte unchanged afterward.
$historicalGradeSnapshot = $pdo->query(
    "SELECT enrollment_id, final_percentage, final_gwa, retention_state,
            grade_components_json::text AS grade_components_json,
            remedial_state_json::text AS remedial_state_json
       FROM enrollments
      ORDER BY enrollment_id
      LIMIT 1"
)->fetch(PDO::FETCH_ASSOC);
$pdo->beginTransaction();
try {
    $pdo->exec(
        "UPDATE system_settings
            SET setting_value = jsonb_set(
                jsonb_set(
                    jsonb_set(setting_value, '{retention_threshold}', to_jsonb(2.75::numeric), true),
                    '{initial_trigger_grade}', to_jsonb(2.75::numeric), true
                ),
                '{initial_trigger_operator}', to_jsonb('GT'::text), true
            )
          WHERE setting_key = 'retention_policy'"
    );
    $pdo->exec(
        "UPDATE system_settings
            SET setting_value = jsonb_set(setting_value, '{retention_gwa_threshold}', to_jsonb(2.75::numeric), true)
          WHERE setting_key = 'grading_defaults'"
    );
    $pdo->exec(file_get_contents(dirname(__DIR__, 2) . '/database/migrations/028_authoritative_course_grade_threshold.sql'));
    $upgradeRetention = json_decode((string) $pdo->query(
        "SELECT setting_value FROM system_settings WHERE setting_key = 'retention_policy'"
    )->fetchColumn(), true, 512, JSON_THROW_ON_ERROR);
    $upgradeGrading = json_decode((string) $pdo->query(
        "SELECT setting_value FROM system_settings WHERE setting_key = 'grading_defaults'"
    )->fetchColumn(), true, 512, JSON_THROW_ON_ERROR);
    expect_same(2.5, (float) ($upgradeRetention['retention_threshold'] ?? 0), 'Upgrade migration repairs a mismatched canonical retention threshold');
    expect_same(2.5, (float) ($upgradeRetention['initial_trigger_grade'] ?? 0), 'Upgrade migration repairs the compatibility initial grade');
    expect_same('GTE', $upgradeRetention['initial_trigger_operator'] ?? null, 'Upgrade migration repairs the compatibility inclusive operator');
    expect_same(2.5, (float) ($upgradeGrading['retention_gwa_threshold'] ?? 0), 'Upgrade migration repairs the grading-default compatibility threshold');
    if (is_array($historicalGradeSnapshot)) {
        $historicalGradeCheckStmt = $pdo->prepare(
            "SELECT enrollment_id, final_percentage, final_gwa, retention_state,
                    grade_components_json::text AS grade_components_json,
                    remedial_state_json::text AS remedial_state_json
               FROM enrollments WHERE enrollment_id = ?"
        );
        $historicalGradeCheckStmt->execute([(int) $historicalGradeSnapshot['enrollment_id']]);
        expect_same($historicalGradeSnapshot, $historicalGradeCheckStmt->fetch(PDO::FETCH_ASSOC), 'Threshold upgrade leaves saved grades and remedial outcomes unchanged');
    }
    $pdo->rollBack();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) { $pdo->rollBack(); }
    throw $e;
}
$facultyInvitationPurposeConstraint = (string) $pdo->query(
    "SELECT pg_get_constraintdef(oid)
       FROM pg_constraint
      WHERE conrelid = 'security_tokens'::regclass
        AND conname = 'ck_security_tokens_purpose'"
)->fetchColumn();
expect_true(
    str_contains($facultyInvitationPurposeConstraint, 'faculty_invitation'),
    'Security-token purpose constraint preserves Faculty invitations'
);

// Exercise schema-readiness detection against the real disposable database by
// removing only the ledger entry, without reversing any applied schema change.
$staleMigration = '007_assessment_transmutation.sql';
$ledgerEntry = $pdo->prepare('SELECT version, applied_at FROM _schema_migrations WHERE version = ?');
$ledgerEntry->execute([$staleMigration]);
$originalLedgerRow = $ledgerEntry->fetch(PDO::FETCH_ASSOC);
expect_true(is_array($originalLedgerRow), 'Required migration ledger entry exists before stale-schema check');

$deletedLedgerEntry = false;
$staleHealth = null;
try {
    $deleteLedgerEntry = $pdo->prepare('DELETE FROM _schema_migrations WHERE version = ?');
    $deleteLedgerEntry->execute([$staleMigration]);
    $deletedLedgerEntry = $deleteLedgerEntry->rowCount() === 1;
    if (!$deletedLedgerEntry) {
        throw new RuntimeException('Unable to remove the required migration ledger entry for stale-schema testing.');
    }
    $staleHealth = health_payload();
} finally {
    if ($deletedLedgerEntry) {
        $restoreLedgerEntry = $pdo->prepare(
            'INSERT INTO _schema_migrations (version, applied_at) VALUES (?, ?)'
        );
        $restoreLedgerEntry->execute([
            $originalLedgerRow['version'],
            $originalLedgerRow['applied_at'],
        ]);
    }
}
expect_same(503, $staleHealth['statusCode'], 'Missing required migration returns HTTP 503');
expect_same('error', $staleHealth['body']['status'], 'Stale migration health status is error');
expect_same('up', $staleHealth['body']['database'], 'Stale migration keeps database connectivity up');
expect_same('schema_outdated', $staleHealth['body']['error_code'], 'Missing required migration returns schema_outdated');
expect_true(
    str_contains((string) ($staleHealth['body']['message'] ?? ''), 'migrate.ps1'),
    'Stale migration health response contains an actionable migration instruction'
);

$currentHealth = health_payload();
expect_same(200, $currentHealth['statusCode'], 'Restored migration ledger returns HTTP 200');
expect_same('ok', $currentHealth['body']['status'], 'Current migration health status is ok');
expect_same('up', $currentHealth['body']['database'], 'Current migration health reports database up');
echo "PASS: Stale and current migration-ledger health responses verified.\n";

$schemaGrant = (int) $pdo->query(
    "SELECT CASE WHEN has_schema_privilege(current_user, 'public', 'USAGE') THEN 1 ELSE 0 END"
)->fetchColumn();
expect_same(1, $schemaGrant, 'Application role has public schema usage');
$tableGrants = (int) $pdo->query(
    "SELECT CASE WHEN has_table_privilege(current_user, 'user_accounts', 'SELECT,INSERT,UPDATE,DELETE') THEN 1 ELSE 0 END"
)->fetchColumn();
expect_same(1, $tableGrants, 'Application role has runtime table privileges');

$demoPasswords = [
    'admin@bicol-u.edu.ph' => 'Admin123!',
    'faculty@bicol-u.edu.ph' => 'Faculty123!',
    'secretary@bicol-u.edu.ph' => 'Secretary123!',
    'student@bicol-u.edu.ph' => 'Student123!',
];
$demoAccounts = $pdo->query(
    "SELECT login_email, password_hash FROM user_accounts
     WHERE status = 'Active'
       AND login_email IN ('admin@bicol-u.edu.ph', 'faculty@bicol-u.edu.ph', 'secretary@bicol-u.edu.ph', 'student@bicol-u.edu.ph')"
)->fetchAll(PDO::FETCH_KEY_PAIR);
expect_same(4, count($demoAccounts), 'Manual seed exposes all documented demo accounts');
foreach ($demoPasswords as $demoEmail => $demoPassword) {
    expect_true(
        isset($demoAccounts[$demoEmail]) && password_verify($demoPassword, $demoAccounts[$demoEmail]),
        "Documented password is usable for {$demoEmail}"
    );
}

// Exercise the real Admin settings API against the disposable PostgreSQL
// stack, including persistence, client-side validation, and JSONB key merging.
[$adminLoginStatus, $adminLoginBody] = integration_http_json('/api/auth/login', '', [
    'email' => 'admin@bicol-u.edu.ph',
    'password' => $demoPasswords['admin@bicol-u.edu.ph'],
]);
expect_same(200, $adminLoginStatus, 'Admin settings integration login returns HTTP 200');
$adminAccessToken = (string) ($adminLoginBody['access_token'] ?? '');
expect_true($adminAccessToken !== '', 'Admin settings integration login returns an access token');

// 13.9: the Superadmin is its own account. Its routes are tested with $superAccessToken. The dev-seed row is reused; a database without
// it gets one here. $superSession() mints a fresh session token after a test ended the old ones (sign-out, handover, 2FA reset).
$superUserId = (int) $pdo->query("SELECT user_id FROM user_accounts WHERE role = 'superadmin'")->fetchColumn();
$superFromSeed = $superUserId !== 0; // false: this test created the row, so the dev-seed checks do not apply
if ($superUserId === 0) {
    $superInsert = $pdo->prepare("INSERT INTO user_accounts (login_email, password_hash, role, display_name, status, created_at) VALUES ('superadmin@bicol-u.edu.ph', ?, 'superadmin', 'Super Admin', 'Active', CURRENT_TIMESTAMP(6)) RETURNING user_id");
    $superInsert->execute([password_hash('Superadmin123!', PASSWORD_DEFAULT)]);
    $superUserId = (int) $superInsert->fetchColumn();
}
$superEmail = (string) $pdo->query("SELECT login_email FROM user_accounts WHERE user_id = {$superUserId}")->fetchColumn();
$superSession = static function () use ($pdo, $superUserId): string {
    $superConfig = app_config();
    $pdo->beginTransaction();
    $locked = auth_lock_user_for_session($pdo, $superUserId);
    $session = auth_create_session($pdo, $locked, '127.0.0.1', 'PostgreSQL Integration Test', null, new DateTimeImmutable('+1 hour', new DateTimeZone('UTC')));
    $pdo->commit();
    return auth_issue_access_token($locked, $session, config_key_bytes_at_least($superConfig['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY'))['token'];
};
$superAccessToken = $superSession();
[$superMeStatus] = integration_http_get_json('/api/admin/overview', $superAccessToken);
expect_same(200, $superMeStatus, 'The Superadmin session token opens the Superadmin routes');

// Owner decision 2026-09-27: Admin is restricted to its own pages and APIs.
foreach (['/api/faculty/classes', '/api/faculty/dashboard/kpis', '/api/secretary/dashboard/kpis', '/api/secretary/profile'] as $adminForbiddenPath) {
    [$adminForbiddenStatus] = integration_http_get_json($adminForbiddenPath, $adminAccessToken);
    expect_same(403, $adminForbiddenStatus, "Admin is denied {$adminForbiddenPath}");
}
[$adminSecretaryInviteStatus] = integration_http_json('/api/secretary/invite', $adminAccessToken, []);
expect_same(403, $adminSecretaryInviteStatus, 'Admin cannot issue a Secretary invitation');

// Persistent Secretary attendance-session lifecycle coverage.
[$secretaryLoginStatus, $secretaryLoginBody] = integration_http_json('/api/auth/login', '', [
    'email' => 'secretary@bicol-u.edu.ph',
    'password' => $demoPasswords['secretary@bicol-u.edu.ph'],
]);
expect_same(200, $secretaryLoginStatus, 'Secretary session integration login returns HTTP 200');
$secretaryAccessToken = (string) ($secretaryLoginBody['access_token'] ?? '');
expect_true($secretaryAccessToken !== '', 'Secretary session integration login returns an access token');
[$secretaryMeStatus, $secretaryMeBody] = integration_http_get_json('/api/auth/me', $secretaryAccessToken);
expect_same(200, $secretaryMeStatus, 'Secretary /api/auth/me returns HTTP 200');
expect_same(24, $secretaryMeBody['student']['student_id'] ?? null, 'Secretary /api/auth/me exposes the linked Student identity for Student View (BIO-010)');
[$themeSaveStatus, $themeSaveBody] = integration_http_json('/api/auth/theme', $secretaryAccessToken, ['theme' => 'dark']);
expect_same(200, $themeSaveStatus, 'Theme preference save returns HTTP 200');
expect_same('dark', $themeSaveBody['theme'] ?? null, 'Theme preference save echoes the stored theme');
[, $themeMeBody] = integration_http_get_json('/api/auth/me', $secretaryAccessToken);
expect_same('dark', $themeMeBody['theme'] ?? null, 'Saved theme preference is returned by /api/auth/me');
[$themeInvalidStatus] = integration_http_json('/api/auth/theme', $secretaryAccessToken, ['theme' => 'purple']);
expect_same(422, $themeInvalidStatus, 'Invalid theme preference is rejected');
[$themeAnonStatus] = integration_http_json('/api/auth/theme', '', ['theme' => 'light']);
expect_same(401, $themeAnonStatus, 'Theme preference save requires authentication');
integration_http_json('/api/auth/theme', $secretaryAccessToken, ['theme' => 'light']);

$secretaryClassStmt = $pdo->prepare(
    "SELECT cs_id
     FROM class_sections
     WHERE secretary_user_id = (
         SELECT user_id FROM user_accounts WHERE login_email = 'secretary@bicol-u.edu.ph'
     )
       AND status = 'Active'
     ORDER BY cs_id
     LIMIT 1"
);
$secretaryClassStmt->execute();
$secretarySessionClassId = (int) $secretaryClassStmt->fetchColumn();
expect_true($secretarySessionClassId > 0, 'Seeded Secretary has an active assigned class for session tests');

$sessionConfig = app_config();
$sessionNowUtc = new DateTimeImmutable('now', new DateTimeZone('UTC'));
$sessionLocalTimezone = new DateTimeZone($sessionConfig['app']['operational_timezone']);
$sessionNowLocal = $sessionNowUtc->setTimezone($sessionLocalTimezone);
$sessionDate = app_local_date($sessionConfig, $sessionNowUtc);
$sessionMinuteOfDay = (int) $sessionNowLocal->format('H') * 60 + (int) $sessionNowLocal->format('i');
// ATT-001: a session lasts at most 12 hours, so it opens a minute ago and ends 11 h 59 min after that.
$sessionOpenMinute = min(max($sessionMinuteOfDay - 1, 0), 23 * 60 + 50);
$sessionOpeningTime = sprintf('%02d:%02d', intdiv($sessionOpenMinute, 60), $sessionOpenMinute % 60);
$sessionClassEnd = sprintf('%02d:%02d', intdiv(($sessionOpenMinute + 719) % 1440, 60), ($sessionOpenMinute + 719) % 60);
if ($sessionMinuteOfDay <= 21 * 60) {
    $sessionPresentCutoff = $sessionNowLocal->modify('+1 hour')->format('H:i');
    $sessionLateCutoff = $sessionNowLocal->modify('+2 hours')->format('H:i');
} else {
    // Keep both cutoffs and the class end on the session date late in the day.
    $sessionPresentCutoff = '23:56';
    $sessionLateCutoff = '23:58';
}
[$activeBeforeStatus, $activeBeforeBody] = integration_http_get_json(
    '/api/secretary/attendance/session/active?csId=' . $secretarySessionClassId,
    $secretaryAccessToken
);
expect_same(200, $activeBeforeStatus, 'Secretary active-session lookup returns HTTP 200 when no session exists');
expect_same(null, $activeBeforeBody['activeSession'] ?? null, 'Secretary active-session lookup returns null when no session exists');

$sessionCode = 'INTEGRATION-SESSION-' . strtoupper(bin2hex(random_bytes(4)));
[$startSessionStatus, $startSessionBody] = integration_http_json('/api/secretary/attendance/session', $secretaryAccessToken, [
    'classEndTime' => $sessionClassEnd,
    'csId' => $secretarySessionClassId,
    'sessionDate' => $sessionDate,
    'sessionCode' => $sessionCode,
    'room' => 'Integration Attendance Room',
    'biometricRequired' => true,
    'openingTime' => $sessionOpeningTime,
    'presentCutoff' => $sessionPresentCutoff,
    'lateCutoff' => $sessionLateCutoff,
    'geofenceEnabled' => true,
    'geofenceLatitude' => 13.1436,
    'geofenceLongitude' => 123.7438,
]);
expect_same(201, $startSessionStatus, 'Authorized Secretary can start an attendance session');
$startedSession = $startSessionBody['session'] ?? [];
$attendanceSessionId = (int) ($startedSession['sessionId'] ?? 0);
expect_true($attendanceSessionId > 0, 'Started attendance session returns an authoritative database ID');
expect_same($sessionCode, $startedSession['sessionCode'] ?? null, 'Started attendance session preserves the server-persisted session code');
expect_same('active', $startedSession['status'] ?? null, 'Started attendance session returns active status');
expect_same((string) $secretarySessionClassId, (string) ($startedSession['classId'] ?? ''), 'Started attendance session is tied to the requested class section');

$sessionRowStmt = $pdo->prepare(
    'SELECT session_id, cs_id, secretary_user_id, session_date, session_code, status,
            ended_at, geofence_enabled, geofence_latitude, geofence_longitude,
            geofence_radius_meters, biometric_required
       FROM attendance_sessions
      WHERE session_id = ?'
);
$sessionRowStmt->execute([$attendanceSessionId]);
$sessionRow = $sessionRowStmt->fetch(PDO::FETCH_ASSOC);
expect_true(is_array($sessionRow), 'Started attendance session persists in PostgreSQL');
expect_same((string) $secretarySessionClassId, (string) ($sessionRow['cs_id'] ?? ''), 'Persisted session retains its class section');
expect_same($sessionCode, $sessionRow['session_code'] ?? null, 'Persisted session retains its session code');
expect_same('active', $sessionRow['status'] ?? null, 'Persisted session status is active');
expect_same(null, $sessionRow['ended_at'] ?? null, 'Persisted active session has no end timestamp');
expect_same('100.00', $sessionRow['geofence_radius_meters'] ?? null, 'Biometric geofencing defaults to a 100-meter radius');

[$activeSessionStatus, $activeSessionBody] = integration_http_get_json(
    '/api/secretary/attendance/session/active?csId=' . $secretarySessionClassId,
    $secretaryAccessToken
);
expect_same(200, $activeSessionStatus, 'Secretary active-session lookup returns HTTP 200 for an active session');
expect_same((string) $attendanceSessionId, (string) ($activeSessionBody['activeSession']['sessionId'] ?? ''), 'Active-session lookup returns the authoritative session ID');
expect_same($sessionCode, $activeSessionBody['activeSession']['sessionCode'] ?? null, 'Active-session lookup returns the persisted session code');

[$duplicateSessionStatus, $duplicateSessionBody] = integration_http_json('/api/secretary/attendance/session', $secretaryAccessToken, [
    'classEndTime' => $sessionClassEnd,
    'csId' => $secretarySessionClassId,
    'room' => 'Integration Room',
    'sessionDate' => $sessionDate,
    'sessionCode' => $sessionCode . '-DUPLICATE',
    'openingTime' => $sessionOpeningTime,
    'presentCutoff' => $sessionPresentCutoff,
    'lateCutoff' => $sessionLateCutoff,
]);
expect_same(409, $duplicateSessionStatus, 'Second active session for the same class is rejected');
expect_same('error', $duplicateSessionBody['status'] ?? null, 'Duplicate active session returns the standard error payload');

$futureDate = $sessionNowUtc->setTimezone($sessionLocalTimezone)->modify('+1 day')->format('Y-m-d');
[$futureSessionStatus, $futureSessionBody] = integration_http_json('/api/secretary/attendance/session', $secretaryAccessToken, [
    'classEndTime' => $sessionClassEnd,
    'csId' => $secretarySessionClassId,
    'room' => 'Integration Room',
    'sessionDate' => $futureDate,
]);
expect_same(422, $futureSessionStatus, 'A future session without opening times is rejected server-side');
expect_same('VALIDATION_ERROR', $futureSessionBody['code'] ?? null, 'Future attendance session date uses the validation error contract');

$unassignedClassStmt = $pdo->prepare(
    "SELECT cs_id
     FROM class_sections
     WHERE cs_id <> ? AND secretary_user_id IS NULL AND status = 'Active'
     ORDER BY cs_id
     LIMIT 1"
);
$unassignedClassStmt->execute([$secretarySessionClassId]);
$unassignedClassId = (int) $unassignedClassStmt->fetchColumn();
expect_true($unassignedClassId > 0, 'Integration fixture exposes an unassigned class for authorization testing');
[$unassignedSessionStatus] = integration_http_json('/api/secretary/attendance/session', $secretaryAccessToken, [
    'classEndTime' => $sessionClassEnd,
    'csId' => $unassignedClassId,
    'room' => 'Integration Room',
    'sessionDate' => $sessionDate,
    'openingTime' => $sessionOpeningTime,
    'presentCutoff' => $sessionPresentCutoff,
    'lateCutoff' => $sessionLateCutoff,
]);
expect_same(403, $unassignedSessionStatus, 'Secretary cannot start a session for an unassigned class');

[$invalidSectionStatus] = integration_http_json('/api/secretary/attendance/session', $secretaryAccessToken, [
    'classEndTime' => $sessionClassEnd,
    'csId' => 999999,
    'room' => 'Integration Room',
    'sessionDate' => $sessionDate,
    'openingTime' => $sessionOpeningTime,
    'presentCutoff' => $sessionPresentCutoff,
    'lateCutoff' => $sessionLateCutoff,
]);
expect_same(403, $invalidSectionStatus, 'Secretary cannot start a session for an invalid or unauthorized class section');

$sessionEnrollmentStmt = $pdo->prepare(
    'SELECT enrollment_id FROM enrollments WHERE cs_id = ? ORDER BY enrollment_id LIMIT 1'
);
$sessionEnrollmentStmt->execute([$secretarySessionClassId]);
$sessionEnrollmentId = (int) $sessionEnrollmentStmt->fetchColumn();
expect_true($sessionEnrollmentId > 0, 'Assigned Secretary class has an enrollment for attendance-linkage testing');

$sessionAttendanceStmt = $pdo->prepare(
    "INSERT INTO attendance_records
        (enrollment_id, attendance_session_id, session_date, session_code, status, verification_method, secretary_user_id)
     VALUES (?, ?, ?, ?, 'present', 'integration_fixture',
             (SELECT secretary_user_id FROM class_sections WHERE cs_id = ?))
     RETURNING record_id"
);
$sessionAttendanceStmt->execute([
    $sessionEnrollmentId,
    $attendanceSessionId,
    $sessionDate,
    $sessionCode,
    $secretarySessionClassId,
]);
$sessionAttendanceRecordId = (int) $sessionAttendanceStmt->fetchColumn();
expect_true($sessionAttendanceRecordId > 0, 'Attendance record can reference the persistent session');

$linkedAttendanceStmt = $pdo->prepare(
    'SELECT attendance_session_id FROM attendance_records WHERE record_id = ?'
);
$linkedAttendanceStmt->execute([$sessionAttendanceRecordId]);
expect_same((string) $attendanceSessionId, (string) $linkedAttendanceStmt->fetchColumn(), 'Attendance record preserves the session foreign-key linkage');

$invalidForeignKeyRejected = false;
try {
    $invalidSessionAttendanceStmt = $pdo->prepare(
        "INSERT INTO attendance_records (enrollment_id, attendance_session_id, session_date, session_code, status)
         VALUES (?, 999999, ?, ?, 'present')"
    );
    $invalidSessionAttendanceStmt->execute([$sessionEnrollmentId, $sessionDate, $sessionCode . '-INVALID']);
} catch (PDOException $e) {
    $invalidForeignKeyRejected = ($e->errorInfo[0] ?? (string) $e->getCode()) === '23503';
}
expect_true($invalidForeignKeyRejected, 'Invalid attendance-session foreign keys are rejected by PostgreSQL');

$crossClassEnrollmentStmt = $pdo->prepare(
    'SELECT enrollment_id FROM enrollments WHERE cs_id <> ? ORDER BY enrollment_id LIMIT 1'
);
$crossClassEnrollmentStmt->execute([$secretarySessionClassId]);
$crossClassEnrollmentId = (int) $crossClassEnrollmentStmt->fetchColumn();
expect_true($crossClassEnrollmentId > 0, 'A cross-class enrollment fixture exists for attendance ownership validation');

$crossClassEnrollmentRejected = false;
try {
    $crossClassEnrollmentUpdate = $pdo->prepare(
        'UPDATE attendance_records SET enrollment_id = ? WHERE record_id = ?'
    );
    $crossClassEnrollmentUpdate->execute([$crossClassEnrollmentId, $sessionAttendanceRecordId]);
} catch (PDOException $e) {
    $crossClassEnrollmentRejected = ($e->errorInfo[0] ?? (string) $e->getCode()) === 'P0001'
        && str_contains($e->getMessage(), 'does not belong to its attendance session class');
}
expect_true($crossClassEnrollmentRejected, 'Linked attendance cannot be reassigned to an enrollment from another class');

[$endSessionStatus, $endSessionBody] = integration_http_json('/api/secretary/attendance/session/end', $secretaryAccessToken, [
    'sessionId' => (string) $attendanceSessionId,
]);
expect_same(200, $endSessionStatus, 'Authorized Secretary can end an active attendance session');
expect_same('ended', $endSessionBody['session']['status'] ?? null, 'Ended session response reports ended status');
expect_true(($endSessionBody['session']['endedAt'] ?? null) !== null, 'Ended session response includes an authoritative end timestamp');

$sessionRowStmt->execute([$attendanceSessionId]);
$endedSessionRow = $sessionRowStmt->fetch(PDO::FETCH_ASSOC);
expect_same('ended', $endedSessionRow['status'] ?? null, 'Ended session persists ended status in PostgreSQL');
expect_true(($endedSessionRow['ended_at'] ?? null) !== null, 'Ended session persists its end timestamp');

[$activeAfterEndStatus, $activeAfterEndBody] = integration_http_get_json(
    '/api/secretary/attendance/session/active?csId=' . $secretarySessionClassId,
    $secretaryAccessToken
);
expect_same(200, $activeAfterEndStatus, 'Active-session lookup remains available after ending a session');
expect_same(null, $activeAfterEndBody['activeSession'] ?? null, 'Ended session no longer appears as active');

[$repeatEndStatus] = integration_http_json('/api/secretary/attendance/session/end', $secretaryAccessToken, [
    'sessionId' => (string) $attendanceSessionId,
]);
expect_same(409, $repeatEndStatus, 'Ending an already-ended session returns a conflict');

[$geofenceNoLocationStatus, $geofenceNoLocationBody] = integration_http_json('/api/secretary/attendance/session', $secretaryAccessToken, [
    'classEndTime' => $sessionClassEnd,
    'csId' => $secretarySessionClassId,
    'room' => 'Integration Room',
    'sessionDate' => $sessionDate,
    'geofenceEnabled' => true,
    'openingTime' => $sessionOpeningTime,
    'presentCutoff' => $sessionPresentCutoff,
    'lateCutoff' => $sessionLateCutoff,
]);
expect_same(422, $geofenceNoLocationStatus, 'Secretary cannot start a geofenced session without a session location');
expect_same('geofenceLatitude', $geofenceNoLocationBody['errors'][0]['field'] ?? null, 'Missing geofence location is reported on geofenceLatitude');

[$secretaryAttendanceStatus, $secretaryAttendanceBody] = integration_http_get_json('/api/secretary/attendance', $secretaryAccessToken);
expect_same(200, $secretaryAttendanceStatus, 'Secretary attendance reads remain available after session linkage');
$linkedAttendanceRows = array_values(array_filter(
    $secretaryAttendanceBody['records'] ?? [],
    static fn(array $record): bool => (string) ($record['id'] ?? '') === (string) $sessionAttendanceRecordId,
));
expect_same(1, count($linkedAttendanceRows), 'Secretary attendance reads return the linked attendance record');
expect_same((string) $attendanceSessionId, $linkedAttendanceRows[0]['attendanceSessionId'] ?? null, 'Secretary attendance reads expose the session linkage');
expect_true(
    array_key_exists('firstName', $linkedAttendanceRows[0])
    && array_key_exists('middleName', $linkedAttendanceRows[0])
    && array_key_exists('lastName', $linkedAttendanceRows[0])
    && is_string($linkedAttendanceRows[0]['firstName']) && $linkedAttendanceRows[0]['firstName'] !== ''
    && is_string($linkedAttendanceRows[0]['lastName']) && $linkedAttendanceRows[0]['lastName'] !== '',
    'Secretary attendance reads expose structured firstName, middleName, and lastName'
);

$sessionAuditStmt = $pdo->prepare(
    "SELECT action_code, target_type, target_id, scope_cs_id
     FROM audit_events
     WHERE target_type = 'attendance_session' AND target_id = ?
     ORDER BY sequence_number"
);
$sessionAuditStmt->execute([(string) $attendanceSessionId]);
$sessionAuditRows = $sessionAuditStmt->fetchAll(PDO::FETCH_ASSOC);
expect_same(2, count($sessionAuditRows), 'Session start and end each create an audit event');
expect_same('attendance_session_started', $sessionAuditRows[0]['action_code'] ?? null, 'Session start audit action is recorded');
expect_same('attendance_session_ended', $sessionAuditRows[1]['action_code'] ?? null, 'Session end audit action is recorded');
expect_same((string) $secretarySessionClassId, (string) ($sessionAuditRows[0]['scope_cs_id'] ?? ''), 'Session audit is scoped to the assigned class section');
[$secretaryKpiStatus, $secretaryKpiBody] = integration_http_get_json('/api/secretary/dashboard/kpis', $secretaryAccessToken);
expect_same(200, $secretaryKpiStatus, 'Secretary KPI read returns HTTP 200');
$secretaryAssignedBefore = count($secretaryKpiBody['assignedClasses'] ?? []);
foreach ($secretaryKpiBody['assignedClasses'] ?? [] as $assignedClass) {
    $expectedEnrolled = (int) $pdo->query("SELECT COUNT(DISTINCT student_id) FROM enrollments WHERE LOWER(status) = 'active' AND cs_id = " . (int) $assignedClass['classId'])->fetchColumn();
    expect_same($expectedEnrolled, $assignedClass['enrolledCount'] ?? null, 'Secretary KPI reports each assigned section\'s active enrollment count');
}
$secretaryFixtureUserId = (int) $pdo->query("SELECT user_id FROM user_accounts WHERE login_email = 'secretary@bicol-u.edu.ph'")->fetchColumn();
$secretarySecondClassCourseId = (int) $pdo->query('SELECT course_id FROM class_sections WHERE cs_id = ' . $secretarySessionClassId)->fetchColumn();
$secretarySecondClassInsert = $pdo->prepare(
    "INSERT INTO class_sections
        (cs_name, course_id, instructor_user_id, secretary_user_id, semester, school_year, year_level,
         lab_room, lec_room, block, status, term_code, created_at)
     VALUES (?, ?, (SELECT instructor_user_id FROM class_sections WHERE cs_id = ?), ?, '1ST', '2026-2027', 2,
             'Secretary Second Lab', 'Secretary Second Lecture', 'Z', 'Active', '2026-2027-1ST', CURRENT_TIMESTAMP(6))
     RETURNING cs_id"
);
$secretarySecondClassInsert->execute([
    'Secretary Second Section ' . strtoupper(bin2hex(random_bytes(3))),
    $secretarySecondClassCourseId,
    $secretarySessionClassId,
    $secretaryFixtureUserId,
]);
$secretarySecondClassId = (int) $secretarySecondClassInsert->fetchColumn();
[$secretaryMultiKpiStatus, $secretaryMultiKpiBody] = integration_http_get_json('/api/secretary/dashboard/kpis', $secretaryAccessToken);
expect_same(200, $secretaryMultiKpiStatus, 'Secretary KPI read remains available with multiple assigned sections');
expect_same($secretaryAssignedBefore + 1, count($secretaryMultiKpiBody['assignedClasses'] ?? []), 'Secretary KPI response returns every assigned class section');
[$secretarySelectedKpiStatus, $secretarySelectedKpiBody] = integration_http_get_json('/api/secretary/dashboard/kpis?csId=' . $secretarySecondClassId, $secretaryAccessToken);
expect_same(200, $secretarySelectedKpiStatus, 'Secretary KPI read accepts an assigned class selector');
expect_same((string) $secretarySecondClassId, (string) ($secretarySelectedKpiBody['assignedClass']['classId'] ?? ''), 'Secretary KPI read selects the requested assigned class');
[$secretaryActivityStatus, $secretaryActivityBody] = integration_http_get_json('/api/secretary/activity', $secretaryAccessToken);
expect_same(200, $secretaryActivityStatus, 'Secretary activity read returns HTTP 200');
$secretarySessionActivity = array_values(array_filter(
    $secretaryActivityBody['entries'] ?? [],
    static fn(array $event): bool => ($event['what'] ?? null) === 'Attendance session created'
        && str_contains((string) ($event['record'] ?? ''), $sessionCode)
));
expect_true(count($secretarySessionActivity) >= 1, 'Secretary activity is scoped to the authenticated Secretary and includes its session event');
[$facultyActivityDeniedStatus] = integration_http_get_json('/api/faculty/activity', $secretaryAccessToken);
expect_same(403, $facultyActivityDeniedStatus, 'Secretary cannot read the Faculty activity endpoint');
[$facultyActivityLoginStatus, $facultyActivityLoginBody] = integration_http_json('/api/auth/login', '', [
    'email' => 'faculty@bicol-u.edu.ph',
    'password' => $demoPasswords['faculty@bicol-u.edu.ph'],
]);
expect_same(200, $facultyActivityLoginStatus, 'Faculty activity integration login returns HTTP 200');
$facultyActivityAccessToken = (string) ($facultyActivityLoginBody['access_token'] ?? '');
expect_true($facultyActivityAccessToken !== '', 'Faculty activity integration login returns an access token');
[$facultyActivityStatus, $facultyActivityBody] = integration_http_get_json('/api/faculty/activity', $facultyActivityAccessToken);
expect_same(200, $facultyActivityStatus, 'Faculty activity read returns HTTP 200');
$facultyScopedSessionActivity = array_values(array_filter(
    $facultyActivityBody['entries'] ?? [],
    static fn(array $event): bool => ($event['what'] ?? null) === 'Attendance session created'
        && str_contains((string) ($event['record'] ?? ''), $sessionCode)
));
expect_same(0, count($facultyScopedSessionActivity), 'My Activity leaves out the Secretary\'s session events in the Faculty member\'s class');
expect_same([], array_values(array_filter($facultyActivityBody['entries'] ?? [], static fn(array $event): bool => ($event['who']['role'] ?? '') !== 'faculty')), 'My Activity contains only the Faculty member\'s own actions');
[$facultyActivityRefreshStatus, $facultyActivityRefreshBody] = integration_http_get_json('/api/faculty/activity', $facultyActivityAccessToken);
expect_same(200, $facultyActivityRefreshStatus, 'Faculty activity refresh remains available');
if (($facultyActivityBody['entries'] ?? []) !== []) {
    expect_same(
        $facultyActivityBody['entries'][0]['id'] ?? null,
        $facultyActivityRefreshBody['entries'][0]['id'] ?? null,
        'Faculty activity refresh returns the same authoritative latest event'
    );
}
[$secretaryFilteredStatus, $secretaryFilteredBody] = integration_http_get_json(
    '/api/secretary/attendance?date=' . rawurlencode($sessionDate) . '&csId=' . $secretarySessionClassId . '&sessionId=' . $attendanceSessionId,
    $secretaryAccessToken
);
expect_same(200, $secretaryFilteredStatus, 'Secretary attendance accepts date, class, and session filters');
expect_same(1, count($secretaryFilteredBody['sessions'] ?? []), 'Secretary attendance returns only the selected session');
$secretaryFilteredRecords = $secretaryFilteredBody['records'] ?? [];
expect_true(count($secretaryFilteredRecords) >= 1, 'Secretary attendance returns records persisted for the selected session');
foreach ($secretaryFilteredRecords as $secretaryFilteredRecord) {
    expect_same((string) $attendanceSessionId, (string) ($secretaryFilteredRecord['attendanceSessionId'] ?? ''), 'Secretary attendance records preserve the selected session linkage');
}
$secondSessionCode = 'INTEGRATION-SESSION-OLDER-' . strtoupper(bin2hex(random_bytes(4)));
[$secondSessionStartStatus, $secondSessionStartBody] = integration_http_json('/api/secretary/attendance/session', $secretaryAccessToken, [
    'classEndTime' => $sessionClassEnd,
    'csId' => $secretarySessionClassId,
    'sessionDate' => $sessionDate,
    'sessionCode' => $secondSessionCode,
    'room' => 'Integration Older Session Room',
    'biometricRequired' => true,
    'openingTime' => $sessionOpeningTime,
    'presentCutoff' => $sessionPresentCutoff,
    'lateCutoff' => $sessionLateCutoff,
    'geofenceEnabled' => true,
    'geofenceLatitude' => 13.1436,
    'geofenceLongitude' => 123.7438,
]);
expect_same(201, $secondSessionStartStatus, 'Secretary can start a later session for older-record override coverage');
$secondAttendanceSessionId = (int) ($secondSessionStartBody['session']['sessionId'] ?? 0);
expect_true($secondAttendanceSessionId > $attendanceSessionId, 'Later Secretary session receives a higher database ID');
[$secondSessionEndStatus] = integration_http_json('/api/secretary/attendance/session/end', $secretaryAccessToken, [
    'sessionId' => (string) $secondAttendanceSessionId,
]);
expect_same(200, $secondSessionEndStatus, 'Secretary can end the later session before older-record override');
$sessionStudentStmt = $pdo->prepare(
    'SELECT s.student_id FROM enrollments e JOIN students s ON s.student_id = e.student_id WHERE e.enrollment_id = ?'
);
$sessionStudentStmt->execute([$sessionEnrollmentId]);
$sessionStudentId = (int) $sessionStudentStmt->fetchColumn();
[$olderOverrideStatus] = integration_http_json('/api/secretary/attendance/override', $secretaryAccessToken, [
    'studentId' => (string) $sessionStudentId,
    'sessionId' => (string) $attendanceSessionId,
    'status' => 'late',
    'reason' => 'Correct older linked session',
]);
expect_same(201, $olderOverrideStatus, 'Secretary override selects an older session when recordId is omitted and creates a request');
$olderOverrideRowStmt = $pdo->prepare(
    'SELECT status FROM attendance_records WHERE enrollment_id = ? AND attendance_session_id = ? ORDER BY record_id DESC LIMIT 1'
);
$olderOverrideRowStmt->execute([$sessionEnrollmentId, $attendanceSessionId]);
expect_true($olderOverrideRowStmt->fetchColumn() !== 'late', 'A pending Secretary request leaves the older session record unchanged');
$olderRequestStmt = $pdo->prepare("SELECT request_id FROM attendance_excused_requests WHERE enrollment_id = ? AND attendance_session_id = ? AND status = 'pending'");
$olderRequestStmt->execute([$sessionEnrollmentId, $attendanceSessionId]);
[$olderApproveStatus] = integration_http_json('/api/faculty/excused-requests/decide', $facultyActivityAccessToken, ['requestId' => (string) $olderRequestStmt->fetchColumn(), 'decision' => 'approve']);
expect_same(200, $olderApproveStatus, 'Faculty approve the older-session request');
$olderOverrideRowStmt->execute([$sessionEnrollmentId, $attendanceSessionId]);
expect_same('late', $olderOverrideRowStmt->fetchColumn(), 'Older Secretary session record receives the approved request');
$secretaryCorrectionMethodStmt = $pdo->prepare('SELECT verification_method FROM attendance_records WHERE record_id = ?');
$secretaryCorrectionMethodStmt->execute([$sessionAttendanceRecordId]);
expect_same('secretary_approved', $secretaryCorrectionMethodStmt->fetchColumn(), 'An approved Secretary request marks the record Secretary (approved by Faculty)');
$secretaryCorrectionStmt = $pdo->prepare(
    "SELECT previous_status, new_status, corrected_by_role FROM attendance_record_corrections
      WHERE record_id = ? ORDER BY correction_id DESC LIMIT 1"
);
$secretaryCorrectionStmt->execute([$sessionAttendanceRecordId]);
$secretaryCorrection = $secretaryCorrectionStmt->fetch(PDO::FETCH_ASSOC);
expect_same('late', $secretaryCorrection['new_status'] ?? null, 'Secretary correction is kept in the correction history');
expect_same('faculty', $secretaryCorrection['corrected_by_role'] ?? null, 'The approved request is a Faculty correction in the history');

// A student with no record for a session can be recorded manually by the Secretary.
$lateEnrollStudentStmt = $pdo->prepare(
    "INSERT INTO students (student_number, first_name, last_name, bu_email, status)
     VALUES (?, 'Late', 'Enrollee', ?, 'active') RETURNING student_id"
);
$lateEnrollSuffix = strtoupper(bin2hex(random_bytes(3)));
$lateEnrollStudentStmt->execute(['LATE-' . $lateEnrollSuffix, 'late-enrollee-' . strtolower($lateEnrollSuffix) . '@bicol-u.edu.ph']);
$lateEnrollStudentId = (int) $lateEnrollStudentStmt->fetchColumn();
$pdo->prepare("INSERT INTO enrollments (student_id, cs_id, status) VALUES (?, ?, 'Active')")->execute([$lateEnrollStudentId, $secretarySessionClassId]);
[$missingListStatus, $missingListBody] = integration_http_get_json(
    '/api/secretary/attendance?sessionId=' . $secondAttendanceSessionId,
    $secretaryAccessToken
);
expect_same(200, $missingListStatus, 'Secretary session attendance list loads');
$missingRows = array_values(array_filter(
    $missingListBody['records'] ?? [],
    static fn(array $row): bool => ($row['studentId'] ?? null) === (string) $lateEnrollStudentId,
));
expect_same('not_recorded', $missingRows[0]['status'] ?? null, 'A student without a record is listed as not recorded');
[$manualCreateStatus, $manualCreateBody] = integration_http_json('/api/secretary/attendance/override', $secretaryAccessToken, [
    'studentId' => (string) $lateEnrollStudentId,
    'sessionId' => (string) $secondAttendanceSessionId,
    'status' => 'present',
    'reason' => 'Enrolled late; present in class',
]);
expect_same(201, $manualCreateStatus, 'A Secretary first mark for a student with no record creates a request');
expect_same('present', $manualCreateBody['requestedStatus'] ?? null, 'The request response names the requested status');
$manualRequestId = (string) ($manualCreateBody['requestId'] ?? '');
$manualNoRecordStmt = $pdo->prepare('SELECT COUNT(*) FROM attendance_records WHERE enrollment_id = ? AND attendance_session_id = ?');
$manualNoRecordStmt->execute([(int) $pdo->query("SELECT enrollment_id FROM enrollments WHERE student_id = {$lateEnrollStudentId} AND cs_id = {$secretarySessionClassId}")->fetchColumn(), $secondAttendanceSessionId]);
expect_same(0, (int) $manualNoRecordStmt->fetchColumn(), 'A pending first-mark request creates no attendance record');
[$manualDuplicateStatus, $manualDuplicateBody] = integration_http_json('/api/secretary/attendance/override', $secretaryAccessToken, [
    'studentId' => (string) $lateEnrollStudentId, 'sessionId' => (string) $secondAttendanceSessionId, 'status' => 'late',
]);
expect_same(409, $manualDuplicateStatus, 'A second pending request for the same student and session is refused');
expect_true(str_contains((string) ($manualDuplicateBody['message'] ?? ''), 'already waiting'), 'The duplicate refusal names the waiting request');
[$manualCancelStatus] = integration_http_method_json('DELETE', '/api/secretary/excused-requests/' . $manualRequestId, $secretaryAccessToken, []);
expect_same(200, $manualCancelStatus, 'The Secretary cancels their pending request');
$manualCancelStmt = $pdo->prepare('SELECT status FROM attendance_excused_requests WHERE request_id = ?');
$manualCancelStmt->execute([(int) $manualRequestId]);
expect_same('cancelled', $manualCancelStmt->fetchColumn(), 'A cancelled request is stored as cancelled');
[$manualRecancelStatus] = integration_http_method_json('DELETE', '/api/secretary/excused-requests/' . $manualRequestId, $secretaryAccessToken, []);
expect_same(409, $manualRecancelStatus, 'A cancelled request cannot be cancelled again');
[$manualCreateStatus, $manualCreateBody] = integration_http_json('/api/secretary/attendance/override', $secretaryAccessToken, [
    'studentId' => (string) $lateEnrollStudentId, 'sessionId' => (string) $secondAttendanceSessionId, 'status' => 'present',
    'reason' => 'Enrolled late; present in class',
]);
expect_same(201, $manualCreateStatus, 'The Secretary sends a new request after cancelling');
$manualRequestId = (string) ($manualCreateBody['requestId'] ?? '');
[$manualOtherFacultyStatus] = integration_http_json('/api/faculty/excused-requests/decide', $secretaryAccessToken, ['requestId' => $manualRequestId, 'decision' => 'approve']);
expect_same(403, $manualOtherFacultyStatus, 'The Secretary cannot decide the request');
[$manualApproveStatus, $manualApproveBody] = integration_http_json('/api/faculty/excused-requests/decide', $facultyActivityAccessToken, ['requestIds' => [$manualRequestId], 'decision' => 'approve']);
expect_same(200, $manualApproveStatus, 'Faculty approve the first-mark request');
$manualCreatedStmt = $pdo->prepare(
    "SELECT r.attendance_session_id, r.status, r.verification_method, r.time_recorded = xr.requested_at AS same_time, r.secretary_user_id = xr.requested_by_user_id AS same_secretary
       FROM attendance_records r JOIN attendance_excused_requests xr ON xr.record_id = r.record_id WHERE xr.request_id = ?"
);
$manualCreatedStmt->execute([(int) $manualRequestId]);
$manualCreated = $manualCreatedStmt->fetch(PDO::FETCH_ASSOC);
expect_same(
    [(string) $secondAttendanceSessionId, 'present', 'secretary_approved'],
    [(string) ($manualCreated['attendance_session_id'] ?? ''), $manualCreated['status'] ?? null, $manualCreated['verification_method'] ?? null],
    'The approved record is linked to the session and marked Secretary (approved by Faculty)'
);
expect_true(($manualCreated['same_time'] ?? false) === true && ($manualCreated['same_secretary'] ?? false) === true, 'The approved record keeps the request time and the requesting Secretary');
[$attendanceActivityStatus, $attendanceActivityBody] = integration_http_get_json('/api/faculty/attendance-activity', $facultyActivityAccessToken);
expect_same(200, $attendanceActivityStatus, 'Class Attendance Activity loads for the class Faculty member');
$secretaryCorrectionRows = array_values(array_filter(
    $attendanceActivityBody['activity'] ?? [],
    static fn(array $row): bool => str_contains((string) ($row['reason'] ?? ''), 'Correct older linked session'),
));
expect_same('late', $secretaryCorrectionRows[0]['newStatus'] ?? null, 'Class Attendance Activity shows the Secretary correction with its new status');
expect_true(($secretaryCorrectionRows[0]['previousStatus'] ?? null) !== null && ($secretaryCorrectionRows[0]['studentName'] ?? null) !== null && ($secretaryCorrectionRows[0]['className'] ?? null) !== null, 'The correction row names the old status, student and section');
$manualActivityRows = array_values(array_filter(
    $attendanceActivityBody['activity'] ?? [],
    static fn(array $row): bool => str_contains((string) ($row['reason'] ?? ''), 'Enrolled late; present in class'),
));
expect_same([null, 'present', 'secretary'], [array_key_exists('previousStatus', $manualActivityRows[0] ?? []) ? $manualActivityRows[0]['previousStatus'] : 'missing', $manualActivityRows[0]['newStatus'] ?? null, $manualActivityRows[0]['actorRole'] ?? null], 'A manual Secretary record appears with no previous status');
[$attendanceActivityDeniedStatus] = integration_http_get_json('/api/faculty/attendance-activity', $secretaryAccessToken);
expect_same(403, $attendanceActivityDeniedStatus, 'Secretary cannot read the Faculty Class Attendance Activity endpoint');
// A revoked session is view-only for Secretary and Faculty attendance writes, and its records stay out of the day view.
$revokedViewOwners = $pdo->prepare('SELECT secretary_user_id, instructor_user_id FROM class_sections WHERE cs_id = ?');
$revokedViewOwners->execute([$secretarySessionClassId]);
$revokedViewOwner = $revokedViewOwners->fetch(PDO::FETCH_ASSOC);
$revokedViewSessionStmt = $pdo->prepare(
    "INSERT INTO attendance_sessions (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status, ended_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, 'revoked', CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6))
     RETURNING session_id"
);
$revokedViewCode = 'REVOKED-VIEW-' . strtoupper(bin2hex(random_bytes(4)));
$revokedViewSessionStmt->execute([
    $secretarySessionClassId, (int) $revokedViewOwner['secretary_user_id'], (int) $revokedViewOwner['secretary_user_id'],
    $sessionDate, $revokedViewCode,
]);
$revokedViewSessionId = (int) $revokedViewSessionStmt->fetchColumn();
$revokedViewRecordStmt = $pdo->prepare(
    "INSERT INTO attendance_records (enrollment_id, attendance_session_id, session_date, session_code, status, verification_method, time_recorded)
     VALUES (?, ?, ?, ?, 'present', 'integration_fixture', CURRENT_TIMESTAMP(6))
     RETURNING record_id"
);
$revokedViewRecordStmt->execute([$sessionEnrollmentId, $revokedViewSessionId, $sessionDate, $revokedViewCode]);
$revokedViewRecordId = (int) $revokedViewRecordStmt->fetchColumn();
$revokedViewEnrollmentStmt = $pdo->prepare('SELECT enrollment_id FROM enrollments WHERE student_id = ? AND cs_id = ?');
$revokedViewEnrollmentStmt->execute([$lateEnrollStudentId, $secretarySessionClassId]);
$revokedViewLateEnrollmentId = (int) $revokedViewEnrollmentStmt->fetchColumn();
$revokedViewMessage = 'This session was revoked. Its attendance is view-only.';

[$revokedViewSecretaryFixStatus, $revokedViewSecretaryFixBody] = integration_http_json('/api/secretary/attendance/override', $secretaryAccessToken, [
    'studentId' => (string) $sessionStudentId,
    'sessionId' => (string) $revokedViewSessionId,
    'status' => 'late',
    'reason' => 'Try fixing a revoked session',
]);
expect_same(409, $revokedViewSecretaryFixStatus, 'Secretary cannot correct a record of a revoked session');
expect_same($revokedViewMessage, $revokedViewSecretaryFixBody['message'] ?? null, 'Secretary correction of a revoked session explains it is view-only');
[$revokedViewSecretaryNewStatus, $revokedViewSecretaryNewBody] = integration_http_json('/api/secretary/attendance/override', $secretaryAccessToken, [
    'studentId' => (string) $lateEnrollStudentId,
    'sessionId' => (string) $revokedViewSessionId,
    'status' => 'present',
    'reason' => 'Try recording in a revoked session',
]);
expect_same(409, $revokedViewSecretaryNewStatus, 'Secretary cannot record new attendance in a revoked session');
expect_same($revokedViewMessage, $revokedViewSecretaryNewBody['message'] ?? null, 'Secretary new record in a revoked session explains it is view-only');
[$revokedViewFacultyFixStatus, $revokedViewFacultyFixBody] = integration_http_json('/api/faculty/attendance/override', $facultyActivityAccessToken, [
    'recordId' => $revokedViewRecordId,
    'status' => 'absent',
    'reason' => 'Try fixing a revoked session',
]);
expect_same(409, $revokedViewFacultyFixStatus, 'Faculty cannot correct a record of a revoked session');
expect_same('SESSION_REVOKED', $revokedViewFacultyFixBody['code'] ?? null, 'Faculty correction of a revoked session uses the revoked code');
expect_same($revokedViewMessage, $revokedViewFacultyFixBody['message'] ?? null, 'Faculty correction of a revoked session explains it is view-only');
[$revokedViewFacultyNewStatus, $revokedViewFacultyNewBody] = integration_http_json('/api/faculty/attendance/override', $facultyActivityAccessToken, [
    'csId' => (string) $secretarySessionClassId,
    'enrollmentId' => (string) $revokedViewLateEnrollmentId,
    'sessionDate' => $sessionDate,
    'sessionId' => (string) $revokedViewSessionId,
    'status' => 'present',
]);
expect_same(409, $revokedViewFacultyNewStatus, 'Faculty cannot record new attendance in a revoked session');
expect_same('SESSION_REVOKED', $revokedViewFacultyNewBody['code'] ?? null, 'Faculty new record in a revoked session uses the revoked code');
[$revokedViewExcusedStatus] = integration_http_json('/api/secretary/excused-requests', $secretaryAccessToken, [
    'studentId' => (string) $sessionStudentId,
    'recordId' => (string) $revokedViewRecordId,
    'reason' => 'Medical certificate for a revoked session',
]);
expect_same(409, $revokedViewExcusedStatus, 'Secretary cannot request Excused for a revoked session record');
[$revokedViewExcusedSessionStatus] = integration_http_json('/api/secretary/excused-requests', $secretaryAccessToken, [
    'studentId' => (string) $lateEnrollStudentId,
    'sessionId' => (string) $revokedViewSessionId,
    'reason' => 'Medical certificate for a revoked session',
]);
expect_same(409, $revokedViewExcusedSessionStatus, 'Secretary cannot request Excused for a revoked session');
$revokedViewRecordStatusStmt = $pdo->prepare('SELECT status, override_reason FROM attendance_records WHERE record_id = ?');
$revokedViewRecordStatusStmt->execute([$revokedViewRecordId]);
expect_same(['present', null], array_values($revokedViewRecordStatusStmt->fetch(PDO::FETCH_ASSOC)), 'Refused writes leave the revoked session record unchanged');
$revokedViewCountStmt = $pdo->prepare('SELECT COUNT(*) FROM attendance_records WHERE attendance_session_id = ?');
$revokedViewCountStmt->execute([$revokedViewSessionId]);
expect_same(1, (int) $revokedViewCountStmt->fetchColumn(), 'Refused writes create no record in the revoked session');

[$revokedViewListStatus, $revokedViewListBody] = integration_http_get_json('/api/secretary/attendance?sessionId=' . $revokedViewSessionId, $secretaryAccessToken);
expect_same(200, $revokedViewListStatus, 'Secretary worksheet opens a revoked session');
expect_same(
    [(string) $revokedViewRecordId],
    array_column(array_filter($revokedViewListBody['records'] ?? [], static fn(array $row): bool => ($row['status'] ?? '') !== 'not_recorded'), 'id'),
    'Secretary worksheet returns the saved records of the selected revoked session'
);
[, $revokedViewDayBody] = integration_http_get_json('/api/secretary/attendance?date=' . $sessionDate, $secretaryAccessToken);
expect_true(!in_array((string) $revokedViewRecordId, array_column($revokedViewDayBody['records'] ?? [], 'id'), true), 'Revoked session records stay out of the day view');

echo "PASS: Persistent Secretary attendance-session integration coverage completed.\n";

// ATT-006: the Secretary requests Excused; only Faculty approve or reject it.
[$secretaryDirectExcusedStatus, $secretaryDirectExcusedBody] = integration_http_json('/api/secretary/attendance/override', $secretaryAccessToken, [
    'studentId' => (string) $sessionStudentId,
    'recordId' => $sessionAttendanceRecordId,
    'status' => 'excused',
]);
expect_same(422, $secretaryDirectExcusedStatus, 'An Excused request needs a reason');
expect_same('reason', $secretaryDirectExcusedBody['errors'][0]['field'] ?? null, 'The rejected request names the reason field');
[$excusedRequestStatus, $excusedRequestBody] = integration_http_json('/api/secretary/excused-requests', $secretaryAccessToken, [
    'studentId' => (string) $sessionStudentId,
    'recordId' => (string) $sessionAttendanceRecordId,
    'reason' => 'Medical certificate given to the Secretary',
]);
expect_same(201, $excusedRequestStatus, 'The Secretary submits an Excused request');
$excusedRequestId = (string) ($excusedRequestBody['request']['id'] ?? '');
expect_same('pending', $excusedRequestBody['request']['status'] ?? null, 'A new Excused request is pending');
[$duplicateExcusedStatus] = integration_http_json('/api/secretary/excused-requests', $secretaryAccessToken, [
    'studentId' => (string) $sessionStudentId,
    'recordId' => (string) $sessionAttendanceRecordId,
    'reason' => 'Second request for the same day',
]);
expect_same(409, $duplicateExcusedStatus, 'Only one pending Excused request exists per student and day');
$recordStatusStmt = $pdo->prepare('SELECT status FROM attendance_records WHERE record_id = ?');
$recordStatusStmt->execute([$sessionAttendanceRecordId]);
expect_same('late', $recordStatusStmt->fetchColumn(), 'A pending Excused request leaves the attendance unchanged');
[$facultyExcusedListStatus, $facultyExcusedListBody] = integration_http_get_json('/api/faculty/excused-requests', $facultyActivityAccessToken);
expect_same(200, $facultyExcusedListStatus, 'Faculty list Excused requests for their classes');
expect_true(in_array($excusedRequestId, array_column($facultyExcusedListBody['requests'] ?? [], 'id'), true), 'The class Faculty member sees the pending request');
[$secretaryDecideStatus] = integration_http_json('/api/faculty/excused-requests/decide', $secretaryAccessToken, ['requestId' => $excusedRequestId, 'decision' => 'approve']);
expect_same(403, $secretaryDecideStatus, 'The Secretary cannot decide an Excused request');
[$approveStatus, $approveBody] = integration_http_json('/api/faculty/excused-requests/decide', $facultyActivityAccessToken, [
    'requestId' => $excusedRequestId,
    'decision' => 'approve',
    'note' => 'Certificate verified',
]);
expect_same(200, $approveStatus, 'Faculty approve the Excused request');
expect_same('approved', $approveBody['request']['status'] ?? null, 'The request is recorded as approved');
$recordStatusStmt->execute([$sessionAttendanceRecordId]);
expect_same('excused', $recordStatusStmt->fetchColumn(), 'Approval sets the attendance to Excused');
$excusedCorrectionStmt = $pdo->prepare("SELECT previous_status, new_status, corrected_by_role FROM attendance_record_corrections WHERE record_id = ? ORDER BY correction_id DESC LIMIT 1");
$excusedCorrectionStmt->execute([$sessionAttendanceRecordId]);
expect_same(['previous_status' => 'late', 'new_status' => 'excused', 'corrected_by_role' => 'faculty'], $excusedCorrectionStmt->fetch(PDO::FETCH_ASSOC) ?: null, 'Approval keeps the old status in the correction history');
[$redecideStatus] = integration_http_json('/api/faculty/excused-requests/decide', $facultyActivityAccessToken, ['requestId' => $excusedRequestId, 'decision' => 'reject']);
expect_same(409, $redecideStatus, 'A decided Excused request cannot be decided again');
[$rejectRequestStatus, $rejectRequestBody] = integration_http_json('/api/secretary/excused-requests', $secretaryAccessToken, [
    'studentId' => (string) $lateEnrollStudentId,
    'sessionId' => $secondAttendanceSessionId,
    'reason' => 'Claimed family emergency',
]);
expect_same(201, $rejectRequestStatus, 'A request can target a session day');
[$rejectStatus, $rejectBody] = integration_http_json('/api/faculty/excused-requests/decide', $facultyActivityAccessToken, [
    'requestId' => (string) ($rejectRequestBody['request']['id'] ?? ''),
    'decision' => 'reject',
    'note' => 'No supporting information',
]);
expect_same(200, $rejectStatus, 'Faculty reject an Excused request');
expect_same(['rejected', 'present'], [$rejectBody['request']['status'] ?? null, $rejectBody['request']['currentStatus'] ?? null], 'A rejection leaves the attendance unchanged');
[$secretaryExcusedListStatus, $secretaryExcusedListBody] = integration_http_get_json('/api/secretary/excused-requests', $secretaryAccessToken);
expect_same(200, $secretaryExcusedListStatus, 'The Secretary lists their Excused requests');
expect_true(count(array_filter($secretaryExcusedListBody['requests'] ?? [], static fn(array $row): bool => in_array($row['status'], ['approved', 'rejected'], true))) >= 2, 'The Secretary sees the Faculty decisions');

// ATT-006 Secretary attendance requests: bulk approval, rejection, locks and automatic closes.
$reqOwners = $pdo->prepare('SELECT secretary_user_id, instructor_user_id FROM class_sections WHERE cs_id = ?');
$reqOwners->execute([$secretarySessionClassId]);
$reqOwner = $reqOwners->fetch(PDO::FETCH_ASSOC);
$reqSessionInsert = $pdo->prepare(
    "INSERT INTO attendance_sessions (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status, ended_at, opening_time, present_cutoff_time, late_cutoff_time, class_end_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, '00:00', '23:50', '23:55', '23:59') RETURNING session_id"
);
$reqNewSession = static function (string $status) use ($reqSessionInsert, $secretarySessionClassId, $reqOwner, $sessionDate): int {
    $reqSessionInsert->execute([
        $secretarySessionClassId, (int) $reqOwner['secretary_user_id'], (int) $reqOwner['secretary_user_id'], $sessionDate,
        'REQ-' . strtoupper(bin2hex(random_bytes(4))), $status, $status === 'ended' ? gmdate('Y-m-d H:i:s') : null,
    ]);
    return (int) $reqSessionInsert->fetchColumn();
};
$reqStudentInsert = $pdo->prepare(
    "INSERT INTO students (student_number, first_name, last_name, bu_email, status) VALUES (?, 'Request', ?, ?, 'active') RETURNING student_id"
);
$reqNewStudent = static function (string $tag) use ($pdo, $reqStudentInsert, $secretarySessionClassId): int {
    $suffix = strtoupper(bin2hex(random_bytes(3)));
    $reqStudentInsert->execute(["REQ-{$tag}-{$suffix}", $tag, "req-{$tag}-" . strtolower($suffix) . '@bicol-u.edu.ph']);
    $studentId = (int) $reqStudentInsert->fetchColumn();
    $pdo->prepare("INSERT INTO enrollments (student_id, cs_id, status) VALUES (?, ?, 'Active')")->execute([$studentId, $secretarySessionClassId]);
    return $studentId;
};
$reqAsk = static function (int $studentId, int $sessionId, string $status, ?string $reason = null) use ($secretaryAccessToken): array {
    $payload = ['studentId' => (string) $studentId, 'sessionId' => (string) $sessionId, 'status' => $status];
    if ($reason !== null) {
        $payload['reason'] = $reason;
    }
    return integration_http_json('/api/secretary/attendance/override', $secretaryAccessToken, $payload);
};
$reqRow = $pdo->prepare('SELECT status, decision_note, record_id FROM attendance_excused_requests WHERE request_id = ?');
$reqRecord = $pdo->prepare(
    'SELECT r.status, r.verification_method FROM attendance_records r JOIN enrollments e ON e.enrollment_id = r.enrollment_id WHERE e.student_id = ? AND r.attendance_session_id = ?'
);
$reqSession = $reqNewSession('ended');
[$reqStudentA, $reqStudentB, $reqStudentC, $reqStudentD] = [$reqNewStudent('A'), $reqNewStudent('B'), $reqNewStudent('C'), $reqNewStudent('D')];

// Bulk approval: one decision call applies each requested status.
[$reqAStatus, $reqABody] = $reqAsk($reqStudentA, $reqSession, 'present');
[$reqBStatus, $reqBBody] = $reqAsk($reqStudentB, $reqSession, 'late');
expect_same([201, 201], [$reqAStatus, $reqBStatus], 'First marks need no reason');
[$reqKpiStatus, $reqKpiBody] = integration_http_get_json('/api/secretary/dashboard/kpis', $secretaryAccessToken);
expect_true(($reqKpiBody['kpis']['pendingRequests'] ?? 0) >= 2, 'The Secretary dashboard counts pending requests');
[, $reqFacultyListBody] = integration_http_get_json('/api/faculty/excused-requests', $facultyActivityAccessToken);
$reqListed = array_values(array_filter($reqFacultyListBody['requests'] ?? [], static fn(array $row): bool => $row['id'] === ($reqABody['requestId'] ?? '')));
expect_same(['present', 'pending', null, '23:50', '23:55'], [$reqListed[0]['requestedStatus'] ?? null, $reqListed[0]['status'] ?? null, $reqListed[0]['currentStatus'] ?? null, $reqListed[0]['presentCutoff'] ?? null, $reqListed[0]['lateCutoff'] ?? null], 'The Faculty list shows the requested status, current status and session cutoffs');
$reqSessionNotice = $pdo->prepare("SELECT COUNT(*) FROM notifications WHERE recipient_user_id = ? AND notification_type = 'attendance_request_created' AND entity_id = ?");
$reqSessionNotice->execute([(int) $reqOwner['instructor_user_id'], $reqABody['requestId'] ?? '']);
expect_same(1, (int) $reqSessionNotice->fetchColumn(), 'The class Faculty member is notified of a new request');
[$reqBulkStatus] = integration_http_json('/api/faculty/excused-requests/decide', $facultyActivityAccessToken, ['requestIds' => [$reqABody['requestId'], $reqBBody['requestId']], 'decision' => 'approve']);
expect_same(200, $reqBulkStatus, 'Faculty approve several requests at once');
$reqRecord->execute([$reqStudentA, $reqSession]);
expect_same(['present', 'secretary_approved'], array_values($reqRecord->fetch(PDO::FETCH_ASSOC) ?: []), 'Bulk approval creates the first requested record');
$reqRecord->execute([$reqStudentB, $reqSession]);
expect_same(['late', 'secretary_approved'], array_values($reqRecord->fetch(PDO::FETCH_ASSOC) ?: []), 'Bulk approval creates the second requested record');
$reqDecidedNotice = $pdo->prepare("SELECT COUNT(*) FROM notifications WHERE recipient_user_id = ? AND notification_type = 'attendance_request_decided'");
$reqDecidedNotice->execute([(int) $reqOwner['secretary_user_id']]);
expect_true((int) $reqDecidedNotice->fetchColumn() >= 2, 'The Secretary is notified of each decision');
$reqAuditCodes = $pdo->query("SELECT DISTINCT action_code FROM audit_events WHERE action_code LIKE 'attendance_%request%' OR action_code = 'attendance_change_requested'")->fetchAll(PDO::FETCH_COLUMN);
expect_true(in_array('attendance_change_requested', $reqAuditCodes, true) && in_array('attendance_request_approved', $reqAuditCodes, true), 'Requests and approvals are audited');

// The same status as the official record is refused; Faculty-approved Excused stays locked.
[$reqSameStatus] = $reqAsk($reqStudentA, $reqSession, 'present', 'Mark the same status again');
expect_same(409, $reqSameStatus, 'A request equal to the current status is refused');
[$reqExcusedStatus, $reqExcusedBody] = $reqAsk($reqStudentA, $reqSession, 'excused', 'Medical certificate seen');
expect_same(201, $reqExcusedStatus, 'Excused can be requested through the override route with a reason');
integration_http_json('/api/faculty/excused-requests/decide', $facultyActivityAccessToken, ['requestId' => $reqExcusedBody['requestId'], 'decision' => 'approve']);
[$reqLockedStatus] = $reqAsk($reqStudentA, $reqSession, 'absent', 'Try to undo the approved Excused');
expect_same(409, $reqLockedStatus, 'A Faculty-approved Excused record cannot be changed by the Secretary');
[$reqNoReasonStatus] = $reqAsk($reqStudentB, $reqSession, 'absent');
expect_same(422, $reqNoReasonStatus, 'Changing an existing record needs a reason');

// Rejection leaves the record; a Faculty member who is not the instructor cannot decide.
[$reqCStatus, $reqCBody] = $reqAsk($reqStudentC, $reqSession, 'absent');
$pdo->prepare('UPDATE class_sections SET instructor_user_id = ? WHERE cs_id = ?')->execute([(int) $reqOwner['secretary_user_id'], $secretarySessionClassId]);
[$reqOtherStatus] = integration_http_json('/api/faculty/excused-requests/decide', $facultyActivityAccessToken, ['requestId' => $reqCBody['requestId'], 'decision' => 'approve']);
$pdo->prepare('UPDATE class_sections SET instructor_user_id = ? WHERE cs_id = ?')->execute([(int) $reqOwner['instructor_user_id'], $secretarySessionClassId]);
expect_same(404, $reqOtherStatus, 'A Faculty member who is not the section instructor cannot decide the request');
[$reqMultiRejectStatus] = integration_http_json('/api/faculty/excused-requests/decide', $facultyActivityAccessToken, ['requestIds' => [$reqCBody['requestId'], '999999'], 'decision' => 'reject']);
expect_same(422, $reqMultiRejectStatus, 'Reject takes one request at a time');
[$reqRejectStatus] = integration_http_json('/api/faculty/excused-requests/decide', $facultyActivityAccessToken, ['requestId' => $reqCBody['requestId'], 'decision' => 'reject', 'note' => 'Student was present']);
expect_same(200, $reqRejectStatus, 'Faculty reject a request with a note');
$reqRow->execute([(int) $reqCBody['requestId']]);
expect_same(['rejected', 'Student was present', null], array_values($reqRow->fetch(PDO::FETCH_ASSOC) ?: []), 'A rejection stores the note and creates no record');
$reqRecord->execute([$reqStudentC, $reqSession]);
expect_same(false, $reqRecord->fetch(PDO::FETCH_ASSOC), 'A rejected first mark leaves the student unrecorded');

// Automatic closes.
[, $reqDBody] = $reqAsk($reqStudentD, $reqSession, 'absent');
[$reqFacultyMarkStatus] = integration_http_json('/api/faculty/attendance/override', $facultyActivityAccessToken, [
    'csId' => (string) $secretarySessionClassId,
    'studentId' => (string) $reqStudentD,
    'sessionDate' => $sessionDate,
    'sessionId' => (string) $reqSession,
    'status' => 'present',
]);
expect_same(200, $reqFacultyMarkStatus, 'Faculty can record attendance directly');
$reqRow->execute([(int) $reqDBody['requestId']]);
expect_same(['rejected', 'Faculty recorded attendance directly'], array_slice(array_values($reqRow->fetch(PDO::FETCH_ASSOC) ?: []), 0, 2), 'A direct Faculty mark closes the pending request');

$reqStudentE = $reqNewStudent('E');
$reqStudentF = $reqNewStudent('F');
$reqLiveSession = $reqNewSession('active');
[, $reqEBody] = $reqAsk($reqStudentE, $reqLiveSession, 'present');
[$reqCancelOtherStatus] = integration_http_method_json('DELETE', '/api/secretary/excused-requests/999999', $secretaryAccessToken, []);
expect_same(404, $reqCancelOtherStatus, 'Cancelling an unknown request returns 404');
[$reqRevokeStatus] = integration_http_json('/api/faculty/attendance/session/revoke', $facultyActivityAccessToken, ['sessionId' => $reqLiveSession]);
expect_same(200, $reqRevokeStatus, 'Faculty revoke the live session');
$reqRow->execute([(int) $reqEBody['requestId']]);
expect_same(['rejected', 'Session revoked'], array_slice(array_values($reqRow->fetch(PDO::FETCH_ASSOC) ?: []), 0, 2), 'Revoking the session closes its pending requests');

// Face check-in: the biometric submit calls the same helper inside its transaction.
[, $reqFBody] = $reqAsk($reqStudentF, $reqSession, 'late');
$pdo->beginTransaction();
attendance_requests_auto_close(
    $pdo, $sessionConfig, ['user_id' => (int) $reqOwner['instructor_user_id'], 'login_email' => 'faculty@bicol-u.edu.ph', 'role' => 'faculty', 'display_name' => 'Faculty', 'session_id' => null],
    'Student checked in by face', $reqSession,
    (int) $pdo->query("SELECT enrollment_id FROM enrollments WHERE student_id = {$reqStudentF} AND cs_id = {$secretarySessionClassId}")->fetchColumn(), $sessionDate,
    ['http_method' => 'POST', 'endpoint' => '/api/student/attendance/biometric', 'request_id' => 'integration', 'ip_address' => '127.0.0.1', 'user_agent' => 'integration']
);
$pdo->commit();
$reqRow->execute([(int) $reqFBody['requestId']]);
expect_same(['rejected', 'Student checked in by face'], array_slice(array_values($reqRow->fetch(PDO::FETCH_ASSOC) ?: []), 0, 2), 'A face check-in closes a pending first-mark request');
[$reqLastListStatus, $reqLastListBody] = integration_http_get_json('/api/secretary/excused-requests', $secretaryAccessToken);
$reqLastRow = array_values(array_filter($reqLastListBody['requests'] ?? [], static fn(array $row): bool => $row['id'] === $reqFBody['requestId']));
expect_same(['rejected', 'late', 'Student checked in by face'], [$reqLastRow[0]['status'] ?? null, $reqLastRow[0]['requestedStatus'] ?? null, $reqLastRow[0]['decisionNote'] ?? null], 'The Secretary list shows the requested status and the decision note');

// X31 attendance sheet: whole-term data of one class for Faculty (own class only) and Dean (any class); revoked sessions never appear.
$sheetEnrollment = $pdo->prepare('SELECT enrollment_id FROM enrollments WHERE student_id = ? AND cs_id = ?');
$sheetEnrollment->execute([$reqStudentA, $secretarySessionClassId]);
$sheetEnrollmentA = (string) $sheetEnrollment->fetchColumn();
$sheetEnrollment->execute([$reqStudentB, $secretarySessionClassId]);
$sheetEnrollmentB = (string) $sheetEnrollment->fetchColumn();
$sheetEnrollment->execute([$reqStudentE, $secretarySessionClassId]);
$pdo->prepare("INSERT INTO attendance_records (enrollment_id, attendance_session_id, session_date, session_code, status, verification_method)
               SELECT ?, session_id, session_date, session_code, 'absent', 'integration_fixture' FROM attendance_sessions WHERE session_id = ?")
    ->execute([(int) $sheetEnrollment->fetchColumn(), $reqLiveSession]);
$sheetPath = '/api/faculty/attendance/sheet?csId=' . $secretarySessionClassId;
[$sheetFacultyStatus, $sheetFacultyBody] = integration_http_get_json($sheetPath, $facultyActivityAccessToken);
expect_same(200, $sheetFacultyStatus, 'Faculty read the attendance sheet of their own class');
$sheet = $sheetFacultyBody['sheet'] ?? [];
expect_same((string) $secretarySessionClassId, $sheet['class']['csId'] ?? null, 'The attendance sheet names its class');
$sheetSessionIds = array_column($sheet['sessions'] ?? [], 'id');
expect_true(in_array((string) $reqSession, $sheetSessionIds, true), 'The attendance sheet lists the class sessions');
expect_true(!in_array((string) $reqLiveSession, $sheetSessionIds, true), 'The attendance sheet leaves out revoked sessions');
$sheetDates = array_column($sheet['sessions'] ?? [], 'date');
$sortedDates = $sheetDates;
sort($sortedDates);
expect_same($sortedDates, $sheetDates, 'The attendance sheet sessions are in date order');
$sheetStatusOf = static function (array $sheet, string $enrollmentId, int $sessionId): ?string {
    foreach ($sheet['records'] ?? [] as $record) {
        if ($record['enrollmentId'] === $enrollmentId && $record['sessionId'] === (string) $sessionId) {
            return $record['status'];
        }
    }
    return null;
};
expect_same(['excused', 'late'], [$sheetStatusOf($sheet, $sheetEnrollmentA, $reqSession), $sheetStatusOf($sheet, $sheetEnrollmentB, $reqSession)], 'The attendance sheet records match the saved attendance');
expect_true(!in_array((string) $reqLiveSession, array_column($sheet['records'] ?? [], 'sessionId'), true), 'The attendance sheet carries no record of a revoked session');
expect_true(in_array($sheetEnrollmentA, array_column($sheet['students'] ?? [], 'enrollmentId'), true), 'The attendance sheet lists the enrolled students');

$pdo->prepare('UPDATE class_sections SET instructor_user_id = ? WHERE cs_id = ?')->execute([(int) $reqOwner['secretary_user_id'], $secretarySessionClassId]);
[$sheetOtherFacultyStatus] = integration_http_get_json($sheetPath, $facultyActivityAccessToken);
$pdo->prepare('UPDATE class_sections SET instructor_user_id = ? WHERE cs_id = ?')->execute([(int) $reqOwner['instructor_user_id'], $secretarySessionClassId]);
expect_same(403, $sheetOtherFacultyStatus, 'Faculty cannot read the attendance sheet of a class of another Faculty member');
[$sheetNoClassStatus] = integration_http_get_json('/api/faculty/attendance/sheet', $facultyActivityAccessToken);
expect_same(422, $sheetNoClassStatus, 'The attendance sheet needs a class id');

$deanSheetPath = '/api/admin/reports/attendance-sheet?csId=' . $secretarySessionClassId;
[$sheetDeanStatus, $sheetDeanBody] = integration_http_get_json($deanSheetPath, $adminAccessToken);
expect_same(200, $sheetDeanStatus, 'The Dean read the attendance sheet of any class');
expect_same($sheet, $sheetDeanBody['sheet'] ?? null, 'The Dean and Faculty attendance sheets are the same data');
[$sheetDeanMissingStatus] = integration_http_get_json('/api/admin/reports/attendance-sheet?csId=999999', $adminAccessToken);
expect_same(404, $sheetDeanMissingStatus, 'The Dean attendance sheet of an unknown class is not found');
[$sheetSecretaryStatus] = integration_http_get_json($deanSheetPath, $secretaryAccessToken);
expect_same(403, $sheetSecretaryStatus, 'The Secretary cannot read the Dean attendance sheet');

$originalAdminGradingDefaultsJson = (string) $pdo->query(
    "SELECT setting_value FROM system_settings WHERE setting_key = 'grading_defaults'"
)->fetchColumn();
$originalAdminGradingDefaults = json_decode($originalAdminGradingDefaultsJson, true, 512, JSON_THROW_ON_ERROR);
$originalAdminRetentionPolicyJson = (string) $pdo->query(
    "SELECT setting_value FROM system_settings WHERE setting_key = 'retention_policy'"
)->fetchColumn();
$unrelatedSettingsKey = 'admin_settings_integration_' . bin2hex(random_bytes(4));
$unrelatedSettingsValue = ['marker' => bin2hex(random_bytes(8)), 'nested' => ['preserve' => true]];
$gradingDefaultsWithSentinel = $originalAdminGradingDefaults;
$gradingDefaultsWithSentinel[$unrelatedSettingsKey] = $unrelatedSettingsValue;
$pdo->prepare(
    "UPDATE system_settings SET setting_value = ?, updated_at = CURRENT_TIMESTAMP(6)
     WHERE setting_key = 'grading_defaults'"
)->execute([json_encode($gradingDefaultsWithSentinel, JSON_THROW_ON_ERROR)]);

[$deanDashboardStatus, $deanDashboardBody] = integration_http_get_json('/api/admin/dashboard/kpis', $adminAccessToken);
expect_same(200, $deanDashboardStatus, 'Dean Dashboard data loads');
expect_true(!array_key_exists('recentAuditEvents', $deanDashboardBody) && !array_key_exists('academicTermReminder', $deanDashboardBody), 'DS5: the Dean Dashboard no longer carries recentAuditEvents or academicTermReminder');
[$superOverviewStatus, $superOverviewBody] = integration_http_get_json('/api/admin/overview', $superAccessToken);
expect_same(200, $superOverviewStatus, 'Superadmin Overview data loads');
$deanRecentEvents = $superOverviewBody['recentAuditEvents'] ?? null;
expect_true(is_array($superOverviewBody) && is_array($deanRecentEvents) && count($deanRecentEvents) >= 1 && count($deanRecentEvents) <= 10, 'DS6: the Overview returns up to the newest 10 audit entries');
[$deanOverviewStatus, $deanOverviewBody] = integration_http_get_json('/api/admin/audit-logs', $superAccessToken);
expect_same(200, $deanOverviewStatus, 'Superadmin Audit Trail overview loads');
expect_same(array_column(array_slice($deanOverviewBody['entries'] ?? [], 0, count($deanRecentEvents)), 'id'), array_column($deanRecentEvents, 'id'), 'The Overview lists the newest Superadmin Audit Trail entries in the same order');
expect_true(array_key_exists('who', $deanRecentEvents[0] ?? []) && array_key_exists('occurredAt', $deanRecentEvents[0] ?? []), 'Each Overview entry carries the recorded name and Manila time');
[$adminSettingsGetStatus, $adminSettingsGetBody] = integration_http_get_json('/api/admin/settings', $adminAccessToken);
expect_same(200, $adminSettingsGetStatus, 'Existing Admin transmutation defaults can be read through the API');
$adminSettingsBefore = $adminSettingsGetBody['settings'] ?? [];
expect_same(50, $adminSettingsBefore['transmutationDefaults']['minimumPercentage'] ?? null, 'Admin settings API initially reads minimum 50');
expect_same(100, $adminSettingsBefore['transmutationDefaults']['maximumPercentage'] ?? null, 'Admin settings API initially reads maximum 100');

$validAdminSettings = $adminSettingsBefore;
$validAdminSettings['theme'] = ($adminSettingsBefore['theme'] ?? 'light') === 'dark' ? 'light' : 'dark';
$validAdminSettings['retentionThreshold'] = 2.75;
$validAdminSettings['transmutationDefaults'] = ['minimumPercentage' => 55, 'maximumPercentage' => 100];
[$adminSettingsSaveStatus, $adminSettingsSaveBody] = integration_http_json('/api/admin/settings', $adminAccessToken, $validAdminSettings);
expect_same(200, $adminSettingsSaveStatus, 'Legacy Admin transmutation fields are ignored by the settings endpoint');
expect_same($validAdminSettings['theme'], $adminSettingsSaveBody['settings']['theme'] ?? null, 'Admin settings save persists the changed appearance preference');
expect_same(2.5, $adminSettingsSaveBody['settings']['retentionThreshold'] ?? null, 'Admin settings cannot change the fixed 2.5 retention trigger');
expect_true(!array_key_exists('weights', $adminSettingsSaveBody['settings'] ?? []), 'Admin settings no longer expose course component ratios');
expect_same(50, $adminSettingsSaveBody['settings']['transmutationDefaults']['minimumPercentage'] ?? null, 'Admin settings save response reports the fixed 50 minimum');
expect_same(100, $adminSettingsSaveBody['settings']['transmutationDefaults']['maximumPercentage'] ?? null, 'Admin settings save response reports maximum 100');

[$adminSettingsReloadStatus, $adminSettingsReloadBody] = integration_http_get_json('/api/admin/settings', $adminAccessToken);
expect_same(200, $adminSettingsReloadStatus, 'Admin settings reload returns HTTP 200 after valid save');
expect_same($validAdminSettings['theme'], $adminSettingsReloadBody['settings']['theme'] ?? null, 'Admin settings reload returns the saved appearance preference');
expect_same(2.5, $adminSettingsReloadBody['settings']['retentionThreshold'] ?? null, 'Admin settings reload still reports the fixed 2.5 retention trigger');
expect_same(50, $adminSettingsReloadBody['settings']['transmutationDefaults']['minimumPercentage'] ?? null, 'Admin settings reload keeps the fixed minimum');
expect_same(100, $adminSettingsReloadBody['settings']['transmutationDefaults']['maximumPercentage'] ?? null, 'Admin settings reload persists maximum 100');

$invalidAdminSettings = $validAdminSettings;
$invalidAdminSettings['transmutationDefaults'] = ['minimumPercentage' => 90, 'maximumPercentage' => 80];
[$invalidAdminSettingsStatus, $invalidAdminSettingsBody] = integration_http_json('/api/admin/settings', $adminAccessToken, $invalidAdminSettings);
expect_same(200, $invalidAdminSettingsStatus, 'Legacy Admin transmutation fields are ignored even when malformed');
[$adminSettingsAfterInvalidStatus, $adminSettingsAfterInvalidBody] = integration_http_get_json('/api/admin/settings', $adminAccessToken);
expect_same(200, $adminSettingsAfterInvalidStatus, 'Admin settings remain readable after rejected invalid bounds');
expect_same(50, $adminSettingsAfterInvalidBody['settings']['transmutationDefaults']['minimumPercentage'] ?? null, 'Legacy Admin fields cannot change the fixed minimum');
expect_same(100, $adminSettingsAfterInvalidBody['settings']['transmutationDefaults']['maximumPercentage'] ?? null, 'Rejected Admin settings update does not persist invalid maximum');
expect_same(2.5, $adminSettingsAfterInvalidBody['settings']['retentionThreshold'] ?? null, 'Rejected Admin settings update leaves the fixed retention trigger');

$updatedAdminGradingDefaults = json_decode((string) $pdo->query(
    "SELECT setting_value FROM system_settings WHERE setting_key = 'grading_defaults'"
)->fetchColumn(), true, 512, JSON_THROW_ON_ERROR);
$updatedAdminRetentionPolicy = json_decode((string) $pdo->query(
    "SELECT setting_value FROM system_settings WHERE setting_key = 'retention_policy'"
)->fetchColumn(), true, 512, JSON_THROW_ON_ERROR);
expect_same(2.5, (float) ($updatedAdminRetentionPolicy['retention_threshold'] ?? 0), 'Admin settings saves never change the stored retention trigger');
expect_same(2.5, (float) ($updatedAdminRetentionPolicy['initial_trigger_grade'] ?? 0), 'Admin settings saves never change the initial-trigger mirror');
expect_same(2.5, (float) ($updatedAdminGradingDefaults['retention_gwa_threshold'] ?? 0), 'Admin settings saves never change the grading-default mirror');
expect_same($unrelatedSettingsValue, $updatedAdminGradingDefaults[$unrelatedSettingsKey] ?? null, 'Admin settings save preserves unrelated grading-default JSONB keys');
$expectedUnrelatedAdminSettings = array_diff_key(
    $gradingDefaultsWithSentinel,
    array_flip(['default_weights', 'retention_gwa_threshold', 'transmutation_defaults'])
);
$unrelatedSettingsPreservedStmt = $pdo->prepare(
    "SELECT (setting_value - ARRAY['default_weights', 'retention_gwa_threshold', 'transmutation_defaults']::text[]) = ?::jsonb
     FROM system_settings WHERE setting_key = 'grading_defaults'"
);
$unrelatedSettingsPreservedStmt->execute([json_encode($expectedUnrelatedAdminSettings, JSON_THROW_ON_ERROR)]);
expect_same(true, (bool) $unrelatedSettingsPreservedStmt->fetchColumn(), 'Admin settings update leaves all unrelated grading-default fields unchanged');
$pdo->prepare(
    "UPDATE system_settings SET setting_value = ?, updated_at = CURRENT_TIMESTAMP(6)
     WHERE setting_key = 'grading_defaults'"
)->execute([$originalAdminGradingDefaultsJson]);
$pdo->prepare(
    "UPDATE system_settings SET setting_value = ?, updated_at = CURRENT_TIMESTAMP(6)
     WHERE setting_key = 'retention_policy'"
)->execute([$originalAdminRetentionPolicyJson]);
echo "PASS: Admin settings API persistence, validation, and JSONB preservation verified.\n";

$expectedColumns = [
    ['enrollments', 'grade_components_json', 'jsonb'],
    ['enrollments', 'remedial_state_json', 'jsonb'],
    ['security_tokens', 'metadata_json', 'jsonb'],
    ['audit_events', 'before_state_json', 'text'],
    ['audit_events', 'after_state_json', 'text'],
    ['audit_events', 'scope_cs_id', 'integer'],
    ['students', 'student_account_user_id', 'integer'],
    ['auth_sessions', 'authentication_source', 'text'],
    ['user_accounts', 'google_subject', 'character varying'],
    ['assessments', 'transmutation_enabled', 'boolean'],
    ['assessments', 'transmutation_minimum_percentage', 'numeric'],
    ['assessments', 'transmutation_maximum_percentage', 'numeric'],
    ['assessments', 'attendance_session_date', 'date'],
    ['assessments', 'attendance_session_code', 'character varying'],
];
foreach ($expectedColumns as [$table, $column, $dataType]) {
    $stmt = $pdo->prepare(
        'SELECT COUNT(*) FROM information_schema.columns
         WHERE table_schema = \'public\' AND table_name = ? AND column_name = ? AND data_type = ?'
    );
    $stmt->execute([$table, $column, $dataType]);
    expect_same(1, (int) $stmt->fetchColumn(), "PostgreSQL schema exposes {$table}.{$column} as {$dataType}");
}

$migrationCount = (int) $pdo->query("SELECT COUNT(*) FROM _schema_migrations WHERE version = '005_student_identity_authentication.sql'")->fetchColumn();
expect_same(1, $migrationCount, 'P03 Student identity migration is recorded');
$googleIndexCount = (int) $pdo->query("SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_user_accounts_google_subject'")->fetchColumn();
expect_same(1, $googleIndexCount, 'Google subject uniqueness index is present');
$transmutationDefaults = $pdo->query(
    "SELECT setting_value->'transmutation_defaults'->>'minimum_percentage',
            setting_value->'transmutation_defaults'->>'maximum_percentage'
     FROM system_settings WHERE setting_key = 'grading_defaults'"
)->fetch(PDO::FETCH_NUM);
expect_same(['50', '100'], $transmutationDefaults, 'Grading defaults include the approved transmutation bounds');

$legacySecretary = $pdo->query("SELECT user_id, student_account_user_id FROM students WHERE student_id = 24")->fetch(PDO::FETCH_ASSOC);
expect_same(9, (int) ($legacySecretary['user_id'] ?? 0), 'Secretary link remains present');
// REG-006: a Class Secretary signs in with their own Student account, so the
// Secretary account is also the Student's canonical account.
expect_same(9, (int) ($legacySecretary['student_account_user_id'] ?? 0), 'The Secretary account is the Student\'s own canonical account');
$studentFixture = $pdo->query("SELECT ua.user_id, s.student_account_user_id FROM user_accounts ua JOIN students s ON s.student_account_user_id = ua.user_id WHERE ua.login_email = 'student@bicol-u.edu.ph'")->fetch(PDO::FETCH_ASSOC);
expect_same(10, (int) ($studentFixture['user_id'] ?? 0), 'Development Student canonical account link is present');
expect_same(10, (int) ($studentFixture['student_account_user_id'] ?? 0), 'Development Student fixture links to its account');

// P03 canonical-link invariant: deferred triggers must reject an orphaned
// role=student account even when a canonical Student link is removed or moved.
$fixturePrefix = 'p03-invariant-' . bin2hex(random_bytes(4));
$insertFixtureAccount = static function (PDO $pdo, string $email, string $role): int {
    $stmt = $pdo->prepare(
        "INSERT INTO user_accounts (login_email, password_hash, role, display_name, status, created_at)
         VALUES (?, ?, ?, ?, 'Active', CURRENT_TIMESTAMP(6))
         RETURNING user_id"
    );
    $stmt->execute([$email, password_hash('FixturePass1!', PASSWORD_DEFAULT), $role, 'P03 Invariant Fixture']);
    return (int) $stmt->fetchColumn();
};
$insertFixtureStudent = static function (PDO $pdo, string $number, string $email, int $accountId): int {
    $stmt = $pdo->prepare(
        "INSERT INTO students (student_number, first_name, last_name, bu_email, status, student_account_user_id)
         VALUES (?, 'Invariant', 'Fixture', ?, 'active', ?)
         RETURNING student_id"
    );
    $stmt->execute([$number, $email, $accountId]);
    return (int) $stmt->fetchColumn();
};

$pdo->beginTransaction();
$accountA = $insertFixtureAccount($pdo, $fixturePrefix . '-a@bicol-u.edu.ph', 'student');
$studentA = $insertFixtureStudent($pdo, $fixturePrefix . '-a', $fixturePrefix . '-a@bicol-u.edu.ph', $accountA);
$accountB = $insertFixtureAccount($pdo, $fixturePrefix . '-b@bicol-u.edu.ph', 'secretary');
$accountC = $insertFixtureAccount($pdo, $fixturePrefix . '-c@bicol-u.edu.ph', 'student');
$studentC = $insertFixtureStudent($pdo, $fixturePrefix . '-c', $fixturePrefix . '-c@bicol-u.edu.ph', $accountC);
$accountD = $insertFixtureAccount($pdo, $fixturePrefix . '-d@bicol-u.edu.ph', 'secretary');
$pdo->commit();

$unlinkRejected = false;
$pdo->beginTransaction();
$pdo->prepare('UPDATE students SET student_account_user_id = NULL WHERE student_id = ?')->execute([$studentA]);
try {
    $pdo->commit();
} catch (Throwable) {
    $unlinkRejected = true;
    if ($pdo->inTransaction()) { $pdo->rollBack(); }
}
expect_true($unlinkRejected, 'Canonical Student link to NULL cannot orphan a role-Student account');

$moveRejected = false;
$pdo->beginTransaction();
$pdo->prepare('UPDATE students SET student_account_user_id = ? WHERE student_id = ?')->execute([$accountB, $studentA]);
try {
    $pdo->commit();
} catch (Throwable) {
    $moveRejected = true;
    if ($pdo->inTransaction()) { $pdo->rollBack(); }
}
expect_true($moveRejected, 'Moving a canonical link away from a role-Student account requires old-account validity');

$pdo->beginTransaction();
$pdo->prepare("UPDATE user_accounts SET role = 'secretary', login_email = ? WHERE user_id = ?")->execute([$fixturePrefix . '-c-legacy@bicol-u.edu.ph', $accountC]);
$pdo->prepare('UPDATE students SET bu_email = ?, student_account_user_id = ? WHERE student_id = ?')->execute([$fixturePrefix . '-d@bicol-u.edu.ph', $accountD, $studentC]);
$pdo->prepare("UPDATE user_accounts SET role = 'student' WHERE user_id = ?")->execute([$accountD]);
$pdo->commit();
$canonicalDestination = $pdo->prepare('SELECT student_account_user_id FROM students WHERE student_id = ?');
$canonicalDestination->execute([$studentC]);
expect_same($accountD, (int) $canonicalDestination->fetchColumn(), 'Atomic Student account/link reassignment commits when both final states are valid');

$deleteRejected = false;
$pdo->beginTransaction();
$pdo->prepare('DELETE FROM students WHERE student_id = ?')->execute([$studentA]);
try {
    $pdo->commit();
} catch (Throwable) {
    $deleteRejected = true;
    if ($pdo->inTransaction()) { $pdo->rollBack(); }
}
expect_true($deleteRejected, 'Deleting the canonical Student row cannot orphan a role-Student account');

// Email knowledge alone must not expose any Student onboarding operation.
$legacyBefore = $pdo->query("SELECT user_id, student_account_user_id FROM students WHERE student_id = 24")->fetch(PDO::FETCH_ASSOC);
$legacyTokenCountBefore = (int) $pdo->query("SELECT COUNT(*) FROM security_tokens WHERE purpose = 'student_activation' AND related_student_id = 24")->fetchColumn();
$legacyAccountCountBefore = (int) $pdo->query("SELECT COUNT(*) FROM user_accounts")->fetchColumn();
[$emailOnlyStatus] = integration_http_json('/api/auth/student/signup', '', ['email' => 'secretary@bicol-u.edu.ph']);
expect_same(404, $emailOnlyStatus, 'Email-only Student self-signup endpoint is retired');
$legacyAfter = $pdo->query("SELECT user_id, student_account_user_id FROM students WHERE student_id = 24")->fetch(PDO::FETCH_ASSOC);
expect_same($legacyBefore, $legacyAfter, 'Email-only onboarding leaves legacy Secretary identity links unchanged');
expect_same($legacyTokenCountBefore, (int) $pdo->query("SELECT COUNT(*) FROM security_tokens WHERE purpose = 'student_activation' AND related_student_id = 24")->fetchColumn(), 'Email-only onboarding creates no Student invitation token');
expect_same($legacyAccountCountBefore, (int) $pdo->query("SELECT COUNT(*) FROM user_accounts")->fetchColumn(), 'Email-only onboarding creates no account');

// Remove only the isolated fixtures. Final role/link states are valid before
// deletion, so the deferred identity triggers permit this cleanup.
$pdo->beginTransaction();
$pdo->prepare("UPDATE user_accounts SET role = 'secretary' WHERE user_id IN (?, ?, ?, ?)")->execute([$accountA, $accountB, $accountC, $accountD]);
$pdo->prepare('UPDATE students SET student_account_user_id = NULL WHERE student_id IN (?, ?)')->execute([$studentA, $studentC]);
$pdo->prepare('DELETE FROM students WHERE student_id IN (?, ?)')->execute([$studentA, $studentC]);
$pdo->prepare('DELETE FROM user_accounts WHERE user_id IN (?, ?, ?, ?)')->execute([$accountA, $accountB, $accountC, $accountD]);
$pdo->commit();

$fk = (int) $pdo->query("SELECT COUNT(*) FROM pg_constraint WHERE conname = 'fk_audit_scope_class_section'")->fetchColumn();
expect_same(1, $fk, 'Audit scope foreign key exists');

$email = 'postgres-test-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph';
$passwordHash = password_hash('TestPass1!', PASSWORD_DEFAULT);
$userInsert = $pdo->prepare(
    "INSERT INTO user_accounts (login_email, password_hash, role, display_name, status, created_at)
     VALUES (?, ?, 'faculty', 'PostgreSQL Integration User', 'Active', CURRENT_TIMESTAMP(6))
     RETURNING user_id"
);
$userInsert->execute([$email, $passwordHash]);
$userId = (int) $userInsert->fetchColumn();
expect_true($userId > 0, 'Generated user ID returned by PostgreSQL');

$config = app_config([
    'DB_HOST' => $host,
    'DB_PORT' => $port,
    'DB_NAME' => $name,
    'DB_USER' => $user,
    'DB_PASS' => $pass,
    'JWT_SIGNING_KEY_B64' => base64_encode(str_repeat('J', 32)),
    'MFA_ENCRYPTION_KEY_B64' => base64_encode(str_repeat('E', 32)),
    'AUDIT_MAC_KEY_B64' => base64_encode(str_repeat('M', 32)),
    'STUDENT_AUTH_ENABLED' => 'true',
]);
$config['rate_limit']['storage_dir'] = sys_get_temp_dir() . '/dentisys-postgres-test-' . bin2hex(random_bytes(4));
mkdir($config['rate_limit']['storage_dir'], 0700, true);

// Password recovery is exercised through the live route and PostgreSQL token
// rows. The test environment deliberately keeps the raw reset link out of the
// API response, so Mailpit is the delivery evidence and known disposable
// tokens cover confirm/expiry/replay behavior without exposing secrets.
$resetRequestMessage = 'If an account exists with that email address, password reset instructions have been issued.';
[$resetRequestStatus, $resetRequestBody] = integration_http_json('/api/auth/password/reset-request', '', ['email' => $email]);
expect_same(200, $resetRequestStatus, 'Password reset request returns HTTP 200 for an existing Faculty account');
expect_same($resetRequestMessage, $resetRequestBody['message'] ?? null, 'Password reset request uses the generic non-enumerating message');
expect_same(null, $resetRequestBody['token'] ?? null, 'Test environment does not expose the raw reset token in the API response');
expect_same(null, $resetRequestBody['reset_link'] ?? null, 'Test environment does not expose the reset link in the API response');

$mailpitMessages = integration_mailpit_json('/api/v1/messages');
$resetMessageId = null;
foreach (($mailpitMessages['messages'] ?? []) as $message) {
    if (!is_array($message) || ($message['Subject'] ?? null) !== 'DentiSYS Password Reset Request') {
        continue;
    }
    foreach (($message['To'] ?? []) as $recipient) {
        if (is_array($recipient) && strtolower((string) ($recipient['Address'] ?? '')) === strtolower($email)) {
            $resetMessageId = (string) ($message['ID'] ?? '');
            break 2;
        }
    }
}
expect_true($resetMessageId !== null && $resetMessageId !== '', 'Password reset email is delivered to Mailpit for the existing account');
$resetMessageDetail = integration_mailpit_json('/api/v1/message/' . rawurlencode((string) $resetMessageId));
expect_true(
    preg_match('/reset-password\?token=[a-f0-9]{32}/', json_encode($resetMessageDetail, JSON_THROW_ON_ERROR)) === 1,
    'Mailpit password reset message contains an opaque reset link'
);

[$unknownResetStatus, $unknownResetBody] = integration_http_json('/api/auth/password/reset-request', '', [
    'email' => 'missing-reset-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph',
]);
expect_same(200, $unknownResetStatus, 'Password reset request returns HTTP 200 for an unknown account');
expect_same($resetRequestMessage, $unknownResetBody['message'] ?? null, 'Unknown-account password reset response is indistinguishable from the existing-account response');

$insertPasswordResetToken = static function (
    PDO $pdo,
    int $targetUserId,
    string $rawToken,
    string $expiresAt,
    ?string $usedAt = null,
    ?string $revokedAt = null
): int {
    $stmt = $pdo->prepare(
        'INSERT INTO security_tokens (purpose, user_id, secret_hash, issued_at, expires_at, used_at, revoked_at)
         VALUES (\'password_reset\', ?, ?, CURRENT_TIMESTAMP(6), ?, ?, ?)
         RETURNING token_id'
    );
    $stmt->execute([$targetUserId, hash('sha256', $rawToken), $expiresAt, $usedAt, $revokedAt]);
    return (int) $stmt->fetchColumn();
};
$resetNow = new DateTimeImmutable('now', new DateTimeZone('UTC'));
$expiredResetToken = bin2hex(random_bytes(16));
$expiredResetTokenId = $insertPasswordResetToken(
    $pdo,
    $userId,
    $expiredResetToken,
    $resetNow->sub(new DateInterval('PT1M'))->format('Y-m-d H:i:s.u')
);
[$expiredResetStatus] = integration_http_json('/api/auth/password/reset-confirm', '', [
    'token' => $expiredResetToken,
    'password' => 'ExpiredResetPass123!',
]);
expect_same(400, $expiredResetStatus, 'Expired password reset tokens are rejected');
$expiredTokenStateStmt = $pdo->prepare('SELECT used_at FROM security_tokens WHERE token_id = ?');
$expiredTokenStateStmt->execute([$expiredResetTokenId]);
expect_same(null, $expiredTokenStateStmt->fetchColumn(), 'Expired password reset tokens remain unused for auditability');

$usedResetToken = bin2hex(random_bytes(16));
$usedResetTokenId = $insertPasswordResetToken(
    $pdo,
    $userId,
    $usedResetToken,
    $resetNow->add(new DateInterval('P1D'))->format('Y-m-d H:i:s.u'),
    $resetNow->format('Y-m-d H:i:s.u')
);
[$usedResetStatus] = integration_http_json('/api/auth/password/reset-confirm', '', [
    'token' => $usedResetToken,
    'password' => 'UsedResetPass123!',
]);
expect_same(400, $usedResetStatus, 'Used password reset tokens are rejected');
$usedTokenStateStmt = $pdo->prepare('SELECT used_at FROM security_tokens WHERE token_id = ?');
$usedTokenStateStmt->execute([$usedResetTokenId]);
expect_true($usedTokenStateStmt->fetchColumn() !== null, 'Used password reset tokens retain their consumed timestamp');

$revokedResetToken = bin2hex(random_bytes(16));
$revokedResetTokenId = $insertPasswordResetToken(
    $pdo,
    $userId,
    $revokedResetToken,
    $resetNow->add(new DateInterval('P1D'))->format('Y-m-d H:i:s.u'),
    null,
    $resetNow->format('Y-m-d H:i:s.u')
);
[$revokedResetStatus] = integration_http_json('/api/auth/password/reset-confirm', '', [
    'token' => $revokedResetToken,
    'password' => 'RevokedResetPass123!',
]);
expect_same(400, $revokedResetStatus, 'Revoked password reset tokens are rejected');
$revokedTokenStateStmt = $pdo->prepare('SELECT used_at FROM security_tokens WHERE token_id = ?');
$revokedTokenStateStmt->execute([$revokedResetTokenId]);
expect_same(null, $revokedTokenStateStmt->fetchColumn(), 'Revoked password reset tokens remain unconsumed');

$requestRaceResetToken = bin2hex(random_bytes(16));
$requestRaceResetTokenId = $insertPasswordResetToken(
    $pdo,
    $userId,
    $requestRaceResetToken,
    $resetNow->add(new DateInterval('P1D'))->format('Y-m-d H:i:s.u')
);
$requestRaceSocketA = integration_http_async_json('/api/auth/password/reset-request', '', [
    'email' => $email,
]);
$requestRaceSocketB = integration_http_async_json('/api/auth/password/reset-confirm', '', [
    'token' => $requestRaceResetToken,
    'password' => 'RequestRaceResetPass123!',
]);
[$requestRaceStatusA] = integration_http_async_read($requestRaceSocketA);
[$requestRaceStatusB] = integration_http_async_read($requestRaceSocketB);
// A new request supersedes the older link, so the confirmation succeeds only
// if it ran first. Either way there is no deadlock and the token ends up
// consumed or revoked, never both and never still live.
expect_same(200, $requestRaceStatusA, 'Concurrent reset request succeeds without a lock deadlock');
expect_true(in_array($requestRaceStatusB, [200, 400], true), 'Concurrent reset confirmation either succeeds or is rejected as superseded, never a server error');
$requestRaceTokenStateStmt = $pdo->prepare('SELECT used_at, revoked_at FROM security_tokens WHERE token_id = ?');
$requestRaceTokenStateStmt->execute([$requestRaceResetTokenId]);
$requestRaceTokenState = $requestRaceTokenStateStmt->fetch(PDO::FETCH_ASSOC);
expect_true(
    ($requestRaceStatusB === 200) === ($requestRaceTokenState['used_at'] !== null)
        && ($requestRaceTokenState['used_at'] !== null) !== ($requestRaceTokenState['revoked_at'] !== null),
    'Concurrent reset leaves the older token either consumed (confirmation won) or revoked (request won)'
);

$concurrentResetToken = bin2hex(random_bytes(16));
$concurrentResetTokenId = $insertPasswordResetToken(
    $pdo,
    $userId,
    $concurrentResetToken,
    $resetNow->add(new DateInterval('P1D'))->format('Y-m-d H:i:s.u')
);
$concurrentResetPassword = 'ConcurrentResetPass123!';
$concurrentSocketA = integration_http_async_json('/api/auth/password/reset-confirm', '', [
    'token' => $concurrentResetToken,
    'password' => $concurrentResetPassword,
]);
$concurrentSocketB = integration_http_async_json('/api/auth/password/reset-confirm', '', [
    'token' => $concurrentResetToken,
    'password' => $concurrentResetPassword,
]);
[$concurrentStatusA] = integration_http_async_read($concurrentSocketA);
[$concurrentStatusB] = integration_http_async_read($concurrentSocketB);
$concurrentStatuses = [$concurrentStatusA, $concurrentStatusB];
sort($concurrentStatuses, SORT_NUMERIC);
expect_same([200, 400], $concurrentStatuses, 'Concurrent password reset submissions produce exactly one success');
$concurrentTokenStateStmt = $pdo->prepare('SELECT used_at FROM security_tokens WHERE token_id = ?');
$concurrentTokenStateStmt->execute([$concurrentResetTokenId]);
expect_true($concurrentTokenStateStmt->fetchColumn() !== null, 'Concurrent password reset consumption leaves one committed used timestamp');

$supersededResetToken = bin2hex(random_bytes(16));
$supersededResetTokenId = $insertPasswordResetToken(
    $pdo,
    $userId,
    $supersededResetToken,
    $resetNow->add(new DateInterval('P1D'))->format('Y-m-d H:i:s.u')
);
[$supersedingRequestStatus] = integration_http_json('/api/auth/password/reset-request', '', ['email' => $email]);
expect_same(200, $supersedingRequestStatus, 'A new password reset request succeeds');
$supersededStateStmt = $pdo->prepare('SELECT used_at, revoked_at, revocation_reason FROM security_tokens WHERE token_id = ?');
$supersededStateStmt->execute([$supersededResetTokenId]);
$supersededState = $supersededStateStmt->fetch(PDO::FETCH_ASSOC);
expect_true(($supersededState['revoked_at'] ?? null) !== null && ($supersededState['used_at'] ?? null) === null, 'A new reset request revokes the older live reset link');
[$supersededConfirmStatus] = integration_http_json('/api/auth/password/reset-confirm', '', [
    'token' => $supersededResetToken,
    'password' => 'SupersededResetPass123!',
]);
expect_same(400, $supersededConfirmStatus, 'A superseded reset link can no longer change the password');

$validResetToken = bin2hex(random_bytes(16));
$validResetTokenId = $insertPasswordResetToken(
    $pdo,
    $userId,
    $validResetToken,
    $resetNow->add(new DateInterval('P1D'))->format('Y-m-d H:i:s.u')
);
[$weakResetStatus] = integration_http_json('/api/auth/password/reset-confirm', '', [
    'token' => $validResetToken,
    'password' => 'weak',
]);
expect_same(422, $weakResetStatus, 'Password reset enforces the existing password policy');
$unusedValidTokenStmt = $pdo->prepare('SELECT used_at FROM security_tokens WHERE token_id = ?');
$unusedValidTokenStmt->execute([$validResetTokenId]);
expect_same(null, $unusedValidTokenStmt->fetchColumn(), 'Password-policy rejection leaves the valid reset token unused');

$newResetPassword = 'ResetFacultyPass123!';
[$confirmResetStatus, $confirmResetBody] = integration_http_json('/api/auth/password/reset-confirm', '', [
    'token' => $validResetToken,
    'password' => $newResetPassword,
]);
expect_same(200, $confirmResetStatus, 'Valid password reset token changes the password');
expect_same('ok', $confirmResetBody['status'] ?? null, 'Valid password reset returns the standard success status');
expect_same('/login', $confirmResetBody['sign_in_path'] ?? null, 'Password reset of a non-Superadmin answers sign_in_path /login (12.8)');
$usedValidTokenStmt = $pdo->prepare('SELECT used_at FROM security_tokens WHERE token_id = ?');
$usedValidTokenStmt->execute([$validResetTokenId]);
expect_true($usedValidTokenStmt->fetchColumn() !== null, 'Successful password reset consumes the token');
[$replayResetStatus] = integration_http_json('/api/auth/password/reset-confirm', '', [
    'token' => $validResetToken,
    'password' => 'ReplayResetPass123!',
]);
expect_same(400, $replayResetStatus, 'Successful password reset cannot be replayed');
[$oldPasswordLoginStatus] = integration_http_json('/api/auth/login', '', [
    'email' => $email,
    'password' => 'TestPass1!',
]);
expect_same(401, $oldPasswordLoginStatus, 'Password reset invalidates the old password');
[$newPasswordLoginStatus, $newPasswordLoginBody] = integration_http_json('/api/auth/login', '', [
    'email' => $email,
    'password' => $newResetPassword,
]);
expect_same(200, $newPasswordLoginStatus, 'Password reset permits login with the new password');
expect_true((string) ($newPasswordLoginBody['access_token'] ?? '') !== '', 'Password reset login returns an access token');

$googleContext = [
    'request_id' => 'google-integration-' . bin2hex(random_bytes(4)),
    'ip_address' => '127.0.0.2',
    'user_agent' => 'Google Integration Test',
    'http_method' => 'POST',
    'endpoint' => '/api/auth/google',
];

// Faculty invitations are Admin-authorized and replace public registration.
[$facultyLoginStatus, $facultyLoginBody] = integration_http_json('/api/auth/login', '', [
    'email' => 'faculty@bicol-u.edu.ph',
    'password' => $demoPasswords['faculty@bicol-u.edu.ph'],
]);
expect_same(200, $facultyLoginStatus, 'Faculty integration login succeeds');
$facultyAccessToken = (string) ($facultyLoginBody['access_token'] ?? '');
$seedFacultyAccessToken = $facultyAccessToken;

require __DIR__ . '/academic_terms_integration.php';
integration_only_after('academic_terms');
require __DIR__ . '/rooms_integration.php';
integration_only_after('rooms');
require __DIR__ . '/session_overlap_integration.php';
integration_only_after('session_overlap');
require __DIR__ . '/schedule_session_integration.php';
integration_only_after('schedule_session');

$facultyGeofenceClassStmt = $pdo->prepare(
    "SELECT cs.cs_id FROM class_sections cs JOIN user_accounts ua ON ua.user_id = cs.instructor_user_id
      WHERE ua.login_email = 'faculty@bicol-u.edu.ph' AND LOWER(cs.status) = 'active'
        AND UPPER(cs.school_year) = UPPER(?) ORDER BY cs.cs_id LIMIT 1"
);
$facultyGeofenceClassStmt->execute([academic_current_school_year($pdo)]);
$facultyGeofenceClassId = (int) $facultyGeofenceClassStmt->fetchColumn();
expect_true($facultyGeofenceClassId > 0, 'Seed Faculty owns an active class for geofence validation');
[$facultyGeofenceStatus, $facultyGeofenceBody] = integration_http_json('/api/faculty/attendance/session', $facultyAccessToken, [
    'classEndTime' => $sessionClassEnd,
    'csId' => $facultyGeofenceClassId,
    'room' => 'Integration Room',
    'geofenceEnabled' => true,
    'openingTime' => $sessionOpeningTime,
    'presentCutoff' => $sessionPresentCutoff,
    'lateCutoff' => $sessionLateCutoff,
    'geofenceRadiusMeters' => 100,
    'latitude' => 13.1436,
    'longitude' => 123.7438,
]);
expect_same(422, $facultyGeofenceStatus, 'Faculty geofenced session requires geofenceLatitude/geofenceLongitude, not legacy latitude/longitude');
expect_same('geofenceLatitude', $facultyGeofenceBody['errors'][0]['field'] ?? null, 'Faculty missing geofence location is reported on geofenceLatitude');

// REG-009: a user cannot change their own login email.
// The email check runs before anything is written, so valid name parts with
// a different email are rejected without changing the account.
$facultyEmailStmt = $pdo->prepare("SELECT login_email, display_name FROM user_accounts WHERE login_email = 'faculty@bicol-u.edu.ph'");
$facultyEmailStmt->execute();
$facultyAccountBefore = $facultyEmailStmt->fetch(PDO::FETCH_ASSOC);
[$facultyEmailChangeStatus, $facultyEmailChangeBody] = integration_http_json('/api/faculty/profile', $facultyAccessToken, [
    'prefix' => '',
    'firstName' => 'Email',
    'middleName' => '',
    'lastName' => 'Change',
    'suffix' => '',
    'email' => 'changed-faculty-' . bin2hex(random_bytes(3)) . '@bicol-u.edu.ph',
]);
expect_same(422, $facultyEmailChangeStatus, 'Faculty cannot change their own login email');
expect_same('email', $facultyEmailChangeBody['errors'][0]['field'] ?? null, 'Rejected email change is reported on the email field');
$facultyEmailStmt->execute();
expect_same($facultyAccountBefore, $facultyEmailStmt->fetch(PDO::FETCH_ASSOC), 'Rejected email change leaves the account unchanged');
[, $facultyProfileBody] = integration_http_get_json('/api/faculty/profile', $facultyAccessToken);
[$facultyNameOnlyStatus] = integration_http_json('/api/faculty/profile', $facultyAccessToken, [
    'name' => (string) ($facultyProfileBody['profile']['name'] ?? ''),
]);
expect_same(200, $facultyNameOnlyStatus, 'Faculty profile saves without an email field');
$facultyEmailStmt->execute();
expect_same($facultyAccountBefore, $facultyEmailStmt->fetch(PDO::FETCH_ASSOC), 'Faculty login email is unchanged after profile updates');

// ID-002 self-service name changes use one strict profile contract for all roles.
[$studentNameLoginStatus, $studentNameLoginBody] = integration_http_json('/api/auth/login', '', [
    'email' => 'student@bicol-u.edu.ph',
    'password' => $demoPasswords['student@bicol-u.edu.ph'],
]);
expect_same(200, $studentNameLoginStatus, 'Student name-change integration login succeeds');
$studentNameAccessToken = (string) ($studentNameLoginBody['access_token'] ?? '');
[$sheetStudentFacultyStatus] = integration_http_get_json('/api/faculty/attendance/sheet?csId=' . $secretarySessionClassId, $studentNameAccessToken);
[$sheetStudentDeanStatus] = integration_http_get_json('/api/admin/reports/attendance-sheet?csId=' . $secretarySessionClassId, $studentNameAccessToken);
expect_same([403, 403], [$sheetStudentFacultyStatus, $sheetStudentDeanStatus], 'A Student cannot read either attendance sheet');
$profileNameCases = [
    'Dean' => ['/api/admin/profile', $adminAccessToken, 'admin@bicol-u.edu.ph'],
    'Faculty' => ['/api/faculty/profile', $facultyAccessToken, 'faculty@bicol-u.edu.ph'],
    'Secretary' => ['/api/secretary/profile', $secretaryAccessToken, 'secretary@bicol-u.edu.ph'],
    'Student' => ['/api/student/profile', $studentNameAccessToken, 'student@bicol-u.edu.ph'],
];
$profileNameSnapshots = [];
$profileNameAccountStmt = $pdo->prepare(
    'SELECT ua.user_id, ua.person_id, ua.login_email, ua.display_name, ua.name_prefix, ua.first_name, ua.middle_name, ua.last_name, ua.name_suffix,
            pi.first_name AS canonical_first_name, pi.last_name AS canonical_last_name, pi.legacy_display_name
       FROM user_accounts ua JOIN person_identities pi ON pi.person_id = ua.person_id
      WHERE ua.login_email = ?'
);
$profileNameMfaCountStmt = $pdo->prepare(
    "SELECT COUNT(*) FROM security_tokens
      WHERE user_id = ? AND purpose = 'mfa_credential' AND mfa_status = 'enabled' AND revoked_at IS NULL"
);
$profileNameAuditCount = static function (int $userId) use ($pdo): int {
    $stmt = $pdo->prepare("SELECT COUNT(*) FROM audit_events WHERE action_code = 'profile_updated' AND target_type = 'user_account' AND target_id = ?");
    $stmt->execute([(string) $userId]);
    return (int) $stmt->fetchColumn();
};
foreach ($profileNameCases as $profileRole => [$profilePath, $profileToken, $profileEmail]) {
    $profileNameAccountStmt->execute([$profileEmail]);
    $snapshot = $profileNameAccountStmt->fetch(PDO::FETCH_ASSOC);
    expect_true(is_array($snapshot), "{$profileRole} self-service name fixture exists");
    $profileUserId = (int) $snapshot['user_id'];
    $profileNameMfaCountStmt->execute([$profileUserId]);
    expect_same(0, (int) $profileNameMfaCountStmt->fetchColumn(), "{$profileRole} begins with MFA disabled");
    $profileNameSnapshots[$profileRole] = $snapshot;

    $parts = [
        'prefix' => '',
        'firstName' => 'Change',
        'middleName' => 'Name',
        'lastName' => $profileRole,
        'suffix' => '',
    ];
    $auditBefore = $profileNameAuditCount($profileUserId);
    [$changeStatus, $changeBody] = integration_http_json($profilePath, $profileToken, $parts);
    expect_same(200, $changeStatus, "{$profileRole} can change their own name without MFA");
    expect_same('Change Name ' . $profileRole, $changeBody['name'] ?? null, "{$profileRole} change returns the composed display name");
    expect_same('Change', $changeBody['firstName'] ?? null, "{$profileRole} change returns all five name parts");
    expect_same($auditBefore + 1, $profileNameAuditCount($profileUserId), "{$profileRole} successful name change appends one profile audit event");
}

$studentProfileAccountId = (int) $profileNameSnapshots['Student']['user_id'];
$studentNoopPersonStampStmt = $pdo->prepare(
    'SELECT pi.updated_at FROM person_identities pi JOIN user_accounts ua ON ua.person_id = pi.person_id WHERE ua.user_id = ?'
);
$studentNoopPersonStampStmt->execute([$studentProfileAccountId]);
$studentNameStampBefore = $studentNoopPersonStampStmt->fetchColumn();
$studentNoopAuditBefore = $profileNameAuditCount($studentProfileAccountId);
[$studentNoopStatus, $studentNoopBody] = integration_http_json('/api/student/profile', $studentNameAccessToken, [
    'prefix' => '', 'firstName' => 'Change', 'middleName' => 'Name', 'lastName' => 'Student', 'suffix' => '',
]);
expect_same(200, $studentNoopStatus, 'Unchanged composed Student name returns HTTP 200');
expect_same('Change Name Student', $studentNoopBody['name'] ?? null, 'Unchanged Student name response returns the current display name');
$studentNoopPersonStampStmt->execute([$studentProfileAccountId]);
expect_same($studentNameStampBefore, $studentNoopPersonStampStmt->fetchColumn(), 'Unchanged composed name does not write the canonical identity');
expect_same($studentNoopAuditBefore, $profileNameAuditCount($studentProfileAccountId), 'Unchanged composed name does not append an audit event');

[$identityKeyStatus, $identityKeyBody] = integration_http_json('/api/admin/profile', $adminAccessToken, [
    'prefix' => '', 'firstName' => 'Blocked', 'middleName' => '', 'lastName' => 'Identity', 'suffix' => '', 'studentNumber' => '999999',
]);
expect_same(422, $identityKeyStatus, 'Self-service profile rejects identity-critical keys');
expect_same('studentNumber', $identityKeyBody['errors'][0]['field'] ?? null, 'Identity-key rejection includes a studentNumber field error');

// Exercise step-up using the production TOTP verifier and its one-time-step guard.
$facultyProfileAccountId = (int) $profileNameSnapshots['Faculty']['user_id'];
$facultyMfaSecret = mfa_generate_secret();
$facultyMfaEncrypted = mfa_encrypt_secret($facultyMfaSecret, config_key_bytes_exact($config['mfa']['encryption_key_b64'], 32, 'MFA_ENCRYPTION_KEY'));
$facultyMfaInsert = $pdo->prepare(
    "INSERT INTO security_tokens
        (purpose, user_id, ciphertext, nonce, auth_tag, enc_key_version, enc_algorithm,
         totp_algorithm, digit_count, period_seconds, mfa_status, mfa_verified_at, issued_at)
     VALUES ('mfa_credential', ?, ?, ?, ?, 1, 'AES-256-GCM', 'sha1', 6, 30, 'enabled', CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6))
     RETURNING token_id"
);
$facultyMfaInsert->bindValue(1, $facultyProfileAccountId, PDO::PARAM_INT);
pdo_bind_binary($facultyMfaInsert, 2, $facultyMfaEncrypted['ciphertext']);
pdo_bind_binary($facultyMfaInsert, 3, $facultyMfaEncrypted['nonce']);
pdo_bind_binary($facultyMfaInsert, 4, $facultyMfaEncrypted['auth_tag']);
$facultyMfaInsert->execute();
$facultyMfaTokenId = (int) $facultyMfaInsert->fetchColumn();
$facultyMfaPayload = ['prefix' => '', 'firstName' => 'Mfa', 'middleName' => 'Stepup', 'lastName' => 'Faculty', 'suffix' => ''];
$facultyMfaAuditBefore = $profileNameAuditCount($facultyProfileAccountId);
[$missingNameCodeStatus, $missingNameCodeBody] = integration_http_json('/api/faculty/profile', $facultyAccessToken, $facultyMfaPayload);
expect_same(403, $missingNameCodeStatus, 'MFA-protected name change requires an authenticator code');
expect_same('TWO_FACTOR_REQUIRED', $missingNameCodeBody['code'] ?? null, 'Missing name-change code uses TWO_FACTOR_REQUIRED');
$currentNameStep = intdiv(time(), 30);
$currentNameSteps = [$currentNameStep - 1, $currentNameStep, $currentNameStep + 1];
$currentNameCodes = array_map(static fn(int $step): string => mfa_compute_totp($facultyMfaSecret, $step)['code'], $currentNameSteps);
$wrongNameCode = '000000';
while (in_array($wrongNameCode, $currentNameCodes, true)) {
    $wrongNameCode = str_pad((string) (((int) $wrongNameCode + 1) % 1000000), 6, '0', STR_PAD_LEFT);
}
[$wrongNameCodeStatus, $wrongNameCodeBody] = integration_http_json('/api/faculty/profile', $facultyAccessToken, $facultyMfaPayload + ['code' => $wrongNameCode]);
expect_same(403, $wrongNameCodeStatus, 'Wrong authenticator code blocks a name change');
expect_same('INVALID_TWO_FACTOR_CODE', $wrongNameCodeBody['code'] ?? null, 'Wrong authenticator code uses INVALID_TWO_FACTOR_CODE');
$facultyRecovery = mfa_generate_recovery_codes(1);
$facultyRecoveryInsert = $pdo->prepare("INSERT INTO security_tokens (purpose, user_id, secret_hash, issued_at) VALUES ('mfa_recovery', ?, ?, CURRENT_TIMESTAMP(6))");
$facultyRecoveryInsert->execute([$facultyProfileAccountId, $facultyRecovery['hashes'][0]]);
[$recoveryNameCodeStatus, $recoveryNameCodeBody] = integration_http_json('/api/faculty/profile', $facultyAccessToken, $facultyMfaPayload + ['code' => $facultyRecovery['codes'][0]]);
expect_same(403, $recoveryNameCodeStatus, 'Recovery code cannot confirm a name change');
expect_same('INVALID_TWO_FACTOR_CODE', $recoveryNameCodeBody['code'] ?? null, 'Recovery code rejection uses INVALID_TWO_FACTOR_CODE');
expect_same($facultyMfaAuditBefore, $profileNameAuditCount($facultyProfileAccountId), 'Missing, wrong, and recovery codes do not append profile audits');
$facultyMfaCurrentName = $pdo->prepare('SELECT display_name FROM user_accounts WHERE user_id = ?');
$facultyMfaCurrentName->execute([$facultyProfileAccountId]);
expect_same('Change Name Faculty', $facultyMfaCurrentName->fetchColumn(), 'Failed MFA checks leave the name unchanged');
$validNameCode = mfa_compute_totp($facultyMfaSecret, intdiv(time(), 30))['code'];
[$validNameCodeStatus, $validNameCodeBody] = integration_http_json('/api/faculty/profile', $facultyAccessToken, $facultyMfaPayload + ['code' => $validNameCode]);
expect_same(200, $validNameCodeStatus, 'Valid authenticator code permits a name change');
expect_same('Mfa Stepup Faculty', $validNameCodeBody['name'] ?? null, 'Valid MFA name change returns the composed display name');
[$reusedNameCodeStatus, $reusedNameCodeBody] = integration_http_json('/api/faculty/profile', $facultyAccessToken, [
    'prefix' => '', 'firstName' => 'Mfa', 'middleName' => 'Replayed', 'lastName' => 'Faculty', 'suffix' => '', 'code' => $validNameCode,
]);
expect_same(403, $reusedNameCodeStatus, 'Accepted authenticator step cannot be reused for another name change');
expect_same('INVALID_TWO_FACTOR_CODE', $reusedNameCodeBody['code'] ?? null, 'Reused authenticator step uses INVALID_TWO_FACTOR_CODE');
$pdo->prepare("UPDATE security_tokens SET mfa_status = 'revoked', revoked_at = CURRENT_TIMESTAMP(6), revocation_reason = 'Name-change integration fixture complete' WHERE token_id = ?")
    ->execute([$facultyMfaTokenId]);
$pdo->prepare("UPDATE security_tokens SET revoked_at = CURRENT_TIMESTAMP(6), revocation_reason = 'Name-change integration fixture complete' WHERE user_id = ? AND purpose = 'mfa_recovery' AND used_at IS NULL AND revoked_at IS NULL")
    ->execute([$facultyProfileAccountId]);

foreach ($profileNameCases as $profileRole => [$profilePath, $profileToken]) {
    $snapshot = $profileNameSnapshots[$profileRole];
    if ($snapshot['canonical_first_name'] === null || $snapshot['canonical_last_name'] === null) {
        // A legacy unsplit fixture name cannot be resubmitted through the
        // structured Change Name contract; restore the preserved legacy value directly.
        $pdo->prepare('UPDATE person_identities SET name_prefix = NULL, first_name = NULL, middle_name = NULL, last_name = NULL, name_suffix = NULL, legacy_display_name = ? WHERE person_id = ?')
            ->execute([$snapshot['legacy_display_name'], (int) $snapshot['person_id']]);
        $pdo->prepare('UPDATE user_accounts SET name_prefix = NULL, first_name = NULL, middle_name = NULL, last_name = NULL, name_suffix = NULL, display_name = ? WHERE user_id = ?')
            ->execute([$snapshot['display_name'], (int) $snapshot['user_id']]);
        $profileNameAccountStmt->execute([$snapshot['login_email']]);
        expect_same($snapshot['display_name'], $profileNameAccountStmt->fetch(PDO::FETCH_ASSOC)['display_name'] ?? null, "{$profileRole} legacy test profile name is restored after coverage");
        continue;
    }
    [$restoreStatus, $restoreBody] = integration_http_json($profilePath, $profileToken, [
        'prefix' => $snapshot['name_prefix'] ?? '',
        'firstName' => $snapshot['first_name'] ?? '',
        'middleName' => $snapshot['middle_name'] ?? '',
        'lastName' => $snapshot['last_name'] ?? '',
        'suffix' => $snapshot['name_suffix'] ?? '',
    ]);
    expect_same(200, $restoreStatus, "{$profileRole} test profile identity is restored after coverage " . json_encode($restoreBody['errors'] ?? $restoreBody['message'] ?? null));
}

// Name rules: prefixes and suffixes contain letters (no "Dr2" or "123"), and a
// middle name may be a single initial.
foreach (['prefix' => 'Dr2', 'suffix' => '123'] as $badAffixField => $badAffixValue) {
    [$badAffixStatus, $badAffixBody] = integration_http_json('/api/admin/faculty-invitations', $adminAccessToken, [
        'firstName' => 'Affix',
        'lastName' => 'Check',
        $badAffixField => $badAffixValue,
        'email' => 'affix-check-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph',
    ]);
    expect_same(422, $badAffixStatus, "Faculty invitation rejects {$badAffixField} \"{$badAffixValue}\"");
    expect_same($badAffixField, $badAffixBody['errors'][0]['field'] ?? null, "Rejected {$badAffixField} is reported on its field");
}
[$middleInitialStatus] = integration_http_json('/api/admin/faculty-invitations', $adminAccessToken, [
    'prefix' => 'Dr.',
    'firstName' => 'Initial',
    'middleName' => 'M.',
    'lastName' => 'Check',
    'suffix' => 'Jr.',
    'email' => 'initial-check-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph',
]);
expect_same(201, $middleInitialStatus, 'Faculty invitation accepts a single-letter middle initial');

$facultyInvitationEmail = 'invite-faculty-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph';
[$facultyInvitationStatus, $facultyInvitationBody] = integration_http_json('/api/admin/faculty-invitations', $adminAccessToken, [
    'prefix' => 'Dr.',
    'firstName' => 'Invitation',
    'lastName' => 'Faculty',
    'email' => $facultyInvitationEmail,
]);
expect_same(201, $facultyInvitationStatus, 'Admin can issue a Faculty invitation');
expect_same(null, $facultyInvitationBody['invitation_link'] ?? null, 'Test environment does not expose raw invitation tokens');
expect_same('Sent', $facultyInvitationBody['delivery_status'] ?? null, 'Faculty invitation reports successful email delivery separately from issuance');
$facultyInvitationAccountStmt = $pdo->prepare('SELECT user_id, role, status FROM user_accounts WHERE login_email = ?');
$facultyInvitationAccountStmt->execute([$facultyInvitationEmail]);
$facultyInvitationAccount = $facultyInvitationAccountStmt->fetch(PDO::FETCH_ASSOC);
expect_same('faculty', $facultyInvitationAccount['role'] ?? null, 'Faculty invitation fixes the Faculty role');
expect_same('Pending Activation', $facultyInvitationAccount['status'] ?? null, 'Invited Faculty cannot log in before acceptance');
$facultyInvitationTokenStmt = $pdo->prepare(
    "SELECT octet_length(token_digest) AS digest_length, used_at, revoked_at,
            (expires_at - issued_at) >= INTERVAL '6 days 23 hours' AS seven_day_lifetime
       FROM security_tokens WHERE purpose = 'faculty_invitation' AND user_id = ?
       ORDER BY token_id DESC LIMIT 1"
);
$facultyInvitationTokenStmt->execute([(int) $facultyInvitationAccount['user_id']]);
$facultyInvitationToken = $facultyInvitationTokenStmt->fetch(PDO::FETCH_ASSOC);
expect_same(32, (int) ($facultyInvitationToken['digest_length'] ?? 0), 'Faculty invitation persists only a 32-byte digest');
expect_true(in_array($facultyInvitationToken['seven_day_lifetime'] ?? null, [true, 't', '1', 1], true), 'Faculty invitation uses a seven-day expiry');
$facultyInvitationRawToken = base64url_encode(random_bytes(32));
$facultyInvitationRawDigest = hash('sha256', $facultyInvitationRawToken, true);
$facultyInvitationReplaceDigest = $pdo->prepare(
    "UPDATE security_tokens
        SET token_digest = ?
      WHERE token_id = (
          SELECT token_id FROM security_tokens
           WHERE purpose = 'faculty_invitation' AND user_id = ?
           ORDER BY token_id DESC LIMIT 1
      )"
);
pdo_bind_binary($facultyInvitationReplaceDigest, 1, $facultyInvitationRawDigest);
$facultyInvitationReplaceDigest->bindValue(2, (int) $facultyInvitationAccount['user_id'], PDO::PARAM_INT);
$facultyInvitationReplaceDigest->execute();
expect_same(1, $facultyInvitationReplaceDigest->rowCount(), 'Invitation edit fixture has a replaceable live token');
$facultyVersionBeforeEditStmt = $pdo->prepare('SELECT token_version FROM user_accounts WHERE user_id = ?');
$facultyVersionBeforeEditStmt->execute([(int) $facultyInvitationAccount['user_id']]);
$facultyVersionBeforeEdit = (int) $facultyVersionBeforeEditStmt->fetchColumn();
[$facultyEditStatus, $facultyEditBody] = integration_http_json('/api/admin/faculty-invitations/update', $adminAccessToken, [
    'id' => (string) $facultyInvitationAccount['user_id'],
    'email' => $facultyInvitationEmail,
    'prefix' => 'Dr.',
    'firstName' => 'Edited',
    'middleName' => 'Pending',
    'lastName' => 'Faculty',
]);
expect_same(200, $facultyEditStatus, 'Admin can edit a pending Faculty invitation');
expect_same('Dr. Edited Pending Faculty', $facultyEditBody['invitation']['name'] ?? null, 'Faculty invitation edit persists structured identity fields');
$facultyVersionAfterEditStmt = $pdo->prepare('SELECT token_version, display_name FROM user_accounts WHERE user_id = ?');
$facultyVersionAfterEditStmt->execute([(int) $facultyInvitationAccount['user_id']]);
$facultyVersionAfterEdit = $facultyVersionAfterEditStmt->fetch(PDO::FETCH_ASSOC);
expect_same($facultyVersionBeforeEdit + 1, (int) ($facultyVersionAfterEdit['token_version'] ?? -1), 'Faculty invitation edit increments the account token version');
expect_same('Dr. Edited Pending Faculty', $facultyVersionAfterEdit['display_name'] ?? null, 'Faculty invitation edit persists the canonical display name');
$facultyEditTokenStatesStmt = $pdo->prepare(
    "SELECT COUNT(*) FILTER (WHERE used_at IS NULL AND revoked_at IS NULL) AS live_count,
            COUNT(*) FILTER (WHERE revoked_at IS NOT NULL) AS revoked_count
       FROM security_tokens WHERE purpose = 'faculty_invitation' AND user_id = ?"
);
$facultyEditTokenStatesStmt->execute([(int) $facultyInvitationAccount['user_id']]);
$facultyEditTokenStates = $facultyEditTokenStatesStmt->fetch(PDO::FETCH_ASSOC);
expect_same(1, (int) ($facultyEditTokenStates['live_count'] ?? 0), 'Faculty invitation edit leaves one live replacement token');
expect_same(1, (int) ($facultyEditTokenStates['revoked_count'] ?? 0), 'Faculty invitation edit revokes the previous live token');
[$facultyOldTokenInspectStatus] = integration_http_get_json('/api/auth/faculty/invitation?token=' . rawurlencode($facultyInvitationRawToken), '');
expect_same(400, $facultyOldTokenInspectStatus, 'Faculty invitation edit invalidates the previous raw token');
$facultyEditedDigestStmt = $pdo->prepare(
    "SELECT token_digest
       FROM security_tokens
      WHERE purpose = 'faculty_invitation' AND user_id = ?
      ORDER BY token_id DESC LIMIT 1"
);
$facultyEditedDigestStmt->execute([(int) $facultyInvitationAccount['user_id']]);
$facultyEditedDigest = pdo_binary_value($facultyEditedDigestStmt->fetchColumn());
expect_true($facultyEditedDigest !== null && strlen($facultyEditedDigest) === 32 && !hash_equals($facultyInvitationRawDigest, $facultyEditedDigest), 'Faculty invitation edit persists a fresh replacement digest');
$legacyFacultyName = 'Dr. Invitation Faculty, DMD';
$pdo->prepare('UPDATE user_accounts SET display_name = ?, status = ? WHERE user_id = ?')->execute([$legacyFacultyName, 'Pending Approval', (int) $facultyInvitationAccount['user_id']]);
[$facultyReissueStatus] = integration_http_json('/api/admin/faculty-invitations/reissue', $adminAccessToken, [
    'id' => (string) $facultyInvitationAccount['user_id'],
]);
expect_same(201, $facultyReissueStatus, 'Admin can reissue an unaccepted Faculty invitation with a legacy display name');
$reissuedFacultyAccountStmt = $pdo->prepare('SELECT login_email, display_name, status FROM user_accounts WHERE user_id = ?');
$reissuedFacultyAccountStmt->execute([(int) $facultyInvitationAccount['user_id']]);
$reissuedFacultyAccount = $reissuedFacultyAccountStmt->fetch(PDO::FETCH_ASSOC);
expect_same($facultyInvitationEmail, $reissuedFacultyAccount['login_email'] ?? null, 'Faculty reissue preserves the stored email identity');
expect_same('Dr. Edited Pending Faculty', $reissuedFacultyAccount['display_name'] ?? null, 'Faculty reissue uses the composed canonical display name');
expect_same('Pending Activation', $reissuedFacultyAccount['status'] ?? null, 'Faculty reissue returns the account to pending activation');
[$facultyReissueMismatchStatus] = integration_http_json('/api/admin/faculty-invitations/reissue', $adminAccessToken, [
    'id' => (string) $facultyInvitationAccount['user_id'],
    'email' => 'different-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph',
]);
expect_same(400, $facultyReissueMismatchStatus, 'Faculty reissue rejects browser-supplied identity changes');
$facultyTokenStatesStmt = $pdo->prepare(
    "SELECT COUNT(*) FILTER (WHERE used_at IS NULL AND revoked_at IS NULL) AS live_count,
            COUNT(*) FILTER (WHERE revoked_at IS NOT NULL) AS revoked_count
       FROM security_tokens WHERE purpose = 'faculty_invitation' AND user_id = ?"
);
$facultyTokenStatesStmt->execute([(int) $facultyInvitationAccount['user_id']]);
$facultyTokenStates = $facultyTokenStatesStmt->fetch(PDO::FETCH_ASSOC);
expect_same(1, (int) ($facultyTokenStates['live_count'] ?? 0), 'Faculty reissue leaves exactly one unconsumed live token');
expect_same(2, (int) ($facultyTokenStates['revoked_count'] ?? 0), 'Faculty reissue revokes every previous invitation token');
// Email History: the Dean's Faculty invitations (create, email correction, reissue) are recorded under the Dean.
$deanSenderId = (int) $pdo->query("SELECT user_id FROM user_accounts WHERE login_email = 'admin@bicol-u.edu.ph'")->fetchColumn();
$deanInvitationRowsStmt = $pdo->prepare('SELECT email_type, status, sender_user_id, message_body, action_uuid FROM email_outbox WHERE recipient_email = ? ORDER BY email_id');
$deanInvitationRowsStmt->execute([$facultyInvitationEmail]);
$deanInvitationRows = $deanInvitationRowsStmt->fetchAll(PDO::FETCH_ASSOC);
$deanInvitationTypes = array_values(array_unique(array_column($deanInvitationRows, 'email_type')));
sort($deanInvitationTypes);
expect_same(['Faculty Invitation', 'Faculty Invitation (email corrected)', 'Faculty Invitation (reissued)'], $deanInvitationTypes, 'Dean create, email correction and reissue are each recorded in the outbox');
expect_same([$deanSenderId], array_values(array_unique(array_map('intval', array_column($deanInvitationRows, 'sender_user_id')))), 'Dean invitation outbox rows are owned by the Dean');
expect_true(count(array_filter($deanInvitationRows, static fn(array $row): bool => in_array($row['status'], ['Sent', 'Suppressed'], true))) === count($deanInvitationRows), 'Dean invitation outbox rows are finished as Sent or Suppressed');
expect_true(count(array_unique(array_column($deanInvitationRows, 'action_uuid'))) === count($deanInvitationRows), 'Each Dean invitation email is its own send action');
[$adminLogsStatus, $adminLogsBody] = integration_http_get_json('/api/admin/email-logs', $adminAccessToken);
expect_same(200, $adminLogsStatus, 'The Dean can read the Email History');
$deanLoggedTypes = array_values(array_unique(array_map(
    static fn(array $action): string => (string) $action['type'],
    array_filter($adminLogsBody['actions'] ?? [], static fn(array $action): bool => ($action['recipients'][0]['email'] ?? null) === $facultyInvitationEmail)
)));
sort($deanLoggedTypes);
expect_same($deanInvitationTypes, $deanLoggedTypes, 'The Dean Email History lists the invitation actions');
$deanInvitationActions = array_values(array_filter($adminLogsBody['actions'] ?? [], static fn(array $action): bool => ($action['recipients'][0]['email'] ?? null) === $facultyInvitationEmail));
foreach ($deanInvitationActions as $deanInvitationAction) {
    expect_true(array_key_exists('invitationId', $deanInvitationAction), 'Every Email History action carries an invitationId key');
    expect_same((string) $facultyInvitationAccount['user_id'], $deanInvitationAction['invitationId'], 'Send, email correction and reissue actions carry the invitation id');
}
$deanLogsJson = json_encode($adminLogsBody, JSON_THROW_ON_ERROR);
expect_true(!str_contains($deanLogsJson, 'message_body') && !str_contains($deanLogsJson, '"subject"') && !str_contains($deanLogsJson, 'activate-faculty'), 'The Dean Email History never returns subjects, bodies or token links');
[$facultyAdminLogsStatus] = integration_http_get_json('/api/admin/email-logs', $facultyAccessToken);
expect_same(403, $facultyAdminLogsStatus, 'Faculty cannot read the Dean Email History');
[, $facultyOwnLogsBody] = integration_http_get_json('/api/faculty/email-logs', $facultyAccessToken);
expect_true(!str_contains(json_encode($facultyOwnLogsBody, JSON_THROW_ON_ERROR), $facultyInvitationEmail), 'Faculty Email History never shows the Dean invitations');
[$facultyListStatus, $facultyListBody] = integration_http_get_json('/api/admin/faculty-invitations', $adminAccessToken);
expect_same(200, $facultyListStatus, 'Admin can view Faculty invitation state');
$listedFacultyInvitation = array_values(array_filter($facultyListBody['invitations'] ?? [], static fn(array $item): bool => $item['email'] === $facultyInvitationEmail))[0] ?? null;
expect_same('Pending', $listedFacultyInvitation['status'] ?? null, 'Faculty invitation list reports the current pending state');
$listedLegacyFaculty = array_values(array_filter($facultyListBody['invitations'] ?? [], static fn(array $item): bool => $item['email'] === 'faculty@bicol-u.edu.ph'))[0] ?? null;
expect_same('Active', $listedLegacyFaculty['status'] ?? null, 'Legacy Active Faculty is shown as Active, not as having accepted an invitation');
[$nonAdminInviteStatus] = integration_http_json('/api/admin/faculty-invitations', $facultyAccessToken, [
    'firstName' => 'Unauthorized',
    'lastName' => 'Faculty',
    'email' => 'unauthorized-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph',
]);
expect_same(403, $nonAdminInviteStatus, 'Faculty cannot issue Admin-authorized Faculty invitations');
[$activeFacultyConflictStatus] = integration_http_json('/api/admin/faculty-invitations', $adminAccessToken, [
    'firstName' => 'Existing',
    'lastName' => 'Faculty',
    'email' => 'faculty@bicol-u.edu.ph',
]);
expect_same(409, $activeFacultyConflictStatus, 'Admin invitation does not overwrite an Active Faculty account');
[$publicFacultySignupStatus] = integration_http_json('/api/auth/register', '', ['name' => 'Public Signup', 'email' => 'public-signup@bicol-u.edu.ph', 'password' => 'PublicPass123!']);
expect_same(404, $publicFacultySignupStatus, 'Public Faculty registration endpoint is retired');

$knownFacultyToken = base64url_encode(random_bytes(32));
$knownFacultyDigest = hash('sha256', $knownFacultyToken, true);
$acceptFacultyEmail = 'accept-faculty-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph';
$acceptFacultyInsert = $pdo->prepare(
    "INSERT INTO user_accounts (login_email, password_hash, role, display_name, status, created_at)
     VALUES (?, ?, 'faculty', 'Dr. Acceptance Faculty', 'Pending Activation', CURRENT_TIMESTAMP(6))
     RETURNING user_id"
);
$acceptFacultyInsert->execute([$acceptFacultyEmail, password_hash(base64url_encode(random_bytes(32)), PASSWORD_DEFAULT)]);
$acceptFacultyId = (int) $acceptFacultyInsert->fetchColumn();
$acceptFacultyTokenInsert = $pdo->prepare(
    "INSERT INTO security_tokens (purpose, user_id, token_digest, issued_at, expires_at)
     VALUES ('faculty_invitation', ?, ?, CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6) + INTERVAL '7 days')"
);
$acceptFacultyTokenInsert->bindValue(1, $acceptFacultyId, PDO::PARAM_INT);
pdo_bind_binary($acceptFacultyTokenInsert, 2, $knownFacultyDigest);
$acceptFacultyTokenInsert->execute();
[$facultyInspectStatus, $facultyInspectBody] = integration_http_get_json('/api/auth/faculty/invitation?token=' . rawurlencode($knownFacultyToken), '');
expect_same(200, $facultyInspectStatus, 'Valid Faculty invitation is inspectable');
expect_same($acceptFacultyEmail, $facultyInspectBody['invitation']['email'] ?? null, 'Inspection shows the invited Faculty identity');
[$facultyGoogleAcceptStatus] = integration_http_json('/api/auth/faculty/activate', '', ['token' => $knownFacultyToken, 'password' => 'FacultyInvitePass123!', 'credential' => 'google-id-token']);
expect_same(400, $facultyGoogleAcceptStatus, 'Faculty invitation acceptance rejects a Google credential (REG-003)');
[$facultyAcceptStatus, $facultyAcceptBody] = integration_http_json('/api/auth/faculty/activate', '', ['token' => $knownFacultyToken, 'password' => 'FacultyInvitePass123!']);
expect_same(200, $facultyAcceptStatus, 'Faculty invitation acceptance activates with a required password');
expect_same('/login', $facultyAcceptBody['sign_in_path'] ?? null, 'Faculty invitation acceptance answers sign_in_path /login (12.8)');
$acceptedFacultyStmt = $pdo->prepare('SELECT role, status, password_hash FROM user_accounts WHERE user_id = ?');
$acceptedFacultyStmt->execute([$acceptFacultyId]);
$acceptedFaculty = $acceptedFacultyStmt->fetch(PDO::FETCH_ASSOC);
expect_same('faculty', $acceptedFaculty['role'] ?? null, 'Faculty acceptance preserves the invited role');
expect_same('Active', $acceptedFaculty['status'] ?? null, 'Faculty acceptance requires no second approval');
expect_true(password_verify('FacultyInvitePass123!', (string) ($acceptedFaculty['password_hash'] ?? '')), 'Faculty acceptance stores the created DentiSYS password');
[$facultyReplayStatus] = integration_http_json('/api/auth/faculty/activate', '', ['token' => $knownFacultyToken, 'password' => 'AnotherFacultyPass123!']);
expect_same(400, $facultyReplayStatus, 'Consumed Faculty invitation cannot be reused');
[$unknownFacultyTokenStatus] = integration_http_json('/api/auth/faculty/activate', '', ['token' => base64url_encode(random_bytes(32)), 'password' => 'AnotherFacultyPass123!']);
expect_same(400, $unknownFacultyTokenStatus, 'Unknown Faculty invitation cannot be accepted');
[$acceptedFacultyLoginStatus] = integration_http_json('/api/auth/login', '', ['email' => $acceptFacultyEmail, 'password' => 'FacultyInvitePass123!']);
expect_same(200, $acceptedFacultyLoginStatus, 'Activated Faculty can log in with the created password');
[$acceptedFacultyListStatus, $acceptedFacultyListBody] = integration_http_get_json('/api/admin/faculty-invitations', $adminAccessToken);
expect_same(200, $acceptedFacultyListStatus, 'Admin can inspect accepted Faculty invitation state');
$listedAcceptedFaculty = array_values(array_filter($acceptedFacultyListBody['invitations'] ?? [], static fn(array $item): bool => $item['email'] === $acceptFacultyEmail))[0] ?? null;
expect_same('Accepted', $listedAcceptedFaculty['status'] ?? null, 'Faculty accepted through the invitation lifecycle is labeled Accepted');

$expiredFacultyToken = base64url_encode(random_bytes(32));
$expiredFacultyDigest = hash('sha256', $expiredFacultyToken, true);
$expiredFacultyEmail = 'expired-faculty-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph';
$expiredFacultyInsert = $pdo->prepare(
    "INSERT INTO user_accounts (login_email, password_hash, role, display_name, status, created_at)
     VALUES (?, ?, 'faculty', 'Expired Invitation Faculty', 'Pending Activation', CURRENT_TIMESTAMP(6)) RETURNING user_id"
);
$expiredFacultyInsert->execute([$expiredFacultyEmail, password_hash(base64url_encode(random_bytes(32)), PASSWORD_DEFAULT)]);
$expiredFacultyId = (int) $expiredFacultyInsert->fetchColumn();
$expiredFacultyTokenInsert = $pdo->prepare(
    "INSERT INTO security_tokens (purpose, user_id, token_digest, issued_at, expires_at)
     VALUES ('faculty_invitation', ?, ?, CURRENT_TIMESTAMP(6) - INTERVAL '8 days', CURRENT_TIMESTAMP(6) - INTERVAL '1 day')"
);
$expiredFacultyTokenInsert->bindValue(1, $expiredFacultyId, PDO::PARAM_INT);
pdo_bind_binary($expiredFacultyTokenInsert, 2, $expiredFacultyDigest);
$expiredFacultyTokenInsert->execute();
[$expiredFacultyAcceptStatus] = integration_http_json('/api/auth/faculty/activate', '', ['token' => $expiredFacultyToken, 'password' => 'FacultyInvitePass123!']);
expect_same(400, $expiredFacultyAcceptStatus, 'Expired Faculty invitation cannot be accepted');
$revokeExpiredFacultyToken = $pdo->prepare('UPDATE security_tokens SET revoked_at = CURRENT_TIMESTAMP(6) WHERE purpose = ? AND token_digest = ?');
$revokeExpiredFacultyToken->bindValue(1, 'faculty_invitation', PDO::PARAM_STR);
pdo_bind_binary($revokeExpiredFacultyToken, 2, $expiredFacultyDigest);
$revokeExpiredFacultyToken->execute();
[$revokedFacultyAcceptStatus] = integration_http_json('/api/auth/faculty/activate', '', ['token' => $expiredFacultyToken, 'password' => 'FacultyInvitePass123!']);
expect_same(400, $revokedFacultyAcceptStatus, 'Revoked Faculty invitation cannot be accepted');
$revokeFacultyToken = base64url_encode(random_bytes(32));
$revokeFacultyDigest = hash('sha256', $revokeFacultyToken, true);
$revokeFacultyEmail = 'revoke-faculty-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph';
$revokeFacultyInsert = $pdo->prepare(
    "INSERT INTO user_accounts (login_email, password_hash, role, display_name, status, created_at)
     VALUES (?, ?, 'faculty', 'Revoke Fixture Faculty', 'Pending Activation', CURRENT_TIMESTAMP(6))
     RETURNING user_id"
);
$revokeFacultyInsert->execute([$revokeFacultyEmail, password_hash(base64url_encode(random_bytes(32)), PASSWORD_DEFAULT)]);
$revokeFacultyId = (int) $revokeFacultyInsert->fetchColumn();
$revokeFacultyTokenInsert = $pdo->prepare(
    "INSERT INTO security_tokens (purpose, user_id, token_digest, issued_at, expires_at)
     VALUES ('faculty_invitation', ?, ?, CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6) + INTERVAL '7 days')"
);
$revokeFacultyTokenInsert->bindValue(1, $revokeFacultyId, PDO::PARAM_INT);
pdo_bind_binary($revokeFacultyTokenInsert, 2, $revokeFacultyDigest);
$revokeFacultyTokenInsert->execute();
[$revokeFacultyStatus, $revokeFacultyBody] = integration_http_json('/api/admin/faculty-invitations/revoke', $adminAccessToken, [
    'id' => (string) $revokeFacultyId,
]);
expect_same(200, $revokeFacultyStatus, 'Admin can revoke a pending Faculty invitation');
expect_same('Revoked', $revokeFacultyBody['statusValue'] ?? null, 'Faculty invitation revoke returns the revoked state');
$revokeFacultyStateStmt = $pdo->prepare('SELECT revoked_at, revocation_reason FROM security_tokens WHERE purpose = ? AND user_id = ?');
$revokeFacultyStateStmt->execute(['faculty_invitation', $revokeFacultyId]);
$revokeFacultyState = $revokeFacultyStateStmt->fetch(PDO::FETCH_ASSOC);
expect_true(($revokeFacultyState['revoked_at'] ?? null) !== null, 'Faculty invitation revoke persists token invalidation');
expect_same('Revoked by administrator', $revokeFacultyState['revocation_reason'] ?? null, 'Faculty invitation revoke persists its bounded reason');
[$revokeFacultyAcceptStatus] = integration_http_json('/api/auth/faculty/activate', '', [
    'token' => $revokeFacultyToken,
    'password' => 'FacultyInvitePass123!',
]);
expect_same(400, $revokeFacultyAcceptStatus, 'Revoked Faculty invitation token cannot be activated');

// ATT-001: every new session needs a class end time at or after the Late cutoff.
[$noEndTimeStatus, $noEndTimeBody] = integration_http_json('/api/secretary/attendance/session', $secretaryAccessToken, [
    'csId' => $secretarySessionClassId,
    'room' => 'Integration Room',
    'openingTime' => '08:00',
    'presentCutoff' => '09:00',
    'lateCutoff' => '10:00',
]);
expect_same(422, $noEndTimeStatus, 'A session without a class end time is rejected');
expect_same('classEndTime', $noEndTimeBody['errors'][0]['field'] ?? null, 'The missing class end time is reported on its field');
[$earlyEndStatus] = integration_http_json('/api/faculty/attendance/session', $facultyAccessToken, [
    'csId' => $facultyGeofenceClassId,
    'room' => 'Integration Room',
    'openingTime' => '08:00',
    'presentCutoff' => '09:00',
    'lateCutoff' => '10:00',
    'classEndTime' => '09:30',
]);
expect_same(422, $earlyEndStatus, 'A class end time before the Late cutoff is rejected');

// REG-010 first Dean from deployment configuration. Every step runs in one
// transaction that is rolled back, so the shared integration data is unchanged.
$firstDeanContext = ['request_id' => uuid_v4_string(), 'ip_address' => null, 'user_agent' => 'integration', 'http_method' => 'CLI', 'endpoint' => 'integration'];
$firstDeanSettings = ['email' => 'first.dean.' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph', 'prefix' => 'Dr.', 'firstName' => 'Lourdes', 'lastName' => 'Villamor'];
$pdo->beginTransaction();
try {
    expect_same('not_configured', first_dean_invitation_issue($pdo, $config, ['email' => ''], $firstDeanContext)['action'], 'First Dean bootstrap does nothing without FIRST_DEAN_EMAIL');
    expect_same('skipped', first_dean_invitation_issue($pdo, $config, $firstDeanSettings, $firstDeanContext)['action'], 'First Dean bootstrap does nothing once a Dean account exists');
    // Simulate a database with no Dean account.
    $pdo->exec("UPDATE user_accounts SET status = 'Disabled', role = 'faculty' WHERE role = 'admin'");
    $firstDean = first_dean_invitation_issue($pdo, $config, $firstDeanSettings, $firstDeanContext);
    expect_same('invited', $firstDean['action'], 'First Dean bootstrap invites the configured Dean when no Dean exists');
    $firstDeanRow = faculty_invitation_token_row($pdo, (string) ($firstDean['token'] ?? ''));
    expect_same('admin', $firstDeanRow['role'] ?? null, 'First Dean invitation belongs to a Dean account');
    expect_true($firstDeanRow !== null && faculty_invitation_row_is_live($firstDeanRow), 'First Dean invitation is accepted by the normal invitation flow');
    expect_same('pending', first_dean_invitation_issue($pdo, $config, $firstDeanSettings, $firstDeanContext)['action'], 'First Dean bootstrap does not resend a live invitation');
    first_dean_invitation_delivery_failed($pdo, $config, $firstDean, $firstDeanContext);
    expect_true(!faculty_invitation_row_is_live(faculty_invitation_token_row($pdo, $firstDean['token'])), 'An undelivered first Dean invitation is revoked');
    $firstDeanRetry = first_dean_invitation_issue($pdo, $config, $firstDeanSettings, $firstDeanContext);
    expect_same('invited', $firstDeanRetry['action'], 'First Dean bootstrap retries after email delivery failure');
    expect_same($firstDean['userId'], $firstDeanRetry['userId'], 'Delivery retry reuses the pending Dean account');
    expect_true($firstDean['token'] !== $firstDeanRetry['token'], 'Delivery retry issues a fresh token');
    first_dean_invitation_delivery_failed($pdo, $config, $firstDean, $firstDeanContext);
    expect_true(faculty_invitation_row_is_live(faculty_invitation_token_row($pdo, $firstDeanRetry['token'])), 'A repeated failure report cannot revoke the replacement invitation');
    $failedDeliveryAudit = $pdo->prepare("SELECT COUNT(*) FROM audit_events WHERE action_code = 'first_dean_invitation_delivery_failed' AND target_id = ?");
    $failedDeliveryAudit->execute([(string) $firstDean['tokenId']]);
    expect_same(1, (int) $failedDeliveryAudit->fetchColumn(), 'Failed first Dean delivery is audited exactly once');
    expect_same('pending', first_dean_invitation_issue($pdo, $config, $firstDeanSettings, $firstDeanContext)['action'], 'A live replacement invitation is not repeatedly sent');
    $pdo->prepare("UPDATE security_tokens SET expires_at = expires_at - INTERVAL '8 days' WHERE purpose = 'faculty_invitation' AND user_id = ?")->execute([(int) $firstDean['userId']]);
    $firstDeanRenewed = first_dean_invitation_issue($pdo, $config, $firstDeanSettings, $firstDeanContext);
    expect_same('invited', $firstDeanRenewed['action'], 'An expired first Dean invitation is replaced');
    expect_same($firstDean['userId'] ?? null, $firstDeanRenewed['userId'] ?? null, 'The replacement invitation reuses the pending Dean account');
    $otherDean = first_dean_invitation_issue($pdo, $config, ['email' => 'other.dean@bicol-u.edu.ph'] + $firstDeanSettings, $firstDeanContext);
    expect_same('skipped', $otherDean['action'], 'A pending Dean for another email is not replaced by a different FIRST_DEAN_EMAIL');
} finally {
    $pdo->rollBack();
}
$facultyEmailAsDean = (string) $pdo->query("SELECT login_email FROM user_accounts WHERE role = 'faculty' ORDER BY user_id LIMIT 1")->fetchColumn();
$pdo->beginTransaction();
try {
    $pdo->exec("UPDATE user_accounts SET status = 'Disabled', role = 'faculty' WHERE role = 'admin'");
    $conflict = null;
    try {
        first_dean_invitation_issue($pdo, $config, ['email' => $facultyEmailAsDean] + $firstDeanSettings, $firstDeanContext);
    } catch (DomainException $e) {
        $conflict = $e->getMessage();
    }
    expect_true($conflict !== null, 'A Faculty email cannot become the first Dean (REG-008)');
} finally {
    $pdo->rollBack();
}

$studentClassStmt = $pdo->prepare(
    "SELECT cs.cs_id FROM class_sections cs JOIN user_accounts ua ON ua.user_id = cs.instructor_user_id
      WHERE ua.login_email = 'faculty@bicol-u.edu.ph' AND lower(cs.status) = 'active' ORDER BY cs.cs_id LIMIT 1"
);
$studentClassStmt->execute();
$studentClassId = (int) $studentClassStmt->fetchColumn();
expect_true($studentClassId > 0, 'Student invitation fixture uses a class owned by Faculty');
$invitedStudentEmail = 'invite-student-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph';
$invitedStudentNumber = 'INV-' . bin2hex(random_bytes(4));
$invitedStudentInsert = $pdo->prepare(
    'INSERT INTO students (student_number, first_name, last_name, bu_email, status)
     VALUES (?, ?, ?, ?, ?) RETURNING student_id'
);
$invitedStudentInsert->execute([$invitedStudentNumber, 'Invited', 'Student', $invitedStudentEmail, 'active']);
$invitedStudentId = (int) $invitedStudentInsert->fetchColumn();
$invitedEnrollmentInsert = $pdo->prepare("INSERT INTO enrollments (student_id, cs_id, status) VALUES (?, ?, 'Active') RETURNING enrollment_id");
$invitedEnrollmentInsert->execute([$invitedStudentId, $studentClassId]);
$invitedEnrollmentId = (int) $invitedEnrollmentInsert->fetchColumn();

// Secretary invitations store only the token digest and are scoped by cs_id.
$secInviteEmail = 'invite-secretary-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph';
$secInviteNumber = 'SEC-' . bin2hex(random_bytes(4));
$invitedStudentInsert->execute([$secInviteNumber, 'Secretary', 'Candidate', $secInviteEmail, 'active']);
$secInviteStudentId = (int) $invitedStudentInsert->fetchColumn();
$invitedEnrollmentInsert->execute([$secInviteStudentId, $studentClassId]);
$secInvitePayload = [
    'student_name' => 'Secretary Candidate',
    'student_number' => $secInviteNumber,
    'cs_id' => $studentClassId,
    'email' => $secInviteEmail,
];
[$secInviteWrongClassStatus] = integration_http_json('/api/secretary/invite', $facultyAccessToken, ['cs_id' => 999999] + $secInvitePayload);
expect_same(403, $secInviteWrongClassStatus, 'Secretary invitation rejects a class section the student is not enrolled in');
[$secInviteMissingClassStatus] = integration_http_json('/api/secretary/invite', $facultyAccessToken, array_diff_key($secInvitePayload, ['cs_id' => true]));
expect_same(422, $secInviteMissingClassStatus, 'Secretary invitation requires cs_id');
[$secInviteStatus, $secInviteBody] = integration_http_json('/api/secretary/invite', $facultyAccessToken, $secInvitePayload);
expect_same(201, $secInviteStatus, 'Faculty can issue a Secretary invitation by cs_id');
expect_same(null, $secInviteBody['token'] ?? null, 'Test environment does not return the raw Secretary invitation token');
expect_same(null, $secInviteBody['invitation_link'] ?? null, 'Test environment does not return a Secretary invitation link');
$secInviteId = (int) ($secInviteBody['invitationId'] ?? 0);
expect_true($secInviteId > 0, 'Secretary invitation response returns the invitation id');
$secInviteRowStmt = $pdo->prepare('SELECT related_cs_id, metadata_json FROM security_tokens WHERE token_id = ?');
$secInviteRowStmt->execute([$secInviteId]);
$secInviteRow = $secInviteRowStmt->fetch(PDO::FETCH_ASSOC);
$secInviteMeta = json_decode((string) ($secInviteRow['metadata_json'] ?? '{}'), true);
expect_same($studentClassId, (int) ($secInviteRow['related_cs_id'] ?? 0), 'Secretary invitation is bound to the requested cs_id');
expect_true(is_array($secInviteMeta) && !array_key_exists('token', $secInviteMeta), 'Secretary invitation metadata does not store the raw token');
[, $secInviteListBody] = integration_http_get_json('/api/secretary/invitations', $facultyAccessToken);
$secInviteListed = array_values(array_filter(
    $secInviteListBody['invitations'] ?? [],
    static fn(array $item): bool => (string) ($item['id'] ?? '') === (string) $secInviteId,
));
expect_same(1, count($secInviteListed), 'Secretary invitation list includes the issued invitation');
expect_true(!array_key_exists('token', $secInviteListed[0] ?? []), 'Secretary invitation list does not expose a token');
$secInviteKnownToken = bin2hex(random_bytes(16));
$pdo->prepare('UPDATE security_tokens SET secret_hash = ? WHERE token_id = ?')
    ->execute([hash('sha256', $secInviteKnownToken), $secInviteId]);
[$secInviteGetStatus, $secInviteGetBody] = integration_http_get_json('/api/secretary/invitation?token=' . $secInviteKnownToken, '');
expect_same(200, $secInviteGetStatus, 'Pending Secretary invitation can be previewed by token');
expect_same($secInviteEmail, $secInviteGetBody['invitation']['email'] ?? null, 'Secretary invitation preview returns the invited email');
[$secInviteRevokeStatus] = integration_http_json('/api/secretary/invitations/revoke', $facultyAccessToken, ['invitationId' => (string) $secInviteId]);
expect_same(200, $secInviteRevokeStatus, 'Faculty can revoke a pending Secretary invitation');
$secInviteAuditStmt = $pdo->prepare(
    "SELECT COUNT(*) FROM audit_events
      WHERE action_code = 'secretary_invitation_revoked' AND target_type = 'security_token' AND target_id = ?"
);
$secInviteAuditStmt->execute([(string) $secInviteId]);
expect_same(1, (int) $secInviteAuditStmt->fetchColumn(), 'Secretary invitation revoke is audited');
[$secInviteRevokeAgainStatus] = integration_http_json('/api/secretary/invitations/revoke', $facultyAccessToken, ['invitationId' => (string) $secInviteId]);
expect_same(404, $secInviteRevokeAgainStatus, 'Revoking an already revoked Secretary invitation returns not found');
[$secInviteRevokedGetStatus] = integration_http_get_json('/api/secretary/invitation?token=' . $secInviteKnownToken, '');
expect_same(410, $secInviteRevokedGetStatus, 'Revoked Secretary invitation cannot be previewed');
[$secInviteRevokedActivateStatus] = integration_http_json('/api/secretary/activate', '', [
    'token' => $secInviteKnownToken,
    'password' => 'SecretaryInvite123!',
]);
expect_same(400, $secInviteRevokedActivateStatus, 'Revoked Secretary invitation cannot be activated');
// REG-006: a Student without an account can hold pending invitations for several sections; one activation appoints them all.
$multiSecSectionStmt = $pdo->prepare(
    "INSERT INTO class_sections (cs_name, course_id, instructor_user_id, semester, school_year, block, status)
     SELECT ?, course_id, instructor_user_id, semester, school_year, ?, status FROM class_sections WHERE cs_id = ?
     RETURNING cs_id"
);
$multiSecIds = [];
foreach (['B', 'C'] as $multiSecLetter) {
    $multiSecSectionStmt->execute(['MULTISEC-' . $multiSecLetter . '-' . strtoupper(bin2hex(random_bytes(2))), 'M' . $multiSecLetter . strtoupper(bin2hex(random_bytes(2))), $studentClassId]);
    $multiSecIds[] = (int) $multiSecSectionStmt->fetchColumn();
}
[$multiSecIdB, $multiSecIdC] = $multiSecIds;
$multiSecName = static function (int $csId) use ($pdo): string {
    $q = $pdo->prepare('SELECT cs_name FROM class_sections WHERE cs_id = ?');
    $q->execute([$csId]);
    return (string) $q->fetchColumn();
};
$multiSecEmail = 'multi-sec-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph';
$multiSecNumber = 'MSC-' . bin2hex(random_bytes(4));
$invitedStudentInsert->execute([$multiSecNumber, 'Multi', 'Section', $multiSecEmail, 'active']);
$multiSecStudentId = (int) $invitedStudentInsert->fetchColumn();
foreach ([$studentClassId, $multiSecIdB, $multiSecIdC] as $multiSecCs) {
    $invitedEnrollmentInsert->execute([$multiSecStudentId, $multiSecCs]);
}
$multiSecInvite = static function (int $csId) use ($facultyAccessToken, $pdo, $multiSecNumber, $multiSecEmail): array {
    [$status, $body] = integration_http_json('/api/secretary/invite', $facultyAccessToken, [
        'student_name' => 'Multi Section', 'student_number' => $multiSecNumber, 'cs_id' => $csId, 'email' => $multiSecEmail,
    ]);
    $known = bin2hex(random_bytes(16));
    if ($status === 201) {
        $pdo->prepare('UPDATE security_tokens SET secret_hash = ? WHERE token_id = ?')
            ->execute([hash('sha256', $known), (int) $body['invitationId']]);
    }
    return [$status, (int) ($body['invitationId'] ?? 0), $known];
};
[$multiStatus1, $multiTokenId1, $multiKnown1] = $multiSecInvite($studentClassId);
[$multiStatus2, $multiTokenId2, $multiKnown2] = $multiSecInvite($multiSecIdB);
[$multiStatus3, $multiTokenId3, $multiKnown3] = $multiSecInvite($multiSecIdC);
expect_same([201, 201, 201], [$multiStatus1, $multiStatus2, $multiStatus3], 'A Student without an account can be invited as Secretary of several sections (REG-006)');
[$multiDupStatus] = integration_http_json('/api/secretary/invite', $facultyAccessToken, [
    'student_name' => 'Multi Section', 'student_number' => $multiSecNumber, 'cs_id' => $multiSecIdB, 'email' => $multiSecEmail,
]);
expect_same(409, $multiDupStatus, 'A section with a pending Secretary invitation still refuses a second one');
// The Student leaves section C before accepting, so that section cannot be appointed.
$pdo->prepare('DELETE FROM enrollments WHERE student_id = ? AND cs_id = ?')->execute([$multiSecStudentId, $multiSecIdC]);
[$multiActStatus, $multiActBody] = integration_http_json('/api/secretary/activate', '', [
    'token' => $multiKnown1,
    'password' => 'SecretaryInvite123!',
]);
expect_same(200, $multiActStatus, 'Activating one of several Secretary invitations succeeds');
expect_same(
    'Class Secretary account activated for ' . $multiSecName($studentClassId) . ' and ' . $multiSecName($multiSecIdB) . '. You may now sign in.',
    $multiActBody['message'] ?? null,
    'Activation message names every class appointed'
);
$multiUserStmt = $pdo->prepare('SELECT user_id FROM user_accounts WHERE lower(login_email) = ?');
$multiUserStmt->execute([$multiSecEmail]);
$multiUserId = (int) $multiUserStmt->fetchColumn();
expect_true($multiUserId > 0, 'Activation created the Secretary account');
$multiOwnerStmt = $pdo->prepare('SELECT secretary_user_id FROM class_sections WHERE cs_id = ?');
foreach ([$studentClassId, $multiSecIdB] as $multiSecCs) {
    $multiOwnerStmt->execute([$multiSecCs]);
    expect_same($multiUserId, (int) $multiOwnerStmt->fetchColumn(), 'Activation appoints the new Secretary to every invited section still available');
}
$multiOwnerStmt->execute([$multiSecIdC]);
expect_same(null, $multiOwnerStmt->fetchColumn() ?: null, 'A section the Student is no longer enrolled in is not appointed');
$multiTokenState = $pdo->prepare('SELECT used_at IS NOT NULL AS used, revoked_at IS NOT NULL AS revoked FROM security_tokens WHERE token_id = ?');
foreach ([$multiTokenId1, $multiTokenId2] as $multiTokenId) {
    $multiTokenState->execute([$multiTokenId]);
    $multiTokenRow = $multiTokenState->fetch(PDO::FETCH_ASSOC);
    expect_same([true, false], [(bool) $multiTokenRow['used'], (bool) $multiTokenRow['revoked']], 'Accepted Secretary invitations are marked used');
}
$multiTokenState->execute([$multiTokenId3]);
$multiTokenRow = $multiTokenState->fetch(PDO::FETCH_ASSOC);
expect_same([false, true], [(bool) $multiTokenRow['used'], (bool) $multiTokenRow['revoked']], 'An invitation whose section became unavailable is revoked');
$multiAuditStmt = $pdo->prepare(
    "SELECT scope_cs_id, operation_uuid FROM audit_events
      WHERE action_code = 'secretary_activated' AND target_id = ? ORDER BY scope_cs_id"
);
$multiAuditStmt->execute([(string) $multiUserId]);
$multiAuditRows = $multiAuditStmt->fetchAll(PDO::FETCH_ASSOC);
$multiExpectedScopes = [$studentClassId, $multiSecIdB];
sort($multiExpectedScopes);
expect_same($multiExpectedScopes, array_map(static fn(array $r): int => (int) $r['scope_cs_id'], $multiAuditRows), 'Activation is audited once per appointed class');
expect_true(count($multiAuditRows) === 2 && $multiAuditRows[0]['operation_uuid'] !== null && $multiAuditRows[0]['operation_uuid'] === $multiAuditRows[1]['operation_uuid'], 'The per-class activation audit rows share one batch ID');
[$multiAgainStatus, $multiAgainBody] = integration_http_json('/api/secretary/activate', '', [
    'token' => $multiKnown2,
    'password' => 'SecretaryInvite123!',
]);
expect_same(409, $multiAgainStatus, 'An already accepted Secretary invitation is refused with 409');
expect_same('This invitation was already accepted. Sign in with your DentiSYS account.', $multiAgainBody['message'] ?? $multiAgainBody['error'] ?? null, 'Already accepted invitation names the next step');
[$multiRevokedStatus] = integration_http_json('/api/secretary/activate', '', ['token' => $multiKnown3, 'password' => 'SecretaryInvite123!']);
expect_same(400, $multiRevokedStatus, 'A freed (revoked) Secretary invitation stays invalid');
integration_retire_fixture_classes($pdo, [$multiSecIdB, $multiSecIdC], []);
$facultyRosterAccountStatus = static function (string $accessToken, int $studentId): ?string {
    [, $rosterBody] = integration_http_get_json('/api/faculty/students', $accessToken);
    foreach (is_array($rosterBody) ? $rosterBody : [] as $rosterRow) {
        if ((string) ($rosterRow['id'] ?? '') === (string) $studentId) {
            return $rosterRow['accountStatus'] ?? null;
        }
    }
    return null;
};
expect_same('none', $facultyRosterAccountStatus($facultyAccessToken, $invitedStudentId), 'Roster shows no account before the Student is invited');
[$duplicateStudentStatus] = integration_http_json('/api/faculty/students', $facultyAccessToken, [
    'studentNumber' => 'DUP-' . bin2hex(random_bytes(4)),
    'firstName' => 'Duplicate',
    'lastName' => 'Email',
    'email' => $invitedStudentEmail,
    'yearLevel' => 1,
    'classId' => (string) $studentClassId,
]);
expect_same(409, $duplicateStudentStatus, 'Faculty cannot register a second Student with an existing email');
// One person, one kind of identity: staff (Faculty / Dean) emails cannot be
// used for Students or Class Secretaries, and Student emails cannot be
// invited as Faculty.
$roleConflictStudent = static function (string $email) use ($facultyAccessToken, $studentClassId): array {
    return integration_http_json('/api/faculty/students', $facultyAccessToken, [
        'studentNumber' => 'ROLE-' . bin2hex(random_bytes(4)),
        'firstName' => 'Role',
        'lastName' => 'Conflict',
        'email' => $email,
        'yearLevel' => 1,
        'classId' => (string) $studentClassId,
    ]);
};
[$deanAsStudentStatus, $deanAsStudentBody] = $roleConflictStudent('admin@bicol-u.edu.ph');
expect_same(409, $deanAsStudentStatus, 'Faculty cannot register the Dean as a Student');
expect_true(str_contains((string) ($deanAsStudentBody['message'] ?? ''), 'Dean'), 'The Dean-as-Student rejection names the Dean account');
[$facultyAsStudentStatus, $facultyAsStudentBody] = $roleConflictStudent('faculty@bicol-u.edu.ph');
expect_same(409, $facultyAsStudentStatus, 'Faculty cannot register a Faculty member as a Student');
expect_true(str_contains((string) ($facultyAsStudentBody['message'] ?? ''), 'Faculty account'), 'The Faculty-as-Student rejection names the Faculty account');
$roleConflictStudentCountStmt = $pdo->prepare("SELECT COUNT(*) FROM students WHERE lower(bu_email) IN ('admin@bicol-u.edu.ph', 'faculty@bicol-u.edu.ph')");
$roleConflictStudentCountStmt->execute();
expect_same(0, (int) $roleConflictStudentCountStmt->fetchColumn(), 'Rejected staff emails create no Student records');

[$studentAsFacultyStatus, $studentAsFacultyBody] = integration_http_json('/api/admin/faculty-invitations', $adminAccessToken, [
    'prefix' => 'Dr.',
    'firstName' => 'Student',
    'lastName' => 'Crossover',
    'email' => $invitedStudentEmail,
]);
expect_same(409, $studentAsFacultyStatus, 'The Dean cannot invite a Student as Faculty');
expect_true(str_contains((string) ($studentAsFacultyBody['message'] ?? ''), 'belongs to a Student'), 'The Student-as-Faculty rejection explains why');
[$deanAsFacultyStatus] = integration_http_json('/api/admin/faculty-invitations', $adminAccessToken, [
    'prefix' => 'Dr.',
    'firstName' => 'Dean',
    'lastName' => 'Crossover',
    'email' => 'admin@bicol-u.edu.ph',
]);
expect_same(409, $deanAsFacultyStatus, 'The Dean cannot invite the Dean account as Faculty');

// A Student record that already carries a staff email (older data) cannot be invited.
$staffEmailStudentStmt = $pdo->prepare(
    "INSERT INTO students (student_number, first_name, last_name, bu_email, status)
     VALUES (?, 'Legacy', 'Staffmail', 'faculty@bicol-u.edu.ph', 'active') RETURNING student_id"
);
$staffEmailStudentStmt->execute(['STAFF-' . bin2hex(random_bytes(4))]);
$staffEmailStudentId = (int) $staffEmailStudentStmt->fetchColumn();
$pdo->prepare("INSERT INTO enrollments (student_id, cs_id, status, date_enrolled) VALUES (?, ?, 'Active', CURRENT_DATE)")
    ->execute([$staffEmailStudentId, $studentClassId]);
[$staffEmailInviteStatus, $staffEmailInviteBody] = integration_http_json('/api/faculty/student-invitations', $facultyAccessToken, [
    'studentId' => (string) $staffEmailStudentId,
    'classId' => (string) $studentClassId,
]);
expect_same(409, $staffEmailInviteStatus, 'A Student record carrying a Faculty email cannot be invited as a Student');
expect_true(str_contains((string) ($staffEmailInviteBody['message'] ?? ''), 'Faculty account'), 'The staff-email invitation rejection names the Faculty account');
$pdo->prepare('DELETE FROM enrollments WHERE student_id = ?')->execute([$staffEmailStudentId]);
$pdo->prepare('DELETE FROM students WHERE student_id = ?')->execute([$staffEmailStudentId]);
[$emailOnlyStatus] = integration_http_json('/api/auth/student/signup', '', ['email' => $invitedStudentEmail]);
expect_same(404, $emailOnlyStatus, 'Student email alone cannot begin onboarding');
$uninvitedLinkStmt = $pdo->prepare('SELECT student_account_user_id FROM students WHERE student_id = ?');
$uninvitedLinkStmt->execute([$invitedStudentId]);
expect_same(null, $uninvitedLinkStmt->fetchColumn(), 'Email-only attempt leaves the canonical Student unlinked');
[$adminStudentInviteStatus] = integration_http_json('/api/faculty/student-invitations', $adminAccessToken, ['studentId' => (string) $invitedStudentId, 'classId' => (string) $studentClassId]);
expect_same(403, $adminStudentInviteStatus, 'Admin cannot issue a Faculty-authorized Student invitation');
[$studentInviteStatus, $studentInviteBody] = integration_http_json('/api/faculty/student-invitations', $facultyAccessToken, ['studentId' => (string) $invitedStudentId, 'classId' => (string) $studentClassId]);
expect_same(201, $studentInviteStatus, 'Owning Faculty can invite the canonical active Student');
expect_same('pending', $facultyRosterAccountStatus($facultyAccessToken, $invitedStudentId), 'Roster shows a pending invitation until the Student accepts');
expect_same('Sent', $studentInviteBody['delivery_status'] ?? null, 'Student invitation reports successful email delivery separately from issuance');
$studentEmailOutboxStmt = $pdo->prepare(
    "SELECT eo.status, eo.email_type, eo.recipient_email
       FROM email_outbox eo
       JOIN user_accounts ua ON ua.user_id = eo.sender_user_id
      WHERE ua.login_email = 'faculty@bicol-u.edu.ph' AND eo.recipient_email = ?
      ORDER BY eo.email_id DESC LIMIT 1"
);
$studentEmailOutboxStmt->execute([$invitedStudentEmail]);
$studentEmailOutbox = $studentEmailOutboxStmt->fetch(PDO::FETCH_ASSOC);
expect_same('Sent', $studentEmailOutbox['status'] ?? null, 'Sent Student invitation is persisted in the Faculty email history ledger');
expect_same('Student Invitation', $studentEmailOutbox['email_type'] ?? null, 'Student invitation history retains its email category');
expect_same($invitedStudentEmail, $studentEmailOutbox['recipient_email'] ?? null, 'Student invitation history retains the canonical recipient');
$pendingStudentStmt = $pdo->prepare(
    'SELECT ua.user_id, ua.person_id AS account_person_id, ua.role, ua.status,
            s.person_id AS student_person_id, s.student_account_user_id
       FROM students s JOIN user_accounts ua ON ua.user_id = s.student_account_user_id
      WHERE s.student_id = ?'
);
$pendingStudentStmt->execute([$invitedStudentId]);
$pendingStudent = $pendingStudentStmt->fetch(PDO::FETCH_ASSOC);
expect_same('student', $pendingStudent['role'] ?? null, 'Student invitation creates a Student account');
expect_same('Pending Activation', $pendingStudent['status'] ?? null, 'Invited Student cannot log in before acceptance');
expect_same((int) $pendingStudent['user_id'], (int) $pendingStudent['student_account_user_id'], 'Student invitation sets the canonical account link');
expect_same((int) $pendingStudent['student_person_id'], (int) $pendingStudent['account_person_id'], 'Student onboarding reuses the canonical Student person identity');

[$studentProfileUpdateStatus] = integration_http_put_json('/api/faculty/students/' . $invitedStudentId, $facultyAccessToken, [
    'firstName' => 'Invited Renamed',
    'middleName' => 'Canonical',
    'lastName' => 'Student',
]);
expect_same(200, $studentProfileUpdateStatus, 'Faculty can rename a Student whose linked account is still Pending Activation');
$studentProfileConsistencyStmt = $pdo->prepare(
    'SELECT pi.first_name AS canonical_first_name, pi.middle_name AS canonical_middle_name,
            pi.last_name AS canonical_last_name,
            s.first_name AS student_first_name, s.middle_name AS student_middle_name,
            s.last_name AS student_last_name,
            ua.first_name AS account_first_name, ua.middle_name AS account_middle_name,
            ua.last_name AS account_last_name
       FROM students s
       JOIN person_identities pi ON pi.person_id = s.person_id
       JOIN user_accounts ua ON ua.person_id = s.person_id
      WHERE s.student_id = ? AND ua.user_id = s.student_account_user_id'
);
$studentProfileConsistencyStmt->execute([$invitedStudentId]);
$studentProfileConsistency = $studentProfileConsistencyStmt->fetch(PDO::FETCH_ASSOC);
expect_true(
    is_array($studentProfileConsistency)
        && $studentProfileConsistency['canonical_first_name'] === 'Invited Renamed'
        && $studentProfileConsistency['canonical_middle_name'] === 'Canonical'
        && $studentProfileConsistency['canonical_last_name'] === 'Student'
        && $studentProfileConsistency['student_first_name'] === $studentProfileConsistency['canonical_first_name']
        && $studentProfileConsistency['student_middle_name'] === $studentProfileConsistency['canonical_middle_name']
        && $studentProfileConsistency['student_last_name'] === $studentProfileConsistency['canonical_last_name']
        && $studentProfileConsistency['account_first_name'] === $studentProfileConsistency['canonical_first_name']
        && $studentProfileConsistency['account_middle_name'] === $studentProfileConsistency['canonical_middle_name']
        && $studentProfileConsistency['account_last_name'] === $studentProfileConsistency['canonical_last_name'],
    'Student profile updates remain consistent across canonical, Student, and account roles'
);
$studentTokenStmt = $pdo->prepare(
    "SELECT related_student_id, related_cs_id, octet_length(token_digest) AS digest_length,
            (expires_at - issued_at) >= INTERVAL '23 hours' AS day_lifetime
       FROM security_tokens WHERE purpose = 'student_activation' AND user_id = ? ORDER BY token_id DESC LIMIT 1"
);
$studentTokenStmt->execute([(int) $pendingStudent['user_id']]);
$issuedStudentToken = $studentTokenStmt->fetch(PDO::FETCH_ASSOC);
expect_same($invitedStudentId, (int) ($issuedStudentToken['related_student_id'] ?? 0), 'Student activation token binds the canonical Student');
expect_same($studentClassId, (int) ($issuedStudentToken['related_cs_id'] ?? 0), 'Student activation token binds the authorized class');
expect_same(32, (int) ($issuedStudentToken['digest_length'] ?? 0), 'Student invitation stores a token digest');
expect_true(in_array($issuedStudentToken['day_lifetime'] ?? null, [true, 't', '1', 1], true), 'Student invitation uses a 24-hour expiry');
$wrongSectionId = (int) $pdo->query("SELECT cs_id FROM class_sections WHERE cs_id <> {$studentClassId} ORDER BY cs_id LIMIT 1")->fetchColumn();
if ($wrongSectionId > 0) {
    $tokenCountBeforeWrongSection = (int) $pdo->query("SELECT COUNT(*) FROM security_tokens WHERE purpose = 'student_activation' AND user_id = " . (int) $pendingStudent['user_id'])->fetchColumn();
    [$wrongSectionStatus] = integration_http_json('/api/faculty/student-invitations', $facultyAccessToken, ['studentId' => (string) $invitedStudentId, 'classId' => (string) $wrongSectionId]);
    expect_same(409, $wrongSectionStatus, 'Faculty cannot invite through a class without the exact active enrollment');
    expect_same($tokenCountBeforeWrongSection, (int) $pdo->query("SELECT COUNT(*) FROM security_tokens WHERE purpose = 'student_activation' AND user_id = " . (int) $pendingStudent['user_id'])->fetchColumn(), 'Wrong-class request creates no Student invitation token');
}
[$studentReissueStatus] = integration_http_json('/api/faculty/student-invitations', $facultyAccessToken, ['studentId' => (string) $invitedStudentId, 'classId' => (string) $studentClassId]);
expect_same(201, $studentReissueStatus, 'Faculty can reissue a pending Student invitation');
expect_true((int) $pdo->query("SELECT COUNT(*) FROM security_tokens WHERE purpose = 'student_activation' AND user_id = " . (int) $pendingStudent['user_id'] . " AND revoked_at IS NOT NULL")->fetchColumn() > 0, 'Student reissue revokes obsolete activation tokens');

// The API reissue above intentionally leaves one live token. Revoke that
// fixture token before inserting a deterministic token for acceptance below.
$pdo->prepare("UPDATE security_tokens SET revoked_at = CURRENT_TIMESTAMP(6) WHERE purpose = 'student_activation' AND user_id = ? AND used_at IS NULL AND revoked_at IS NULL")
    ->execute([(int) $pendingStudent['user_id']]);

$knownStudentToken = base64url_encode(random_bytes(32));
$knownStudentDigest = hash('sha256', $knownStudentToken, true);
$knownStudentTokenInsert = $pdo->prepare(
    "INSERT INTO security_tokens (purpose, user_id, related_student_id, related_cs_id, token_digest, issued_at, expires_at)
     VALUES ('student_activation', ?, ?, ?, ?, CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6) + INTERVAL '7 days')"
);
$knownStudentTokenInsert->bindValue(1, (int) $pendingStudent['user_id'], PDO::PARAM_INT);
$knownStudentTokenInsert->bindValue(2, $invitedStudentId, PDO::PARAM_INT);
$knownStudentTokenInsert->bindValue(3, $studentClassId, PDO::PARAM_INT);
pdo_bind_binary($knownStudentTokenInsert, 4, $knownStudentDigest);
$knownStudentTokenInsert->execute();
[$studentInspectStatus, $studentInspectBody] = integration_http_get_json('/api/auth/student/invitation?token=' . rawurlencode($knownStudentToken), '');
expect_same(200, $studentInspectStatus, 'Valid class-scoped Student invitation is inspectable');
expect_same($invitedStudentEmail, $studentInspectBody['invitation']['email'] ?? null, 'Student inspection shows canonical institutional email');
expect_same($invitedStudentNumber, $studentInspectBody['invitation']['studentNumber'] ?? null, 'Student inspection shows canonical Student number');
[$studentGoogleAcceptStatus] = integration_http_json('/api/auth/student/activate', '', ['token' => $knownStudentToken, 'password' => 'StudentInvitePass123!', 'credential' => 'google-id-token']);
expect_same(400, $studentGoogleAcceptStatus, 'Student invitation acceptance rejects a Google credential (REG-003)');
[$studentAcceptStatus] = integration_http_json('/api/auth/student/activate', '', ['token' => $knownStudentToken, 'password' => 'StudentInvitePass123!']);
expect_same(200, $studentAcceptStatus, 'Student accepts the Faculty invitation with a required password');
$acceptedStudentStmt = $pdo->prepare(
    'SELECT ua.status, ua.password_hash, s.student_account_user_id, s.user_id
       FROM user_accounts ua JOIN students s ON s.student_account_user_id = ua.user_id
      WHERE s.student_id = ?'
);
$acceptedStudentStmt->execute([$invitedStudentId]);
$acceptedStudent = $acceptedStudentStmt->fetch(PDO::FETCH_ASSOC);
expect_same('Active', $acceptedStudent['status'] ?? null, 'Eligible invited Student becomes Active');
expect_same('active', $facultyRosterAccountStatus($facultyAccessToken, $invitedStudentId), 'Roster shows the Student as registered after acceptance');
[$reinviteRegisteredStatus] = integration_http_json('/api/faculty/student-invitations', $facultyAccessToken, ['studentId' => (string) $invitedStudentId, 'classId' => (string) $studentClassId]);
expect_same(409, $reinviteRegisteredStatus, 'A registered Student cannot be re-invited');
expect_true(password_verify('StudentInvitePass123!', (string) ($acceptedStudent['password_hash'] ?? '')), 'Student acceptance stores the created DentiSYS password');
expect_same(null, $acceptedStudent['user_id'] ?? null, 'Student acceptance does not rewrite a Secretary link');
expect_same((int) $pendingStudent['user_id'], (int) $acceptedStudent['student_account_user_id'], 'Student acceptance preserves its canonical account relationship');
[$acceptedStudentLoginStatus, $acceptedStudentLoginBody] = integration_http_json('/api/auth/login', '', ['email' => $invitedStudentEmail, 'password' => 'StudentInvitePass123!']);
expect_same(200, $acceptedStudentLoginStatus, 'Activated Student can use password authentication');
$acceptedStudentAccessToken = (string) ($acceptedStudentLoginBody['access_token'] ?? '');
expect_true($acceptedStudentAccessToken !== '', 'Activated Student login returns an access token for identity-bound checks');

[$activatedFacultyRenameStatus, $activatedFacultyRenameBody] = integration_http_put_json('/api/faculty/students/' . $invitedStudentId, $facultyAccessToken, [
    'firstName' => 'Faculty Override',
    'middleName' => 'Canonical',
    'lastName' => 'Student',
]);
expect_same(409, $activatedFacultyRenameStatus, 'Faculty cannot change an activated Student name');
expect_same('CONFLICT', $activatedFacultyRenameBody['code'] ?? null, 'Activated Student name change returns a conflict envelope');
expect_true(str_contains((string) ($activatedFacultyRenameBody['message'] ?? ''), 'changes their name from their own profile'), 'Activated Student name conflict explains self-service ownership');
$pdo->prepare("UPDATE user_accounts SET status = 'Disabled' WHERE user_id = ?")->execute([(int) $acceptedStudent['student_account_user_id']]);
[$disabledFacultyRenameStatus, $disabledFacultyRenameBody] = integration_http_put_json('/api/faculty/students/' . $invitedStudentId, $facultyAccessToken, [
    'firstName' => 'Disabled Override',
    'middleName' => 'Canonical',
    'lastName' => 'Student',
]);
$pdo->prepare("UPDATE user_accounts SET status = 'Active' WHERE user_id = ?")->execute([(int) $acceptedStudent['student_account_user_id']]);
expect_same(409, $disabledFacultyRenameStatus, 'Faculty cannot rename a previously activated Student whose account is now disabled');
expect_same('CONFLICT', $disabledFacultyRenameBody['code'] ?? null, 'Disabled previously activated Student name change returns a conflict envelope');
[$activatedFacultyContactStatus] = integration_http_put_json('/api/faculty/students/' . $invitedStudentId, $facultyAccessToken, [
    'firstName' => 'Invited Renamed',
    'middleName' => 'Canonical',
    'lastName' => 'Student',
    'contact' => '0917 555 0101',
]);
expect_same(200, $activatedFacultyContactStatus, 'Faculty can update other roster fields when activated Student names are unchanged');

// A deliberately mismatched account/person link must fail closed for both
// password authentication and biometric self-service. The temporary person
// uses the same structured values so the trigger permits the link mutation;
// the Student relation remains attached to its original person.
$acceptedStudentIdentityStmt = $pdo->prepare(
    'SELECT s.person_id, pi.name_prefix, pi.first_name, pi.middle_name, pi.last_name, pi.name_suffix,
            ua.user_id
       FROM students s
       JOIN person_identities pi ON pi.person_id = s.person_id
       JOIN user_accounts ua ON ua.user_id = s.student_account_user_id
      WHERE s.student_id = ?'
);
$acceptedStudentIdentityStmt->execute([$invitedStudentId]);
$acceptedStudentIdentity = $acceptedStudentIdentityStmt->fetch(PDO::FETCH_ASSOC);
$acceptedStudentPersonId = (int) ($acceptedStudentIdentity['person_id'] ?? 0);
$acceptedStudentAccountId = (int) ($acceptedStudentIdentity['user_id'] ?? 0);
$mismatchPersonStmt = $pdo->prepare(
    'INSERT INTO person_identities (name_prefix, first_name, middle_name, last_name, name_suffix)
     VALUES (?, ?, ?, ?, ?) RETURNING person_id'
);
$mismatchPersonStmt->execute([
    $acceptedStudentIdentity['name_prefix'], $acceptedStudentIdentity['first_name'],
    $acceptedStudentIdentity['middle_name'], $acceptedStudentIdentity['last_name'],
    $acceptedStudentIdentity['name_suffix'],
]);
$mismatchPersonId = (int) $mismatchPersonStmt->fetchColumn();
$pdo->prepare('UPDATE user_accounts SET person_id = ? WHERE user_id = ?')->execute([$mismatchPersonId, $acceptedStudentAccountId]);
[$mismatchedLoginStatus] = integration_http_json('/api/auth/login', '', ['email' => $invitedStudentEmail, 'password' => 'StudentInvitePass123!']);
expect_same(401, $mismatchedLoginStatus, 'Mismatched Student identity cannot authenticate');
[$mismatchedBiometricStatus] = integration_http_get_json('/api/student/biometric/profile', $acceptedStudentAccessToken);
expect_same(401, $mismatchedBiometricStatus, 'Mismatched Student identity cannot access biometric self-service');
$pdo->prepare('UPDATE user_accounts SET person_id = ? WHERE user_id = ?')->execute([$acceptedStudentPersonId, $acceptedStudentAccountId]);
$pdo->prepare('DELETE FROM person_identities WHERE person_id = ?')->execute([$mismatchPersonId]);

$unscopedEmail = 'unscoped-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph';
$unscopedStudentInsert = $pdo->prepare(
    'INSERT INTO students (student_number, first_name, last_name, bu_email, status)
     VALUES (?, ?, ?, ?, ?) RETURNING student_id'
);
$unscopedStudentInsert->execute(['LEG-' . bin2hex(random_bytes(4)), 'Legacy', 'Student', $unscopedEmail, 'active']);
$unscopedStudentId = (int) $unscopedStudentInsert->fetchColumn();
$unscopedEnrollment = $pdo->prepare("INSERT INTO enrollments (student_id, cs_id, status) VALUES (?, ?, 'Active')");
$unscopedEnrollment->execute([$unscopedStudentId, $studentClassId]);
[$unscopedInviteStatus] = integration_http_json('/api/faculty/student-invitations', $facultyAccessToken, ['studentId' => (string) $unscopedStudentId, 'classId' => (string) $studentClassId]);
expect_same(201, $unscopedInviteStatus, 'Second active Student invitation fixture is created');
$unscopedAccountStmt = $pdo->prepare('SELECT student_account_user_id FROM students WHERE student_id = ?');
$unscopedAccountStmt->execute([$unscopedStudentId]);
$unscopedAccountId = (int) $unscopedAccountStmt->fetchColumn();
$pdo->prepare("UPDATE security_tokens SET revoked_at = CURRENT_TIMESTAMP(6) WHERE purpose = 'student_activation' AND user_id = ? AND used_at IS NULL AND revoked_at IS NULL")
    ->execute([$unscopedAccountId]);
$unscopedToken = base64url_encode(random_bytes(32));
$unscopedDigest = hash('sha256', $unscopedToken, true);
$unscopedTokenInsert = $pdo->prepare(
    "INSERT INTO security_tokens (purpose, user_id, related_student_id, token_digest, issued_at, expires_at)
     VALUES ('student_activation', ?, ?, ?, CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6) + INTERVAL '7 days')"
);
$unscopedTokenInsert->bindValue(1, $unscopedAccountId, PDO::PARAM_INT);
$unscopedTokenInsert->bindValue(2, $unscopedStudentId, PDO::PARAM_INT);
pdo_bind_binary($unscopedTokenInsert, 3, $unscopedDigest);
$unscopedTokenInsert->execute();
[$unscopedActivationStatus] = integration_http_json('/api/auth/student/activate', '', ['token' => $unscopedToken, 'password' => 'StudentInvitePass123!']);
expect_same(400, $unscopedActivationStatus, 'Legacy Student token without class scope is rejected');
$unscopedStateStmt = $pdo->prepare('SELECT status FROM user_accounts WHERE user_id = ?');
$unscopedStateStmt->execute([$unscopedAccountId]);
expect_same('Pending Activation', $unscopedStateStmt->fetchColumn(), 'Rejected unscoped token leaves account pending');
$unscopedUsedStmt = $pdo->prepare('SELECT used_at FROM security_tokens WHERE purpose = ? AND token_digest = ?');
$unscopedUsedStmt->bindValue(1, 'student_activation', PDO::PARAM_STR);
pdo_bind_binary($unscopedUsedStmt, 2, $unscopedDigest);
$unscopedUsedStmt->execute();
expect_same(null, $unscopedUsedStmt->fetchColumn(), 'Rejected unscoped token remains unused');
// Direct Google sessions persist provenance and remain visible to the normal
// access-token and /api/auth/me paths.
$directGoogleEmail = 'postgres-google-direct-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph';
$directGoogleUserId = $insertFixtureAccount($pdo, $directGoogleEmail, 'faculty');
$pdo->beginTransaction();
$directGoogleLocked = auth_lock_user_for_session($pdo, $directGoogleUserId);
$directGoogleCredentials = auth_issue_credentials($pdo, $directGoogleLocked, $config, $googleContext, 'google');
$pdo->commit();
$directSource = $pdo->prepare('SELECT authentication_source FROM auth_sessions WHERE session_id = ?');
$directSource->execute([(int) $directGoogleCredentials['session']['session_id']]);
expect_same('google', $directSource->fetchColumn(), 'Google session persists authentication_source=google');
$directGoogleAuthContext = auth_verify_access_token(
    $pdo,
    $config,
    $directGoogleCredentials['access_token'],
    config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY')
);
expect_same('google', $directGoogleAuthContext['authentication_source'], 'Access-token validation preserves Google provenance');
$directGoogleMe = auth_runtime_me($pdo, $config, $googleContext + [
    'auth_header' => 'Bearer ' . $directGoogleCredentials['access_token'],
]);
expect_same('google', $directGoogleMe['authentication_source'], 'Normal /api/auth/me recognizes Google provenance');

// First-time binding is performed inside the same transaction as session
// issuance and is protected by the partial unique subject index.
$bindingEmail = 'postgres-google-binding-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph';
$bindingUserId = $insertFixtureAccount($pdo, $bindingEmail, 'faculty');
$bindingSubject = 'google-binding-' . bin2hex(random_bytes(6));
$pdo->beginTransaction();
$bindingLocked = auth_lock_user_for_session($pdo, $bindingUserId);
$bindingCredentials = auth_issue_credentials($pdo, $bindingLocked, $config, $googleContext, 'google', $bindingSubject);
$pdo->commit();
$bindingRow = $pdo->prepare('SELECT google_subject FROM user_accounts WHERE user_id = ?');
$bindingRow->execute([$bindingUserId]);
expect_same($bindingSubject, $bindingRow->fetchColumn(), 'First-time Google subject binding is persisted');
$bindingSessionSource = $pdo->prepare('SELECT authentication_source FROM auth_sessions WHERE session_id = ?');
$bindingSessionSource->execute([(int) $bindingCredentials['session']['session_id']]);
expect_same('google', $bindingSessionSource->fetchColumn(), 'Bound Google session persists Google provenance');

$pdo->beginTransaction();
try {
    $lockedExistingBinding = auth_lock_user_for_session($pdo, $bindingUserId);
    auth_issue_credentials($pdo, $lockedExistingBinding, $config, $googleContext, 'google', 'google-replacement-subject');
    $pdo->commit();
    expect_true(false, 'Existing Google subject cannot be replaced');
} catch (Throwable) {
    if ($pdo->inTransaction()) { $pdo->rollBack(); }
}
$bindingRow->execute([$bindingUserId]);
expect_same($bindingSubject, $bindingRow->fetchColumn(), 'Existing Google subject remains unchanged after replacement attempt');

$duplicateBindingEmail = 'postgres-google-duplicate-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph';
$duplicateBindingUserId = $insertFixtureAccount($pdo, $duplicateBindingEmail, 'faculty');
$duplicateBindingRejected = false;
$pdo->beginTransaction();
try {
    $duplicateLocked = auth_lock_user_for_session($pdo, $duplicateBindingUserId);
    auth_issue_credentials($pdo, $duplicateLocked, $config, $googleContext, 'google', $bindingSubject);
    $pdo->commit();
} catch (Throwable) {
    $duplicateBindingRejected = true;
    if ($pdo->inTransaction()) { $pdo->rollBack(); }
}
expect_true($duplicateBindingRejected, 'One Google subject cannot be bound to two accounts');
$duplicateSubject = $pdo->prepare('SELECT google_subject FROM user_accounts WHERE user_id = ?');
$duplicateSubject->execute([$duplicateBindingUserId]);
expect_same(null, $duplicateSubject->fetchColumn(), 'Failed duplicate binding rolls back the subject update');
$duplicateSessions = $pdo->prepare('SELECT COUNT(*) FROM auth_sessions WHERE user_id = ?');
$duplicateSessions->execute([$duplicateBindingUserId]);
expect_same(0, (int) $duplicateSessions->fetchColumn(), 'Failed duplicate binding creates no session');

$createMfaFixture = static function (PDO $pdo, array $config, string $email): array {
    $userInsert = $pdo->prepare(
        "INSERT INTO user_accounts (login_email, password_hash, role, display_name, status, created_at)
         VALUES (?, ?, 'faculty', 'Google MFA Integration User', 'Active', CURRENT_TIMESTAMP(6))
         RETURNING user_id"
    );
    $userInsert->execute([$email, password_hash('GoogleMfaPass1!', PASSWORD_DEFAULT)]);
    $userId = (int) $userInsert->fetchColumn();
    $secret = mfa_generate_secret();
    $encrypted = mfa_encrypt_secret($secret, config_key_bytes_exact($config['mfa']['encryption_key_b64'], 32, 'MFA_ENCRYPTION_KEY'));
    $mfaInsert = $pdo->prepare(
        "INSERT INTO security_tokens
            (purpose, user_id, ciphertext, nonce, auth_tag, enc_key_version, enc_algorithm,
             totp_algorithm, digit_count, period_seconds, mfa_status, mfa_verified_at)
         VALUES ('mfa_credential', ?, ?, ?, ?, 1, 'AES-256-GCM', 'sha1', 6, 30, 'enabled', CURRENT_TIMESTAMP(6))"
    );
    $mfaInsert->bindValue(1, $userId, PDO::PARAM_INT);
    pdo_bind_binary($mfaInsert, 2, $encrypted['ciphertext']);
    pdo_bind_binary($mfaInsert, 3, $encrypted['nonce']);
    pdo_bind_binary($mfaInsert, 4, $encrypted['auth_tag']);
    $mfaInsert->execute();
    $recovery = mfa_generate_recovery_codes(1);
    $recoveryInsert = $pdo->prepare(
        "INSERT INTO security_tokens (purpose, user_id, secret_hash, issued_at)
         VALUES ('mfa_recovery', ?, ?, CURRENT_TIMESTAMP(6))"
    );
    $recoveryInsert->execute([$userId, $recovery['hashes'][0]]);
    return ['user_id' => $userId, 'secret' => $secret, 'recovery_code' => $recovery['codes'][0]];
};

// TOTP completion defers Google binding until MFA succeeds.
$totpFixture = $createMfaFixture($pdo, $config, 'postgres-google-totp-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph');
$totpUserStmt = $pdo->prepare('SELECT user_id, login_email, role, display_name, status, token_version FROM user_accounts WHERE user_id = ?');
$totpUserStmt->execute([$totpFixture['user_id']]);
$totpUser = $totpUserStmt->fetch(PDO::FETCH_ASSOC);
$totpChallenge = auth_issue_two_factor_challenge($config, $totpUser, 'google', 'google-totp-pending-' . bin2hex(random_bytes(5)));
$totpClaims = jwt_decode(
    $totpChallenge['two_factor_challenge_token'],
    config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY'),
    'mfa_challenge'
);
$totpCode = mfa_compute_totp($totpFixture['secret'], intdiv(time(), 30))['code'];
$totpResult = mfa_runtime_verify($pdo, $config, $totpClaims, $totpCode, $googleContext + ['endpoint' => '/api/auth/mfa/verify']);
$totpSubject = $pdo->prepare('SELECT google_subject FROM user_accounts WHERE user_id = ?');
$totpSubject->execute([$totpFixture['user_id']]);
expect_same($totpClaims['pending_google_subject'], $totpSubject->fetchColumn(), 'Successful TOTP persists the pending Google subject');
$totpSessionSource = $pdo->prepare('SELECT authentication_source FROM auth_sessions WHERE session_id = ?');
$totpSessionSource->execute([(int) $totpResult['credentials']['session']['session_id']]);
expect_same('google', $totpSessionSource->fetchColumn(), 'Successful TOTP creates a Google-provenance session');

// Recovery completion follows the same deferred-binding path on a separate
// fixture account.
$recoveryFixture = $createMfaFixture($pdo, $config, 'postgres-google-recovery-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph');
$recoveryUserStmt = $pdo->prepare('SELECT user_id, login_email, role, display_name, status, token_version FROM user_accounts WHERE user_id = ?');
$recoveryUserStmt->execute([$recoveryFixture['user_id']]);
$recoveryUser = $recoveryUserStmt->fetch(PDO::FETCH_ASSOC);
$recoveryChallenge = auth_issue_two_factor_challenge($config, $recoveryUser, 'google', 'google-recovery-pending-' . bin2hex(random_bytes(5)));
$recoveryClaims = jwt_decode(
    $recoveryChallenge['two_factor_challenge_token'],
    config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY'),
    'mfa_challenge'
);
$recoveryResult = mfa_runtime_recover($pdo, $config, $recoveryClaims, $recoveryFixture['recovery_code'], $googleContext + ['endpoint' => '/api/auth/mfa/recover']);
$recoverySubject = $pdo->prepare('SELECT google_subject FROM user_accounts WHERE user_id = ?');
$recoverySubject->execute([$recoveryFixture['user_id']]);
expect_same($recoveryClaims['pending_google_subject'], $recoverySubject->fetchColumn(), 'Successful recovery persists the pending Google subject');
$recoverySessionSource = $pdo->prepare('SELECT authentication_source FROM auth_sessions WHERE session_id = ?');
$recoverySessionSource->execute([(int) $recoveryResult['credentials']['session']['session_id']]);
expect_same('google', $recoverySessionSource->fetchColumn(), 'Successful recovery creates a Google-provenance session');

// Failed and expired MFA challenges do not persist a pending subject.
$failedMfaFixture = $createMfaFixture($pdo, $config, 'postgres-google-mfa-failed-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph');
$failedUserStmt = $pdo->prepare('SELECT user_id, login_email, role, display_name, status, token_version FROM user_accounts WHERE user_id = ?');
$failedUserStmt->execute([$failedMfaFixture['user_id']]);
$failedUser = $failedUserStmt->fetch(PDO::FETCH_ASSOC);
$failedChallenge = auth_issue_two_factor_challenge($config, $failedUser, 'google', 'google-failed-pending-' . bin2hex(random_bytes(5)));
$failedClaims = jwt_decode($failedChallenge['two_factor_challenge_token'], config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY'), 'mfa_challenge');
try {
    mfa_runtime_verify($pdo, $config, $failedClaims, '000000', $googleContext + ['endpoint' => '/api/auth/mfa/verify']);
    expect_true(false, 'Failed MFA code is rejected');
} catch (Throwable) {
    $failedSubject = $pdo->prepare('SELECT google_subject FROM user_accounts WHERE user_id = ?');
    $failedSubject->execute([$failedMfaFixture['user_id']]);
    expect_same(null, $failedSubject->fetchColumn(), 'Failed MFA does not persist the pending Google subject');
}
$expiredChallenge = auth_issue_two_factor_challenge($config, $failedUser, 'google', 'google-expired-pending-' . bin2hex(random_bytes(5)));
$expiredClaims = jwt_decode($expiredChallenge['two_factor_challenge_token'], config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY'), 'mfa_challenge');
$expiredPath = challenge_state_path(['dir' => $config['rate_limit']['storage_dir']], $expiredClaims['jti'], 'mfa_challenge', 'complete_login');
$expiredState = json_decode((string) file_get_contents($expiredPath), true);
$expiredState['expires_at'] = time() - 1;
file_put_contents($expiredPath, json_encode($expiredState, JSON_THROW_ON_ERROR));
try {
    mfa_runtime_verify($pdo, $config, $expiredClaims, '000000', $googleContext + ['endpoint' => '/api/auth/mfa/verify']);
    expect_true(false, 'Expired MFA challenge is rejected');
} catch (Throwable) {
    $failedSubject->execute([$failedMfaFixture['user_id']]);
    expect_same(null, $failedSubject->fetchColumn(), 'Expired MFA does not persist the pending Google subject');
}

// 9.23: a malformed recovery code is a wrong code (400 "Invalid recovery code."), not a server error.
$malformedChallenge = auth_issue_two_factor_challenge($config, $failedUser, 'password');
$malformedClaims = jwt_decode($malformedChallenge['two_factor_challenge_token'], config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY'), 'mfa_challenge');
$malformedAuditStmt = $pdo->prepare("SELECT COUNT(*) FROM audit_events WHERE action_code = 'mfa_verification_failed' AND actor_user_id = ?");
$malformedAuditStmt->execute([$failedMfaFixture['user_id']]);
$malformedAuditBefore = (int) $malformedAuditStmt->fetchColumn();
$malformedError = null;
try {
    mfa_runtime_recover($pdo, $config, $malformedClaims, 'zz-not-a-code!', $googleContext + ['endpoint' => '/api/auth/mfa/recover']);
} catch (Throwable $e) {
    $malformedError = $e;
}
expect_true($malformedError instanceof MfaException, 'Malformed recovery code raises MfaException (HTTP 400), not a server error');
expect_same('Invalid recovery code.', $malformedError?->getMessage(), 'Malformed recovery code reads "Invalid recovery code."');
$malformedAuditStmt->execute([$failedMfaFixture['user_id']]);
expect_same($malformedAuditBefore + 1, (int) $malformedAuditStmt->fetchColumn(), 'Malformed recovery code is audited as a failed 2FA attempt');

$studentContext = [
    'request_id' => 'p03-student-' . bin2hex(random_bytes(4)),
    'ip_address' => '127.0.0.1',
    'user_agent' => 'P03 Student Integration Test',
    'http_method' => 'POST',
    'endpoint' => '/api/auth/login',
];
$studentConfig = $config;
$studentConfig['features']['student_auth_enabled'] = false;
$studentLogin = auth_runtime_login($pdo, $studentConfig, [
    'email' => 'student@bicol-u.edu.ph',
    'password' => 'Student123!',
], $studentContext);
expect_same('direct_login', $studentLogin['type'], 'Development Student password login succeeds');
$studentCredentials = $studentLogin['credentials'];
$studentAuthContext = auth_verify_access_token(
    $pdo,
    $studentConfig,
    $studentCredentials['access_token'],
    config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY')
);
expect_same('student', $studentAuthContext['role'], 'Student access token validates with the Student role');
expect_same(26, $studentAuthContext['student']['student_id'], 'Student access context carries canonical Student identity');

// Regression coverage for the authenticated Student liveness challenge path.
// This executes the real PostgreSQL INSERT so placeholder/parameter drift cannot
// be hidden by a source-only contract test.
$studentChallenge = student_biometric_issue_challenge(
    $pdo,
    $studentConfig,
    (int) $studentAuthContext['user_id'],
    (int) $studentAuthContext['student']['student_id'],
    null,
    null,
    'enrollment'
);
$studentChallengeResponse = student_biometric_challenge_response($studentChallenge);
expect_same('ok', $studentChallengeResponse['status'] ?? null, 'Authenticated Student liveness challenge returns an ok status');
foreach (['challengeId', 'challengeToken', 'actions', 'expiresAt'] as $field) {
    expect_true(array_key_exists($field, $studentChallengeResponse), "Authenticated Student challenge response exposes {$field}");
}
expect_true(is_string($studentChallengeResponse['challengeToken']) && $studentChallengeResponse['challengeToken'] !== '', 'Authenticated Student challenge token is non-empty and opaque');
expect_true(
    is_array($studentChallengeResponse['actions'])
        && count($studentChallengeResponse['actions']) === 2
        && count(array_unique($studentChallengeResponse['actions'])) === 2,
    'Authenticated Student challenge returns two distinct liveness actions'
);
$studentChallengeRow = $pdo->prepare(
    'SELECT purpose, user_id, related_student_id, related_cs_id, issued_at, expires_at, used_at, revoked_at, metadata_json
       FROM security_tokens
      WHERE token_id = ?'
);
$studentChallengeRow->execute([(int) $studentChallenge['challengeId']]);
$studentChallengePersisted = $studentChallengeRow->fetch(PDO::FETCH_ASSOC);
expect_true(is_array($studentChallengePersisted), 'Authenticated Student challenge is persisted in security_tokens');
expect_same('biometric_challenge', $studentChallengePersisted['purpose'] ?? null, 'Persisted Student challenge uses the biometric_challenge purpose');
expect_same((int) $studentAuthContext['user_id'], (int) ($studentChallengePersisted['user_id'] ?? 0), 'Persisted Student challenge is scoped to the authenticated user');
expect_same((int) $studentAuthContext['student']['student_id'], (int) ($studentChallengePersisted['related_student_id'] ?? 0), 'Persisted Student challenge is scoped to the authenticated Student');
expect_true(
    strtotime((string) ($studentChallengePersisted['expires_at'] ?? '')) > strtotime((string) ($studentChallengePersisted['issued_at'] ?? '')),
    'Persisted Student challenge expiry is after issuance'
);
$studentRetryChallenge = student_biometric_issue_challenge(
    $pdo,
    $studentConfig,
    (int) $studentAuthContext['user_id'],
    (int) $studentAuthContext['student']['student_id'],
    null,
    null,
    'enrollment'
);
$studentRetryKey = 'integration-biometric-' . strtolower(bin2hex(random_bytes(6)));
$studentRetryFirst = student_biometric_consume_challenge(
    $pdo,
    (int) $studentAuthContext['student']['student_id'],
    $studentRetryChallenge['challengeToken'],
    'enrollment',
    null,
    $studentRetryChallenge['challengeId'],
    $studentRetryKey
);
expect_same(false, $studentRetryFirst['replayed'] ?? null, 'Biometric challenge first consume claims the idempotency operation');
try {
    student_biometric_consume_challenge(
        $pdo,
        (int) $studentAuthContext['student']['student_id'],
        $studentRetryChallenge['challengeToken'],
        'enrollment',
        null,
        $studentRetryChallenge['challengeId'],
        $studentRetryKey . '-different'
    );
    expect_true(false, 'Biometric challenge rejects a different idempotency key');
} catch (StudentBiometricException $error) {
    expect_same('idempotency_conflict', $error->errorCode, 'Biometric challenge rejects a different idempotency key with a conflict');
}
try {
    student_biometric_consume_challenge(
        $pdo,
        (int) $studentAuthContext['student']['student_id'],
        $studentRetryChallenge['challengeToken'],
        'enrollment',
        null,
        $studentRetryChallenge['challengeId'],
        $studentRetryKey
    );
    expect_true(false, 'Biometric challenge blocks duplicate processing while in flight');
} catch (StudentBiometricException $error) {
    expect_same('biometric_operation_in_progress', $error->errorCode, 'Biometric challenge blocks duplicate processing while in flight');
}
student_biometric_reset_challenge_for_retry(
    $pdo,
    (int) $studentRetryChallenge['challengeId'],
    $studentRetryKey
);
$studentRetryAfterReset = student_biometric_consume_challenge(
    $pdo,
    (int) $studentAuthContext['student']['student_id'],
    $studentRetryChallenge['challengeToken'],
    'enrollment',
    null,
    $studentRetryChallenge['challengeId'],
    $studentRetryKey
);
expect_same(false, $studentRetryAfterReset['replayed'] ?? null, 'Retryable biometric provider failure permits the same idempotency key to retry');
student_biometric_complete_challenge($pdo, (int) $studentRetryChallenge['challengeId'], $studentRetryKey);
$studentReplayAfterCommit = student_biometric_consume_challenge(
    $pdo,
    (int) $studentAuthContext['student']['student_id'],
    $studentRetryChallenge['challengeToken'],
    'enrollment',
    null,
    $studentRetryChallenge['challengeId'],
    $studentRetryKey
);
expect_same(true, $studentReplayAfterCommit['replayed'] ?? null, 'Committed biometric challenge retries replay safely with the same idempotency key');
$studentMe = auth_runtime_me($pdo, $studentConfig, $studentContext + [
    'auth_header' => 'Bearer ' . $studentCredentials['access_token'],
]);
expect_true(isset($studentMe['authentication_source'], $studentMe['student']), 'Student /api/auth/me shape includes provenance and nested Student identity');
[$studentProfileStatus, $studentProfileBody] = integration_http_get_json('/api/student/profile?studentId=1', $studentCredentials['access_token']);
expect_same(200, $studentProfileStatus, 'Student profile read returns HTTP 200');
expect_same('26', (string) ($studentProfileBody['profile']['id'] ?? ''), 'Student profile ignores another Student id query and uses token identity');
[$studentClassesStatus, $studentClassesBody] = integration_http_get_json('/api/student/classes?studentId=1', $studentCredentials['access_token']);
expect_same(200, $studentClassesStatus, 'Student class read returns HTTP 200');
expect_true(is_array($studentClassesBody['classes'] ?? null), 'Student class read returns a canonical classes array');
foreach ($studentClassesBody['classes'] as $academicClass) {
    $academicClassStmt = $pdo->prepare('SELECT cs_id, lec_room, lab_room, meetings_recorded FROM class_sections WHERE cs_id = ?');
    $academicClassStmt->execute([(int) $academicClass['classId']]);
    expect_same(class_meetings_read($pdo, $academicClassStmt->fetch(PDO::FETCH_ASSOC)), $academicClass['meetings'] ?? null, 'Student schedules match authoritative class meetings');
}
// A recorded empty canonical schedule supersedes mixed legacy times without erasing storage.
$clearedScheduleClassId = (int) $studentClassesBody['classes'][0]['classId'];
$pdo->beginTransaction();
try {
    $mixedLegacySchedule = 'Legacy Room (Mon 08:00 AM - 10:00 AM); Unfinished Room (Tue 03:00 PM -';
    $pdo->prepare('UPDATE class_sections SET lec_room = ?, meetings_recorded = TRUE WHERE cs_id = ?')->execute([$mixedLegacySchedule, $clearedScheduleClassId]);
    $pdo->prepare('DELETE FROM class_meetings WHERE cs_id = ?')->execute([$clearedScheduleClassId]);
    $clearedStudentRow = array_values(array_filter(student_academic_class_rows($pdo, 26), static fn(array $row): bool => (int) $row['classId'] === $clearedScheduleClassId))[0];
    expect_same([], $clearedStudentRow['meetings'], 'Cleared Student schedule has no canonical meetings');
    expect_same('Legacy Room', $clearedStudentRow['lecRoom'], 'Student room display does not reintroduce cleared mixed legacy times');
    expect_same(true, $clearedStudentRow['meetingsRecorded'], 'Student cleared-schedule flag stays authoritative');
    $legacyStorage = $pdo->prepare('SELECT lec_room FROM class_sections WHERE cs_id = ?');
    $legacyStorage->execute([$clearedScheduleClassId]);
    expect_same($mixedLegacySchedule, $legacyStorage->fetchColumn(), 'Cleared-schedule display preserves original text in storage');
} finally {
    $pdo->rollBack();
}

[$studentRetentionStatus, $studentRetentionBody] = integration_http_get_json('/api/student/retention', $studentCredentials['access_token']);
expect_same(200, $studentRetentionStatus, 'Student retention remains readable with live midterm computation');
$currentAcademicRows = array_values(array_filter($studentRetentionBody['retention']['records'], static fn(array $row): bool => $row['isCurrent'] === true));
expect_same(academic_current_school_year($pdo), $studentRetentionBody['retention']['currentSchoolYear'] ?? null, 'Student retention exposes the configured current year');
expect_same(count(array_filter($currentAcademicRows, static fn(array $row): bool => $row['retentionState'] === 'remedial')), $studentRetentionBody['retention']['atRiskCount'], 'Student final remedial count excludes historical courses');
expect_same(count(array_filter($currentAcademicRows, static fn(array $row): bool => !empty($row['midtermEvaluation']['isAtRisk']))), $studentRetentionBody['retention']['midtermAtRiskCount'], 'Student advisory count uses current courses only');
foreach ($studentRetentionBody['retention']['records'] as $academicRow) {
    $academicMidterm = $academicRow['midtermEvaluation'];
    expect_same(false, array_key_exists('risk', $academicMidterm), 'Student midterm evaluation has no risk levels');
    expect_same(true, $academicMidterm['gradedCount'] <= $academicMidterm['totalCount'], 'Student midterm counts graded assessments within the total');
    if ($academicMidterm['isAtRisk']) {
        expect_same(true, $academicRow['isCurrent'] && $academicRow['grade'] === null && $academicMidterm['complete'] === true && $academicMidterm['grade'] >= 2.5, 'Student advisory flags only complete current Midterms without a final grade at 2.5 or worse');
        expect_same('none', $academicRow['remedialProgression']['stage'], 'Student advisory ends once a remedial record exists');
    }
}

[$studentDashboardStatus, $studentDashboardBody] = integration_http_get_json('/api/student/dashboard', $studentCredentials['access_token']);
expect_same(200, $studentDashboardStatus, 'Student dashboard read returns HTTP 200');
expect_same('26', (string) ($studentDashboardBody['student']['id'] ?? ''), 'Student dashboard resolves the authenticated Student identity');
foreach (['profile', 'classes', 'retention', 'dashboard'] as $ownStudentSurface) {
    [$secretaryAcademicStatus, $secretaryAcademicBody] = integration_http_get_json('/api/student/' . $ownStudentSurface . '?studentId=26', $secretaryAccessToken);
    expect_same(200, $secretaryAcademicStatus, 'BIO-010 Secretary retains own academic ' . $ownStudentSurface);
    if ($ownStudentSurface === 'profile') {
        expect_same('24', (string) ($secretaryAcademicBody['profile']['id'] ?? ''), 'Secretary profile ignores another Student query id');
    } elseif ($ownStudentSurface === 'dashboard') {
        expect_same('24', (string) ($secretaryAcademicBody['student']['id'] ?? ''), 'Secretary dashboard ignores another Student query id');
    } else {
        $ownAcademicRows = $ownStudentSurface === 'classes' ? $secretaryAcademicBody['classes'] : $secretaryAcademicBody['retention']['records'];
        foreach ($ownAcademicRows as $ownAcademicRow) {
            $ownAcademicIdentityStmt = $pdo->prepare('SELECT student_id FROM enrollments WHERE enrollment_id = ?');
            $ownAcademicIdentityStmt->execute([(int) $ownAcademicRow['enrollmentId']]);
            expect_same(24, (int) $ownAcademicIdentityStmt->fetchColumn(), 'Secretary academic records belong only to their linked Student');
        }
    }
}

// ATT-001: a record of a revoked session is left out of every attendance
// feed, rate and report; the record itself stays in the database.
$revokedFeedClass = $pdo->query(
    "SELECT e.enrollment_id, e.cs_id, cs.instructor_user_id
       FROM enrollments e JOIN class_sections cs ON cs.cs_id = e.cs_id
      WHERE e.student_id = 26 AND LOWER(e.status) = 'active'
      ORDER BY cs.school_year DESC, e.enrollment_id LIMIT 1"
)->fetch(PDO::FETCH_ASSOC);
$revokedFeedSession = $pdo->prepare(
    "INSERT INTO attendance_sessions (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status, ended_at, revoked_at)
     VALUES (?, ?, ?, DATE '2026-09-01', 'ATT001-REVOKED', 'revoked', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
     RETURNING session_id"
);
$revokedFeedSession->execute([(int) $revokedFeedClass['cs_id'], (int) $revokedFeedClass['instructor_user_id'], (int) $revokedFeedClass['instructor_user_id']]);
$revokedFeedSessionId = (int) $revokedFeedSession->fetchColumn();
$revokedFeedRecord = $pdo->prepare(
    "INSERT INTO attendance_records (enrollment_id, attendance_session_id, session_date, session_code, status, verification_method)
     VALUES (?, ?, DATE '2026-09-01', 'ATT001-REVOKED', 'absent', 'integration_fixture') RETURNING record_id"
);
$revokedFeedRecord->execute([(int) $revokedFeedClass['enrollment_id'], $revokedFeedSessionId]);
$revokedFeedRecordId = (string) $revokedFeedRecord->fetchColumn();
[$studentLogsStatus, $studentLogsBody] = integration_http_get_json('/api/student/attendance/logs', $studentCredentials['access_token']);
expect_same(200, $studentLogsStatus, 'Student attendance log read returns HTTP 200');
expect_same([], array_values(array_filter($studentLogsBody['logs'] ?? [], static fn(array $log): bool => ($log['recordId'] ?? '') === $revokedFeedRecordId)), 'Student attendance log leaves out records of revoked sessions');
[$studentDashboardAfterRevokeStatus, $studentDashboardBody] = integration_http_get_json('/api/student/dashboard', $studentCredentials['access_token']);
expect_same(200, $studentDashboardAfterRevokeStatus, 'Student dashboard read with a revoked-session record returns HTTP 200');
// Excused counts as attended; records of revoked sessions are ignored.
$studentRateRow = $pdo->query(
    "SELECT COUNT(*) FILTER (WHERE r.status <> 'absent') AS attended, COUNT(*) AS total
       FROM attendance_records r
       JOIN enrollments e ON e.enrollment_id = r.enrollment_id AND LOWER(e.status) = 'active'
       LEFT JOIN attendance_sessions s ON s.session_id = r.attendance_session_id
      WHERE e.student_id = 26 AND (s.session_id IS NULL OR s.status <> 'revoked')"
)->fetch(PDO::FETCH_ASSOC);
expect_same(
    (int) $studentRateRow['total'] > 0 ? round(((int) $studentRateRow['attended'] / (int) $studentRateRow['total']) * 100, 2) : null,
    isset($studentDashboardBody['summary']['attendanceRate']) ? (float) $studentDashboardBody['summary']['attendanceRate'] : null,
    'Student attendance rate counts Excused as attended and ignores revoked sessions'
);
expect_same('1', (string) $pdo->query("SELECT COUNT(*) FROM attendance_records WHERE record_id = {$revokedFeedRecordId}")->fetchColumn(), 'The revoked-session record stays in the database');
$pdo->prepare('DELETE FROM attendance_records WHERE record_id = ?')->execute([(int) $revokedFeedRecordId]);
$pdo->prepare('DELETE FROM attendance_sessions WHERE session_id = ?')->execute([$revokedFeedSessionId]);

// Remedial notifications are committed with the enrollment mutation and are
// recipient-scoped at both list and mark-read boundaries.
// The demo seed does not place the demo Student in this Faculty-owned test
// class, so enroll it here (idempotent) and keep the enrollment id.
$demoStudentEnrollmentStmt = $pdo->prepare(
    "INSERT INTO enrollments (student_id, cs_id, status, date_enrolled)
     VALUES (26, ?, 'Active', CURRENT_DATE)
     ON CONFLICT (student_id, cs_id) DO UPDATE SET status = 'Active'
     RETURNING enrollment_id"
);
$demoStudentEnrollmentStmt->execute([$studentClassId]);
$demoStudentEnrollmentId = (int) $demoStudentEnrollmentStmt->fetchColumn();
expect_true($demoStudentEnrollmentId > 0, 'Demo Student is enrolled in the Faculty-owned test class');

// EML-001: in CUSTOM mode a Faculty notice to an address that is not on the
// allowlist reaches Mailpit only and is recorded as Suppressed.
[$suppressedNoticeStatus, $suppressedNoticeBody] = integration_http_json('/api/faculty/send-email', $seedFacultyAccessToken, [
    'studentIds' => ['26'],
    'emailType' => 'At-Risk Notification',
    'subject' => 'Integration suppressed notice',
    'message' => 'This notice must reach Mailpit only.',
]);
expect_same(200, $suppressedNoticeStatus, 'A suppressed notice is not an error');
expect_same('Suppressed', $suppressedNoticeBody['deliveries'][0]['status'] ?? null, 'A notice to a non-allowlisted address is suppressed in test mode');
expect_same(1, $suppressedNoticeBody['suppressedCount'] ?? null, 'The response counts suppressed notices');
$suppressedRowStmt = $pdo->prepare('SELECT status, sent_at FROM email_outbox WHERE email_id = ?');
$suppressedRowStmt->execute([(int) ($suppressedNoticeBody['deliveries'][0]['id'] ?? 0)]);
$suppressedRow = $suppressedRowStmt->fetch(PDO::FETCH_ASSOC);
expect_same(['Suppressed', null], [$suppressedRow['status'] ?? null, is_array($suppressedRow) && array_key_exists('sent_at', $suppressedRow) ? $suppressedRow['sent_at'] : 'missing'], 'The suppressed notice stays in the e-mail history without a sent time');
$suppressedMailpitCopies = array_filter(
    integration_mailpit_json('/api/v1/messages')['messages'] ?? [],
    static fn(array $message): bool => ($message['Subject'] ?? '') === 'Integration suppressed notice'
);
expect_same(1, count($suppressedMailpitCopies), 'CUSTOM mode still delivers the suppressed notice to Mailpit, once');

// Email History groups the outbox by send action for the signed-in sender only.
$historyActionId = '5d0f6c1e-8a3b-4c5d-9e7f-1a2b3c4d5e6f';
foreach ([1, 2] as $historyPass) {
    integration_http_json('/api/faculty/send-email', $seedFacultyAccessToken, [
        'studentIds' => ['26'], 'emailType' => 'Other', 'subject' => 'History grouping subject', 'message' => 'History grouping body.',
        'emailActionId' => $historyActionId,
    ]);
}
integration_http_json('/api/faculty/send-email', $seedFacultyAccessToken, [
    'studentIds' => ['26'], 'emailType' => 'Other', 'subject' => 'History grouping subject', 'message' => 'History grouping body.',
    'emailActionId' => 'not-a-uuid',
]);
$historySenderId = (int) $pdo->query("SELECT sender_user_id FROM email_outbox WHERE action_uuid = '{$historyActionId}' LIMIT 1")->fetchColumn();
expect_true($historySenderId > 0, 'A valid emailActionId is stored as the send action');
expect_same(1, (int) $pdo->query("SELECT COUNT(*) FROM email_outbox WHERE subject = 'History grouping subject' AND action_uuid <> '{$historyActionId}' AND action_uuid ~ '^[0-9a-f-]{36}$'")->fetchColumn(), 'An invalid emailActionId is replaced by a server-generated one');
$pdo->prepare("INSERT INTO email_outbox (sender_user_id, recipient_email, recipient_name, subject, email_type, message_body, status, operation_uuid, created_at) VALUES (?, 'legacy.history@bicol-u.edu.ph', 'Legacy Recipient', 'Legacy subject', 'Other', 'Legacy body', 'Sent', ?, '2000-01-01 00:00:00')")
    ->execute([$historySenderId, 'e1000000-0000-4000-8000-' . bin2hex(random_bytes(6))]);
$legacyHistoryEmailId = (int) $pdo->query("SELECT email_id FROM email_outbox WHERE recipient_email = 'legacy.history@bicol-u.edu.ph'")->fetchColumn();
[$historyStatus, $historyBody] = integration_http_get_json('/api/faculty/email-logs', $seedFacultyAccessToken);
expect_same(200, $historyStatus, 'Faculty can read their Email History');
$historyActions = $historyBody['actions'] ?? [];
$groupedHistory = array_values(array_filter($historyActions, static fn(array $action): bool => $action['id'] === $historyActionId))[0] ?? null;
expect_same(2, count($groupedHistory['recipients'] ?? []), 'A multi-recipient send is one action with each recipient');
expect_same(['Suppressed', 'Suppressed'], array_column($groupedHistory['recipients'] ?? [], 'status'), 'The action keeps per-recipient delivery status');
$legacyHistory = array_values(array_filter($historyActions, static fn(array $action): bool => $action['id'] === 'mail-' . $legacyHistoryEmailId))[0] ?? null;
expect_same(1, count($legacyHistory['recipients'] ?? []), 'A row without an action id is its own one-recipient action');
expect_same('2000-01-01T08:00:00+08:00', $legacyHistory['sentAt'] ?? null, 'A legacy action falls back to the row creation time, sent as Manila time');
$historyJson = json_encode($historyBody, JSON_THROW_ON_ERROR);
expect_true(!str_contains($historyJson, 'History grouping subject') && !str_contains($historyJson, 'Legacy body') && !array_key_exists('logs', $historyBody), 'Email History never returns subjects or bodies');
[, $otherHistoryBody] = integration_http_get_json('/api/admin/email-logs', $adminAccessToken);
expect_true(!str_contains(json_encode($otherHistoryBody, JSON_THROW_ON_ERROR), 'legacy.history@bicol-u.edu.ph'), 'Another sender never sees these actions');
$pdo->prepare('DELETE FROM email_outbox WHERE email_id = ?')->execute([$legacyHistoryEmailId]);

// GRD-004 Q5 (12.12): auto-save / recompute (faculty_save_computed_grade) never sends
// remedial_assignment notifications; notifications are sent on Submit grades and Dean Approve.
// Rolled back afterwards.
$pdo->beginTransaction();
try {
    $pdo->prepare("UPDATE enrollments SET retention_state = 'active', retention_override_state = NULL, retention_override_gwa = NULL WHERE enrollment_id = ?")
        ->execute([$demoStudentEnrollmentId]);
    $gradeNotificationCount = static function () use ($pdo, $demoStudentEnrollmentId): int {
        $stmt = $pdo->prepare("SELECT COUNT(*) FROM notifications WHERE entity_type = 'enrollment' AND entity_id = ? AND deduplication_key LIKE 'grade-retention:%'");
        $stmt->execute([(string) $demoStudentEnrollmentId]);
        return (int) $stmt->fetchColumn();
    };
    faculty_save_computed_grade($pdo, 70.0, 5.0, 'remedial', ['fixture' => 'remedial'], $demoStudentEnrollmentId);
    expect_same(0, $gradeNotificationCount(), 'A 5.0 irregular reenrollment grade does not send a remedial notice');
    faculty_save_computed_grade($pdo, 68.0, 2.6, 'remedial', ['fixture' => 'remedial'], $demoStudentEnrollmentId);
    expect_same(0, $gradeNotificationCount(), 'Auto-saving a 2.6 remedial grade sends no remedial notice before Submit');
    faculty_save_computed_grade($pdo, 90.0, 1.75, 'active', ['fixture' => 'cleared'], $demoStudentEnrollmentId);
    expect_same(0, $gradeNotificationCount(), 'Clearing a stored remedial state through auto-save sends no remedial notice before Submit');
} finally {
    $pdo->rollBack();
}
$studentNotificationTargetStmt = $pdo->prepare(
    "SELECT e.enrollment_id, s.student_account_user_id
       FROM enrollments e
       JOIN students s ON s.student_id = e.student_id
       JOIN class_sections cs ON cs.cs_id = e.cs_id
      WHERE e.student_id = 26 AND e.cs_id = ? AND LOWER(e.status) = 'active'
        AND cs.instructor_user_id = (SELECT user_id FROM user_accounts WHERE login_email = 'faculty@bicol-u.edu.ph')
      ORDER BY e.enrollment_id LIMIT 1"
);
$studentNotificationTargetStmt->execute([$studentClassId]);
$studentNotificationTarget = $studentNotificationTargetStmt->fetch(PDO::FETCH_ASSOC);
expect_true(is_array($studentNotificationTarget) && (int) ($studentNotificationTarget['student_account_user_id'] ?? 0) > 0, 'Notification fixture resolves the canonical Student recipient account');
$studentNotificationEnrollmentId = (int) $studentNotificationTarget['enrollment_id'];
$studentNotificationGradeStateStmt = $pdo->prepare(
    'SELECT e.final_gwa::text AS enrollment_final_gwa,
            egb.final_gwa::text AS breakdown_final_gwa
       FROM enrollments e
       LEFT JOIN enrollment_grade_breakdowns egb ON egb.enrollment_id = e.enrollment_id
      WHERE e.enrollment_id = ?'
);
$studentNotificationGradeStateStmt->execute([$studentNotificationEnrollmentId]);
$studentNotificationOriginalGradeState = $studentNotificationGradeStateStmt->fetch(PDO::FETCH_ASSOC);
expect_true(is_array($studentNotificationOriginalGradeState), 'Notification fixture enrollment grade state is readable');
// The remedial and report fixtures below require the class grades to be submitted (GRD-004 12.12);
// mark $studentClassId submitted for this block and restore it afterwards so later assessment tests stay editable.
$pdo->prepare('UPDATE class_sections SET grades_submitted_at = CURRENT_TIMESTAMP, grades_grace_until = NULL WHERE cs_id = ?')
    ->execute([$studentClassId]);
// The legacy remedial endpoint correctly requires an eligible completed grade;
// make this test enrollment eligible and restore its original state afterwards.
$pdo->prepare("UPDATE enrollments SET final_gwa = 2.5, retention_state = 'active' WHERE enrollment_id = ?")
    ->execute([$studentNotificationEnrollmentId]);
$pdo->prepare('UPDATE enrollment_grade_breakdowns SET final_gwa = 2.5 WHERE enrollment_id = ?')
    ->execute([$studentNotificationEnrollmentId]);
$studentNotificationKey = 'integration-remedial-' . strtolower(bin2hex(random_bytes(5)));
$studentNotificationPayload = [
    'enrollmentId' => (string) $studentNotificationTarget['enrollment_id'],
    'remedial' => ['status' => $studentNotificationKey, 'note' => 'Integration remedial notification'],
];
[$studentNotificationFirstStatus, $studentNotificationFirstBody] = integration_http_json('/api/faculty/retention/remedial', $seedFacultyAccessToken, $studentNotificationPayload);
expect_same(200, $studentNotificationFirstStatus, 'Faculty remedial update returns HTTP 200');
expect_same(true, $studentNotificationFirstBody['notification']['created'] ?? null, 'First remedial update creates one Student notification');
[$studentNotificationRepeatStatus, $studentNotificationRepeatBody] = integration_http_json('/api/faculty/retention/remedial', $seedFacultyAccessToken, $studentNotificationPayload);
expect_same(200, $studentNotificationRepeatStatus, 'Repeated remedial update remains successful');
expect_same(false, $studentNotificationRepeatBody['notification']['created'] ?? null, 'Repeated remedial update is deduplicated');
$studentNotificationCountStmt = $pdo->prepare(
    'SELECT COUNT(*) FROM notifications WHERE recipient_user_id = ? AND deduplication_key = ?'
);
$studentNotificationCountStmt->execute([(int) $studentNotificationTarget['student_account_user_id'], 'remedial:' . $studentNotificationTarget['enrollment_id'] . ':' . $studentNotificationKey]);
expect_same(1, (int) $studentNotificationCountStmt->fetchColumn(), 'Recipient-scoped notification deduplication stores one row');
[$studentNotificationListStatus, $studentNotificationListBody] = integration_http_get_json('/api/notifications?unreadOnly=true&limit=100', $studentCredentials['access_token']);
expect_same(200, $studentNotificationListStatus, 'Student notification list returns HTTP 200');
$studentNotificationRow = array_values(array_filter(
    $studentNotificationListBody['notifications'] ?? [],
    static fn(array $row): bool => ($row['entityId'] ?? null) === (string) $studentNotificationTarget['enrollment_id']
        && ($row['type'] ?? null) === 'remedial_assignment'
))[0] ?? null;
expect_true(is_array($studentNotificationRow), 'Student notification list returns the recipient notification');
$studentNotificationId = (string) ($studentNotificationRow['id'] ?? '');
[$studentNotificationForeignReadStatus] = integration_http_json('/api/notifications/' . rawurlencode($studentNotificationId) . '/read', $seedFacultyAccessToken, []);
expect_same(404, $studentNotificationForeignReadStatus, 'Another account cannot mark a Student notification read');
[$studentNotificationReadStatus] = integration_http_json('/api/notifications/' . rawurlencode($studentNotificationId) . '/read', $studentCredentials['access_token'], []);
expect_same(200, $studentNotificationReadStatus, 'Recipient can mark its notification read');
$studentNotificationReadStmt = $pdo->prepare('SELECT read_at FROM notifications WHERE notification_id = ?');
$studentNotificationReadStmt->execute([(int) $studentNotificationId]);
expect_true($studentNotificationReadStmt->fetchColumn() !== null, 'Notification mark-read persists the recipient read state');
$pdo->prepare('UPDATE enrollments SET final_gwa = ? WHERE enrollment_id = ?')
    ->execute([
        $studentNotificationOriginalGradeState['enrollment_final_gwa'],
        $studentNotificationEnrollmentId,
    ]);
$pdo->prepare('UPDATE enrollment_grade_breakdowns SET final_gwa = ? WHERE enrollment_id = ?')
    ->execute([$studentNotificationOriginalGradeState['breakdown_final_gwa'], $studentNotificationEnrollmentId]);
// Retention is computed only: the manual override route is gone, and recomputing
// a grade always writes the computed state and clears any old override columns.
[$retentionOverrideRouteStatus] = integration_http_json('/api/faculty/retention/status', $seedFacultyAccessToken, [
    'studentId' => '26', 'classId' => (string) $studentClassId, 'status' => 'remedial', 'reason' => 'Integration retention status update',
]);
expect_same(404, $retentionOverrideRouteStatus, 'The Faculty retention override route no longer exists');
$overrideEnrollmentId = (int) $studentNotificationTarget['enrollment_id'];
$overrideStateStmt = $pdo->prepare(
    'SELECT retention_state, retention_override_state, retention_override_gwa::text AS override_gwa,
            final_percentage, final_gwa, grade_components_json::text AS grade_components_json
       FROM enrollments WHERE enrollment_id = ?'
);
$overrideStateStmt->execute([$overrideEnrollmentId]);
$overrideOriginal = $overrideStateStmt->fetch(PDO::FETCH_ASSOC);
$pdo->prepare("UPDATE enrollments SET retention_state = 'critical', retention_override_state = 'critical', retention_override_gwa = 2.10, retention_override_at = CURRENT_TIMESTAMP WHERE enrollment_id = ?")->execute([$overrideEnrollmentId]);
faculty_save_computed_grade($pdo, 80.0, 2.1, 'active', ['calculationMode' => 'integration'], $overrideEnrollmentId);
$overrideStateStmt->execute([$overrideEnrollmentId]);
$overrideAfterSame = $overrideStateStmt->fetch(PDO::FETCH_ASSOC);
expect_same('active', $overrideAfterSame['retention_state'] ?? null, 'Recompute with an unchanged grade writes the computed retention state');
expect_same(null, $overrideAfterSame['retention_override_state'], 'Recompute clears any old override state');
expect_same(null, $overrideAfterSame['override_gwa'], 'Recompute clears any old override grade');

// Migration 048 reverts overrides and stored warning/critical rows to the computed
// state, never touching archived rows (rolled back so later checks are unaffected).
$pdo->beginTransaction();
try {
    $pdo->prepare("UPDATE enrollments SET final_gwa = 2.60, final_percentage = 79.20, retention_state = 'warning', retention_override_state = 'warning', retention_override_gwa = 2.60 WHERE enrollment_id = ?")->execute([$overrideEnrollmentId]);
    $pdo->exec((string) file_get_contents(__DIR__ . '/../../database/migrations/048_computed_retention_only.sql'));
    $overrideStateStmt->execute([$overrideEnrollmentId]);
    $migratedRow = $overrideStateStmt->fetch(PDO::FETCH_ASSOC);
    expect_same('remedial', $migratedRow['retention_state'] ?? null, 'Migration 048 reverts a warning override on a 2.60 grade to remedial');
    expect_same(null, $migratedRow['retention_override_state'], 'Migration 048 clears the override state');
    $pdo->prepare("UPDATE enrollments SET final_gwa = 1.50, final_percentage = 91.00, retention_state = 'critical' WHERE enrollment_id = ?")->execute([$overrideEnrollmentId]);
    $pdo->exec((string) file_get_contents(__DIR__ . '/../../database/migrations/048_computed_retention_only.sql'));
    $overrideStateStmt->execute([$overrideEnrollmentId]);
    expect_same('active', $overrideStateStmt->fetch(PDO::FETCH_ASSOC)['retention_state'] ?? null, 'Migration 048 reverts a stored critical state on a 1.50 grade to active');
    $pdo->prepare("UPDATE enrollments SET final_gwa = 2.50, final_percentage = 80.01, retention_state = 'warning' WHERE enrollment_id = ?")->execute([$overrideEnrollmentId]);
    $pdo->exec((string) file_get_contents(__DIR__ . '/../../database/migrations/048_computed_retention_only.sql'));
    $overrideStateStmt->execute([$overrideEnrollmentId]);
    expect_same('active', $overrideStateStmt->fetch(PDO::FETCH_ASSOC)['retention_state'] ?? null, 'Migration 048 uses the stored percentage, so a 2.50 rounded from 80.01% stays active');
    $pdo->prepare("UPDATE enrollments SET retention_state = 'archived' WHERE enrollment_id = ?")->execute([$overrideEnrollmentId]);
    $pdo->exec((string) file_get_contents(__DIR__ . '/../../database/migrations/048_computed_retention_only.sql'));
    $overrideStateStmt->execute([$overrideEnrollmentId]);
    expect_same('archived', $overrideStateStmt->fetch(PDO::FETCH_ASSOC)['retention_state'] ?? null, 'Migration 048 leaves archived rows alone');
} finally {
    $pdo->rollBack();
}
// Restore the demo enrollment for later checks.
$pdo->prepare(
    'UPDATE enrollments SET final_percentage = ?, final_gwa = ?, retention_state = ?, grade_components_json = ?::jsonb,
            retention_override_state = NULL, retention_override_gwa = NULL, retention_override_at = NULL
      WHERE enrollment_id = ?'
)->execute([
    $overrideOriginal['final_percentage'], $overrideOriginal['final_gwa'], $overrideOriginal['retention_state'],
    $overrideOriginal['grade_components_json'], $overrideEnrollmentId,
]);

// Approved two-attempt remedial progression is exercised through the real
// Faculty route. These disposable invitation fixtures have no legacy attempt
// history, so the canonical API may start a sequence without interpreting
// current-state JSON. The original course grade is snapshotted before every
// progression and checked again after ordinary grade recomputation.
$remedialFixtureEnrollmentStmt = $pdo->prepare(
    "UPDATE enrollments
        SET final_percentage = ?, final_gwa = ?, retention_state = 'active', remedial_state_json = NULL
      WHERE enrollment_id = ?"
);
$remedialFixtureEnrollmentStmt->execute(['68.00', '2.50', $invitedEnrollmentId]);
$remedialFixtureEnrollmentStmt->execute(['64.00', '2.64', $unscopedEnrollmentId = (int) $pdo->query(
    'SELECT e.enrollment_id FROM enrollments e WHERE e.student_id = ' . (int) $unscopedStudentId . ' LIMIT 1'
)->fetchColumn()]);
$remedialCostStudentInsert = $pdo->prepare(
    "INSERT INTO students (student_number, first_name, last_name, bu_email, status)
     VALUES (?, ?, ?, ?, 'active') RETURNING student_id"
);
$remedialCostStudentInsert->execute([
    'REM-' . bin2hex(random_bytes(4)),
    'Remedial',
    'CostRecovery',
    'remedial-cost-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph',
]);
$remedialCostStudentId = (int) $remedialCostStudentInsert->fetchColumn();
$remedialCostEnrollmentInsert = $pdo->prepare(
    "INSERT INTO enrollments (student_id, cs_id, status, final_percentage, final_gwa, retention_state)
     VALUES (?, ?, 'Active', 62.00, 2.62, 'active') RETURNING enrollment_id"
);
$remedialCostEnrollmentInsert->execute([$remedialCostStudentId, $studentClassId]);
$remedialCostEnrollmentId = (int) $remedialCostEnrollmentInsert->fetchColumn();
expect_true($invitedEnrollmentId > 0 && $unscopedEnrollmentId > 0 && $remedialCostEnrollmentId > 0, 'Remedial progression fixtures have persisted enrollment IDs');

$remedialPost = static function (int $enrollmentId, array $data, string $token): array {
    return integration_http_json('/api/faculty/retention/remedial', $token, array_merge(
        ['enrollmentId' => (string) $enrollmentId],
        $data,
    ));
};
$remedialErrorCode = static fn(array $body): ?string => isset($body['code']) ? (string) $body['code'] : null;

$historicalRemedialFacultyId = (int) $pdo->query(
    "SELECT user_id FROM user_accounts WHERE login_email = 'faculty@bicol-u.edu.ph'"
)->fetchColumn();
$historicalRemedialCourseId = (int) $pdo->query(
    'SELECT course_id FROM class_sections WHERE cs_id = ' . (int) $studentClassId
)->fetchColumn();
$historicalRemedialClassStmt = $pdo->prepare(
    "INSERT INTO class_sections
        (cs_name, course_id, instructor_user_id, semester, school_year, block, status)
     VALUES (?, ?, ?, '1ST', '2025-2026', ?, 'Active')
     RETURNING cs_id"
);
$historicalRemedialClassStmt->execute([
    'Historical remedial class ' . strtoupper(bin2hex(random_bytes(3))),
    $historicalRemedialCourseId,
    $historicalRemedialFacultyId,
    'H' . strtoupper(bin2hex(random_bytes(2))),
]);
$historicalRemedialClassId = (int) $historicalRemedialClassStmt->fetchColumn();
$historicalRemedialEnrollmentStmt = $pdo->prepare(
    "INSERT INTO enrollments
        (student_id, cs_id, status, final_percentage, final_gwa, retention_state)
     VALUES (?, ?, 'Active', 66.00, 2.66, 'remedial')
     RETURNING enrollment_id"
);
$historicalRemedialEnrollmentStmt->execute([$invitedStudentId, $historicalRemedialClassId]);
$historicalRemedialEnrollmentId = (int) $historicalRemedialEnrollmentStmt->fetchColumn();
$historicalRemedialFixtureStmt = $pdo->prepare(
    'SELECT cs.status AS class_status, cs.school_year, e.status AS enrollment_status
       FROM class_sections cs
       JOIN enrollments e ON e.cs_id = cs.cs_id
      WHERE e.enrollment_id = ?'
);
$historicalRemedialFixtureStmt->execute([$historicalRemedialEnrollmentId]);
$historicalRemedialFixture = $historicalRemedialFixtureStmt->fetch(PDO::FETCH_ASSOC);
expect_same('Active', $historicalRemedialFixture['class_status'] ?? null, 'Historical remedial fixture keeps the class Active');
expect_same('Active', $historicalRemedialFixture['enrollment_status'] ?? null, 'Historical remedial fixture keeps the enrollment Active');
expect_same('2025-2026', $historicalRemedialFixture['school_year'] ?? null, 'Historical remedial fixture uses a prior school year');
$historicalRemedialGradeStmt = $pdo->prepare(
    'SELECT final_percentage, final_gwa, grade_components_json::text AS grade_components_json
       FROM enrollments WHERE enrollment_id = ?'
);
$historicalRemedialGradeStmt->execute([$historicalRemedialEnrollmentId]);
$historicalRemedialGradeBefore = $historicalRemedialGradeStmt->fetch(PDO::FETCH_ASSOC);
$historicalRemedialAttemptCountStmt = $pdo->prepare(
    'SELECT COUNT(*) FROM enrollment_remedial_attempts WHERE enrollment_id = ?'
);
$historicalRemedialAttemptCountStmt->execute([$historicalRemedialEnrollmentId]);
$historicalRemedialAttemptsBefore = (int) $historicalRemedialAttemptCountStmt->fetchColumn();
$historicalRemedialRecipientStmt = $pdo->prepare(
    'SELECT student_account_user_id FROM students WHERE student_id = ?'
);
$historicalRemedialRecipientStmt->execute([$invitedStudentId]);
$historicalRemedialRecipientUserId = (int) $historicalRemedialRecipientStmt->fetchColumn();
$historicalRemedialRecipientUserId = $historicalRemedialRecipientUserId > 0
    ? $historicalRemedialRecipientUserId
    : (int) $studentNotificationTarget['student_account_user_id'];
$historicalRemedialNotificationCountStmt = $pdo->prepare(
    'SELECT COUNT(*) FROM notifications WHERE recipient_user_id = ?'
);
$historicalRemedialNotificationCountStmt->execute([$historicalRemedialRecipientUserId]);
$historicalRemedialNotificationsBefore = (int) $historicalRemedialNotificationCountStmt->fetchColumn();
[$historicalRemedialStatus, $historicalRemedialBody] = $remedialPost(
    $historicalRemedialEnrollmentId,
    ['attemptNumber' => 1, 'scheduledDate' => '2027-01-20'],
    $seedFacultyAccessToken
);
expect_same(409, $historicalRemedialStatus, 'Assigned Faculty cannot schedule remedial work for a historical class');
expect_same('REMEDIAL_ENROLLMENT_READ_ONLY', $remedialErrorCode($historicalRemedialBody), 'Historical remedial write returns the read-only error');
$historicalRemedialAttemptCountStmt->execute([$historicalRemedialEnrollmentId]);
expect_same($historicalRemedialAttemptsBefore, (int) $historicalRemedialAttemptCountStmt->fetchColumn(), 'Historical remedial rejection leaves attempts unchanged');
$historicalRemedialGradeStmt->execute([$historicalRemedialEnrollmentId]);
expect_same($historicalRemedialGradeBefore, $historicalRemedialGradeStmt->fetch(PDO::FETCH_ASSOC), 'Historical remedial rejection leaves grades unchanged');
$historicalRemedialNotificationCountStmt->execute([$historicalRemedialRecipientUserId]);
expect_same($historicalRemedialNotificationsBefore, (int) $historicalRemedialNotificationCountStmt->fetchColumn(), 'Historical remedial rejection leaves notifications unchanged');
[$historicalRemedialGradeStatus, $historicalRemedialGradeBody] = $remedialPost(
    $historicalRemedialEnrollmentId,
    ['attemptNumber' => 1, 'percentage' => 50.00],
    $seedFacultyAccessToken
);
expect_same(409, $historicalRemedialGradeStatus, 'Assigned Faculty cannot grade a remedial attempt for a historical class');
expect_same('REMEDIAL_ENROLLMENT_READ_ONLY', $remedialErrorCode($historicalRemedialGradeBody), 'Historical remedial grading returns the read-only error');
$historicalRemedialAttemptCountStmt->execute([$historicalRemedialEnrollmentId]);
expect_same($historicalRemedialAttemptsBefore, (int) $historicalRemedialAttemptCountStmt->fetchColumn(), 'Historical remedial grading leaves attempts unchanged');
$historicalRemedialGradeStmt->execute([$historicalRemedialEnrollmentId]);
expect_same($historicalRemedialGradeBefore, $historicalRemedialGradeStmt->fetch(PDO::FETCH_ASSOC), 'Historical remedial grading leaves grades unchanged');
$historicalRemedialNotificationCountStmt->execute([$historicalRemedialRecipientUserId]);
expect_same($historicalRemedialNotificationsBefore, (int) $historicalRemedialNotificationCountStmt->fetchColumn(), 'Historical remedial grading leaves notifications unchanged');

// Past school-year classes whose grades are submitted (GRD-004; the 071 backfill does this for real ones) are view-only for grading and attendance writes.
$pdo->prepare('UPDATE class_sections SET grades_submitted_at = CURRENT_TIMESTAMP, grades_grace_until = NULL WHERE cs_id = ?')->execute([$historicalRemedialClassId]);
[$historicalConfigStatus] = integration_http_put_json('/api/faculty/grading-config', $seedFacultyAccessToken, [
    'courseId' => $historicalRemedialCourseId,
    'semester' => '1st',
    'schoolYear' => '2025-2026',
    'categories' => [['name' => 'Quiz', 'weight' => 100, 'sortOrder' => 1]],
]);
expect_same(409, $historicalConfigStatus, 'Grade weights cannot be saved for a past school year');
[$historicalAssessmentSaveStatus] = integration_http_json('/api/faculty/assessments', $seedFacultyAccessToken, [[
    'classId' => (string) $historicalRemedialClassId,
    'title' => 'Historical Quiz',
    'type' => 'Quiz',
    'gradingPeriod' => 'Midterm',
    'maxScore' => 10,
]]);
expect_same(409, $historicalAssessmentSaveStatus, 'Assessments cannot be created in a past school-year class');
$historicalAssessmentStmt = $pdo->prepare(
    "INSERT INTO assessments (cs_id, title, type, grading_period, max_score, weight, status)
     VALUES (?, 'Historical Fixture Quiz', 'Quiz', 'Midterm', 10, 100, 'Active')
     RETURNING assessment_id"
);
$historicalAssessmentStmt->execute([$historicalRemedialClassId]);
$historicalAssessmentId = (int) $historicalAssessmentStmt->fetchColumn();
$pdo->prepare('INSERT INTO assessment_scores (assessment_id, student_id, score, submitted_at) VALUES (?, ?, 10, CURRENT_TIMESTAMP(6))')
    ->execute([$historicalAssessmentId, $invitedStudentId]);
[$historicalScoreStatus] = integration_http_json('/api/faculty/scores', $seedFacultyAccessToken, [
    'assessmentId' => (string) $historicalAssessmentId,
    'scores' => [['studentId' => (string) $invitedStudentId, 'score' => 2]],
]);
expect_same(409, $historicalScoreStatus, 'Scores cannot be saved in a past school-year class');
$historicalScoreStmt = $pdo->prepare('SELECT score FROM assessment_scores WHERE assessment_id = ? AND student_id = ?');
$historicalScoreStmt->execute([$historicalAssessmentId, $invitedStudentId]);
expect_same(10.0, (float) $historicalScoreStmt->fetchColumn(), 'Rejected past-year score save leaves the raw score unchanged');
[$historicalAssessmentDeleteStatus] = integration_http_json('/api/faculty/assessments/delete', $seedFacultyAccessToken, [
    'assessmentId' => $historicalAssessmentId,
]);
expect_same(409, $historicalAssessmentDeleteStatus, 'Assessments cannot be deleted from a past school-year class');
$historicalAssessmentExistsStmt = $pdo->prepare('SELECT COUNT(*) FROM assessments WHERE assessment_id = ?');
$historicalAssessmentExistsStmt->execute([$historicalAssessmentId]);
expect_same(1, (int) $historicalAssessmentExistsStmt->fetchColumn(), 'Rejected past-year delete keeps the assessment');
[$historicalComputeStatus] = integration_http_json('/api/faculty/grades/compute', $seedFacultyAccessToken, [
    'classId' => (string) $historicalRemedialClassId,
]);
expect_same(409, $historicalComputeStatus, 'Grades cannot be recomputed for a past school-year class');
[$unscopedComputeStatus] = integration_http_json('/api/faculty/grades/compute', $seedFacultyAccessToken, []);
expect_true($unscopedComputeStatus !== 500, 'Unscoped grade computation does not fail with a server error');
$historicalRemedialGradeStmt->execute([$historicalRemedialEnrollmentId]);
expect_same($historicalRemedialGradeBefore, $historicalRemedialGradeStmt->fetch(PDO::FETCH_ASSOC), 'Unscoped grade computation never recomputes a past school-year class');
[$historicalAttendanceStatus, $historicalAttendanceBody] = integration_http_json('/api/faculty/attendance/override', $seedFacultyAccessToken, [
    'csId' => (string) $historicalRemedialClassId,
    'enrollmentId' => (string) $historicalRemedialEnrollmentId,
    'sessionDate' => (new DateTimeImmutable('now', new DateTimeZone('Asia/Manila')))->modify('-1 day')->format('Y-m-d'),
    'status' => 'present',
]);
expect_same(409, $historicalAttendanceStatus, 'Attendance cannot be marked in a past school-year class');
expect_same('SCHOOL_YEAR_READ_ONLY', $historicalAttendanceBody['code'] ?? null, 'Past-year attendance rejection uses the read-only code');
$historicalAttendanceCountStmt = $pdo->prepare('SELECT COUNT(*) FROM attendance_records WHERE enrollment_id = ?');
$historicalAttendanceCountStmt->execute([$historicalRemedialEnrollmentId]);
expect_same(0, (int) $historicalAttendanceCountStmt->fetchColumn(), 'Rejected past-year attendance mark creates no record');
[$historicalSessionStatus] = integration_http_json('/api/faculty/attendance/session', $seedFacultyAccessToken, [
    'classEndTime' => '23:59',
    'csId' => $historicalRemedialClassId,
    'room' => 'Integration Room',
]);
expect_same(409, $historicalSessionStatus, 'Attendance sessions cannot be started for a past school-year class');

// Faculty Reports: standing is the most serious state across the Faculty
// member's courses, and the GWA is unit-weighted overall and per school year.
[$facultyReportStatus, $facultyReportBody] = integration_http_get_json('/api/faculty/reports/summary', $seedFacultyAccessToken);
expect_same(200, $facultyReportStatus, 'Faculty report summary loads');
$facultyReportStudent = null;
foreach ($facultyReportBody['reports']['students'] ?? [] as $facultyReportRow) {
    if ((string) ($facultyReportRow['id'] ?? '') === (string) $invitedStudentId) {
        $facultyReportStudent = $facultyReportRow;
    }
}
expect_true(is_array($facultyReportStudent), 'Faculty report lists a student with current and past-year enrollments');
expect_true(($facultyReportStudent['status'] ?? null) === 'remedial', 'Faculty report standing uses the most serious retention state, not the first row');
$facultyReportNameStmt = $pdo->prepare(
    "SELECT COALESCE(pi.first_name, s.first_name) AS first_name, COALESCE(pi.middle_name, s.middle_name) AS middle_name,
            COALESCE(pi.last_name, s.last_name) AS last_name
       FROM students s LEFT JOIN person_identities pi ON pi.person_id = s.person_id WHERE s.student_id = ?"
);
$facultyReportNameStmt->execute([$invitedStudentId]);
$facultyReportNameRow = $facultyReportNameStmt->fetch(PDO::FETCH_ASSOC);
expect_same((string) $facultyReportNameRow['first_name'], (string) ($facultyReportStudent['firstName'] ?? ''), 'Faculty report student carries firstName for last-name-order exports');
expect_same((string) ($facultyReportNameRow['middle_name'] ?? ''), (string) ($facultyReportStudent['middleName'] ?? ''), 'Faculty report student carries middleName for last-name-order exports');
expect_same((string) $facultyReportNameRow['last_name'], (string) ($facultyReportStudent['lastName'] ?? ''), 'Faculty report student carries lastName for last-name-order exports');
expect_same(2.66, (float) ($facultyReportStudent['gwaBySchoolYear']['2025-2026'] ?? 0), 'Faculty report gives the past school year its own GWA');
$facultyReportGwaStmt = $pdo->prepare(
    "SELECT ROUND(SUM(COALESCE(egb.final_gwa, e.final_gwa) * CASE WHEN c.units > 0 THEN c.units ELSE 1 END)
              / SUM(CASE WHEN c.units > 0 THEN c.units ELSE 1 END), 2)
       FROM enrollments e
       JOIN class_sections cs ON cs.cs_id = e.cs_id
       JOIN courses c ON c.course_id = cs.course_id
       JOIN user_accounts ua ON ua.user_id = cs.instructor_user_id
       LEFT JOIN enrollment_grade_breakdowns egb ON egb.enrollment_id = e.enrollment_id
      WHERE e.student_id = ? AND ua.login_email = 'faculty@bicol-u.edu.ph'
        AND LOWER(e.status) = 'active' AND cs.grades_submitted_at IS NOT NULL AND COALESCE(egb.final_gwa, e.final_gwa) IS NOT NULL"
);
$facultyReportGwaStmt->execute([$invitedStudentId]);
expect_same((float) $facultyReportGwaStmt->fetchColumn(), (float) ($facultyReportStudent['overallGWA'] ?? 0), 'Faculty report overall GWA is the unit-weighted average, not the last class grade');

foreach ([
    ['', 'REMEDIAL_SCORE_REQUIRED'],
    [-0.01, 'REMEDIAL_SCORE_RANGE'],
    [100.01, 'REMEDIAL_SCORE_RANGE'],
    ['Infinity', 'REMEDIAL_SCORE_INVALID'],
    ['NaN', 'REMEDIAL_SCORE_INVALID'],
] as [$invalidScore, $invalidCode]) {
    [$invalidStatus, $invalidBody] = $remedialPost($invitedEnrollmentId, [
        'attemptNumber' => 1,
        'percentage' => $invalidScore,
    ], $seedFacultyAccessToken);
    expect_same(422, $invalidStatus, "Invalid remedial percentage {$invalidCode} returns HTTP 422");
    expect_same($invalidCode, $remedialErrorCode($invalidBody), "Invalid remedial percentage {$invalidCode} returns its bounded error code");
}
$remedialRowsStmt = $pdo->prepare('SELECT COUNT(*) FROM enrollment_remedial_attempts WHERE enrollment_id = ?');
$remedialRowsStmt->execute([$invitedEnrollmentId]);
expect_same('0', (string) $remedialRowsStmt->fetchColumn(), 'Rejected remedial inputs leave no partial attempt row behind');
[$skipAttemptStatus, $skipAttemptBody] = $remedialPost($invitedEnrollmentId, ['attemptNumber' => 2, 'percentage' => 50], $seedFacultyAccessToken);
expect_same(409, $skipAttemptStatus, 'Second remedial attempt cannot skip a missing first attempt');
expect_same('REMEDIAL_ATTEMPT_STAGE', $remedialErrorCode($skipAttemptBody), 'Skipped remedial attempt returns a stage error');
$wrongOwnerCredentials = auth_runtime_login($pdo, $config, [
    'email' => $email,
    'password' => $newResetPassword,
], [
    'request_id' => 'remedial-owner-' . bin2hex(random_bytes(4)),
    'ip_address' => '127.0.0.1',
    'user_agent' => 'PostgreSQL Remedial Integration Test',
    'http_method' => 'POST',
    'endpoint' => '/api/auth/login',
]);
expect_same('direct_login', $wrongOwnerCredentials['type'] ?? null, 'Unassigned Faculty remedial fixture login succeeds');
$wrongOwnerAccessToken = (string) ($wrongOwnerCredentials['credentials']['access_token'] ?? '');
[$wrongOwnerStatus, $wrongOwnerBody] = $remedialPost($invitedEnrollmentId, ['attemptNumber' => 1, 'percentage' => 50], $wrongOwnerAccessToken);
expect_same(403, $wrongOwnerStatus, 'Unassigned Faculty cannot record another class remedial attempt');
expect_same('REMEDIAL_NOT_ASSIGNED_FACULTY', $remedialErrorCode($wrongOwnerBody), 'Unassigned remedial write returns the ownership error');
$pdo->prepare("UPDATE enrollments SET status = 'Archived' WHERE enrollment_id = ?")->execute([$remedialCostEnrollmentId]);
[$archivedRemedialStatus, $archivedRemedialBody] = $remedialPost($remedialCostEnrollmentId, ['attemptNumber' => 1, 'percentage' => 50], $seedFacultyAccessToken);
expect_same(409, $archivedRemedialStatus, 'Archived enrollments cannot start remedial progression');
expect_same('REMEDIAL_ENROLLMENT_READ_ONLY', $remedialErrorCode($archivedRemedialBody), 'Archived remedial writes return the read-only error');
$pdo->prepare("UPDATE enrollments SET status = 'Active' WHERE enrollment_id = ?")->execute([$remedialCostEnrollmentId]);

$remedialOriginalStmt = $pdo->prepare(
    'SELECT final_percentage, final_gwa, grade_components_json::text AS grade_components_json FROM enrollments WHERE enrollment_id = ?'
);
$remedialOriginalStmt->execute([$invitedEnrollmentId]);
$remedialOriginalGrade = $remedialOriginalStmt->fetch(PDO::FETCH_ASSOC);
$remedialNoticeCount = static fn(): int => (int) $pdo->query("SELECT COUNT(*) FROM email_outbox WHERE email_type = 'Remedial Notice'")->fetchColumn();
$remedialNoticesBefore = $remedialNoticeCount();
[$remedialScheduleStatus, $remedialScheduleBody] = $remedialPost($invitedEnrollmentId, [
    'attemptNumber' => 1,
    'scheduledDate' => '2027-01-10',
], $seedFacultyAccessToken);
expect_same(200, $remedialScheduleStatus, 'Faculty schedules remedial attempt 1 through the canonical route');
expect_same('attempt_1_pending', $remedialScheduleBody['progression']['stage'] ?? null, 'Scheduled attempt 1 is pending');
expect_true(!array_key_exists('emailDelivery', $remedialScheduleBody), 'Saving a remedial attempt no longer reports an email delivery');
$deanRemedialCourseStmt = $pdo->prepare(
    'SELECT c.course_code FROM enrollments e JOIN class_sections cs ON cs.cs_id = e.cs_id JOIN courses c ON c.course_id = cs.course_id WHERE e.enrollment_id = ?'
);
$deanRemedialCourseStmt->execute([$invitedEnrollmentId]);
$deanRemedialCourseCode = (string) $deanRemedialCourseStmt->fetchColumn();
[$deanRemedialStatus, $deanRemedialBody] = integration_http_get_json('/api/admin/reports/summary', $adminAccessToken);
expect_same(200, $deanRemedialStatus, 'Dean report summary loads while a remedial attempt is scheduled');
$deanRemedialStudent = null;
foreach ($deanRemedialBody['reports']['students'] ?? [] as $deanReportStudent) {
    if ((string) ($deanReportStudent['id'] ?? '') === (string) $invitedStudentId) {
        $deanRemedialStudent = $deanReportStudent;
    }
}
$deanPendingRemedials = array_values(array_filter(
    $deanRemedialStudent['remedialExams'] ?? [],
    static fn(array $row): bool => ($row['status'] ?? null) === 'pending' && ($row['subjectCode'] ?? null) === $deanRemedialCourseCode,
));
expect_same(1, count($deanPendingRemedials), 'Dean report lists a remedial attempt scheduled through the canonical route as pending');
$deanRemedialSubject = array_values(array_filter(
    $deanRemedialStudent['enrolledSubjects'] ?? [],
    static fn(array $row): bool => ($row['enrollmentId'] ?? null) === (string) $invitedEnrollmentId,
));
expect_same('attempt_1_pending', $deanRemedialSubject[0]['remedialProgression']['stage'] ?? null, 'Dean report enrolled subject carries the remedial progression');
[$remedialRescheduleStatus] = $remedialPost($invitedEnrollmentId, [
    'attemptNumber' => 1,
    'scheduledDate' => '2027-01-11',
], $seedFacultyAccessToken);
expect_same(200, $remedialRescheduleStatus, 'Faculty changes the remedial attempt 1 date');
expect_same($remedialNoticesBefore, $remedialNoticeCount(), 'Scheduling or rescheduling a remedial attempt writes no Remedial Notice email');
[$remedialFirstFailStatus, $remedialFirstFailBody] = $remedialPost($invitedEnrollmentId, [
    'attemptNumber' => 1,
    'percentage' => 49.99,
    'status' => 'passed',
], $seedFacultyAccessToken);
expect_same(200, $remedialFirstFailStatus, 'Faculty records a 49.99 remedial result');
expect_same('attempt_2_available', $remedialFirstFailBody['progression']['stage'] ?? null, 'A first-attempt result below 75 opens only attempt 2');
[$remedialDuplicateStatus, $remedialDuplicateBody] = $remedialPost($invitedEnrollmentId, ['attemptNumber' => 1, 'percentage' => 50], $seedFacultyAccessToken);
expect_same(409, $remedialDuplicateStatus, 'A completed first remedial attempt cannot be overwritten');
expect_same('REMEDIAL_ATTEMPT_DUPLICATE', $remedialErrorCode($remedialDuplicateBody), 'Duplicate remedial submission returns the duplicate error');
[$remedialPastDateStatus, $remedialPastDateBody] = $remedialPost($invitedEnrollmentId, [
    'attemptNumber' => 2,
    'scheduledDate' => '2020-01-01',
], $seedFacultyAccessToken);
expect_same(422, $remedialPastDateStatus, 'A remedial exam cannot be scheduled in the past');
expect_same('REMEDIAL_SCHEDULED_DATE_PAST', $remedialErrorCode($remedialPastDateBody), 'Past remedial dates use their own error code');
[$remedialSecondScheduleStatus, $remedialSecondScheduleBody] = $remedialPost($invitedEnrollmentId, [
    'attemptNumber' => 2,
    'scheduledDate' => '2027-01-17',
    'notes' => 'Bring the lab manual.',
], $seedFacultyAccessToken);
expect_same(200, $remedialSecondScheduleStatus, 'Faculty schedules the newly available second remedial attempt');
$remedialSecondAttemptView = array_values(array_filter(
    $remedialSecondScheduleBody['progression']['attempts'] ?? [],
    static fn(array $attempt): bool => ($attempt['attemptNumber'] ?? null) === 2,
));
expect_same('Bring the lab manual.', $remedialSecondAttemptView[0]['notes'] ?? null, 'Remedial attempt notes are saved and returned');
expect_same('attempt_2_pending', $remedialSecondScheduleBody['progression']['stage'] ?? null, 'Scheduled attempt 2 is pending');
expect_same(null, array_key_exists('completedAt', $remedialSecondAttemptView[0] ?? []) ? $remedialSecondAttemptView[0]['completedAt'] : 'missing', 'A pending remedial attempt has no completion date');
[$remedialSecondPassStatus, $remedialSecondPassBody] = $remedialPost($invitedEnrollmentId, [
    'attemptNumber' => 2,
    'percentage' => 75.01,
    'outcome' => 'failed',
], $seedFacultyAccessToken);
expect_same(200, $remedialSecondPassStatus, 'Faculty records a 75.01 second-attempt result');
expect_same('passed', $remedialSecondPassBody['progression']['stage'] ?? null, 'A second-attempt result at or above 75 passes');
expect_same(2, $remedialSecondPassBody['progression']['passedAttempt'] ?? null, 'The server reports the passing attempt number');
$remedialPassedAttemptView = array_values(array_filter(
    $remedialSecondPassBody['progression']['attempts'] ?? [],
    static fn(array $attempt): bool => ($attempt['attemptNumber'] ?? null) === 2,
));
expect_same('Bring the lab manual.', $remedialPassedAttemptView[0]['notes'] ?? null, 'Grading an attempt without notes keeps the scheduling notes');
$remedialCompletedAt = $remedialPassedAttemptView[0]['completedAt'] ?? null;
expect_true(is_string($remedialCompletedAt) && $remedialCompletedAt !== '', 'Recording the result sets the completion date once');
[$remedialEditAfterStatus] = $remedialPost($invitedEnrollmentId, ['attemptNumber' => 2, 'percentage' => 75.01, 'notes' => 'Edited later.'], $seedFacultyAccessToken);
expect_same(409, $remedialEditAfterStatus, 'A recorded remedial attempt cannot be edited again');
$remedialCompletedStmt = $pdo->prepare('SELECT completed_at FROM enrollment_remedial_attempts WHERE enrollment_id = ? AND attempt_number = 2');
$remedialCompletedStmt->execute([$invitedEnrollmentId]);
expect_same(substr($remedialCompletedAt, 0, 19), substr((string) $remedialCompletedStmt->fetchColumn(), 0, 19), 'The completion date is kept after a later edit attempt');
$remedialRowsStmt = $pdo->prepare(
    'SELECT attempt_number, scheduled_date, percentage, outcome FROM enrollment_remedial_attempts WHERE enrollment_id = ? ORDER BY attempt_number'
);
$remedialRowsStmt->execute([$invitedEnrollmentId]);
$remedialRows = $remedialRowsStmt->fetchAll(PDO::FETCH_ASSOC);
expect_same(2, count($remedialRows), 'Canonical remedial storage contains exactly two distinct attempts');
expect_same(['1', '2'], array_map(static fn(mixed $value): string => (string) $value, array_column($remedialRows, 'attempt_number')), 'Canonical remedial storage preserves attempt numbering');
expect_same(['49.99', '75.01'], array_column($remedialRows, 'percentage'), 'Canonical remedial storage preserves exact percentage precision');
expect_same(['failed', 'passed'], array_column($remedialRows, 'outcome'), 'Canonical remedial outcomes are server-derived');
$remedialOriginalStmt->execute([$invitedEnrollmentId]);
expect_same($remedialOriginalGrade, $remedialOriginalStmt->fetch(PDO::FETCH_ASSOC), 'Recording remedial outcomes leaves the original grade and raw grade components unchanged');

[$remedialFacultyGetStatus, $remedialFacultyGetBody] = integration_http_get_json('/api/faculty/retention', $seedFacultyAccessToken);
expect_same(200, $remedialFacultyGetStatus, 'Faculty retention reload returns HTTP 200 after canonical remedial writes');
// Risk has no levels (2026-10-17): rows carry only the Midterm At Risk flag, no risk projection or manual override.
$riskRows = $remedialFacultyGetBody['retention'] ?? [];
expect_true($riskRows !== [] && array_reduce($riskRows, static fn(bool $ok, array $row): bool => $ok && !array_key_exists('risk', $row) && !array_key_exists('manualOverride', $row), true), 'No retention row carries a risk level or manual override');
expect_true(array_reduce($riskRows, static fn(bool $ok, array $row): bool => $ok && is_bool($row['midtermAtRisk'] ?? null), true), 'Every retention row carries a boolean Midterm At Risk flag');
$remedialReloadRow = array_values(array_filter(
    $remedialFacultyGetBody['retention'] ?? [],
    static fn(array $row): bool => (string) ($row['enrollmentId'] ?? '') === (string) $invitedEnrollmentId,
))[0] ?? null;
expect_true(is_array($remedialReloadRow), 'Faculty retention reload includes the canonical remedial enrollment');
expect_same('passed', $remedialReloadRow['remedialProgression']['stage'] ?? null, 'Faculty reload preserves the passed progression stage');
expect_same('cleared', $remedialReloadRow['state'] ?? null, 'A passed remedial attempt shows the Student as cleared for the course');
expect_same(false, $remedialReloadRow['remedialEligible'] ?? null, 'A cleared course is not offered for another remedial attempt');
expect_true(
    array_key_exists('firstName', $remedialReloadRow)
    && array_key_exists('middleName', $remedialReloadRow)
    && array_key_exists('lastName', $remedialReloadRow)
    && is_string($remedialReloadRow['firstName']) && $remedialReloadRow['firstName'] !== ''
    && is_string($remedialReloadRow['lastName']) && $remedialReloadRow['lastName'] !== '',
    'Faculty retention rows expose structured firstName, middleName, and lastName'
);

[$remedialStudentGetStatus, $remedialStudentGetBody] = integration_http_get_json('/api/student/retention', $acceptedStudentAccessToken);
expect_same(200, $remedialStudentGetStatus, 'Student retention reload returns HTTP 200 after Faculty remedial writes');
$remedialStudentRow = array_values(array_filter(
    $remedialStudentGetBody['retention']['records'] ?? [],
    static fn(array $row): bool => (string) ($row['enrollmentId'] ?? '') === (string) $invitedEnrollmentId,
))[0] ?? null;
expect_true(is_array($remedialStudentRow), 'Student retention reload includes the canonical remedial enrollment');
expect_same('passed', $remedialStudentRow['remedialProgression']['stage'] ?? null, 'Student sees the same server-owned remedial stage as Faculty');

// Simulate a withdrawn submission before recomputing, then re-submit for the remaining remedial checks.
$pdo->prepare('UPDATE class_sections SET grades_submitted_at = NULL, grades_grace_until = NULL WHERE cs_id = ?')->execute([$studentClassId]);
[$remedialComputeStatus] = integration_http_json('/api/faculty/grades/compute', $seedFacultyAccessToken, ['classId' => (string) $studentClassId]);
expect_same(200, $remedialComputeStatus, 'Ordinary grade recomputation returns HTTP 200 after remedial progression');
$pdo->prepare('UPDATE class_sections SET grades_submitted_at = CURRENT_TIMESTAMP, grades_grace_until = NULL WHERE cs_id = ?')->execute([$studentClassId]);
$remedialRowsStmt->execute([$invitedEnrollmentId]);
expect_same(2, count($remedialRowsStmt->fetchAll(PDO::FETCH_ASSOC)), 'Ordinary grade recomputation does not erase canonical remedial progression');
$remedialOriginalStmt->execute([$invitedEnrollmentId]);
expect_same($remedialOriginalGrade, $remedialOriginalStmt->fetch(PDO::FETCH_ASSOC), 'Ordinary grade recomputation preserves the saved original grade');

// Concurrent submissions serialize on the enrollment row: exactly one
// request may convert the pending attempt into a recorded result.
[$concurrentScheduleStatus] = $remedialPost($unscopedEnrollmentId, ['attemptNumber' => 1], $seedFacultyAccessToken);
expect_same(200, $concurrentScheduleStatus, 'Concurrent remedial fixture starts with a pending first attempt');
$concurrentRemedialPayload = ['enrollmentId' => (string) $unscopedEnrollmentId, 'attemptNumber' => 1, 'percentage' => 75];
$concurrentRemedialSocketA = integration_http_async_json('/api/faculty/retention/remedial', $seedFacultyAccessToken, $concurrentRemedialPayload);
$concurrentRemedialSocketB = integration_http_async_json('/api/faculty/retention/remedial', $seedFacultyAccessToken, $concurrentRemedialPayload);
[$concurrentRemedialStatusA] = integration_http_async_read($concurrentRemedialSocketA);
[$concurrentRemedialStatusB] = integration_http_async_read($concurrentRemedialSocketB);
$concurrentRemedialStatuses = [$concurrentRemedialStatusA, $concurrentRemedialStatusB];
sort($concurrentRemedialStatuses);
expect_same([200, 409], $concurrentRemedialStatuses, 'Concurrent submissions produce exactly one success and one duplicate conflict');
$concurrentCountStmt = $pdo->prepare('SELECT COUNT(*), MAX(outcome) FROM enrollment_remedial_attempts WHERE enrollment_id = ? AND attempt_number = 1');
$concurrentCountStmt->execute([$unscopedEnrollmentId]);
$concurrentCountRow = $concurrentCountStmt->fetch(PDO::FETCH_NUM);
expect_same('1', (string) ($concurrentCountRow[0] ?? ''), 'Concurrent submissions persist one first attempt');
expect_same('passed', $concurrentCountRow[1] ?? null, 'Concurrent submissions persist the server-derived passing outcome once');

[$costFirstStatus] = $remedialPost($remedialCostEnrollmentId, ['attemptNumber' => 1, 'percentage' => 49.99], $seedFacultyAccessToken);
expect_same(200, $costFirstStatus, 'Cost-recovery fixture records a failed first attempt');
[$costSecondScheduleStatus] = $remedialPost($remedialCostEnrollmentId, ['attemptNumber' => 2], $seedFacultyAccessToken);
expect_same(200, $costSecondScheduleStatus, 'Cost-recovery fixture schedules its second attempt');
[$costSecondStatus, $costSecondBody] = $remedialPost($remedialCostEnrollmentId, ['attemptNumber' => 2, 'percentage' => 49.99], $seedFacultyAccessToken);
expect_same(200, $costSecondStatus, 'Cost-recovery fixture records a failed second attempt');
expect_same('cost_recovery_required', $costSecondBody['progression']['stage'] ?? null, 'Two failed remedial attempts truthfully require cost recovery');
[$costEarlyStatus, $costEarlyBody] = integration_http_json('/api/faculty/retention/cost-recovery', $seedFacultyAccessToken, [
    'enrollmentId' => (string) $invitedEnrollmentId,
    'finalGrade' => 2.0,
]);
expect_same(409, $costEarlyStatus, 'Cost recovery cannot be recorded unless both remedial attempts failed');
expect_same('COST_RECOVERY_NOT_REQUIRED', $remedialErrorCode($costEarlyBody), 'Premature cost recovery returns the not-required error');
[$costInvalidStatus] = integration_http_json('/api/faculty/retention/cost-recovery', $seedFacultyAccessToken, [
    'enrollmentId' => (string) $remedialCostEnrollmentId,
    'finalGrade' => 7,
]);
expect_same(422, $costInvalidStatus, 'Cost recovery grade outside 1.00-5.00 is rejected');
[$costPrecisionStatus] = integration_http_json('/api/faculty/retention/cost-recovery', $seedFacultyAccessToken, [
    'enrollmentId' => (string) $remedialCostEnrollmentId,
    'finalGrade' => 2.41,
]);
expect_same(422, $costPrecisionStatus, 'Cost recovery grades with more than one decimal place are rejected');
[$costRecordStatus, $costRecordBody] = integration_http_json('/api/faculty/retention/cost-recovery', $seedFacultyAccessToken, [
    'enrollmentId' => (string) $remedialCostEnrollmentId,
    'finalGrade' => 2.4,
]);
expect_same(200, $costRecordStatus, 'Faculty records a cost recovery result');
expect_same('passed', $costRecordBody['outcome'] ?? null, 'A cost recovery grade better than the trigger passes');
expect_same('cost_recovery_passed', $costRecordBody['remedialProgression']['stage'] ?? null, 'Passing cost recovery advances the progression stage');
expect_same(true, $costRecordBody['remedialProgression']['cleared'] ?? null, 'Passing cost recovery clears the Student for the course');
[$costDuplicateStatus, $costDuplicateBody] = integration_http_json('/api/faculty/retention/cost-recovery', $seedFacultyAccessToken, [
    'enrollmentId' => (string) $remedialCostEnrollmentId,
    'finalGrade' => 3.0,
]);
expect_same(409, $costDuplicateStatus, 'A recorded cost recovery result cannot be changed');
expect_same('COST_RECOVERY_DUPLICATE', $remedialErrorCode($costDuplicateBody), 'Duplicate cost recovery returns the duplicate error');
[$thirdAttemptStatus, $thirdAttemptBody] = $remedialPost($remedialCostEnrollmentId, ['attemptNumber' => 3, 'percentage' => 100], $seedFacultyAccessToken);
expect_same(422, $thirdAttemptStatus, 'A third remedial attempt is rejected');
expect_same('REMEDIAL_ATTEMPT_UNSUPPORTED', $remedialErrorCode($thirdAttemptBody), 'Third remedial attempt returns the bounded unsupported error');

$legacyClassificationStmt = $pdo->prepare('SELECT remedial_state_json::text FROM enrollments WHERE enrollment_id = ?');
$legacyClassificationStmt->execute([(int) $studentNotificationTarget['enrollment_id']]);
expect_true((string) $legacyClassificationStmt->fetchColumn() !== '', 'Legacy remedial JSON remains preserved after canonical migration');
[$legacyFacultyGetStatus, $legacyFacultyGetBody] = integration_http_get_json('/api/faculty/retention', $seedFacultyAccessToken);
expect_same(200, $legacyFacultyGetStatus, 'Faculty retention reads legacy remedial records after migration');
$legacyReloadRow = array_values(array_filter(
    $legacyFacultyGetBody['retention'] ?? [],
    static fn(array $row): bool => (string) ($row['enrollmentId'] ?? '') === (string) $studentNotificationTarget['enrollment_id'],
))[0] ?? null;
expect_same('legacy_unclassified', $legacyReloadRow['remedialProgression']['stage'] ?? null, 'Legacy current-state JSON is exposed as unclassified rather than inferred as an attempt');
[$legacyCanonicalWriteStatus, $legacyCanonicalWriteBody] = $remedialPost((int) $studentNotificationTarget['enrollment_id'], ['attemptNumber' => 1, 'percentage' => 50], $seedFacultyAccessToken);
expect_same(409, $legacyCanonicalWriteStatus, 'Canonical remedial write does not start a sequence from ambiguous legacy JSON');
expect_same('REMEDIAL_LEGACY_UNCLASSIFIED', $remedialErrorCode($legacyCanonicalWriteBody), 'Ambiguous legacy remedial data returns a reconciliation error');
$pdo->prepare('UPDATE class_sections SET grades_submitted_at = NULL, grades_grace_until = NULL, grades_submitted_by = NULL WHERE cs_id = ?')
    ->execute([$studentClassId]);

$studentRefresh = auth_runtime_refresh($pdo, $studentConfig, $studentContext, $studentCredentials['refresh_token']);
expect_same('rotated', $studentRefresh['type'], 'Established Student refresh succeeds when Student auth is disabled');
$studentCredentials['refresh_token'] = $studentRefresh['child_raw_token'];

$studentGoogleSubject = 'p03-student-google-' . bin2hex(random_bytes(4));
$pdo->beginTransaction();
$studentGoogleLocked = auth_lock_user_for_session($pdo, 10);
google_auth_validate_account($pdo, $studentConfig, $studentGoogleLocked);
$studentGoogleCredentials = auth_issue_credentials($pdo, $studentGoogleLocked, $studentConfig, $studentContext, 'google', $studentGoogleSubject);
$pdo->commit();
$studentGoogleSource = $pdo->prepare('SELECT authentication_source FROM auth_sessions WHERE session_id = ?');
$studentGoogleSource->execute([(int) $studentGoogleCredentials['session']['session_id']]);
expect_same('google', $studentGoogleSource->fetchColumn(), 'Established Student Google session succeeds when Student auth is disabled');
$studentGoogleAuthContext = auth_verify_access_token(
    $pdo,
    $studentConfig,
    $studentGoogleCredentials['access_token'],
    config_key_bytes_at_least($studentConfig['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY')
);
expect_same('student', $studentGoogleAuthContext['role'], 'Student Google session preserves the Student role');

// Development-mock provenance is revalidated against the current runtime
// gate at access and refresh time. Logout intentionally remains unconditional
// so a disabled development session can still be revoked and cleared.
$mockConfig = $config;
$mockConfig['app']['env'] = 'test';
$mockConfig['mocks']['identity'] = true;
$mockConfig['features']['student_auth_enabled'] = true;
$pdo->beginTransaction();
$mockLockedStudent = auth_lock_user_for_session($pdo, 10);
$developmentCredentials = auth_issue_credentials($pdo, $mockLockedStudent, $mockConfig, $studentContext, 'development_mock');
$pdo->commit();
$sourceStmt = $pdo->prepare('SELECT authentication_source FROM auth_sessions WHERE session_id = ?');
$sourceStmt->execute([(int) $developmentCredentials['session']['session_id']]);
expect_same('development_mock', $sourceStmt->fetchColumn(), 'Development fixture session persists development-mock provenance');

$disabledMockConfig = $mockConfig;
$disabledMockConfig['mocks']['identity'] = false;
$devAccessRejected = false;
try {
    auth_verify_access_token(
        $pdo,
        $disabledMockConfig,
        $developmentCredentials['access_token'],
        config_key_bytes_at_least($disabledMockConfig['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY')
    );
} catch (AuthException) {
    $devAccessRejected = true;
}
expect_true($devAccessRejected, 'Disabled development identity rejects an existing development-mock access token');

$devRefreshRejected = false;
try {
    auth_runtime_refresh($pdo, $disabledMockConfig, $studentContext, $developmentCredentials['refresh_token']);
} catch (ChallengeException) {
    $devRefreshRejected = true;
}
expect_true($devRefreshRejected, 'Disabled development identity rejects an existing development-mock refresh token');

// Password Student provenance is independent of the development identity
// provider flag.
$passwordStillValid = auth_verify_access_token(
    $pdo,
    $disabledMockConfig,
    $studentCredentials['access_token'],
    config_key_bytes_at_least($disabledMockConfig['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY')
);
expect_same('password', $passwordStillValid['authentication_source'], 'Password Student session remains valid when the mock flag is disabled');

foreach (['production', 'single-server'] as $blockedEnvironment) {
    $blockedConfig = $mockConfig;
    $blockedConfig['app']['env'] = $blockedEnvironment;
    $blockedConfig['mocks']['identity'] = false;
    $productionRejected = false;
    try {
        auth_verify_access_token(
            $pdo,
            $blockedConfig,
            $developmentCredentials['access_token'],
            config_key_bytes_at_least($blockedConfig['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY')
        );
    } catch (AuthException) {
        $productionRejected = true;
    }
    expect_true($productionRejected, "{$blockedEnvironment} rejects persisted development-mock Student sessions");
}

$logoutResult = auth_runtime_logout($pdo, $disabledMockConfig, $studentContext, $developmentCredentials['refresh_token']);
expect_same('completed', $logoutResult['type'], 'Logout revokes a development-mock session after its mock flag is disabled');
$revokedStmt = $pdo->prepare('SELECT revoked_at FROM auth_sessions WHERE session_id = ?');
$revokedStmt->execute([(int) $developmentCredentials['session']['session_id']]);
$revokedAt = $revokedStmt->fetchColumn();
expect_true($revokedAt !== false && $revokedAt !== null, 'Disabled development-mock session is revoked by logout');

$denialAuditBefore = (int) $pdo->query("SELECT COUNT(*) FROM audit_events WHERE action_code = 'student_auth_eligibility_denied'")->fetchColumn();
$pdo->beginTransaction();
$pdo->prepare("UPDATE students SET status = 'disabled' WHERE student_id = 26")->execute();
$eligibilityDenied = false;
try {
    auth_verify_access_token(
        $pdo,
        $config,
        $studentCredentials['access_token'],
        config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY')
    );
} catch (AuthException) {
    $eligibilityDenied = true;
}
$pdo->rollBack();
expect_true($eligibilityDenied, 'Central Student eligibility invariant denies an inactive Student');
$denialAudit = $pdo->query("SELECT actor_role, target_id, description, reason, actor_username
                              FROM audit_events
                             WHERE action_code = 'student_auth_eligibility_denied'
                             ORDER BY event_id DESC LIMIT 1")->fetch(PDO::FETCH_ASSOC);
expect_true($denialAudit !== false && (int) $denialAudit['target_id'] === 10, 'Student eligibility denial audit survives the rejected transaction rollback');
expect_same('student', $denialAudit['actor_role'] ?? null, 'Eligibility denial audit identifies the Student actor role');
expect_same('student_inactive', $denialAudit['reason'] ?? null, 'Eligibility denial audit uses a bounded reason code');
expect_same(null, $denialAudit['actor_username'] ?? null, 'Eligibility denial audit does not store the Student login email');
expect_true(!str_contains((string) ($denialAudit['description'] ?? ''), $studentCredentials['access_token']), 'Eligibility denial audit stores no access token');
expect_true($denialAuditBefore < (int) $pdo->query("SELECT COUNT(*) FROM audit_events WHERE action_code = 'student_auth_eligibility_denied'")->fetchColumn(), 'Eligibility denial audit event is appended');

$pdo->beginTransaction();
$pdo->prepare("UPDATE enrollments SET status = 'Archived' WHERE enrollment_id = ?")->execute([$demoStudentEnrollmentId]);
$pdo->commit();
try {
    $studentLoginWithoutEnrollment = auth_runtime_login($pdo, $config, [
        'email' => 'student@bicol-u.edu.ph',
        'password' => 'Student123!',
    ], $studentContext);
    expect_same('direct_login', $studentLoginWithoutEnrollment['type'], 'Post-activation Student login survives loss of active enrollment');

    $studentRefresh = auth_runtime_refresh($pdo, $config, $studentContext, $studentCredentials['refresh_token']);
    expect_same('rotated', $studentRefresh['type'], 'Post-activation Student refresh survives loss of active enrollment');

    $ownedEnrollmentRejected = false;
    try {
        require_owned_enrollment($pdo, $config, $studentAuthContext, $demoStudentEnrollmentId);
    } catch (AuthException) {
        $ownedEnrollmentRejected = true;
    }
    expect_true($ownedEnrollmentRejected, 'Inactive Student enrollment is rejected by require_owned_enrollment');
} finally {
    $pdo->prepare("UPDATE enrollments SET status = 'Active' WHERE enrollment_id = ?")->execute([$demoStudentEnrollmentId]);
}

$pdo->beginTransaction();
$locked = auth_lock_user_for_session($pdo, $userId);
$session = auth_create_session(
    $pdo,
    $locked,
    '127.0.0.1',
    'PostgreSQL Integration Test',
    null,
    new DateTimeImmutable('+1 hour', new DateTimeZone('UTC')),
);
$refresh = auth_issue_initial_refresh_token(
    $pdo,
    $session,
    $userId,
    new DateTimeImmutable('+50 minutes', new DateTimeZone('UTC')),
);
$pdo->commit();
expect_true($session['session_id'] > 0 && $refresh['token_id'] > 0, 'Session and refresh IDs use RETURNING');
$facultyMe = auth_runtime_me($pdo, $config, [
    'auth_header' => 'Bearer ' . auth_issue_access_token(
        ['user_id' => $locked['user_id'], 'role' => $locked['role'], 'token_version' => $locked['token_version']],
        $session,
        config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY')
    )['token'],
    'ip_address' => '127.0.0.1',
    'user_agent' => 'PostgreSQL Integration Test',
    'http_method' => 'GET',
    'endpoint' => '/api/auth/me',
]);
expect_true(isset($facultyMe['authentication_source']) && !array_key_exists('student', $facultyMe), 'Non-Student /api/auth/me omits nested Student identity');
$generatedFacultyAccessToken = auth_issue_access_token(
    ['user_id' => $locked['user_id'], 'role' => $locked['role'], 'token_version' => $locked['token_version']],
    $session,
    config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY')
)['token'];

// Authoritative Faculty class-section editing coverage. The fixture uses an
// existing catalog course so the update contract cannot create or retarget a
// global course record.
$classEditFixtureSuffix = strtoupper(bin2hex(random_bytes(4)));
$classEditCourseId = (int) $pdo->query('SELECT course_id FROM courses ORDER BY course_id LIMIT 1')->fetchColumn();
$classEditForeignFacultyId = (int) $pdo->query(
    "SELECT user_id FROM user_accounts WHERE login_email = 'faculty@bicol-u.edu.ph'"
)->fetchColumn();
$classEditInsert = $pdo->prepare(
    "INSERT INTO class_sections
        (cs_name, course_id, instructor_user_id, semester, school_year, year_level, lab_room, lec_room, block, status, term_code)
     VALUES (?, ?, ?, '1ST', '2026-2027', 2, ?, ?, 'A', 'Active', '2026-2027-1ST')
     RETURNING cs_id"
);
$classEditInsert->execute([
    'Class Edit Fixture ' . $classEditFixtureSuffix,
    $classEditCourseId,
    $userId,
    'Original Laboratory ' . $classEditFixtureSuffix,
    'Original Lecture ' . $classEditFixtureSuffix,
]);
$classEditOwnedId = (int) $classEditInsert->fetchColumn();
$classEditInsert->execute([
    'Class Edit Foreign Fixture ' . $classEditFixtureSuffix,
    $classEditCourseId,
    $classEditForeignFacultyId,
    'Foreign Laboratory ' . $classEditFixtureSuffix,
    'Foreign Lecture ' . $classEditFixtureSuffix,
]);
$classEditForeignId = (int) $classEditInsert->fetchColumn();

[$classEditStatus, $classEditBody] = integration_http_json('/api/faculty/classes/update', $generatedFacultyAccessToken, [
    'csId' => (string) $classEditOwnedId,
    'csName' => 'Edited Class ' . $classEditFixtureSuffix,
    'block' => 'B',
    'yearLevel' => 3,
    'lecRoom' => 'Updated Lecture ' . $classEditFixtureSuffix,
    'labRoom' => 'Updated Laboratory ' . $classEditFixtureSuffix,
]);
expect_same(200, $classEditStatus, 'Faculty can update an owned class section');
expect_same((string) $classEditOwnedId, (string) ($classEditBody['csId'] ?? ''), 'Class update returns the authoritative section ID');
$classEditRowStmt = $pdo->prepare(
    'SELECT cs_name, course_id, semester, school_year, year_level, lab_room, lec_room, block FROM class_sections WHERE cs_id = ?'
);
$classEditRowStmt->execute([$classEditOwnedId]);
$classEditRow = $classEditRowStmt->fetch(PDO::FETCH_ASSOC);
expect_same('Edited Class ' . $classEditFixtureSuffix, $classEditRow['cs_name'] ?? null, 'Class name update persists');
expect_same((string) $classEditCourseId, (string) ($classEditRow['course_id'] ?? ''), 'Class update preserves course identity');
expect_same('1ST', $classEditRow['semester'] ?? null, 'Class update preserves semester identity');
expect_same('2026-2027', $classEditRow['school_year'] ?? null, 'Class update preserves school-year identity');
expect_same('Updated Lecture ' . $classEditFixtureSuffix, $classEditRow['lec_room'] ?? null, 'Lecture room persists in the lecture-room field');
expect_same('Updated Laboratory ' . $classEditFixtureSuffix, $classEditRow['lab_room'] ?? null, 'Laboratory room persists in the laboratory-room field');

$classEditAuditStmt = $pdo->prepare(
    "SELECT actor_user_id, scope_cs_id, target_id, before_state_json, after_state_json
       FROM audit_events
      WHERE action_code = 'class_update' AND target_id = ?
      ORDER BY sequence_number DESC
      LIMIT 1"
);
$classEditAuditStmt->execute([(string) $classEditOwnedId]);
$classEditAudit = $classEditAuditStmt->fetch(PDO::FETCH_ASSOC);
$classEditBefore = json_decode((string) ($classEditAudit['before_state_json'] ?? ''), true);
$classEditAfter = json_decode((string) ($classEditAudit['after_state_json'] ?? ''), true);
expect_same((string) $userId, (string) ($classEditAudit['actor_user_id'] ?? ''), 'Class update audit preserves the authenticated actor');
expect_same((string) $classEditOwnedId, (string) ($classEditAudit['scope_cs_id'] ?? ''), 'Class update audit preserves the class-section scope');
expect_same('Original Lecture ' . $classEditFixtureSuffix, $classEditBefore['lec_room'] ?? null, 'Class update audit records the prior lecture room');
expect_same('Updated Laboratory ' . $classEditFixtureSuffix, $classEditAfter['lab_room'] ?? null, 'Class update audit records the new laboratory room');

[$classEditProtectedStatus, $classEditProtectedBody] = integration_http_json('/api/faculty/classes/update', $generatedFacultyAccessToken, [
    'csId' => (string) $classEditOwnedId,
    'semester' => '2ND',
    'schoolYear' => '2027-2028',
    'lecRoom' => 'Must Not Persist',
]);
expect_same(422, $classEditProtectedStatus, 'Protected course-term fields are rejected');
expect_same('VALIDATION_ERROR', $classEditProtectedBody['code'] ?? null, 'Protected class fields use the validation error contract');
$classEditRowStmt->execute([$classEditOwnedId]);
$classEditAfterRejected = $classEditRowStmt->fetch(PDO::FETCH_ASSOC);
expect_same('Updated Lecture ' . $classEditFixtureSuffix, $classEditAfterRejected['lec_room'] ?? null, 'Rejected protected-field request does not partially update rooms');

[$classEditScheduleStatus, $classEditScheduleBody] = integration_http_json('/api/faculty/classes/update', $generatedFacultyAccessToken, [
    'csId' => (string) $classEditOwnedId,
    'schedule' => 'Monday 08:00-10:00',
]);
expect_same(422, $classEditScheduleStatus, 'Schedule is rejected because it is not a persisted class-section field');
expect_same('VALIDATION_ERROR', $classEditScheduleBody['code'] ?? null, 'Schedule rejection uses the validation error contract');

[$classEditInvalidIdStatus] = integration_http_json('/api/faculty/classes/update', $generatedFacultyAccessToken, [
    'csId' => 'not-a-section-id',
    'csName' => 'Invalid ID Must Not Persist',
]);
expect_same(400, $classEditInvalidIdStatus, 'Invalid class-section identifiers are rejected');

[$classEditForeignStatus, $classEditForeignBody] = integration_http_json('/api/faculty/classes/update', $generatedFacultyAccessToken, [
    'csId' => (string) $classEditForeignId,
    'csName' => 'Unauthorized Update Must Not Persist',
]);
expect_same(403, $classEditForeignStatus, 'Faculty cannot update another Faculty member\'s class section');
expect_true(($classEditForeignBody['code'] ?? null) !== null, 'Ownership denial returns a structured error');
$classEditRowStmt->execute([$classEditForeignId]);
$classEditForeignRow = $classEditRowStmt->fetch(PDO::FETCH_ASSOC);
expect_same('Class Edit Foreign Fixture ' . $classEditFixtureSuffix, $classEditForeignRow['cs_name'] ?? null, 'Ownership denial preserves the foreign class section');

[$classEditUnauthenticatedStatus] = integration_http_json('/api/faculty/classes/update', '', [
    'csId' => (string) $classEditOwnedId,
    'csName' => 'Unauthenticated Update Must Not Persist',
]);
expect_same(401, $classEditUnauthenticatedStatus, 'Class updates require an access token');

[$classEditReadStatus, $classEditReadBody] = integration_http_get_json('/api/faculty/classes', $generatedFacultyAccessToken);
expect_same(200, $classEditReadStatus, 'Faculty class reads remain available after class editing');
$classEditReadRow = array_values(array_filter(
    $classEditReadBody['classes'] ?? [],
    static fn(array $row): bool => (string) ($row['csId'] ?? '') === (string) $classEditOwnedId
))[0] ?? null;
expect_same(null, $classEditReadRow['schedule'] ?? null, 'Class reads do not derive schedule from room values');
expect_same('Updated Lecture ' . $classEditFixtureSuffix, $classEditReadRow['lecRoom'] ?? null, 'Class reads preserve the lecture-room field');
expect_same('Updated Laboratory ' . $classEditFixtureSuffix, $classEditReadRow['labRoom'] ?? null, 'Class reads preserve the laboratory-room field');

// A Faculty member's course title belongs to their class only; the shared
// catalog course is never renamed for other Faculty.
$classTitleCatalogStmt = $pdo->prepare('SELECT name FROM courses WHERE course_id = ?');
$classTitleCatalogStmt->execute([$classEditCourseId]);
$classTitleCatalogBefore = $classTitleCatalogStmt->fetchColumn();
[$classTitleStatus] = integration_http_json('/api/faculty/classes/update', $generatedFacultyAccessToken, [
    'csId' => (string) $classEditOwnedId,
    'courseName' => 'Own Class Title ' . $classEditFixtureSuffix,
]);
expect_same(200, $classTitleStatus, 'Faculty can set their own course title for a class');
$classTitleCatalogStmt->execute([$classEditCourseId]);
expect_same($classTitleCatalogBefore, $classTitleCatalogStmt->fetchColumn(), 'Setting a class title does not rename the shared catalog course');
$classTitleRowStmt = $pdo->prepare('SELECT course_title FROM class_sections WHERE cs_id = ?');
$classTitleRowStmt->execute([$classEditOwnedId]);
expect_same('Own Class Title ' . $classEditFixtureSuffix, $classTitleRowStmt->fetchColumn(), 'The class keeps its own course title');
[, $classTitleReadBody] = integration_http_get_json('/api/faculty/classes', $generatedFacultyAccessToken);
$classTitleReadRow = array_values(array_filter(
    $classTitleReadBody['classes'] ?? [],
    static fn(array $row): bool => (string) ($row['csId'] ?? '') === (string) $classEditOwnedId
))[0] ?? null;
expect_same('Own Class Title ' . $classEditFixtureSuffix, $classTitleReadRow['courseName'] ?? null, 'Class reads show the class title');
expect_same($classTitleCatalogBefore, $classTitleReadRow['catalogCourseName'] ?? null, 'Class reads keep the shared catalog name');

// CLS-001: term identity stays protected even before scores or grades.
[$classSemesterStatus] = integration_http_json('/api/faculty/classes/update', $generatedFacultyAccessToken, [
    'csId' => (string) $classEditOwnedId,
    'semester' => '2nd Semester',
]);
expect_same(409, $classSemesterStatus, 'Semester cannot change before any score or grade is recorded');
$classEditRowStmt->execute([$classEditOwnedId]);
expect_same('1ST', $classEditRowStmt->fetch(PDO::FETCH_ASSOC)['semester'] ?? null, 'The original canonical semester is preserved');
[$classUnitsStatus] = integration_http_json('/api/faculty/classes/update', $generatedFacultyAccessToken, [
    'csId' => (string) $classEditOwnedId,
    'lectureUnits' => 2,
    'labUnits' => 1.5,
]);
expect_same(200, $classUnitsStatus, 'Lecture and laboratory units can be set from Edit Class when the course has none recorded');
$classUnitsCourseStmt = $pdo->prepare('SELECT units, lecture_units, lab_units FROM courses WHERE course_id = ?');
$classUnitsCourseStmt->execute([$classEditCourseId]);
$classUnitsCourse = $classUnitsCourseStmt->fetch(PDO::FETCH_ASSOC);
expect_same(['3.5', '2.0', '1.5'], [(string) ($classUnitsCourse['units'] ?? ''), (string) ($classUnitsCourse['lecture_units'] ?? ''), (string) ($classUnitsCourse['lab_units'] ?? '')], 'Edit Class stores the lecture/laboratory split and total units');
[$classSemesterBadStatus] = integration_http_json('/api/faculty/classes/update', $generatedFacultyAccessToken, [
    'csId' => (string) $classEditOwnedId,
    'semester' => 'Third Term',
]);
expect_same(422, $classSemesterBadStatus, 'An unknown semester is rejected');

// Course and term are locked once the class has scores or grades.
$gradedClassStmt = $pdo->prepare(
    "SELECT cs.cs_id, cs.semester FROM class_sections cs
      WHERE cs.instructor_user_id = (SELECT user_id FROM user_accounts WHERE login_email = 'faculty@bicol-u.edu.ph')
        AND UPPER(cs.school_year) = UPPER(?)
        AND EXISTS (SELECT 1 FROM assessment_scores sc JOIN assessments a ON a.assessment_id = sc.assessment_id WHERE a.cs_id = cs.cs_id)
      ORDER BY cs.cs_id LIMIT 1"
);
$gradedClassStmt->execute([academic_current_school_year($pdo)]);
$gradedClass = $gradedClassStmt->fetch(PDO::FETCH_ASSOC);
expect_true(is_array($gradedClass), 'Seeded Faculty has a current-year class with recorded scores');
[$gradedTermStatus] = integration_http_json('/api/faculty/classes/update', $seedFacultyAccessToken, [
    'csId' => (string) ($gradedClass['cs_id'] ?? 0),
    'semester' => stripos((string) ($gradedClass['semester'] ?? ''), '2') !== false ? '1st Semester' : '2nd Semester',
]);
expect_same(409, $gradedTermStatus, 'Semester cannot change after scores or grades are recorded');

// Create Class records lecture/laboratory units for a new catalog course and
// reuses the shared course (with a per-class title) for an existing code.
$componentCode = 'ITC-' . $classEditFixtureSuffix;
$componentYear = academic_current_school_year($pdo);
[$componentCreateStatus, $componentCreateBody] = integration_http_json('/api/faculty/classes', $generatedFacultyAccessToken, [
    'csName' => $componentCode . '-A',
    'courseCode' => $componentCode,
    'courseName' => 'Integration Components Course',
    'semester' => '1st Semester',
    'schoolYear' => $componentYear,
    'yearLevel' => 6,
    'block' => 'A',
    'lectureUnits' => 2,
    'labUnits' => 1,
]);
expect_same(201, $componentCreateStatus, 'Create Class accepts lecture and laboratory units and year level 6');
$componentCourseStmt = $pdo->prepare('SELECT name, units, lecture_units, lab_units, created_by_user_id FROM courses WHERE course_code = ?');
$componentCourseStmt->execute([$componentCode]);
$componentCourse = $componentCourseStmt->fetch(PDO::FETCH_ASSOC);
expect_same(['3.0', '2.0', '1.0'], [(string) ($componentCourse['units'] ?? ''), (string) ($componentCourse['lecture_units'] ?? ''), (string) ($componentCourse['lab_units'] ?? '')], 'New catalog course stores total, lecture, and laboratory units');
[$componentSecondStatus] = integration_http_json('/api/faculty/classes', $generatedFacultyAccessToken, [
    'csName' => $componentCode . '-B',
    'courseCode' => strtolower($componentCode),
    'courseName' => 'My Own Section Title',
    'semester' => '1st Semester',
    'schoolYear' => $componentYear,
    'yearLevel' => 6,
    'block' => 'B',
]);
expect_same(201, $componentSecondStatus, 'A second class reuses the existing course code');
$componentCourseStmt->execute([$componentCode]);
expect_same('Integration Components Course', $componentCourseStmt->fetch(PDO::FETCH_ASSOC)['name'] ?? null, 'Reusing a course code never renames the shared course');
[$componentNoUnitsStatus] = integration_http_json('/api/faculty/classes', $generatedFacultyAccessToken, [
    'csName' => 'NOUNITS-' . $classEditFixtureSuffix,
    'courseCode' => 'NOUNITS-' . $classEditFixtureSuffix,
    'courseName' => 'No Units Course',
    'semester' => '1st Semester',
    'schoolYear' => $componentYear,
    'yearLevel' => 1,
]);
expect_same(422, $componentNoUnitsStatus, 'A new course code requires lecture and/or laboratory units');
[$componentYearStatus] = integration_http_json('/api/faculty/classes', $generatedFacultyAccessToken, [
    'csName' => $componentCode . '-C',
    'courseCode' => $componentCode,
    'semester' => '1st Semester',
    'schoolYear' => $componentYear,
    'yearLevel' => 7,
]);
expect_same(422, $componentYearStatus, 'Year level above 6 is rejected');

// Faculty roster lifecycle coverage proves that an archive/re-enroll cycle
// preserves the same enrollment identity and its historical grade/attendance.
$rosterFixtureSuffix = strtoupper(bin2hex(random_bytes(4)));
$rosterStudentInsert = $pdo->prepare(
    "INSERT INTO students (student_number, first_name, last_name, bu_email, year_level, status)
     VALUES (?, 'Roster', 'Archive Fixture', ?, 3, 'active')
     RETURNING student_id"
);
$rosterStudentEmail = 'roster-archive-' . strtolower($rosterFixtureSuffix) . '@bicol-u.edu.ph';
$rosterStudentInsert->execute(['ROSTER-' . $rosterFixtureSuffix, $rosterStudentEmail]);
$rosterStudentId = (int) $rosterStudentInsert->fetchColumn();
$rosterEnrollmentInsert = $pdo->prepare(
    "INSERT INTO enrollments (student_id, cs_id, status, final_percentage, final_gwa, retention_state, date_enrolled)
     VALUES (?, ?, 'Active', 88.00, 2.25, 'active', CURRENT_DATE)
     RETURNING enrollment_id"
);
$rosterEnrollmentInsert->execute([$rosterStudentId, $classEditOwnedId]);
$rosterEnrollmentId = (int) $rosterEnrollmentInsert->fetchColumn();
$rosterAttendanceInsert = $pdo->prepare(
    "INSERT INTO attendance_records (enrollment_id, session_date, session_code, status, verification_method)
     VALUES (?, DATE '2026-01-15', ?, 'present', 'roster_fixture')
     RETURNING record_id"
);
$rosterAttendanceInsert->execute([$rosterEnrollmentId, 'ROSTER-' . $rosterFixtureSuffix]);
$rosterAttendanceId = (int) $rosterAttendanceInsert->fetchColumn();
[$rosterArchiveStatus, $rosterArchiveBody] = integration_http_json('/api/faculty/classes/unenroll', $generatedFacultyAccessToken, [
    'csId' => (string) $classEditOwnedId,
    'studentId' => (string) $rosterStudentId,
]);
expect_same(200, $rosterArchiveStatus, 'Faculty can archive a current roster enrollment');
expect_same('Archived', $rosterArchiveBody['enrollmentStatus'] ?? null, 'Roster archive returns the archived enrollment state');
$rosterArchivedStmt = $pdo->prepare(
    'SELECT status, enrollment_id, final_percentage, final_gwa FROM enrollments WHERE enrollment_id = ?'
);
$rosterArchivedStmt->execute([$rosterEnrollmentId]);
$rosterArchived = $rosterArchivedStmt->fetch(PDO::FETCH_ASSOC);
expect_same('Archived', $rosterArchived['status'] ?? null, 'Roster archive persists the Archived status');
expect_same('88.00', (string) ($rosterArchived['final_percentage'] ?? ''), 'Roster archive preserves the persisted percentage');
expect_same('2.25', (string) ($rosterArchived['final_gwa'] ?? ''), 'Roster archive preserves the persisted GWA');
$rosterAttendanceCheckStmt = $pdo->prepare('SELECT COUNT(*), status FROM attendance_records WHERE record_id = ? GROUP BY status');
$rosterAttendanceCheckStmt->execute([$rosterAttendanceId]);
$rosterAttendanceCheck = $rosterAttendanceCheckStmt->fetch(PDO::FETCH_ASSOC);
expect_same('1', (string) ($rosterAttendanceCheck['count'] ?? ''), 'Roster archive preserves the historical attendance row');
expect_same('present', $rosterAttendanceCheck['status'] ?? null, 'Roster archive preserves the historical attendance status');
[$rosterAvailableStatus, $rosterAvailableBody] = integration_http_get_json('/api/faculty/classes/available-students?csId=' . $classEditOwnedId, $generatedFacultyAccessToken);
expect_same(200, $rosterAvailableStatus, 'Faculty available-student read returns HTTP 200 after archive');
$rosterAvailable = array_values(array_filter(
    $rosterAvailableBody['students'] ?? [],
    static fn(array $row): bool => (string) ($row['id'] ?? '') === (string) $rosterStudentId
));
expect_same(1, count($rosterAvailable), 'Archived roster Student becomes available for re-enrollment');
// Email equality does not establish notification identity.
$rosterNoticeAccount = $pdo->prepare("INSERT INTO user_accounts (login_email, password_hash, role, display_name, status) VALUES (?, ?, 'secretary', 'Roster Notice Fixture', 'Active') RETURNING user_id");
$rosterNoticeAccount->execute([$rosterStudentEmail, password_hash('LocalNoticeFixture123!', PASSWORD_DEFAULT)]);
$rosterNoticeUserId = (int) $rosterNoticeAccount->fetchColumn();
$rosterNoticeCount = $pdo->prepare("SELECT COUNT(*) FROM notifications WHERE recipient_user_id = ? AND notification_type = 'class_enrollment' AND entity_id = ?");
[$rosterRestoreStatus, $rosterRestoreBody] = integration_http_json('/api/faculty/classes/enroll', $generatedFacultyAccessToken, [
    'csId' => (string) $classEditOwnedId,
    'studentIds' => [(string) $rosterStudentId],
]);
expect_same(200, $rosterRestoreStatus, 'Faculty can re-enroll an archived roster Student');
expect_same(1, (int) ($rosterRestoreBody['enrolledCount'] ?? 0), 'Roster re-enrollment reports one revived membership');
$rosterNoticeCount->execute([$rosterNoticeUserId, (string) $classEditOwnedId]);
expect_same(0, (int) $rosterNoticeCount->fetchColumn(), 'Unlinked matching-email account receives no enrollment notice');
$pdo->prepare('UPDATE students SET student_account_user_id = ? WHERE student_id = ?')->execute([$rosterNoticeUserId, $rosterStudentId]);
$pdo->prepare("UPDATE enrollments SET status = 'Archived' WHERE enrollment_id = ?")->execute([$rosterEnrollmentId]);
$noticeEnrollPayload = ['csId' => (string) $classEditOwnedId, 'studentIds' => [(string) $rosterStudentId]];
[$noticeEnrollStatus] = integration_http_json('/api/faculty/classes/enroll', $generatedFacultyAccessToken, $noticeEnrollPayload);
expect_same(200, $noticeEnrollStatus, 'Canonically linked roster Student can be reactivated');
$rosterNoticeCount->execute([$rosterNoticeUserId, (string) $classEditOwnedId]);
expect_same(1, (int) $rosterNoticeCount->fetchColumn(), 'Canonical recipient receives one enrollment notice');
[$noticeRepeatStatus, $noticeRepeatBody] = integration_http_json('/api/faculty/classes/enroll', $generatedFacultyAccessToken, $noticeEnrollPayload);
expect_same(200, $noticeRepeatStatus, 'Duplicate enrollment request succeeds without another mutation');
expect_same(0, (int) ($noticeRepeatBody['enrolledCount'] ?? -1), 'Duplicate enrollment reports no new membership');
$rosterNoticeCount->execute([$rosterNoticeUserId, (string) $classEditOwnedId]);
expect_same(1, (int) $rosterNoticeCount->fetchColumn(), 'Duplicate enrollment creates no second notice');

$noticeSecondClassStmt = $pdo->prepare('SELECT cs_id FROM class_sections WHERE cs_name = ? AND instructor_user_id = ?');
$noticeSecondClassStmt->execute([$componentCode . '-B', $userId]);
$noticeSecondClassId = (int) $noticeSecondClassStmt->fetchColumn();
expect_true($noticeSecondClassId > 0, 'Notification fixture resolves a second owned current class');
$noticeSecondPayload = ['csId' => (string) $noticeSecondClassId, 'studentIds' => [(string) $rosterStudentId]];
$pdo->prepare("UPDATE user_accounts SET status = 'Disabled' WHERE user_id = ?")->execute([$rosterNoticeUserId]);
[$noticeInactiveStatus, $noticeInactiveBody] = integration_http_json('/api/faculty/classes/enroll', $generatedFacultyAccessToken, $noticeSecondPayload);
expect_same(200, $noticeInactiveStatus, 'Inactive recipient does not block roster enrollment');
expect_same(1, (int) ($noticeInactiveBody['enrolledCount'] ?? 0), 'New enrollment remains supported for inactive recipients');
$rosterNoticeCount->execute([$rosterNoticeUserId, (string) $noticeSecondClassId]);
expect_same(0, (int) $rosterNoticeCount->fetchColumn(), 'Disabled canonical recipient receives no enrollment notice');
$pdo->prepare("UPDATE user_accounts SET status = 'Active' WHERE user_id = ?")->execute([$rosterNoticeUserId]);
$pdo->prepare("UPDATE enrollments SET status = 'Archived' WHERE student_id = ? AND cs_id = ?")->execute([$rosterStudentId, $noticeSecondClassId]);
[$noticeRollbackStatus] = integration_http_json('/api/faculty/classes/enroll', $generatedFacultyAccessToken, ['csId' => (string) $noticeSecondClassId, 'studentIds' => [(string) $rosterStudentId, '2147483647']]);
expect_same(422, $noticeRollbackStatus, 'Invalid later member rejects the whole enrollment batch');
$noticeSecondEnrollmentStmt = $pdo->prepare('SELECT status FROM enrollments WHERE student_id = ? AND cs_id = ?');
$noticeSecondEnrollmentStmt->execute([$rosterStudentId, $noticeSecondClassId]);
expect_same('Archived', $noticeSecondEnrollmentStmt->fetchColumn(), 'Rejected batch rolls back its earlier reactivation');
$rosterNoticeCount->execute([$rosterNoticeUserId, (string) $noticeSecondClassId]);
expect_same(0, (int) $rosterNoticeCount->fetchColumn(), 'Rejected batch rolls back its newly inserted notification');
[$noticeReactivationStatus] = integration_http_json('/api/faculty/classes/enroll', $generatedFacultyAccessToken, $noticeSecondPayload);
expect_same(200, $noticeReactivationStatus, 'Valid reactivation succeeds after a rolled-back batch');
$rosterNoticeCount->execute([$rosterNoticeUserId, (string) $noticeSecondClassId]);
expect_same(1, (int) $rosterNoticeCount->fetchColumn(), 'Active canonical recipient receives a persisted notice after commit');
$pdo->prepare("UPDATE enrollments SET status = 'Archived' WHERE student_id = ? AND cs_id = ?")->execute([$rosterStudentId, $noticeSecondClassId]);
[$noticeAgainStatus] = integration_http_json('/api/faculty/classes/enroll', $generatedFacultyAccessToken, $noticeSecondPayload);
expect_same(200, $noticeAgainStatus, 'Repeated reactivation remains supported');
$rosterNoticeCount->execute([$rosterNoticeUserId, (string) $noticeSecondClassId]);
expect_same(1, (int) $rosterNoticeCount->fetchColumn(), 'Repeated reactivation preserves notification idempotency');

// CLS-003 class archiving: refusals, visibility, notifications and restore.
$archiveFixture = strtoupper(bin2hex(random_bytes(3)));
$archiveIds = [];
foreach (['F', 'C', 'M', 'P'] as $archiveTag) {
    [$archiveCreateStatus] = integration_http_json('/api/faculty/classes', $generatedFacultyAccessToken, [
        'csName' => 'ARCH-' . $archiveFixture . '-' . $archiveTag,
        'courseCode' => $componentCode,
        'semester' => '1st Semester',
        'schoolYear' => $componentYear,
        'yearLevel' => 6,
        'block' => $archiveTag,
    ]);
    expect_same(201, $archiveCreateStatus, 'Archive fixture class ' . $archiveTag . ' is created');
    $archiveLookup = $pdo->prepare('SELECT cs_id FROM class_sections WHERE cs_name = ? AND instructor_user_id = ?');
    $archiveLookup->execute(['ARCH-' . $archiveFixture . '-' . $archiveTag, $userId]);
    $archiveIds[$archiveTag] = (int) $archiveLookup->fetchColumn();
    $pdo->prepare("INSERT INTO enrollments (student_id, cs_id, status, retention_state, date_enrolled) VALUES (?, ?, 'Active', 'active', CURRENT_DATE)")
        ->execute([$rosterStudentId, $archiveIds[$archiveTag]]);
}
$archiveClass = static fn(int $csId, string $reason): array => integration_http_json('/api/faculty/classes/archive', $generatedFacultyAccessToken, ['csId' => $csId, 'reason' => $reason]);
$archiveStudentVisible = static fn(int $csId): bool => count(array_filter(
    student_academic_class_rows($pdo, $rosterStudentId),
    static fn(array $row): bool => (int) $row['classId'] === $csId
)) === 1;
$archiveNoticeCount = $pdo->prepare('SELECT COUNT(*) FROM notifications WHERE recipient_user_id = ? AND entity_id = ? AND title = ?');

[$archiveBadStatus, $archiveBadBody] = $archiveClass($archiveIds['C'], 'bogus');
expect_same([400, 'Choose Finished, Cancelled, or Created by mistake.'], [$archiveBadStatus, $archiveBadBody['message'] ?? null], 'Archive rejects an unknown reason');

$pdo->prepare("INSERT INTO attendance_sessions (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status) VALUES (?, ?, ?, CURRENT_DATE, ?, 'active')")
    ->execute([$archiveIds['C'], $userId, $userId, 'ARCH-OPEN-' . $archiveFixture]);
[$archiveOpenStatus, $archiveOpenBody] = $archiveClass($archiveIds['C'], 'finished');
expect_same([409, 'End the open attendance session before archiving.'], [$archiveOpenStatus, $archiveOpenBody['message'] ?? null], 'Archive is refused while an attendance session is open');
$pdo->prepare("UPDATE attendance_sessions SET status = 'ended', ended_at = CURRENT_TIMESTAMP(6) WHERE cs_id = ?")->execute([$archiveIds['C']]);
$pdo->prepare("INSERT INTO attendance_sessions (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status) VALUES (?, ?, ?, CURRENT_DATE + 7, ?, 'scheduled')")
    ->execute([$archiveIds['C'], $userId, $userId, 'ARCH-SCHED-' . $archiveFixture]);

$pdo->prepare("UPDATE enrollments SET retention_state = 'remedial' WHERE student_id = ? AND cs_id = ?")->execute([$rosterStudentId, $archiveIds['C']]);
[$archivePendingStatus, $archivePendingBody] = $archiveClass($archiveIds['C'], 'cancelled');
expect_same([409, 'A class with a pending remedial can only be archived as Finished.'], [$archivePendingStatus, $archivePendingBody['message'] ?? null], 'A pending remedial refuses Cancelled');
$pdo->prepare("UPDATE enrollments SET retention_state = 'active' WHERE student_id = ? AND cs_id = ?")->execute([$rosterStudentId, $archiveIds['C']]);

$pdo->prepare('UPDATE class_sections SET secretary_user_id = ? WHERE cs_id = ?')->execute([$rosterNoticeUserId, $archiveIds['C']]);
[, $archivePreListBody] = integration_http_get_json('/api/faculty/classes', $generatedFacultyAccessToken);
$archivePreListed = array_values(array_filter($archivePreListBody['classes'] ?? [], static fn(array $row): bool => (int) $row['csId'] === $archiveIds['C']))[0] ?? [];
expect_same([1, 'Roster Notice Fixture'], [$archivePreListed['scheduledSessionCount'] ?? null, $archivePreListed['secretaryName'] ?? null], 'Faculty class list returns the scheduled session count and Secretary name');
$pdo->prepare('UPDATE class_sections SET secretary_user_id = NULL WHERE cs_id = ?')->execute([$archiveIds['C']]);
[$archiveCancelStatus, $archiveCancelBody] = $archiveClass($archiveIds['C'], 'cancelled');
expect_same(200, $archiveCancelStatus, 'Faculty can archive a class as Cancelled');
expect_same('cancelled', $archiveCancelBody['archiveReason'] ?? null, 'Archive returns the reason');
expect_same(false, $archiveStudentVisible($archiveIds['C']), 'A cancelled class is hidden from the Student');
$archiveNoticeCount->execute([$rosterNoticeUserId, (string) $archiveIds['C'], 'Class cancelled']);
expect_same(1, (int) $archiveNoticeCount->fetchColumn(), 'Cancelling notifies the enrolled Student');
$archiveSessionStmt = $pdo->prepare('SELECT status FROM attendance_sessions WHERE session_code = ?');
$archiveSessionStmt->execute(['ARCH-SCHED-' . $archiveFixture]);
expect_same('revoked', $archiveSessionStmt->fetchColumn(), 'Archiving revokes scheduled sessions');
[$archiveAgainStatus, $archiveAgainBody] = $archiveClass($archiveIds['C'], 'finished');
expect_same([409, 'This class is already archived.'], [$archiveAgainStatus, $archiveAgainBody['message'] ?? null], 'An archived class cannot be archived again');
[$archiveEnrollStatus, $archiveEnrollBody] = integration_http_json('/api/faculty/classes/enroll', $generatedFacultyAccessToken, ['csId' => (string) $archiveIds['C'], 'studentIds' => [(string) $rosterStudentId]]);
expect_same([409, 'Archived classes are view-only.'], [$archiveEnrollStatus, $archiveEnrollBody['message'] ?? null], 'An archived class refuses add-student with the archived wording');
[$archiveUnenrollStatus] = integration_http_json('/api/faculty/classes/unenroll', $generatedFacultyAccessToken, ['csId' => (string) $archiveIds['C'], 'studentId' => (string) $rosterStudentId]);
expect_same(409, $archiveUnenrollStatus, 'An archived class refuses remove-student');
[$archiveListStatus, $archiveListBody] = integration_http_get_json('/api/faculty/classes', $generatedFacultyAccessToken);
$archiveListed = array_values(array_filter($archiveListBody['classes'] ?? [], static fn(array $row): bool => (int) $row['csId'] === $archiveIds['C']))[0] ?? [];
expect_same(['cancelled', true, 0], [$archiveListed['archiveReason'] ?? null, $archiveListed['isArchived'] ?? null, $archiveListed['scheduledSessionCount'] ?? null], 'Faculty class list marks the archived class with no scheduled sessions');

[$archiveRestoreStatus] = integration_http_json('/api/faculty/classes/restore', $generatedFacultyAccessToken, ['csId' => $archiveIds['C']]);
expect_same(200, $archiveRestoreStatus, 'Faculty can restore an archived class');
expect_same(true, $archiveStudentVisible($archiveIds['C']), 'A restored class is visible to the Student again');
$archiveNoticeCount->execute([$rosterNoticeUserId, (string) $archiveIds['C'], 'Class restored']);
expect_same(1, (int) $archiveNoticeCount->fetchColumn(), 'Restoring a cancelled class notifies the Student');
[$archiveNotArchivedStatus, $archiveNotArchivedBody] = integration_http_json('/api/faculty/classes/restore', $generatedFacultyAccessToken, ['csId' => $archiveIds['C']]);
expect_same([409, 'This class is not archived.'], [$archiveNotArchivedStatus, $archiveNotArchivedBody['message'] ?? null], 'Restore needs an archived class');

expect_same(200, integration_http_json('/api/faculty/classes/grade-submission', $generatedFacultyAccessToken, ['csId' => $archiveIds['F'], 'password' => $newResetPassword])[0], 'Archive fixture: the grades are submitted before archiving as Finished (GRD-004)');
[$archiveFinishStatus] = $archiveClass($archiveIds['F'], 'finished');
expect_same(200, $archiveFinishStatus, 'Faculty can archive a class as Finished');
expect_same(true, $archiveStudentVisible($archiveIds['F']), 'A finished class stays visible to the Student');
$finishedStudentRow = array_values(array_filter(student_academic_class_rows($pdo, $rosterStudentId), static fn(array $row): bool => (int) $row['classId'] === $archiveIds['F']))[0] ?? [];
expect_same('finished', $finishedStudentRow['archiveReason'] ?? null, 'Student class rows expose archiveReason for a finished class');
[$archiveMistakeStatus] = $archiveClass($archiveIds['M'], 'mistake');
expect_same(200, $archiveMistakeStatus, 'Faculty can archive a class as Created by mistake');
expect_same(false, $archiveStudentVisible($archiveIds['M']), 'A created-by-mistake class is hidden from the Student');
$archiveNoticeCount->execute([$rosterNoticeUserId, (string) $archiveIds['M'], 'Class cancelled']);
expect_same(0, (int) $archiveNoticeCount->fetchColumn(), 'Created by mistake does not notify Students');

$pdo->prepare("UPDATE class_sections SET school_year = '2020-2021' WHERE cs_id = ?")->execute([$archiveIds['P']]);
[$archivePastStatus, $archivePastBody] = $archiveClass($archiveIds['P'], 'finished');
expect_same([409, 'Past school-year classes are archived automatically.'], [$archivePastStatus, $archivePastBody['message'] ?? null], 'A past-year class cannot be archived');
[$archivePastRestoreStatus] = integration_http_json('/api/faculty/classes/restore', $generatedFacultyAccessToken, ['csId' => $archiveIds['P']]);
expect_same(409, $archivePastRestoreStatus, 'A past-year class cannot be restored');
$pdo->prepare('UPDATE class_sections SET school_year = ? WHERE cs_id = ?')->execute([$componentYear, $archiveIds['P']]);
$rosterArchivedStmt->execute([$rosterEnrollmentId]);
$rosterRestored = $rosterArchivedStmt->fetch(PDO::FETCH_ASSOC);
expect_same('Active', $rosterRestored['status'] ?? null, 'Roster re-enrollment revives the same enrollment row');
expect_same((string) $rosterEnrollmentId, (string) ($rosterRestored['enrollment_id'] ?? ''), 'Roster re-enrollment preserves enrollment identity');
expect_same('88.00', (string) ($rosterRestored['final_percentage'] ?? ''), 'Roster re-enrollment preserves grade history');
$rosterAttendanceCheckStmt->execute([$rosterAttendanceId]);
expect_same('1', (string) ($rosterAttendanceCheckStmt->fetchColumn() ?: ''), 'Roster re-enrollment leaves historical attendance intact');

// A Secretary recipient is valid through the legacy link or both canonical
// links to their same account. Fresh sections ensure old notices cannot mask
// a recipient-selection regression.
$secretaryNoticeClass = $pdo->prepare(
    "INSERT INTO class_sections (cs_name, course_id, instructor_user_id, semester, school_year, status)
     SELECT ?, course_id, instructor_user_id, semester, school_year, 'Active'
       FROM class_sections WHERE cs_id = ? RETURNING cs_id"
);
foreach (['legacy' => null, 'both' => $rosterNoticeUserId] as $linkCase => $canonicalAccountId) {
    $pdo->prepare('UPDATE students SET user_id = ?, student_account_user_id = ? WHERE student_id = ?')
        ->execute([$rosterNoticeUserId, $canonicalAccountId, $rosterStudentId]);
    $secretaryNoticeClass->execute(['Secretary Notice ' . $linkCase . ' ' . $rosterFixtureSuffix, $noticeSecondClassId]);
    $secretaryNoticeClassId = (int) $secretaryNoticeClass->fetchColumn();
    expect_true($secretaryNoticeClassId > 0, 'Secretary notice fixture creates a fresh ' . $linkCase . '-link section');
    $secretaryNoticePayload = ['csId' => (string) $secretaryNoticeClassId, 'studentIds' => [(string) $rosterStudentId]];
    [$secretaryNoticeStatus, $secretaryNoticeBody] = integration_http_json('/api/faculty/classes/enroll', $generatedFacultyAccessToken, $secretaryNoticePayload);
    expect_same(200, $secretaryNoticeStatus, 'Secretary ' . $linkCase . '-link enrollment succeeds');
    expect_same(1, (int) ($secretaryNoticeBody['enrolledCount'] ?? 0), 'Secretary ' . $linkCase . '-link enrollment creates one membership');
    $rosterNoticeCount->execute([$rosterNoticeUserId, (string) $secretaryNoticeClassId]);
    expect_same(1, (int) $rosterNoticeCount->fetchColumn(), 'Secretary ' . $linkCase . '-link account receives exactly one persisted notice');
    [$secretaryRepeatStatus, $secretaryRepeatBody] = integration_http_json('/api/faculty/classes/enroll', $generatedFacultyAccessToken, $secretaryNoticePayload);
    expect_same(200, $secretaryRepeatStatus, 'Repeated Secretary ' . $linkCase . '-link request succeeds');
    expect_same(0, (int) ($secretaryRepeatBody['enrolledCount'] ?? -1), 'Repeated Secretary ' . $linkCase . '-link request is a membership no-op');
    $rosterNoticeCount->execute([$rosterNoticeUserId, (string) $secretaryNoticeClassId]);
    expect_same(1, (int) $rosterNoticeCount->fetchColumn(), 'Repeated Secretary ' . $linkCase . '-link request creates no duplicate notice');
    integration_retire_fixture_classes($pdo, [$secretaryNoticeClassId], []);
}
$pdo->prepare('UPDATE students SET user_id = NULL, student_account_user_id = ? WHERE student_id = ?')
    ->execute([$rosterNoticeUserId, $rosterStudentId]);

// Authoritative Faculty Attendance Monitoring worksheet coverage. This uses
// isolated real enrollments and sections so the read/mutation contract can be
// verified without relying on browser-local attendance state.
$attendanceFixtureSuffix = strtoupper(bin2hex(random_bytes(4)));
$attendanceCourseId = (int) $pdo->query('SELECT course_id FROM courses ORDER BY course_id LIMIT 1')->fetchColumn();
$attendanceSeedFacultyId = (int) $pdo->query(
    "SELECT user_id FROM user_accounts WHERE login_email = 'faculty@bicol-u.edu.ph'"
)->fetchColumn();
$attendanceSecretaryId = (int) $pdo->query(
    "SELECT user_id FROM user_accounts WHERE login_email = 'secretary@bicol-u.edu.ph'"
)->fetchColumn();
$attendanceClassStmt = $pdo->prepare(
    "INSERT INTO class_sections (cs_name, course_id, instructor_user_id, semester, school_year, block, status)
     VALUES (?, ?, ?, '1ST', '2026-2027', 'FA', 'Active')
     RETURNING cs_id"
);
$attendanceClassStmt->execute(['Attendance Fixture ' . $attendanceFixtureSuffix, $attendanceCourseId, $userId]);
$attendanceClassId = (int) $attendanceClassStmt->fetchColumn();
$attendanceClassStmt->execute(['Attendance Other Fixture ' . $attendanceFixtureSuffix, $attendanceCourseId, $attendanceSeedFacultyId]);
$attendanceOtherClassId = (int) $attendanceClassStmt->fetchColumn();
$attendanceStudentStmt = $pdo->prepare(
    "INSERT INTO students (student_number, first_name, last_name, bu_email, status)
     VALUES (?, ?, ?, ?, 'active')
     RETURNING student_id"
);
$attendanceStudentStmt->execute([
    'ATT-' . $attendanceFixtureSuffix . '-A',
    'Attendance',
    'Alpha',
    'attendance-alpha-' . strtolower($attendanceFixtureSuffix) . '@bicol-u.edu.ph',
]);
$attendanceStudentOneId = (int) $attendanceStudentStmt->fetchColumn();
$attendanceStudentStmt->execute([
    'ATT-' . $attendanceFixtureSuffix . '-B',
    'Attendance',
    'Beta',
    'attendance-beta-' . strtolower($attendanceFixtureSuffix) . '@bicol-u.edu.ph',
]);
$attendanceStudentTwoId = (int) $attendanceStudentStmt->fetchColumn();
$attendanceStudentStmt->execute([
    'ATT-' . $attendanceFixtureSuffix . '-X',
    'Attendance',
    'Foreign',
    'attendance-foreign-' . strtolower($attendanceFixtureSuffix) . '@bicol-u.edu.ph',
]);
$attendanceForeignStudentId = (int) $attendanceStudentStmt->fetchColumn();
$attendanceEnrollmentStmt = $pdo->prepare(
    "INSERT INTO enrollments (student_id, cs_id, status, date_enrolled)
     VALUES (?, ?, 'Active', CURRENT_DATE)
     RETURNING enrollment_id"
);
$attendanceEnrollmentStmt->execute([$attendanceStudentOneId, $attendanceClassId]);
$attendanceEnrollmentOneId = (int) $attendanceEnrollmentStmt->fetchColumn();
$attendanceEnrollmentStmt->execute([$attendanceStudentTwoId, $attendanceClassId]);
$attendanceEnrollmentTwoId = (int) $attendanceEnrollmentStmt->fetchColumn();
$attendanceEnrollmentStmt->execute([$attendanceForeignStudentId, $attendanceOtherClassId]);
$attendanceForeignEnrollmentId = (int) $attendanceEnrollmentStmt->fetchColumn();
$attendanceToday = app_local_date($config, new DateTimeImmutable('now', new DateTimeZone('UTC')));
$attendancePastDate = (new DateTimeImmutable($attendanceToday, new DateTimeZone('UTC')))->modify('-1 day')->format('Y-m-d');
$attendanceFutureDate = (new DateTimeImmutable($attendanceToday, new DateTimeZone('UTC')))->modify('+1 day')->format('Y-m-d');

[$attendanceCurrentReadStatus, $attendanceCurrentReadBody] = integration_http_get_json(
    '/api/faculty/attendance?csId=' . $attendanceClassId . '&date=' . $attendanceToday,
    $generatedFacultyAccessToken
);
expect_same(200, $attendanceCurrentReadStatus, 'Faculty can read an owned worksheet for the current application-local date');
expect_same($attendanceToday, $attendanceCurrentReadBody['worksheet']['date'] ?? null, 'Worksheet read preserves the selected application-local date');

[$attendanceFutureReadStatus, $attendanceFutureReadBody] = integration_http_get_json(
    '/api/faculty/attendance?csId=' . $attendanceClassId . '&date=' . $attendanceFutureDate,
    $generatedFacultyAccessToken
);
expect_same(200, $attendanceFutureReadStatus, 'Faculty can inspect a future date for scheduled sessions');
expect_same($attendanceFutureDate, $attendanceFutureReadBody['worksheet']['date'] ?? null, 'Future worksheet read preserves its selected calendar date');

[$attendancePastReadStatus, $attendancePastReadBody] = integration_http_get_json(
    '/api/faculty/attendance?csId=' . $attendanceClassId . '&date=' . $attendancePastDate,
    $generatedFacultyAccessToken
);
expect_same(200, $attendancePastReadStatus, 'Faculty can read an owned worksheet for a past date');
expect_same((string) $attendanceClassId, $attendancePastReadBody['worksheet']['classSection']['id'] ?? null, 'Worksheet is scoped to the selected owned class section');
expect_same(null, $attendancePastReadBody['worksheet']['attendanceSession'] ?? null, 'Worksheet reports no attendance session when none exists');
expect_same(2, count($attendancePastReadBody['worksheet']['roster'] ?? []), 'Worksheet roster comes from the two real active enrollments');
foreach (($attendancePastReadBody['worksheet']['roster'] ?? []) as $attendanceRosterRow) {
    expect_same(null, $attendanceRosterRow['id'] ?? null, 'Missing attendance rows are represented without a record ID');
    expect_same(null, $attendanceRosterRow['status'] ?? null, 'Missing attendance rows remain unresolved rather than becoming absent');
}

[$attendanceForeignReadStatus, $attendanceForeignReadBody] = integration_http_get_json(
    '/api/faculty/attendance?csId=' . $attendanceOtherClassId . '&date=' . $attendancePastDate,
    $generatedFacultyAccessToken
);
expect_same(403, $attendanceForeignReadStatus, 'Faculty cannot read another Faculty member\'s class section');
expect_same('FACULTY_SECTION_ACCESS_DENIED', $attendanceForeignReadBody['code'] ?? null, 'Unowned worksheet read returns the ownership error code');

[$attendanceCreateStatus, $attendanceCreateBody] = integration_http_json('/api/faculty/attendance/override', $generatedFacultyAccessToken, [
    'csId' => (string) $attendanceClassId,
    'enrollmentId' => (string) $attendanceEnrollmentOneId,
    'sessionDate' => $attendancePastDate,
    'status' => 'present',
]);
expect_same(200, $attendanceCreateStatus, 'Faculty can create an initial attendance row without a correction reason');
expect_same('created', $attendanceCreateBody['operation'] ?? null, 'Missing attendance mutation reports a created record');
$attendanceRecordOneId = (int) ($attendanceCreateBody['recordId'] ?? 0);
expect_true($attendanceRecordOneId > 0, 'Created attendance row returns its authoritative record ID');
$attendanceRecordOneStmt = $pdo->prepare(
    'SELECT enrollment_id, session_date, attendance_session_id, status, verification_method FROM attendance_records WHERE record_id = ?'
);
$attendanceRecordOneStmt->execute([$attendanceRecordOneId]);
$attendanceRecordOne = $attendanceRecordOneStmt->fetch(PDO::FETCH_ASSOC);
expect_same((string) $attendanceEnrollmentOneId, (string) ($attendanceRecordOne['enrollment_id'] ?? ''), 'Created attendance row belongs to the selected enrollment');
expect_same($attendancePastDate, $attendanceRecordOne['session_date'] ?? null, 'Created attendance row persists the selected worksheet date');
expect_same(null, $attendanceRecordOne['attendance_session_id'] ?? null, 'No Secretary session is fabricated for an unlinked attendance row');
expect_same('present', $attendanceRecordOne['status'] ?? null, 'Created attendance row persists the requested status');
expect_same('manual_faculty', $attendanceRecordOne['verification_method'] ?? null, 'Faculty-created attendance preserves manual provenance');

$attendanceInitialAuditStmt = $pdo->prepare(
    "SELECT reason, before_state_json, after_state_json
       FROM audit_events
      WHERE action_code = 'faculty_attendance_change' AND target_id = ?
      ORDER BY sequence_number ASC
      LIMIT 1"
);
$attendanceInitialAuditStmt->execute([$attendanceRecordOneId]);
$attendanceInitialAudit = $attendanceInitialAuditStmt->fetch(PDO::FETCH_ASSOC);
expect_same(null, $attendanceInitialAudit['reason'] ?? null, 'Initial attendance does not fabricate a correction reason');
expect_same(null, json_decode((string) ($attendanceInitialAudit['before_state_json'] ?? ''), true), 'Initial attendance audit before-state is null');
$attendanceInitialAfter = json_decode((string) ($attendanceInitialAudit['after_state_json'] ?? ''), true);
expect_same('present', $attendanceInitialAfter['status'] ?? null, 'Initial attendance audit after-state records present');

[$attendanceFreshReadStatus, $attendanceFreshReadBody] = integration_http_get_json(
    '/api/faculty/attendance?csId=' . $attendanceClassId . '&date=' . $attendancePastDate,
    $generatedFacultyAccessToken
);
expect_same(200, $attendanceFreshReadStatus, 'Fresh worksheet read succeeds after the Faculty save');
$attendanceFreshOne = array_values(array_filter(
    $attendanceFreshReadBody['worksheet']['roster'] ?? [],
    static fn(array $row): bool => (string) ($row['enrollmentId'] ?? '') === (string) $attendanceEnrollmentOneId
))[0] ?? null;
expect_same((string) $attendanceRecordOneId, $attendanceFreshOne['id'] ?? null, 'Fresh worksheet read returns the persisted attendance record');
expect_same('present', $attendanceFreshOne['status'] ?? null, 'Fresh worksheet read returns the persisted attendance status');
expect_true(
    array_key_exists('firstName', $attendanceFreshOne)
    && array_key_exists('middleName', $attendanceFreshOne)
    && array_key_exists('lastName', $attendanceFreshOne)
    && is_string($attendanceFreshOne['firstName']) && $attendanceFreshOne['firstName'] !== ''
    && is_string($attendanceFreshOne['lastName']) && $attendanceFreshOne['lastName'] !== '',
    'Faculty attendance worksheet roster rows expose structured firstName, middleName, and lastName'
);

$attendanceAuditCountStmt = $pdo->prepare(
    "SELECT COUNT(*)
       FROM audit_events
      WHERE action_code = 'faculty_attendance_change' AND scope_cs_id = ?"
);
$attendanceAuditCountStmt->execute([$attendanceClassId]);
$attendanceAuditCountBeforeNoOp = (int) $attendanceAuditCountStmt->fetchColumn();
[$attendanceNoOpStatus, $attendanceNoOpBody] = integration_http_json('/api/faculty/attendance/override', $generatedFacultyAccessToken, [
    'recordId' => (string) $attendanceRecordOneId,
    'status' => 'present',
]);
expect_same(200, $attendanceNoOpStatus, 'Submitting the existing attendance status is a successful no-op');
expect_same('unchanged', $attendanceNoOpBody['operation'] ?? null, 'No-op attendance response identifies the unchanged record');
expect_same(false, $attendanceNoOpBody['changed'] ?? null, 'No-op attendance response reports no mutation');
$attendanceAuditCountStmt->execute([$attendanceClassId]);
expect_same($attendanceAuditCountBeforeNoOp, (int) $attendanceAuditCountStmt->fetchColumn(), 'No-op attendance does not append an audit event');

[$attendanceCorrectionMissingReasonStatus, $attendanceCorrectionMissingReasonBody] = integration_http_json('/api/faculty/attendance/override', $generatedFacultyAccessToken, [
    'recordId' => (string) $attendanceRecordOneId,
    'status' => 'absent',
]);
expect_same(422, $attendanceCorrectionMissingReasonStatus, 'Existing attendance correction requires a reason');
expect_same('VALIDATION_ERROR', $attendanceCorrectionMissingReasonBody['code'] ?? null, 'Missing correction reason uses the validation error contract');
[$attendanceCorrectionStatus, $attendanceCorrectionBody] = integration_http_json('/api/faculty/attendance/override', $generatedFacultyAccessToken, [
    'recordId' => (string) $attendanceRecordOneId,
    'status' => 'absent',
    'reason' => 'Faculty corrected the persisted status',
]);
expect_same(200, $attendanceCorrectionStatus, 'Existing attendance correction succeeds with a reason');
expect_same('updated', $attendanceCorrectionBody['operation'] ?? null, 'Existing attendance correction reports an update');
$attendanceCorrectionAuditStmt = $pdo->prepare(
    "SELECT reason, before_state_json, after_state_json
       FROM audit_events
      WHERE action_code = 'faculty_attendance_change' AND target_id = ?
      ORDER BY sequence_number DESC
      LIMIT 1"
);
$attendanceCorrectionAuditStmt->execute([$attendanceRecordOneId]);
$attendanceCorrectionAudit = $attendanceCorrectionAuditStmt->fetch(PDO::FETCH_ASSOC);
expect_same('Faculty corrected the persisted status', $attendanceCorrectionAudit['reason'] ?? null, 'Correction reason is preserved in audit context');
$attendanceCorrectionBefore = json_decode((string) ($attendanceCorrectionAudit['before_state_json'] ?? ''), true);
$attendanceCorrectionAfter = json_decode((string) ($attendanceCorrectionAudit['after_state_json'] ?? ''), true);
expect_same('present', $attendanceCorrectionBefore['status'] ?? null, 'Correction audit before-state records present');
expect_same('absent', $attendanceCorrectionAfter['status'] ?? null, 'Correction audit after-state records absent');

$attendanceSessionCode = 'FAC-ATT-' . $attendanceFixtureSuffix;
$attendanceSessionInsert = $pdo->prepare(
    "INSERT INTO attendance_sessions (cs_id, secretary_user_id, session_date, session_code, status, ended_at)
     VALUES (?, ?, ?, ?, 'ended', CURRENT_TIMESTAMP(6))
     RETURNING session_id"
);
$attendanceSessionInsert->execute([$attendanceClassId, $attendanceSecretaryId, $attendancePastDate, $attendanceSessionCode]);
$attendanceSessionId = (int) $attendanceSessionInsert->fetchColumn();
expect_true($attendanceSessionId > 0, 'Faculty worksheet fixture has an authoritative Secretary-created session');
$attendanceSessionInsert->execute([$attendanceClassId, $attendanceSecretaryId, $attendancePastDate, $attendanceSessionCode . '-TWO']);
$attendanceSessionTwoId = (int) $attendanceSessionInsert->fetchColumn();
expect_true($attendanceSessionTwoId > 0, 'Faculty worksheet fixture has a second Secretary-created session on the same date');

[$attendanceMultipleSessionReadStatus, $attendanceMultipleSessionReadBody] = integration_http_get_json(
    '/api/faculty/attendance?csId=' . $attendanceClassId . '&date=' . $attendancePastDate,
    $generatedFacultyAccessToken
);
expect_same(200, $attendanceMultipleSessionReadStatus, 'Faculty worksheet read succeeds when multiple sessions exist for a date');
expect_same(null, $attendanceMultipleSessionReadBody['worksheet']['attendanceSession'] ?? null, 'Multiple sessions are not collapsed into a singular implicit session');
expect_same(2, count($attendanceMultipleSessionReadBody['worksheet']['attendanceSessions'] ?? []), 'Worksheet exposes all matching sessions for the selected date');

[$attendanceLinkedCreateStatus, $attendanceLinkedCreateBody] = integration_http_json('/api/faculty/attendance/override', $generatedFacultyAccessToken, [
    'csId' => (string) $attendanceClassId,
    'enrollmentId' => (string) $attendanceEnrollmentTwoId,
    'sessionDate' => $attendancePastDate,
    'sessionId' => (string) $attendanceSessionId,
    'status' => 'present',
]);
expect_same(200, $attendanceLinkedCreateStatus, 'Faculty can create an attendance row linked to an existing Secretary session');
$attendanceLinkedRecordId = (int) ($attendanceLinkedCreateBody['recordId'] ?? 0);
expect_same((string) $attendanceSessionId, (string) ($attendanceLinkedCreateBody['attendanceSessionId'] ?? ''), 'Linked attendance response returns the existing session ID');

[$attendanceLinkedUpdateStatus, $attendanceLinkedUpdateBody] = integration_http_json('/api/faculty/attendance/override', $generatedFacultyAccessToken, [
    'recordId' => (string) $attendanceLinkedRecordId,
    'csId' => (string) $attendanceClassId,
    'enrollmentId' => (string) $attendanceEnrollmentTwoId,
    'sessionDate' => $attendancePastDate,
    'sessionId' => (string) $attendanceSessionId,
    'status' => 'late',
    'reason' => 'Faculty corrected linked record',
]);
expect_same(200, $attendanceLinkedUpdateStatus, 'Faculty can update an existing linked attendance record');
expect_same('updated', $attendanceLinkedUpdateBody['operation'] ?? null, 'Existing attendance mutation reports an update');
$attendanceLinkedRowStmt = $pdo->prepare(
    'SELECT COUNT(*) AS row_count, MAX(attendance_session_id) AS session_id, MAX(status) AS status FROM attendance_records WHERE enrollment_id = ? AND session_date = ?'
);
$attendanceLinkedRowStmt->execute([$attendanceEnrollmentTwoId, $attendancePastDate]);
$attendanceLinkedRow = $attendanceLinkedRowStmt->fetch(PDO::FETCH_ASSOC);
expect_same('1', (string) ($attendanceLinkedRow['row_count'] ?? ''), 'Updating a linked attendance row creates no duplicate record');
expect_same((string) $attendanceSessionId, (string) ($attendanceLinkedRow['session_id'] ?? ''), 'Faculty mutation preserves the existing attendance-session linkage');
expect_same('late', $attendanceLinkedRow['status'] ?? null, 'Faculty mutation persists the corrected linked status');

[$attendanceSessionReadStatus, $attendanceSessionReadBody] = integration_http_get_json(
    '/api/faculty/attendance?csId=' . $attendanceClassId . '&date=' . $attendancePastDate . '&sessionId=' . $attendanceSessionId,
    $generatedFacultyAccessToken
);
expect_same(200, $attendanceSessionReadStatus, 'Faculty can read a worksheet for an explicit attendance session');
expect_same((string) $attendanceSessionId, $attendanceSessionReadBody['worksheet']['attendanceSession']['sessionId'] ?? null, 'Explicit worksheet read returns the selected session');
$attendanceSessionTwo = array_values(array_filter(
    $attendanceSessionReadBody['worksheet']['roster'] ?? [],
    static fn(array $row): bool => (string) ($row['enrollmentId'] ?? '') === (string) $attendanceEnrollmentTwoId
))[0] ?? null;
expect_same('late', $attendanceSessionTwo['status'] ?? null, 'Explicit session worksheet returns the corrected status');
expect_same((string) $attendanceSessionId, $attendanceSessionTwo['attendanceSessionId'] ?? null, 'Explicit session worksheet returns the linked session ID');

[$attendanceMismatchedSessionStatus, $attendanceMismatchedSessionBody] = integration_http_json('/api/faculty/attendance/override', $generatedFacultyAccessToken, [
    'csId' => (string) $attendanceClassId,
    'enrollmentId' => (string) $attendanceEnrollmentOneId,
    'sessionDate' => $attendanceToday,
    'sessionId' => (string) $attendanceSessionId,
    'status' => 'present',
]);
expect_same(422, $attendanceMismatchedSessionStatus, 'Explicit session from another worksheet date is rejected');
expect_same('ATTENDANCE_SESSION_MISMATCH', $attendanceMismatchedSessionBody['code'] ?? null, 'Mismatched explicit session uses the session error contract');

$attendanceUnlinkedSessionInsert = $pdo->prepare(
    "INSERT INTO attendance_sessions (cs_id, secretary_user_id, session_date, session_code, status, ended_at)
     VALUES (?, ?, ?, ?, 'ended', CURRENT_TIMESTAMP(6))
     RETURNING session_id"
);
$attendanceUnlinkedSessionInsert->execute([$attendanceClassId, $attendanceSecretaryId, $attendanceToday, $attendanceSessionCode . '-TODAY']);
$attendanceTodaySessionId = (int) $attendanceUnlinkedSessionInsert->fetchColumn();
[$attendanceUnlinkedAfterSessionStatus, $attendanceUnlinkedAfterSessionBody] = integration_http_json('/api/faculty/attendance/override', $generatedFacultyAccessToken, [
    'csId' => (string) $attendanceClassId,
    'enrollmentId' => (string) $attendanceEnrollmentOneId,
    'sessionDate' => $attendanceToday,
    'status' => 'present',
]);
expect_same(200, $attendanceUnlinkedAfterSessionStatus, 'New attendance without sessionId succeeds when a Secretary session exists');
$attendanceUnlinkedAfterSessionId = (int) ($attendanceUnlinkedAfterSessionBody['recordId'] ?? 0);
$attendanceUnlinkedAfterSessionStmt = $pdo->prepare('SELECT attendance_session_id FROM attendance_records WHERE record_id = ?');
$attendanceUnlinkedAfterSessionStmt->execute([$attendanceUnlinkedAfterSessionId]);
expect_same(null, $attendanceUnlinkedAfterSessionStmt->fetchColumn(), 'New attendance without sessionId remains unlinked');

[$attendanceInvalidStatus, $attendanceInvalidBody] = integration_http_json('/api/faculty/attendance/override', $generatedFacultyAccessToken, [
    'recordId' => (string) $attendanceLinkedRecordId,
    'status' => 'unknown',
    'reason' => 'Invalid status test',
]);
expect_same(422, $attendanceInvalidStatus, 'Invalid attendance status is rejected');
expect_same('VALIDATION_ERROR', $attendanceInvalidBody['code'] ?? null, 'Invalid attendance status uses the validation error contract');

[$attendanceForeignStudentStatus, $attendanceForeignStudentBody] = integration_http_json('/api/faculty/attendance/override', $generatedFacultyAccessToken, [
    'csId' => (string) $attendanceClassId,
    'studentId' => (string) $attendanceForeignStudentId,
    'sessionDate' => $attendancePastDate,
    'status' => 'present',
    'reason' => 'Wrong section student test',
]);
expect_same(404, $attendanceForeignStudentStatus, 'Student from another section is rejected by the Faculty mutation');
expect_same('ENROLLMENT_NOT_FOUND', $attendanceForeignStudentBody['code'] ?? null, 'Wrong-section Student mutation returns the enrollment error code');

[$attendanceOtherFacultyStatus, $attendanceOtherFacultyBody] = integration_http_get_json(
    '/api/faculty/attendance?csId=' . $attendanceClassId . '&date=' . $attendancePastDate,
    $facultyAccessToken
);
expect_same(403, $attendanceOtherFacultyStatus, 'Unrelated Faculty cannot read another Faculty\'s worksheet');
expect_same('FACULTY_SECTION_ACCESS_DENIED', $attendanceOtherFacultyBody['code'] ?? null, 'Unrelated Faculty worksheet access is denied server-side');
[$attendanceOtherFacultyMutationStatus, $attendanceOtherFacultyMutationBody] = integration_http_json('/api/faculty/attendance/override', $facultyAccessToken, [
    'recordId' => (string) $attendanceRecordOneId,
    'status' => 'absent',
    'reason' => 'Unrelated faculty mutation test',
]);
expect_same(403, $attendanceOtherFacultyMutationStatus, 'Unrelated Faculty cannot mutate another Faculty\'s attendance record');
expect_same('FACULTY_SECTION_ACCESS_DENIED', $attendanceOtherFacultyMutationBody['code'] ?? null, 'Unrelated Faculty mutation is denied server-side');

$facultyAttendanceAuditStmt = $pdo->prepare(
    "SELECT actor_user_id, scope_cs_id, target_type, target_id, before_state_json, after_state_json
       FROM audit_events
      WHERE action_code = 'faculty_attendance_change' AND scope_cs_id = ?
      ORDER BY sequence_number DESC"
);
$facultyAttendanceAuditStmt->execute([$attendanceClassId]);
$facultyAttendanceAuditRows = $facultyAttendanceAuditStmt->fetchAll(PDO::FETCH_ASSOC);
expect_true(count($facultyAttendanceAuditRows) >= 3, 'Faculty attendance create and update mutations append audit events');
$linkedAuditFound = false;
foreach ($facultyAttendanceAuditRows as $facultyAttendanceAuditRow) {
    if ((string) ($facultyAttendanceAuditRow['target_id'] ?? '') !== (string) $attendanceLinkedRecordId) {
        continue;
    }
    $beforeAudit = json_decode((string) $facultyAttendanceAuditRow['before_state_json'], true);
    $afterAudit = json_decode((string) $facultyAttendanceAuditRow['after_state_json'], true);
    if (is_array($beforeAudit) && is_array($afterAudit)
        && ($beforeAudit['status'] ?? null) === 'present'
        && ($afterAudit['status'] ?? null) === 'late'
    ) {
        expect_same((string) $userId, (string) $facultyAttendanceAuditRow['actor_user_id'], 'Faculty attendance audit preserves the authenticated actor');
        expect_same((string) $attendanceClassId, (string) $facultyAttendanceAuditRow['scope_cs_id'], 'Faculty attendance audit preserves the class-section scope');
        expect_same('attendance_record', $facultyAttendanceAuditRow['target_type'] ?? null, 'Faculty attendance audit targets the attendance record');
        expect_same((string) $attendanceEnrollmentTwoId, (string) ($afterAudit['enrollmentId'] ?? ''), 'Faculty attendance audit identifies the enrollment target');
        $linkedAuditFound = true;
        break;
    }
}
expect_true($linkedAuditFound, 'Faculty attendance audit preserves before and after status state');

// One attendance record per student per day: manual marks during a live
// session link to it, corrections keep the original method, and End does not
// add Absent for students who already have a record that day.
$dupClassStmt = $pdo->prepare(
    "INSERT INTO class_sections (cs_name, course_id, instructor_user_id, semester, school_year, block, status)
     VALUES (?, ?, ?, '1ST', '2026-2027', 'DU', 'Active')
     RETURNING cs_id"
);
$dupClassStmt->execute(['Attendance Duplicate Fixture ' . $attendanceFixtureSuffix, $attendanceCourseId, $userId]);
$dupClassId = (int) $dupClassStmt->fetchColumn();
$dupEnrollments = [];
foreach (['A', 'B', 'C', 'D'] as $dupLetter) {
    $attendanceStudentStmt->execute([
        'DUP-' . $attendanceFixtureSuffix . '-' . $dupLetter,
        'Duplicate',
        'Student ' . $dupLetter,
        'attendance-dup-' . strtolower($attendanceFixtureSuffix . $dupLetter) . '@bicol-u.edu.ph',
    ]);
    $attendanceEnrollmentStmt->execute([(int) $attendanceStudentStmt->fetchColumn(), $dupClassId]);
    $dupEnrollments[$dupLetter] = (int) $attendanceEnrollmentStmt->fetchColumn();
}
$dupSessionCode = 'DUP-SESSION-' . $attendanceFixtureSuffix;
$dupSessionStmt = $pdo->prepare(
    "INSERT INTO attendance_sessions (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status)
     VALUES (?, ?, ?, ?, ?, 'active')
     RETURNING session_id"
);
$dupSessionStmt->execute([$dupClassId, $userId, $userId, $attendanceToday, $dupSessionCode]);
$dupSessionId = (int) $dupSessionStmt->fetchColumn();
$dupRecordInsert = $pdo->prepare(
    "INSERT INTO attendance_records (enrollment_id, attendance_session_id, session_date, session_code, status, verification_method, time_recorded)
     VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(6))
     RETURNING record_id"
);
// B was marked before the session started (unlinked); C checked in by face.
$dupRecordInsert->execute([$dupEnrollments['B'], null, $attendanceToday, null, 'late', 'manual_faculty']);
$dupRecordInsert->execute([$dupEnrollments['C'], $dupSessionId, $attendanceToday, $dupSessionCode, 'present', 'biometric']);
$dupBiometricRecordId = (int) $dupRecordInsert->fetchColumn();

[$dupManualStatus, $dupManualBody] = integration_http_json('/api/faculty/attendance/override', $generatedFacultyAccessToken, [
    'csId' => (string) $dupClassId,
    'enrollmentId' => (string) $dupEnrollments['A'],
    'sessionDate' => $attendanceToday,
    'status' => 'present',
]);
expect_same(200, $dupManualStatus, 'Faculty can mark a student during a live session');
expect_same((string) $dupSessionId, $dupManualBody['attendanceSessionId'] ?? null, 'A manual mark during a live session is linked to that session');
$dupRecordRowStmt = $pdo->prepare('SELECT attendance_session_id, session_code, status, verification_method FROM attendance_records WHERE record_id = ?');
$dupRecordRowStmt->execute([(int) ($dupManualBody['recordId'] ?? 0)]);
$dupManualRow = $dupRecordRowStmt->fetch(PDO::FETCH_ASSOC);
expect_same($dupSessionCode, $dupManualRow['session_code'] ?? null, 'A linked manual mark carries the session code');

[$dupCorrectionStatus] = integration_http_json('/api/faculty/attendance/override', $generatedFacultyAccessToken, [
    'recordId' => (string) $dupBiometricRecordId,
    'status' => 'absent',
    'reason' => 'Left before the roll call ended',
]);
expect_same(200, $dupCorrectionStatus, 'Faculty can correct a face check-in record');
$dupRecordRowStmt->execute([$dupBiometricRecordId]);
$dupCorrectedRow = $dupRecordRowStmt->fetch(PDO::FETCH_ASSOC);
expect_same('absent', $dupCorrectedRow['status'] ?? null, 'Correction changes the attendance status');
expect_same('biometric', $dupCorrectedRow['verification_method'] ?? null, 'Correction keeps the original verification method');
$dupCorrectionHistoryStmt = $pdo->prepare(
    'SELECT previous_status, new_status, reason, corrected_by_user_id, corrected_by_role
       FROM attendance_record_corrections WHERE record_id = ? ORDER BY correction_id'
);
$dupCorrectionHistoryStmt->execute([$dupBiometricRecordId]);
$dupCorrectionHistory = $dupCorrectionHistoryStmt->fetchAll(PDO::FETCH_ASSOC);
expect_same(1, count($dupCorrectionHistory), 'Correction adds one correction-history row');
expect_same('present', $dupCorrectionHistory[0]['previous_status'] ?? null, 'Correction history keeps the previous status');
expect_same('absent', $dupCorrectionHistory[0]['new_status'] ?? null, 'Correction history keeps the new status');
expect_same('Left before the roll call ended', $dupCorrectionHistory[0]['reason'] ?? null, 'Correction history keeps the reason');
expect_same((string) $userId, (string) ($dupCorrectionHistory[0]['corrected_by_user_id'] ?? ''), 'Correction history keeps the actor');
expect_same('faculty', $dupCorrectionHistory[0]['corrected_by_role'] ?? null, 'Correction history keeps the actor role');

[$dupEndStatus] = integration_http_json('/api/faculty/attendance/session/end', $generatedFacultyAccessToken, [
    'sessionId' => (string) $dupSessionId,
]);
expect_same(200, $dupEndStatus, 'Faculty can end the live session');
$dupDayCountStmt = $pdo->prepare('SELECT COUNT(*) FROM attendance_records WHERE enrollment_id = ? AND session_date = ?');
foreach (['A' => 1, 'B' => 1, 'C' => 1, 'D' => 1] as $dupLetter => $dupExpected) {
    $dupDayCountStmt->execute([$dupEnrollments[$dupLetter], $attendanceToday]);
    expect_same($dupExpected, (int) $dupDayCountStmt->fetchColumn(), "Student {$dupLetter} has exactly one attendance record for the day after End");
}
$dupStatusStmt = $pdo->prepare('SELECT status, verification_method FROM attendance_records WHERE enrollment_id = ? AND session_date = ?');
$dupStatusStmt->execute([$dupEnrollments['B'], $attendanceToday]);
expect_same('late', $dupStatusStmt->fetch(PDO::FETCH_ASSOC)['status'] ?? null, 'End keeps the earlier unlinked mark instead of adding Absent');
$dupStatusStmt->execute([$dupEnrollments['D'], $attendanceToday]);
$dupAbsentRow = $dupStatusStmt->fetch(PDO::FETCH_ASSOC);
expect_same('absent', $dupAbsentRow['status'] ?? null, 'End marks a student with no record Absent');
expect_same('system_resolution', $dupAbsentRow['verification_method'] ?? null, 'End-of-session Absent is recorded as a system resolution');

// Dean reports: attendance rows use camelCase keys and follow the school-year filter.
[$adminReportStatus, $adminReportBody] = integration_http_get_json('/api/admin/reports/summary?schoolYear=current', $adminAccessToken);
expect_same(200, $adminReportStatus, 'Dean report summary loads for the current school year');
expect_same(academic_current_school_year($pdo), $adminReportBody['schoolYear'] ?? null, 'Dean report resolves "current" to the server school year');
expect_true(in_array(academic_current_school_year($pdo), $adminReportBody['availableSchoolYears'] ?? [], true), 'Dean report lists the current school year as an option');
// UI-001 rule 7: instructor names in Dean reports place a comma before academic degree suffixes (e.g. ", DMD").
foreach ($adminReportBody['reports']['students'] ?? [] as $adminReportRow) {
    $repInstructor = (string) ($adminReportRow['instructorName'] ?? '');
    if ($repInstructor !== '' && preg_match('/\b(DMD|PhD|MSc)\b/', $repInstructor) === 1) {
        expect_true(preg_match('/,\s*(DMD|PhD|MSc)\b/', $repInstructor) === 1, 'Dean report instructorName places a comma before academic degrees: ' . $repInstructor);
    }
}
$adminReportDupRows = array_values(array_filter(
    $adminReportBody['reports']['attendance'] ?? [],
    static fn(array $row): bool => ($row['className'] ?? null) === 'Attendance Duplicate Fixture ' . $attendanceFixtureSuffix,
));
expect_true(count($adminReportDupRows) >= 4, 'Dean report attendance rows expose the className key');
expect_true(($adminReportDupRows[0]['studentId'] ?? '') !== '' && ($adminReportDupRows[0]['subjectCode'] ?? '') !== '', 'Dean report attendance rows expose studentId and subjectCode keys');
expect_true(($adminReportDupRows[0]['classId'] ?? '') !== '', 'Dean report attendance rows expose the classId key');
$adminReportClassIdStmt = $pdo->prepare('SELECT cs_id FROM enrollments WHERE enrollment_id = ?');
foreach ($adminReportBody['reports']['students'] ?? [] as $adminReportStudent) {
    $adminReportSubjects = $adminReportStudent['enrolledSubjects'] ?? [];
    foreach ($adminReportSubjects as $adminReportSubject) {
        $adminReportClassIdStmt->execute([(int) $adminReportSubject['enrollmentId']]);
        expect_true(($adminReportSubject['classId'] ?? '') !== '' && (string) $adminReportClassIdStmt->fetchColumn() === ($adminReportSubject['classId'] ?? null), 'Dean report enrolled subject carries the classId of its own enrollment');
    }
}
[$adminReportPastStatus, $adminReportPastBody] = integration_http_get_json('/api/admin/reports/summary?schoolYear=2025-2026', $adminAccessToken);
expect_same(200, $adminReportPastStatus, 'Dean report summary loads for a past school year');
$adminReportPastStudentIds = array_map(static fn(array $row): string => (string) ($row['id'] ?? ''), $adminReportPastBody['reports']['students'] ?? []);
expect_true(in_array((string) $invitedStudentId, $adminReportPastStudentIds, true), 'Past-year Dean report includes a student enrolled that year');
$adminReportPastDupRows = array_filter(
    $adminReportPastBody['reports']['attendance'] ?? [],
    static fn(array $row): bool => ($row['className'] ?? null) === 'Attendance Duplicate Fixture ' . $attendanceFixtureSuffix,
);
expect_same(0, count($adminReportPastDupRows), 'Past-year Dean report excludes current-year attendance');
[$adminReportBadStatus] = integration_http_get_json('/api/admin/reports/summary?schoolYear=last-year', $adminAccessToken);
expect_same(422, $adminReportBadStatus, 'Dean report rejects a malformed school year');

$digestStmt = $pdo->prepare('SELECT token_digest FROM security_tokens WHERE token_id = ?');
$digestStmt->execute([$refresh['token_id']]);
$storedDigest = pdo_binary_value($digestStmt->fetchColumn());
expect_same(hash('sha256', $refresh['raw_token'], true), $storedDigest, 'BYTEA refresh digest round-trips as binary');

$pdo->beginTransaction();
$auditContext = audit_begin_operation($pdo);
$auditResult = audit_finish_operation($pdo, $auditContext, [
    'module_code' => 'integration',
    'action_code' => 'postgres_roundtrip',
    'event_status' => 'Success',
    'actor_user_id' => $userId,
    'actor_username' => $email,
    'actor_role' => 'faculty',
    'actor_display_name' => 'PostgreSQL Integration User',
    'session_id' => $session['session_id'],
    'scope_cs_id' => 1,
    'target_type' => 'test',
    'target_id' => (string) $userId,
    'description' => 'PostgreSQL integration audit event.',
    'reason' => 'integration',
    'http_method' => 'TEST',
    'endpoint' => '/integration',
    'request_id' => 'postgres-integration-' . bin2hex(random_bytes(4)),
    'correlation_id' => 'postgres-correlation',
    'operation_uuid' => '00000000-0000-4000-8000-000000000001',
    'ip_address' => '127.0.0.1',
    'user_agent' => 'PostgreSQL Integration Test',
    'device_id' => 'integration-device',
    'device_name' => 'integration',
], base64_decode(getenv('AUDIT_MAC_KEY_B64') ?: 'ZGVudGlzeXMtZGV2LWF1ZGl0LW1hYy1rZXktMzJiaXQ=', true), ['test' => 'before'], ['test' => 'after']);
$pdo->commit();
expect_true($auditResult['sequence_number'] > 0, 'Audit event writes through PostgreSQL');

$tamperBlocked = false;
try {
    $tamper = $pdo->prepare("UPDATE audit_events SET description = 'tampered' WHERE event_uuid = ?");
    $tamper->execute([$auditResult['event_uuid']]);
} catch (PDOException) {
    $tamperBlocked = true;
}
expect_true($tamperBlocked, 'Audit immutability trigger rejects updates');

$description = $pdo->prepare('SELECT description FROM audit_events WHERE event_uuid = ?');
$description->execute([$auditResult['event_uuid']]);
expect_same('PostgreSQL integration audit event.', $description->fetchColumn(), 'Rejected audit update preserved the row');

// Assessment-transmutation persistence regression coverage. This exercises the
// real faculty endpoints against isolated disposable fixtures so each result
// and enrollment write can be verified independently.
$gradeFixtureSuffix = bin2hex(random_bytes(4));
$gradeCourseCode = 'INT' . strtoupper($gradeFixtureSuffix);
$gradeCourseStmt = $pdo->prepare(
    "INSERT INTO courses (course_code, name, units, semester, grading_config)
     VALUES (?, 'Transmutation Integration Course', 3.0, '1ST', '{}'::jsonb)
     RETURNING course_id"
);
$gradeCourseStmt->execute([$gradeCourseCode]);
$gradeCourseId = (int) $gradeCourseStmt->fetchColumn();
$gradeClassStmt = $pdo->prepare(
    "INSERT INTO class_sections (cs_name, course_id, instructor_user_id, semester, school_year, status)
     VALUES (?, ?, ?, '1st', '2026-2027', 'Active')
     RETURNING cs_id"
);
$gradeClassStmt->execute(['Transmutation Fixture ' . $gradeFixtureSuffix, $gradeCourseId, $userId]);
$gradeClassId = (int) $gradeClassStmt->fetchColumn();
$gradeClassStmt->execute(['Transmutation Secondary Fixture ' . $gradeFixtureSuffix, $gradeCourseId, $userId]);
$gradeOtherClassId = (int) $gradeClassStmt->fetchColumn();
$seedFacultyId = (int) $pdo->query(
    "SELECT user_id FROM user_accounts WHERE login_email = 'faculty@bicol-u.edu.ph'"
)->fetchColumn();
expect_true($seedFacultyId > 0 && $seedFacultyId !== $userId, 'Separate Faculty owner exists for assessment authorization coverage');
$foreignClassStmt = $pdo->prepare(
    "INSERT INTO class_sections (cs_name, course_id, instructor_user_id, semester, school_year, status)
     VALUES (?, ?, ?, '1st', '2026-2027', 'Active')
     RETURNING cs_id"
);
$foreignClassStmt->execute(['Unowned Transmutation Fixture ' . $gradeFixtureSuffix, $gradeCourseId, $seedFacultyId]);
$unownedGradeClassId = (int) $foreignClassStmt->fetchColumn();
$gradeStudentStmt = $pdo->prepare(
    "INSERT INTO students (student_number, first_name, last_name, bu_email, status)
     VALUES (?, ?, 'Fixture', ?, 'active')
     RETURNING student_id"
);
$gradeStudentStmt->execute(['INT-' . $gradeFixtureSuffix . '-A', 'Grade A', 'grade-a-' . $gradeFixtureSuffix . '@bicol-u.edu.ph']);
$gradeStudentA = (int) $gradeStudentStmt->fetchColumn();
$gradeStudentStmt->execute(['INT-' . $gradeFixtureSuffix . '-B', 'Grade B', 'grade-b-' . $gradeFixtureSuffix . '@bicol-u.edu.ph']);
$gradeStudentB = (int) $gradeStudentStmt->fetchColumn();
$gradeStudentStmt->execute(['INT-' . $gradeFixtureSuffix . '-C', 'Grade C', 'grade-c-' . $gradeFixtureSuffix . '@bicol-u.edu.ph']);
$gradeStudentC = (int) $gradeStudentStmt->fetchColumn();
$gradeEnrollmentStmt = $pdo->prepare(
    "INSERT INTO enrollments (student_id, cs_id, status, date_enrolled)
     VALUES (?, ?, 'Active', CURRENT_DATE)
     RETURNING enrollment_id"
);
$gradeEnrollmentStmt->execute([$gradeStudentA, $gradeClassId]);
$gradeEnrollmentA = (int) $gradeEnrollmentStmt->fetchColumn();
$gradeEnrollmentStmt->execute([$gradeStudentB, $gradeClassId]);
$gradeEnrollmentB = (int) $gradeEnrollmentStmt->fetchColumn();
$gradeEnrollmentStmt->execute([$gradeStudentC, $gradeOtherClassId]);
$gradeEnrollmentC = (int) $gradeEnrollmentStmt->fetchColumn();
$gradeAssessmentStmt = $pdo->prepare(
    "INSERT INTO assessments (
        cs_id, title, type, grading_period, max_score, weight, status,
        transmutation_enabled, transmutation_minimum_percentage,
        transmutation_maximum_percentage, attendance_session_date,
        attendance_session_code
     ) VALUES (?, 'Transmutation Fixture Assessment', 'Quiz', 'Midterm', 50, 100, 'Active', TRUE, 50, 100, ?, ?)
     RETURNING assessment_id"
);
$gradeSessionDate = '2026-01-15';
$gradeSessionCode = 'INT-' . strtoupper($gradeFixtureSuffix);
$gradeAssessmentStmt->execute([$gradeClassId, $gradeSessionDate, $gradeSessionCode]);
$gradeAssessmentId = (int) $gradeAssessmentStmt->fetchColumn();
$gradeAttendanceStmt = $pdo->prepare(
    "INSERT INTO attendance_records (enrollment_id, session_date, session_code, status, verification_method)
     VALUES (?, ?, ?, ?, 'integration_fixture')
     RETURNING record_id"
);
$gradeAttendanceStmt->execute([$gradeEnrollmentA, $gradeSessionDate, $gradeSessionCode, 'present']);
$gradeAttendanceA = (int) $gradeAttendanceStmt->fetchColumn();
$gradeAttendanceStmt->execute([$gradeEnrollmentB, $gradeSessionDate, $gradeSessionCode, 'present']);
$gradeAttendanceB = (int) $gradeAttendanceStmt->fetchColumn();

$originalGradingDefaultsJson = (string) $pdo->query(
    "SELECT setting_value FROM system_settings WHERE setting_key = 'grading_defaults'"
)->fetchColumn();
$gradingDefaultsForFixture = json_decode($originalGradingDefaultsJson, true);
$gradingDefaultsForFixture['default_weights']['attendance'] = 0;
$pdo->prepare(
    "UPDATE system_settings SET setting_value = ?, updated_at = CURRENT_TIMESTAMP(6)
     WHERE setting_key = 'grading_defaults'"
)->execute([json_encode($gradingDefaultsForFixture, JSON_THROW_ON_ERROR)]);

$facultyAccessToken = auth_issue_access_token(
    ['user_id' => $locked['user_id'], 'role' => $locked['role'], 'token_version' => $locked['token_version']],
    $session,
    config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY')
)['token'];
// Every class needs grade weights; a single Quiz category keeps the fixture
// arithmetic identical to a plain transmuted score.
[$gradeWeightsStatus, $gradeWeightsBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $gradeCourseId,
    'semester' => '1st',
    'schoolYear' => '2026-2027',
    'categories' => [['name' => 'Quiz', 'weight' => 100, 'sortOrder' => 1]],
]);
expect_same(201, $gradeWeightsStatus, 'Transmutation fixture course gets grade weights before grading: ' . json_encode($gradeWeightsBody));
$saveAssessmentScores = static function (int $assessmentId, array $scoreRows) use ($facultyAccessToken): array {
    return integration_http_json('/api/faculty/scores', $facultyAccessToken, [
        'assessmentId' => (string) $assessmentId,
        'scores' => $scoreRows,
    ]);
};
$readRawAssessmentScore = static function (PDO $pdo, int $assessmentId, int $studentId): ?string {
    $stmt = $pdo->prepare('SELECT score FROM assessment_scores WHERE assessment_id = ? AND student_id = ?');
    $stmt->execute([$assessmentId, $studentId]);
    $score = $stmt->fetchColumn();
    return $score === false ? null : (string) $score;
};
$computeFixtureGrades = static function () use ($facultyAccessToken, $gradeClassId): array {
    return integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, ['classId' => (string) $gradeClassId]);
};
$readFixtureGrades = static function (PDO $pdo) use ($gradeEnrollmentA, $gradeEnrollmentB): array {
    $stmt = $pdo->prepare(
        "SELECT enrollment_id, final_percentage, final_gwa, grade_components_json
         FROM enrollments WHERE enrollment_id IN (?, ?) ORDER BY enrollment_id"
    );
    $stmt->execute([$gradeEnrollmentA, $gradeEnrollmentB]);
    return $stmt->fetchAll(PDO::FETCH_ASSOC);
};

[$scoreSaveStatus, $scoreSaveBody] = $saveAssessmentScores($gradeAssessmentId, [
    ['studentId' => (string) $gradeStudentA, 'score' => 25, 'remarks' => 'Raw score API round trip A'],
    ['studentId' => (string) $gradeStudentB, 'score' => 25, 'remarks' => 'Raw score API round trip B'],
]);
expect_same(200, $scoreSaveStatus, 'Faculty can save valid raw scores through the real scores API');
expect_same(2, $scoreSaveBody['savedCount'] ?? null, 'Score-save response reports both submitted students');
expect_same('25.00', $readRawAssessmentScore($pdo, $gradeAssessmentId, $gradeStudentA), 'Raw score 25 persists exactly for student A against max score 50');
expect_same('25.00', $readRawAssessmentScore($pdo, $gradeAssessmentId, $gradeStudentB), 'Raw score 25 persists exactly for student B against max score 50');
[$scoreGetStatus, $scoreGetBody] = integration_http_get_json(
    '/api/faculty/scores?assessmentId=' . $gradeAssessmentId,
    $facultyAccessToken,
);
expect_same(200, $scoreGetStatus, 'Fresh scores GET returns the persisted raw assessment scores');
$scoresByStudent = [];
foreach (($scoreGetBody['scores'] ?? []) as $scoreRow) {
    $scoresByStudent[(string) ($scoreRow['studentId'] ?? '')] = (float) ($scoreRow['score'] ?? -1);
}
expect_same(25.0, $scoresByStudent[(string) $gradeStudentA] ?? null, 'Fresh scores GET returns raw 25 for student A');
expect_same(25.0, $scoresByStudent[(string) $gradeStudentB] ?? null, 'Fresh scores GET returns raw 25 for student B');

[$scoreUpdateStatus] = $saveAssessmentScores($gradeAssessmentId, [
    ['studentId' => (string) $gradeStudentA, 'score' => 24, 'remarks' => 'Student-row isolation check'],
]);
expect_same(200, $scoreUpdateStatus, 'Faculty can update one existing student score');
expect_same('24.00', $readRawAssessmentScore($pdo, $gradeAssessmentId, $gradeStudentA), 'Score update changes only the requested student row');
expect_same('25.00', $readRawAssessmentScore($pdo, $gradeAssessmentId, $gradeStudentB), 'Score update does not overwrite another student row');
[$restoreScoreStatus] = $saveAssessmentScores($gradeAssessmentId, [
    ['studentId' => (string) $gradeStudentA, 'score' => 25, 'remarks' => 'Raw score API round trip A'],
]);
expect_same(200, $restoreScoreStatus, 'Faculty can restore the raw 25 fixture value before computation');

[$wrongClassScoreStatus, $wrongClassScoreBody] = $saveAssessmentScores($gradeAssessmentId, [
    ['studentId' => (string) $gradeStudentC, 'score' => 25, 'remarks' => 'Wrong-class rejection check'],
]);
expect_same(422, $wrongClassScoreStatus, 'Faculty score API rejects a student enrolled only in another class');
expect_same('error', $wrongClassScoreBody['status'] ?? null, 'Wrong-class score association returns an error response');
expect_same(null, $readRawAssessmentScore($pdo, $gradeAssessmentId, $gradeStudentC), 'Wrong-class score association creates no score row');
expect_same('25.00', $readRawAssessmentScore($pdo, $gradeAssessmentId, $gradeStudentA), 'Rejected wrong-class score leaves student A unchanged');
expect_same('25.00', $readRawAssessmentScore($pdo, $gradeAssessmentId, $gradeStudentB), 'Rejected wrong-class score leaves student B unchanged');

[$computeStatus, $computeBody] = $computeFixtureGrades();
expect_same(200, $computeStatus, 'Two enrollment grade computation returns HTTP 200');
$computedByEnrollment = [];
foreach (($computeBody['results'] ?? []) as $result) {
    $computedByEnrollment[(string) ($result['enrollmentId'] ?? '')] = $result;
}
expect_true(isset($computedByEnrollment[(string) $gradeEnrollmentA], $computedByEnrollment[(string) $gradeEnrollmentB]), 'Returned grade results identify both distinct enrollments');
$initialGrades = $readFixtureGrades($pdo);
expect_same(2, count($initialGrades), 'Two enrollment grade rows are persisted');
expect_same('75.00', $initialGrades[0]['final_percentage'], 'Present transmutation persists the default 50-to-100 result for enrollment A');
expect_same('75.00', $initialGrades[1]['final_percentage'], 'Present transmutation persists the default 50-to-100 result for enrollment B');
expect_same('25.00', $readRawAssessmentScore($pdo, $gradeAssessmentId, $gradeStudentA), 'Present recomputation preserves student A raw score 25');
expect_same('25.00', $readRawAssessmentScore($pdo, $gradeAssessmentId, $gradeStudentB), 'Present recomputation preserves student B raw score 25');
expect_same((string) $gradeEnrollmentA, (string) $computedByEnrollment[(string) $gradeEnrollmentA]['enrollmentId'], 'Returned enrollment A result matches its persisted row');
expect_same((string) $gradeEnrollmentB, (string) $computedByEnrollment[(string) $gradeEnrollmentB]['enrollmentId'], 'Returned enrollment B result matches its persisted row');

$pdo->prepare('UPDATE attendance_records SET status = \'absent\' WHERE record_id = ?')->execute([$gradeAttendanceB]);
[$computeStatus, $computeBody] = $computeFixtureGrades();
expect_same(200, $computeStatus, 'Absent transmutation recomputation returns HTTP 200');
$absentGrades = $readFixtureGrades($pdo);
expect_same('75.00', $absentGrades[0]['final_percentage'], 'Absent attendance does not overwrite another enrollment result');
expect_same('0.00', $absentGrades[1]['final_percentage'], 'Absent attendance contributes zero to the transmuted assessment');
expect_same('25.00', $readRawAssessmentScore($pdo, $gradeAssessmentId, $gradeStudentB), 'Absent recomputation preserves the raw score 25');

$pdo->prepare('UPDATE attendance_records SET status = \'late\' WHERE record_id = ?')->execute([$gradeAttendanceA]);
$pdo->prepare('UPDATE attendance_records SET status = \'excused\' WHERE record_id = ?')->execute([$gradeAttendanceB]);
[$computeStatus, $computeBody] = $computeFixtureGrades();
expect_same(200, $computeStatus, 'Late and excused recomputation returns HTTP 200');
$lateExcusedGrades = $readFixtureGrades($pdo);
expect_same('75.00', $lateExcusedGrades[0]['final_percentage'], 'Late attendance uses the same transformation as present');
expect_same('75.00', $lateExcusedGrades[1]['final_percentage'], 'Excused attendance uses the same transformation as present');
expect_same('25.00', $readRawAssessmentScore($pdo, $gradeAssessmentId, $gradeStudentA), 'Late recomputation preserves the raw score 25');
expect_same('25.00', $readRawAssessmentScore($pdo, $gradeAssessmentId, $gradeStudentB), 'Excused recomputation preserves the raw score 25');

$pdo->prepare(
    "UPDATE enrollments SET final_percentage = 88, final_gwa = 2.00, grade_components_json = '{\"fixture\":\"preserved\"}'::jsonb
     WHERE enrollment_id = ?"
)->execute([$gradeEnrollmentB]);
$rawScoreBeforeMissing = (float) $pdo->query(
    "SELECT score FROM assessment_scores WHERE assessment_id = {$gradeAssessmentId} AND student_id = {$gradeStudentB}"
)->fetchColumn();
$pdo->prepare('DELETE FROM attendance_records WHERE record_id = ?')->execute([$gradeAttendanceB]);
[$missingAttendanceSaveStatus] = $saveAssessmentScores($gradeAssessmentId, [
    ['studentId' => (string) $gradeStudentB, 'score' => 25, 'remarks' => 'Save despite missing linked attendance'],
]);
expect_same(200, $missingAttendanceSaveStatus, 'Raw score save succeeds while exact linked attendance is missing');
expect_same('25.00', $readRawAssessmentScore($pdo, $gradeAssessmentId, $gradeStudentB), 'Missing attendance does not prevent raw score persistence');
[$computeStatus, $computeBody] = $computeFixtureGrades();
expect_same(200, $computeStatus, 'Missing linked attendance computation returns HTTP 200 with per-enrollment status');
$missingResult = null;
foreach (($computeBody['results'] ?? []) as $result) {
    if ((string) ($result['enrollmentId'] ?? '') === (string) $gradeEnrollmentB) {
        $missingResult = $result;
        break;
    }
}
expect_same('incomplete_attendance', $missingResult['status'] ?? null, 'Missing linked attendance returns incomplete_attendance');
$missingGrades = $readFixtureGrades($pdo);
expect_same('88.00', $missingGrades[1]['final_percentage'], 'Missing linked attendance preserves the existing persisted grade');
$rawScoreAfterMissing = (float) $pdo->query(
    "SELECT score FROM assessment_scores WHERE assessment_id = {$gradeAssessmentId} AND student_id = {$gradeStudentB}"
)->fetchColumn();
expect_same($rawScoreBeforeMissing, $rawScoreAfterMissing, 'Missing linked attendance does not alter the raw assessment score');

$wrongLinkStmt = $pdo->prepare(
    "INSERT INTO attendance_records (enrollment_id, session_date, session_code, status, verification_method)
     VALUES (?, ?, ?, 'present', 'integration_fixture')"
);
$wrongLinkStmt->execute([$gradeEnrollmentB, $gradeSessionDate, $gradeSessionCode . '-WRONG']);
[$computeStatus, $computeBody] = $computeFixtureGrades();
$wrongLinkResult = null;
foreach (($computeBody['results'] ?? []) as $result) {
    if ((string) ($result['enrollmentId'] ?? '') === (string) $gradeEnrollmentB) {
        $wrongLinkResult = $result;
        break;
    }
}
expect_same('incomplete_attendance', $wrongLinkResult['status'] ?? null, 'Wrong session code or enrollment link cannot satisfy transmutation attendance');

$pdo->prepare('DELETE FROM attendance_records WHERE enrollment_id = ?')->execute([$gradeEnrollmentB]);
$gradeAttendanceStmt->execute([$gradeEnrollmentB, $gradeSessionDate, $gradeSessionCode, 'absent']);
$gradeAttendanceB = (int) $gradeAttendanceStmt->fetchColumn();
[$overrideStatus, $overrideBody] = integration_http_json('/api/faculty/attendance/override', $facultyAccessToken, [
    'recordId' => $gradeAttendanceB,
    'status' => 'present',
    'reason' => 'Integration attendance correction',
]);
expect_same(200, $overrideStatus, 'Attendance correction returns HTTP 200');
[$computeStatus, $computeBody] = $computeFixtureGrades();
expect_same(200, $computeStatus, 'Corrected attendance recomputation returns HTTP 200');
$correctedGrades = $readFixtureGrades($pdo);
expect_same('75.00', $correctedGrades[1]['final_percentage'], 'Attendance correction changes the subsequent persisted effective grade');

// GRD-001: without a session link, transmutation ignores attendance (there
// is no exam-date matching); with a link, a missing record is incomplete while
// the session is open and Absent once it has ended; a revoked linked session
// counts as unlinked.
$findEnrollmentResult = static function (array $body, int $enrollmentId): ?array {
    foreach (($body['results'] ?? []) as $result) {
        if ((string) ($result['enrollmentId'] ?? '') === (string) $enrollmentId) {
            return $result;
        }
    }
    return null;
};
$pdo->prepare('UPDATE assessments SET attendance_session_date = NULL, attendance_session_code = NULL, due_date = ? WHERE assessment_id = ?')
    ->execute([$gradeSessionDate, $gradeAssessmentId]);
$pdo->prepare("UPDATE attendance_records SET status = 'absent' WHERE record_id = ?")->execute([$gradeAttendanceA]);
[$unlinkedStatus, $unlinkedBody] = $computeFixtureGrades();
expect_same(200, $unlinkedStatus, 'Unlinked transmutation computation returns HTTP 200');
expect_true(!array_key_exists('transmutationWarnings', $unlinkedBody), 'Grade computation no longer reports exam-date matching warnings');
expect_same('computed', $findEnrollmentResult($unlinkedBody, $gradeEnrollmentA)['status'] ?? null, 'An unlinked transmuted assessment computes without attendance');
expect_same('75.00', $readFixtureGrades($pdo)[0]['final_percentage'], 'Unlinked transmutation ignores an Absent record on the exam date (no auto-match)');

$pdo->prepare('UPDATE assessments SET attendance_session_date = ?, attendance_session_code = ?, due_date = NULL WHERE assessment_id = ?')
    ->execute([$gradeSessionDate, $gradeSessionCode, $gradeAssessmentId]);
$linkedSessionStmt = $pdo->prepare(
    "INSERT INTO attendance_sessions (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status)
     SELECT cs_id, instructor_user_id, instructor_user_id, ?, ?, 'active' FROM class_sections WHERE cs_id = ?
     RETURNING session_id"
);
$linkedSessionStmt->execute([$gradeSessionDate, $gradeSessionCode, $gradeClassId]);
$linkedSessionId = (int) $linkedSessionStmt->fetchColumn();
$pdo->prepare('DELETE FROM attendance_records WHERE record_id = ?')->execute([$gradeAttendanceA]);
[, $openSessionBody] = $computeFixtureGrades();
expect_same('incomplete_attendance', $findEnrollmentResult($openSessionBody, $gradeEnrollmentA)['status'] ?? null, 'A linked open session without a record is incomplete');
$pdo->prepare("UPDATE attendance_sessions SET status = 'ended', ended_at = CURRENT_TIMESTAMP WHERE session_id = ?")->execute([$linkedSessionId]);
[, $endedSessionBody] = $computeFixtureGrades();
expect_same('computed', $findEnrollmentResult($endedSessionBody, $gradeEnrollmentA)['status'] ?? null, 'A linked ended session without a record resolves');
expect_same('0.00', $readFixtureGrades($pdo)[0]['final_percentage'], 'A linked ended session without a record counts as Absent (0%)');
$pdo->prepare("UPDATE attendance_sessions SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP WHERE session_id = ?")->execute([$linkedSessionId]);
[, $revokedSessionBody] = $computeFixtureGrades();
expect_same('computed', $findEnrollmentResult($revokedSessionBody, $gradeEnrollmentA)['status'] ?? null, 'A revoked linked session counts as unlinked');
expect_same('75.00', $readFixtureGrades($pdo)[0]['final_percentage'], 'A revoked linked session transmutes the raw score without attendance');
$pdo->prepare('DELETE FROM attendance_sessions WHERE session_id = ?')->execute([$linkedSessionId]);
$gradeAttendanceStmt->execute([$gradeEnrollmentA, $gradeSessionDate, $gradeSessionCode, 'late']);
$gradeAttendanceA = (int) $gradeAttendanceStmt->fetchColumn();
[$restoredLinkStatus] = $computeFixtureGrades();
expect_same(200, $restoredLinkStatus, 'Restoring the linked attendance recomputes successfully');
expect_same('75.00', $readFixtureGrades($pdo)[0]['final_percentage'], 'Restored linked attendance applies the transmutation again');

// Grading matrix preview: the same computation, returned without saving.
$previewAuditBefore = (int) $pdo->query("SELECT COUNT(*) FROM audit_events WHERE action_code = 'grades_recomputed'")->fetchColumn();
$pdo->prepare("UPDATE attendance_records SET status = 'absent' WHERE record_id = ?")->execute([$gradeAttendanceA]);
[$previewStatus, $previewBody] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, ['classId' => (string) $gradeClassId, 'preview' => true]);
expect_same(200, $previewStatus, 'The grade preview returns HTTP 200');
expect_same(true, $previewBody['preview'] ?? null, 'The response is marked as a preview');
expect_same('0.00', number_format((float) ($findEnrollmentResult($previewBody, $gradeEnrollmentA)['percentage'] ?? -1), 2), 'The preview reflects the current scores and attendance');
expect_same('75.00', $readFixtureGrades($pdo)[0]['final_percentage'], 'The preview does not save grades');
expect_same($previewAuditBefore, (int) $pdo->query("SELECT COUNT(*) FROM audit_events WHERE action_code = 'grades_recomputed'")->fetchColumn(), 'The preview writes no audit event');
$pdo->prepare("UPDATE attendance_records SET status = 'late' WHERE record_id = ?")->execute([$gradeAttendanceA]);

// ATT-003: a session whose class end time has passed ends automatically the
// next time sessions are read; students without a record become Absent as of
// the class end time. The fixture session was yesterday (Asia/Manila).
$manilaYesterday = (new DateTimeImmutable('now', new DateTimeZone('Asia/Manila')))->modify('-1 day')->format('Y-m-d');
$overdueSessionStmt = $pdo->prepare(
    "INSERT INTO attendance_sessions (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status, class_end_time)
     SELECT cs_id, instructor_user_id, instructor_user_id, ?, 'ATT003-OVERDUE', 'active', TIME '15:00' FROM class_sections WHERE cs_id = ?
     RETURNING session_id"
);
$overdueSessionStmt->execute([$manilaYesterday, $gradeClassId]);
$overdueSessionId = (int) $overdueSessionStmt->fetchColumn();
[$overdueReadStatus] = integration_http_get_json('/api/faculty/attendance?csId=' . $gradeClassId . '&date=' . $manilaYesterday, $facultyAccessToken);
expect_same(200, $overdueReadStatus, 'Reading the attendance worksheet succeeds while overdue sessions end');
$overdueRow = $pdo->query("SELECT status, ended_at FROM attendance_sessions WHERE session_id = {$overdueSessionId}")->fetch(PDO::FETCH_ASSOC);
expect_same('ended', $overdueRow['status'] ?? null, 'A session past its class end time ends automatically');
expect_same($manilaYesterday . ' 07:00:00', substr((string) ($overdueRow['ended_at'] ?? ''), 0, 19), 'The automatic end is recorded at the class end time (15:00 Asia/Manila)');
$overdueAbsentStmt = $pdo->prepare("SELECT COUNT(*) FROM attendance_records WHERE attendance_session_id = ? AND status = 'absent' AND verification_method = 'system_resolution'");
$overdueAbsentStmt->execute([$overdueSessionId]);
expect_same(2, (int) $overdueAbsentStmt->fetchColumn(), 'Every student without a record is resolved to Absent');
$overdueAuditStmt = $pdo->prepare("SELECT COUNT(*) FROM audit_events WHERE action_code = 'attendance_session_auto_ended' AND target_id = ?");
$overdueAuditStmt->execute([(string) $overdueSessionId]);
expect_same(1, (int) $overdueAuditStmt->fetchColumn(), 'The automatic end is audited');
$pdo->prepare('DELETE FROM attendance_records WHERE attendance_session_id = ?')->execute([$overdueSessionId]);
$pdo->prepare("UPDATE attendance_sessions SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP WHERE session_id = ?")->execute([$overdueSessionId]);
$rawScoreAfterCorrection = (float) $pdo->query(
    "SELECT score FROM assessment_scores WHERE assessment_id = {$gradeAssessmentId} AND student_id = {$gradeStudentB}"
)->fetchColumn();
expect_same($rawScoreBeforeMissing, $rawScoreAfterCorrection, 'Attendance correction preserves the raw assessment score');

$pdo->prepare("UPDATE assessments SET status = 'Archived' WHERE assessment_id = ?")->execute([$gradeAssessmentId]);
$rawAssessmentStmt = $pdo->prepare(
    "INSERT INTO assessments (cs_id, title, type, grading_period, max_score, weight, status)
     VALUES (?, 'Raw Fixture Assessment', 'Quiz', 'Midterm', 100, 100, 'Active')
     RETURNING assessment_id"
);
$rawAssessmentStmt->execute([$gradeClassId]);
$rawAssessmentId = (int) $rawAssessmentStmt->fetchColumn();
$gradeQuizCategoryStmt = $pdo->prepare(
    'SELECT gc.category_id FROM grading_categories gc JOIN grading_configs g ON g.config_id = gc.config_id WHERE g.course_id = ? ORDER BY gc.sort_order LIMIT 1'
);
$gradeQuizCategoryStmt->execute([$gradeCourseId]);
$gradeQuizCategoryId = (int) $gradeQuizCategoryStmt->fetchColumn();
$pdo->prepare('UPDATE assessments SET grading_category_id = ? WHERE assessment_id = ?')->execute([$gradeQuizCategoryId, $rawAssessmentId]);
[$rawScoreSaveStatus, $rawScoreSaveBody] = $saveAssessmentScores($rawAssessmentId, [
    ['studentId' => (string) $gradeStudentA, 'score' => 25, 'remarks' => 'Non-transmuted raw score A'],
    ['studentId' => (string) $gradeStudentB, 'score' => 25, 'remarks' => 'Non-transmuted raw score B'],
]);
expect_same(200, $rawScoreSaveStatus, 'Non-transmuted assessment retains score-save API behavior');
expect_same(2, $rawScoreSaveBody['savedCount'] ?? null, 'Non-transmuted score save reports both saved students');
expect_same('25.00', $readRawAssessmentScore($pdo, $rawAssessmentId, $gradeStudentA), 'Non-transmuted API save persists raw 25 for student A');
expect_same('25.00', $readRawAssessmentScore($pdo, $rawAssessmentId, $gradeStudentB), 'Non-transmuted API save persists raw 25 for student B');
[$computeStatus, $computeBody] = $computeFixtureGrades();
expect_same(200, $computeStatus, 'Non-transmuted assessment computation returns HTTP 200');
$rawGrades = $readFixtureGrades($pdo);
expect_same('25.00', $rawGrades[0]['final_percentage'], 'Non-transmuted assessment retains normal raw-percentage behavior for enrollment A');
expect_same('25.00', $rawGrades[1]['final_percentage'], 'Non-transmuted assessment retains normal raw-percentage behavior for enrollment B');

$disabledAssessmentTitle = 'Faculty API Disabled Assessment ' . $gradeFixtureSuffix;
$disabledAssessmentPayload = [[
    'title' => $disabledAssessmentTitle,
    'type' => 'Quiz',
    'subjectCode' => $gradeCourseCode,
    'classId' => (string) $gradeClassId,
    'gradingCategoryId' => $gradeQuizCategoryId,
    'gradingPeriod' => 'Midterm',
    'maxScore' => 25,
    'weight' => 20,
    'dueDate' => '2026-04-01',
    'instructions' => 'Disabled assessment persistence fixture.',
    'status' => 'Active',
    'transmutationEnabled' => false,
    'transmutationMinimumPercentage' => 45,
    'transmutationMaximumPercentage' => 95,
    'attendanceSessionDate' => null,
    'attendanceSessionCode' => null,
]];
[$disabledAssessmentStatus, $disabledAssessmentBody] = integration_http_json(
    '/api/faculty/assessments',
    $facultyAccessToken,
    $disabledAssessmentPayload,
);
expect_same(200, $disabledAssessmentStatus, 'Faculty can create a disabled assessment for an owned class');
expect_same(1, count($disabledAssessmentBody['assessments'] ?? []), 'Disabled assessment success response confirms one persisted assessment');
$disabledAssessmentId = (string) ($disabledAssessmentBody['assessments'][0]['id'] ?? '');
expect_true($disabledAssessmentId !== '', 'Disabled assessment success response includes its database ID');
expect_same((string) $gradeClassId, $disabledAssessmentBody['assessments'][0]['classId'] ?? null, 'Disabled assessment response identifies the intended class ID');
expect_same($disabledAssessmentTitle, $disabledAssessmentBody['assessments'][0]['title'] ?? null, 'Disabled assessment response identifies the intended title');
$disabledAssessmentRowStmt = $pdo->prepare(
    "SELECT a.cs_id, a.title, a.type, a.max_score, a.transmutation_enabled,
            a.transmutation_minimum_percentage, a.transmutation_maximum_percentage,
            a.attendance_session_date, a.attendance_session_code, c.course_code
       FROM assessments a
       JOIN class_sections cs ON cs.cs_id = a.cs_id
       JOIN courses c ON c.course_id = cs.course_id
      WHERE a.assessment_id = ?"
);
$disabledAssessmentRowStmt->execute([(int) $disabledAssessmentId]);
$disabledAssessmentRow = $disabledAssessmentRowStmt->fetch(PDO::FETCH_ASSOC);
expect_true(is_array($disabledAssessmentRow), 'Disabled assessment creates a real PostgreSQL assessment row');
expect_same((string) $gradeClassId, (string) $disabledAssessmentRow['cs_id'], 'Disabled assessment row belongs to the intended class-section ID');
expect_same($gradeCourseCode, $disabledAssessmentRow['course_code'], 'Disabled assessment row resolves to the intended course');
expect_same($disabledAssessmentTitle, $disabledAssessmentRow['title'], 'Disabled assessment row preserves its title');
expect_same(false, filter_var($disabledAssessmentRow['transmutation_enabled'], FILTER_VALIDATE_BOOLEAN), 'Disabled assessment row remains transmutation-disabled');
expect_same('50.00', $disabledAssessmentRow['transmutation_minimum_percentage'], 'New assessment stores the compatibility minimum');
expect_same('100.00', $disabledAssessmentRow['transmutation_maximum_percentage'], 'New assessment stores the compatibility maximum');
expect_same(null, $disabledAssessmentRow['attendance_session_date'], 'Disabled assessment requires no attendance date');
expect_same(null, $disabledAssessmentRow['attendance_session_code'], 'Disabled assessment requires no attendance code');
[$disabledAssessmentsGetStatus, $disabledAssessmentsGetBody] = integration_http_get_json('/api/faculty/assessments', $facultyAccessToken);
expect_same(200, $disabledAssessmentsGetStatus, 'Faculty can read assessments after a fresh GET');
$disabledAssessmentReadRows = array_values(array_filter(
    $disabledAssessmentsGetBody,
    static fn(array $assessment): bool => (string) ($assessment['id'] ?? '') === $disabledAssessmentId,
));
expect_same(1, count($disabledAssessmentReadRows), 'Fresh assessment GET returns the exact disabled assessment ID');
expect_same((string) $gradeClassId, $disabledAssessmentReadRows[0]['classId'] ?? null, 'Fresh assessment GET returns the disabled assessment under its intended class');
expect_same($gradeCourseCode, $disabledAssessmentReadRows[0]['subjectCode'] ?? null, 'Fresh assessment GET returns the disabled assessment under its actual course');
$misassignedDisabledCount = $pdo->prepare('SELECT COUNT(*) FROM assessments WHERE title = ? AND cs_id = ?');
$misassignedDisabledCount->execute([$disabledAssessmentTitle, $gradeOtherClassId]);
expect_same(0, (int) $misassignedDisabledCount->fetchColumn(), 'Another owned section does not receive the disabled assessment');

$enabledAssessmentTitle = 'Faculty API Enabled Assessment ' . $gradeFixtureSuffix;
$enabledAssessmentPayload = [[
    'title' => $enabledAssessmentTitle,
    'type' => 'Assignment',
    'subjectCode' => $gradeCourseCode,
    'classId' => (string) $gradeClassId,
    'gradingCategoryId' => $gradeQuizCategoryId,
    'gradingPeriod' => 'Final',
    'maxScore' => 40,
    'weight' => 15,
    'dueDate' => '2026-04-15',
    'instructions' => 'Enabled assessment persistence fixture.',
    'status' => 'Active',
    'transmutationEnabled' => true,
    'transmutationMinimumPercentage' => 55,
    'transmutationMaximumPercentage' => 100,
    'attendanceSessionDate' => $gradeSessionDate,
    'attendanceSessionCode' => $gradeSessionCode,
]];
[$enabledAssessmentStatus, $enabledAssessmentBody] = integration_http_json(
    '/api/faculty/assessments',
    $facultyAccessToken,
    $enabledAssessmentPayload,
);
expect_same(200, $enabledAssessmentStatus, 'Faculty can create an enabled assessment with valid attendance linkage');
expect_same(1, count($enabledAssessmentBody['assessments'] ?? []), 'Enabled assessment success response confirms one persisted assessment');
$enabledAssessmentId = (string) ($enabledAssessmentBody['assessments'][0]['id'] ?? '');
expect_true($enabledAssessmentId !== '', 'Enabled assessment success response includes its database ID');
$enabledAssessmentRowStmt = $pdo->prepare(
    'SELECT cs_id, transmutation_enabled, transmutation_minimum_percentage,
            transmutation_maximum_percentage, attendance_session_date, attendance_session_code
       FROM assessments WHERE assessment_id = ?'
);
$enabledAssessmentRowStmt->execute([(int) $enabledAssessmentId]);
$enabledAssessmentRow = $enabledAssessmentRowStmt->fetch(PDO::FETCH_ASSOC);
expect_true(is_array($enabledAssessmentRow), 'Enabled assessment creates a real PostgreSQL assessment row');
expect_same((string) $gradeClassId, (string) $enabledAssessmentRow['cs_id'], 'Enabled assessment row belongs to the intended class-section ID');
expect_same(true, filter_var($enabledAssessmentRow['transmutation_enabled'], FILTER_VALIDATE_BOOLEAN), 'Enabled assessment row preserves enabled transmutation');
expect_same('50.00', $enabledAssessmentRow['transmutation_minimum_percentage'], 'Enabled assessment ignores a legacy minimum override');
expect_same('100.00', $enabledAssessmentRow['transmutation_maximum_percentage'], 'Enabled assessment row preserves its maximum override');
expect_same($gradeSessionDate, $enabledAssessmentRow['attendance_session_date'], 'Enabled assessment row preserves its linked attendance date');
expect_same($gradeSessionCode, $enabledAssessmentRow['attendance_session_code'], 'Enabled assessment row preserves its linked attendance code');
[$enabledAssessmentsGetStatus, $enabledAssessmentsGetBody] = integration_http_get_json('/api/faculty/assessments', $facultyAccessToken);
expect_same(200, $enabledAssessmentsGetStatus, 'Faculty can read enabled assessments after a fresh GET');
$enabledAssessmentReadRows = array_values(array_filter(
    $enabledAssessmentsGetBody,
    static fn(array $assessment): bool => (string) ($assessment['id'] ?? '') === $enabledAssessmentId,
));
expect_same(1, count($enabledAssessmentReadRows), 'Fresh assessment GET returns the exact enabled assessment ID');
expect_same((string) $gradeClassId, $enabledAssessmentReadRows[0]['classId'] ?? null, 'Fresh assessment GET keeps enabled assessment in its intended section');
expect_same(true, $enabledAssessmentReadRows[0]['transmutationEnabled'] ?? null, 'Fresh assessment GET preserves enabled transmutation');
expect_same($gradeSessionDate, $enabledAssessmentReadRows[0]['attendanceSessionDate'] ?? null, 'Fresh assessment GET preserves the attendance date');
expect_same($gradeSessionCode, $enabledAssessmentReadRows[0]['attendanceSessionCode'] ?? null, 'Fresh assessment GET preserves the attendance code');

$enabledEditPayload = $enabledAssessmentPayload;
$enabledEditPayload[0]['id'] = $enabledAssessmentId;
$enabledEditPayload[0]['instructions'] = 'Edited while preserving enabled transmutation.';
[$enabledEditStatus, $enabledEditBody] = integration_http_json(
    '/api/faculty/assessments',
    $facultyAccessToken,
    $enabledEditPayload,
);
expect_same(200, $enabledEditStatus, 'Faculty can update an owned assessment');
expect_same($enabledAssessmentId, $enabledEditBody['assessments'][0]['id'] ?? null, 'Assessment edit response retains the original database ID');
$enabledEditRowStmt = $pdo->prepare(
    'SELECT title, type, grading_period, max_score, weight, due_date, instructions,
            transmutation_enabled, transmutation_minimum_percentage,
            transmutation_maximum_percentage, attendance_session_date, attendance_session_code
       FROM assessments WHERE assessment_id = ?'
);
$enabledEditRowStmt->execute([(int) $enabledAssessmentId]);
$enabledEditRow = $enabledEditRowStmt->fetch(PDO::FETCH_ASSOC);
expect_same($enabledAssessmentTitle, $enabledEditRow['title'] ?? null, 'Assessment edit preserves the unchanged title');
expect_same('Assignment', $enabledEditRow['type'] ?? null, 'Assessment edit preserves the category');
expect_same('Final', $enabledEditRow['grading_period'] ?? null, 'Assessment edit preserves the grading period');
expect_same('40.00', $enabledEditRow['max_score'] ?? null, 'Assessment edit preserves the maximum score');
expect_same('15.00', $enabledEditRow['weight'] ?? null, 'Assessment edit preserves the weight');
expect_same('2026-04-15', $enabledEditRow['due_date'] ?? null, 'Assessment edit preserves the due date');
expect_same('Edited while preserving enabled transmutation.', $enabledEditRow['instructions'] ?? null, 'Assessment edit applies the requested text change');
expect_same(true, filter_var($enabledEditRow['transmutation_enabled'] ?? false, FILTER_VALIDATE_BOOLEAN), 'Assessment edit preserves enabled transmutation');
expect_same('50.00', $enabledEditRow['transmutation_minimum_percentage'] ?? null, 'Assessment edit keeps the fixed minimum');
expect_same('100.00', $enabledEditRow['transmutation_maximum_percentage'] ?? null, 'Assessment edit preserves the maximum override');
expect_same($gradeSessionDate, $enabledEditRow['attendance_session_date'] ?? null, 'Assessment edit preserves linked attendance date');
expect_same($gradeSessionCode, $enabledEditRow['attendance_session_code'] ?? null, 'Assessment edit preserves linked attendance code');
[$enabledEditGetStatus, $enabledEditGetBody] = integration_http_get_json('/api/faculty/assessments', $facultyAccessToken);
expect_same(200, $enabledEditGetStatus, 'Edited assessment remains readable after a fresh GET');
$enabledEditReadRows = array_values(array_filter(
    $enabledEditGetBody,
    static fn(array $assessment): bool => (string) ($assessment['id'] ?? '') === $enabledAssessmentId,
));
expect_same(1, count($enabledEditReadRows), 'Fresh GET returns the edited assessment under its original ID');
expect_same(true, $enabledEditReadRows[0]['transmutationEnabled'] ?? null, 'Fresh GET preserves transmutation through an edit');
expect_same(50.0, (float) ($enabledEditReadRows[0]['transmutationMinimumPercentage'] ?? -1), 'Fresh GET reports the fixed assessment minimum');
expect_same(100.0, (float) ($enabledEditReadRows[0]['transmutationMaximumPercentage'] ?? -1), 'Fresh GET preserves edited assessment maximum');
expect_same($gradeSessionDate, $enabledEditReadRows[0]['attendanceSessionDate'] ?? null, 'Fresh GET preserves linked date through an edit');
expect_same($gradeSessionCode, $enabledEditReadRows[0]['attendanceSessionCode'] ?? null, 'Fresh GET preserves linked code through an edit');

$unownedAssessmentTitle = 'Faculty API Rejected Unowned Assessment ' . $gradeFixtureSuffix;
[$unownedAssessmentStatus, $unownedAssessmentBody] = integration_http_json('/api/faculty/assessments', $facultyAccessToken, [[
    'title' => $unownedAssessmentTitle,
    'type' => 'Quiz',
    'classId' => (string) $unownedGradeClassId,
    'gradingPeriod' => 'Midterm',
    'maxScore' => 10,
    'status' => 'Active',
    'transmutationEnabled' => false,
]]);
expect_same(403, $unownedAssessmentStatus, 'Faculty cannot create an assessment for a class assigned to another Faculty member');
expect_same('error', $unownedAssessmentBody['status'] ?? null, 'Rejected unowned assessment is reported as an error');
$unownedAssessmentCount = $pdo->prepare('SELECT COUNT(*) FROM assessments WHERE title = ?');
$unownedAssessmentCount->execute([$unownedAssessmentTitle]);
expect_same(0, (int) $unownedAssessmentCount->fetchColumn(), 'Rejected unowned assessment creates no database row');

// First-save transition coverage. Existing active assessments remain
// categoryless until the first authoritative configuration is saved, at which
// point exact normalized legacy-type matching must link them atomically.
$transitionFixtureSuffix = bin2hex(random_bytes(4));
$transitionCourseCode = 'GWT' . strtoupper($transitionFixtureSuffix);
$transitionCourseStmt = $pdo->prepare(
    "INSERT INTO courses (course_code, name, units, semester, grading_config)
     VALUES (?, 'Grade Weights Transition Course', 3.0, '1ST', '{}'::jsonb)
     RETURNING course_id"
);
$transitionCourseStmt->execute([$transitionCourseCode]);
$transitionCourseId = (int) $transitionCourseStmt->fetchColumn();
$transitionClassStmt = $pdo->prepare(
    "INSERT INTO class_sections (cs_name, course_id, instructor_user_id, semester, school_year, status)
     VALUES (?, ?, ?, '1st', '2028-2029', 'Active')
     RETURNING cs_id"
);
$transitionClassStmt->execute(['Grade Weights Transition ' . $transitionFixtureSuffix, $transitionCourseId, $userId]);
$transitionClassId = (int) $transitionClassStmt->fetchColumn();
$transitionStudentStmt = $pdo->prepare(
    "INSERT INTO students (student_number, first_name, last_name, bu_email, status)
     VALUES (?, 'Transition', 'Student', ?, 'active')
     RETURNING student_id"
);
$transitionStudentStmt->execute([
    'GWT-' . $transitionFixtureSuffix,
    'gwt-' . $transitionFixtureSuffix . '@bicol-u.edu.ph',
]);
$transitionStudentId = (int) $transitionStudentStmt->fetchColumn();
$transitionEnrollmentStmt = $pdo->prepare(
    "INSERT INTO enrollments (student_id, cs_id, status, date_enrolled)
     VALUES (?, ?, 'Active', CURRENT_DATE)
     RETURNING enrollment_id"
);
$transitionEnrollmentStmt->execute([$transitionStudentId, $transitionClassId]);
$transitionEnrollmentId = (int) $transitionEnrollmentStmt->fetchColumn();
$transitionAssessmentStmt = $pdo->prepare(
    "INSERT INTO assessments (cs_id, title, type, grading_period, max_score, weight, status)
     VALUES (?, ?, ?, 'Midterm', ?, ?, 'Active')
     RETURNING assessment_id"
);
$transitionAssessmentIds = [];
$transitionAssessmentStmt->execute([$transitionClassId, 'Legacy quiz lower ' . $transitionFixtureSuffix, 'quiz', 10, 999]);
$transitionAssessmentIds[] = (int) $transitionAssessmentStmt->fetchColumn();
$transitionAssessmentStmt->execute([$transitionClassId, 'Legacy activity ' . $transitionFixtureSuffix, 'Activity', 10, 1]);
$transitionAssessmentIds[] = (int) $transitionAssessmentStmt->fetchColumn();
$transitionAssessmentStmt->execute([$transitionClassId, 'Legacy quiz upper ' . $transitionFixtureSuffix, 'QUIZ', 20, 2]);
$transitionAssessmentIds[] = (int) $transitionAssessmentStmt->fetchColumn();
$transitionScoreStmt = $pdo->prepare(
    'INSERT INTO assessment_scores (assessment_id, student_id, score, submitted_at, remarks)
     VALUES (?, ?, ?, CURRENT_TIMESTAMP(6), ?)'
);
$transitionScoreStmt->execute([$transitionAssessmentIds[0], $transitionStudentId, 8, 'Legacy transition quiz']);
$transitionScoreStmt->execute([$transitionAssessmentIds[1], $transitionStudentId, 10, 'Legacy transition activity']);
$transitionScoreStmt->execute([$transitionAssessmentIds[2], $transitionStudentId, 16, 'Legacy transition quiz']);
$transitionAuditCountStmt = $pdo->prepare(
    "SELECT COUNT(*)
       FROM audit_events
      WHERE module_code = 'faculty_grading'
        AND action_code = 'grading_config_update'"
);
$transitionAuditCountStmt->execute();
$transitionAuditCountBefore = (int) $transitionAuditCountStmt->fetchColumn();

[$transitionCreateStatus, $transitionCreateBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $transitionCourseId,
    'semester' => '1st',
    'schoolYear' => '2028-2029',
    'categories' => [
        ['name' => 'Quiz', 'weight' => 50, 'sortOrder' => 1],
        ['name' => 'Activity', 'weight' => 50, 'sortOrder' => 2],
    ],
]);
expect_same(201, $transitionCreateStatus, 'First authoritative save maps every active legacy assessment transactionally');
$transitionConfiguration = $transitionCreateBody['configuration'] ?? [];
$transitionConfigId = (int) ($transitionConfiguration['id'] ?? 0);
$transitionConfigVersion = (int) ($transitionConfiguration['version'] ?? 0);
$transitionCategoriesByName = [];
foreach (($transitionConfiguration['categories'] ?? []) as $transitionCategory) {
    $transitionCategoriesByName[(string) ($transitionCategory['name'] ?? '')] = $transitionCategory;
}
$transitionQuizCategoryId = (int) ($transitionCategoriesByName['Quiz']['id'] ?? 0);
$transitionActivityCategoryId = (int) ($transitionCategoriesByName['Activity']['id'] ?? 0);
expect_true($transitionConfigId > 0 && $transitionConfigVersion === 1, 'Successful legacy transition creates version-one configuration');
expect_true($transitionQuizCategoryId > 0 && $transitionActivityCategoryId > 0, 'Successful legacy transition creates stable category IDs');
$transitionLinkedStmt = $pdo->prepare(
    'SELECT assessment_id, type, grading_category_id
       FROM assessments
      WHERE assessment_id IN (?, ?, ?)
      ORDER BY assessment_id'
);
$transitionLinkedStmt->execute($transitionAssessmentIds);
$transitionLinkedRows = $transitionLinkedStmt->fetchAll(PDO::FETCH_ASSOC);
expect_same(3, count($transitionLinkedRows), 'All legacy transition assessments remain present');
expect_same((string) $transitionQuizCategoryId, (string) ($transitionLinkedRows[0]['grading_category_id'] ?? ''), 'Lowercase legacy type maps to the Quiz category');
expect_same((string) $transitionActivityCategoryId, (string) ($transitionLinkedRows[1]['grading_category_id'] ?? ''), 'Legacy Activity type maps to the Activity category');
expect_same((string) $transitionQuizCategoryId, (string) ($transitionLinkedRows[2]['grading_category_id'] ?? ''), 'Uppercase legacy type maps to the Quiz category');
$transitionCategoryTotalStmt = $pdo->prepare(
    'SELECT COALESCE(SUM(weight), 0) FROM grading_categories WHERE config_id = ?'
);
$transitionCategoryTotalStmt->execute([$transitionConfigId]);
expect_same('100.0000', $transitionCategoryTotalStmt->fetchColumn(), 'Transition configuration category weights total exactly 100%');
[$transitionComputeStatus, $transitionComputeBody] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, [
    'classId' => (string) $transitionClassId,
]);
expect_same(200, $transitionComputeStatus, 'Configured grade computation succeeds immediately after legacy transition');
expect_same('computed', $transitionComputeBody['results'][0]['status'] ?? null, 'Immediately transitioned enrollment has a computed grade');

// Change the legacy text after stable linkage exists. Later saves must not
// infer or replace the stable assessment category from that text.
$pdo->prepare('UPDATE assessments SET type = ? WHERE assessment_id = ?')
    ->execute(['Practical', $transitionAssessmentIds[0]]);
[$transitionRenameStatus, $transitionRenameBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $transitionCourseId,
    'semester' => '1st',
    'schoolYear' => '2028-2029',
    'version' => $transitionConfigVersion,
    'categories' => [
        ['id' => $transitionQuizCategoryId, 'name' => 'Quizzes', 'weight' => 50, 'sortOrder' => 1],
        ['id' => $transitionActivityCategoryId, 'name' => 'Activity', 'weight' => 50, 'sortOrder' => 2],
    ],
]);
expect_same(200, $transitionRenameStatus, 'Category rename succeeds after stable transition linkage');
$transitionConfigVersion = (int) ($transitionRenameBody['configuration']['version'] ?? 0);
expect_same(2, $transitionConfigVersion, 'Transition category rename advances configuration version');
$transitionLinkedStmt->execute($transitionAssessmentIds);
$transitionLinkedRowsAfterRename = $transitionLinkedStmt->fetchAll(PDO::FETCH_ASSOC);
expect_same((string) $transitionQuizCategoryId, (string) ($transitionLinkedRowsAfterRename[0]['grading_category_id'] ?? ''), 'Renaming a category preserves the stable Quiz assessment link');
expect_same((string) $transitionActivityCategoryId, (string) ($transitionLinkedRowsAfterRename[1]['grading_category_id'] ?? ''), 'Renaming a category preserves the stable Activity assessment link');
[$transitionComputeAfterRenameStatus] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, [
    'classId' => (string) $transitionClassId,
]);
expect_same(200, $transitionComputeAfterRenameStatus, 'Stable category linkage keeps computation valid after a category rename');

// An unmatched legacy type must reject first-save atomically.
$failedTransitionCourseCode = 'GWF' . strtoupper($transitionFixtureSuffix);
$failedTransitionCourseStmt = $pdo->prepare(
    "INSERT INTO courses (course_code, name, units, semester, grading_config)
     VALUES (?, 'Grade Weights Failed Transition Course', 3.0, '1ST', '{}'::jsonb)
     RETURNING course_id"
);
$failedTransitionCourseStmt->execute([$failedTransitionCourseCode]);
$failedTransitionCourseId = (int) $failedTransitionCourseStmt->fetchColumn();
$failedTransitionClassStmt = $pdo->prepare(
    "INSERT INTO class_sections (cs_name, course_id, instructor_user_id, semester, school_year, status)
     VALUES (?, ?, ?, '1st', '2028-2029', 'Active')
     RETURNING cs_id"
);
$failedTransitionClassStmt->execute(['Grade Weights Failed Transition ' . $transitionFixtureSuffix, $failedTransitionCourseId, $userId]);
$failedTransitionClassId = (int) $failedTransitionClassStmt->fetchColumn();
$failedTransitionAssessmentStmt = $pdo->prepare(
    "INSERT INTO assessments (cs_id, title, type, grading_period, max_score, weight, status)
     VALUES (?, ?, 'Practical', 'Midterm', 10, 1, 'Active')
     RETURNING assessment_id"
);
$failedTransitionAssessmentStmt->execute([$failedTransitionClassId, 'Unmatched Practical ' . $transitionFixtureSuffix]);
$failedTransitionAssessmentId = (int) $failedTransitionAssessmentStmt->fetchColumn();
$transitionAuditCountStmt->execute();
$failedTransitionAuditCountBefore = (int) $transitionAuditCountStmt->fetchColumn();
[$failedTransitionStatus, $failedTransitionBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $failedTransitionCourseId,
    'semester' => '1st',
    'schoolYear' => '2028-2029',
    'categories' => [
        ['name' => 'Laboratory', 'weight' => 50, 'sortOrder' => 1],
        ['name' => 'Activity', 'weight' => 50, 'sortOrder' => 2],
    ],
]);
expect_same(422, $failedTransitionStatus, 'Unmatched legacy type rejects first authoritative save');
expect_same('GRADING_CATEGORY_ASSIGNMENT_REQUIRED', $failedTransitionBody['code'] ?? null, 'Unmatched transition returns the explicit assignment-required code');
expect_same((string) $failedTransitionAssessmentId, (string) ($failedTransitionBody['assessments'][0]['assessmentId'] ?? ''), 'Assignment-required error identifies the unmatched assessment');
expect_same('Practical', $failedTransitionBody['assessments'][0]['legacyType'] ?? null, 'Assignment-required error preserves the legacy assessment type');
$failedTransitionConfigCountStmt = $pdo->prepare('SELECT COUNT(*) FROM grading_configs WHERE course_id = ?');
$failedTransitionConfigCountStmt->execute([$failedTransitionCourseId]);
expect_same(0, (int) $failedTransitionConfigCountStmt->fetchColumn(), 'Failed transition leaves no grading configuration');
$failedTransitionCategoryCountStmt = $pdo->prepare(
    'SELECT COUNT(*)
       FROM grading_categories gc
       JOIN grading_configs g ON g.config_id = gc.config_id
      WHERE g.course_id = ?'
);
$failedTransitionCategoryCountStmt->execute([$failedTransitionCourseId]);
expect_same(0, (int) $failedTransitionCategoryCountStmt->fetchColumn(), 'Failed transition leaves no submitted categories');
$failedTransitionLinkStmt = $pdo->prepare('SELECT grading_category_id FROM assessments WHERE assessment_id = ?');
$failedTransitionLinkStmt->execute([$failedTransitionAssessmentId]);
expect_same(null, $failedTransitionLinkStmt->fetchColumn(), 'Failed transition leaves assessment linkage unchanged');
$transitionAuditCountStmt->execute();
expect_same($failedTransitionAuditCountBefore, (int) $transitionAuditCountStmt->fetchColumn(), 'Failed transition creates no successful configuration audit event');
expect_same('Midterm', $failedTransitionBody['assessments'][0]['gradingPeriod'] ?? null, 'Assignment-required error reports the assessment grading period for the category picker');

// Name linking is tolerant of plurals/case ("Quiz" -> "Quizzes"); anything
// still unmatched can be assigned by hand with assessmentAssignments.
$failedTransitionAssessmentStmt->execute([$failedTransitionClassId, 'Tolerant Quiz ' . $transitionFixtureSuffix]);
$tolerantQuizAssessmentId = (int) $failedTransitionAssessmentStmt->fetchColumn();
$pdo->prepare("UPDATE assessments SET type = 'quiz' WHERE assessment_id = ?")->execute([$tolerantQuizAssessmentId]);
$tolerantCategories = [
    ['name' => 'Laboratory', 'weight' => 50, 'sortOrder' => 1],
    ['name' => 'Quizzes', 'weight' => 50, 'sortOrder' => 2],
];
[$badAssignmentStatus, $badAssignmentBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $failedTransitionCourseId,
    'semester' => '1st',
    'schoolYear' => '2028-2029',
    'categories' => $tolerantCategories,
    'assessmentAssignments' => [['assessmentId' => $failedTransitionAssessmentId, 'categoryName' => 'Not A Category']],
]);
expect_same(422, $badAssignmentStatus, 'A manual assignment to a category that is not in the configuration is rejected');
expect_same('GRADING_ASSESSMENT_ASSIGNMENT_INVALID', $badAssignmentBody['code'] ?? null, 'Invalid manual assignment uses its own error code: ' . json_encode($badAssignmentBody));
[$unassignedStatus, $unassignedBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $failedTransitionCourseId,
    'semester' => '1st',
    'schoolYear' => '2028-2029',
    'categories' => $tolerantCategories,
]);
expect_same(422, $unassignedStatus, 'Without a manual choice the unmatched Practical still blocks the first save');
expect_same(1, count($unassignedBody['assessments'] ?? []), 'Only the Practical is unmatched; "quiz" links to "Quizzes" by name');
[$assignedStatus, $assignedBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $failedTransitionCourseId,
    'semester' => '1st',
    'schoolYear' => '2028-2029',
    'categories' => $tolerantCategories,
    'assessmentAssignments' => [['assessmentId' => $failedTransitionAssessmentId, 'categoryName' => 'laboratory']],
]);
expect_same(201, $assignedStatus, 'First save succeeds (201 Created) once the unmatched assessment is assigned by hand: ' . json_encode($assignedBody));
$assignedCategoryNameStmt = $pdo->prepare(
    'SELECT gc.name FROM assessments a JOIN grading_categories gc ON gc.category_id = a.grading_category_id WHERE a.assessment_id = ?'
);
$assignedCategoryNameStmt->execute([$failedTransitionAssessmentId]);
expect_same('Laboratory', $assignedCategoryNameStmt->fetchColumn(), 'The hand-assigned assessment is linked to the chosen category');
$assignedCategoryNameStmt->execute([$tolerantQuizAssessmentId]);
expect_same('Quizzes', $assignedCategoryNameStmt->fetchColumn(), 'The "quiz" assessment is linked to "Quizzes" by tolerant name matching');

$pdo->beginTransaction();
$transitionAllAssessmentIds = $transitionAssessmentIds;
$transitionAssessmentPlaceholders = implode(',', array_fill(0, count($transitionAllAssessmentIds), '?'));
$pdo->prepare("DELETE FROM assessment_scores WHERE assessment_id IN ({$transitionAssessmentPlaceholders})")
    ->execute($transitionAllAssessmentIds);
$pdo->prepare("DELETE FROM assessments WHERE assessment_id IN ({$transitionAssessmentPlaceholders})")
    ->execute($transitionAllAssessmentIds);
$pdo->prepare('DELETE FROM assessments WHERE assessment_id IN (?, ?)')->execute([$failedTransitionAssessmentId, $tolerantQuizAssessmentId]);
$pdo->prepare('DELETE FROM grading_configs WHERE course_id = ?')->execute([$failedTransitionCourseId]);
$pdo->prepare('DELETE FROM enrollments WHERE enrollment_id = ?')->execute([$transitionEnrollmentId]);
$pdo->prepare('DELETE FROM students WHERE student_id = ?')->execute([$transitionStudentId]);
$pdo->prepare('DELETE FROM grading_configs WHERE config_id = ?')->execute([$transitionConfigId]);
integration_retire_fixture_classes($pdo, [$transitionClassId, $failedTransitionClassId], [$transitionCourseId, $failedTransitionCourseId]);
$pdo->commit();
echo "PASS: Grade-weight legacy transition coverage completed.\n";

// Authoritative grade-weight configuration coverage. This uses a distinct
// course offering so the legacy assessment/transmutation fixtures above remain
// unchanged while the normalized Faculty/course/term/year lifecycle is tested.
$weightFixtureSuffix = bin2hex(random_bytes(4));
$weightCourseCode = 'GW' . strtoupper($weightFixtureSuffix);
$weightCourseStmt = $pdo->prepare(
    "INSERT INTO courses (course_code, name, units, semester, grading_config)
     VALUES (?, 'Grade Weights Integration Course', 3.0, '1ST', '{}'::jsonb)
     RETURNING course_id"
);
$weightCourseStmt->execute([$weightCourseCode]);
$weightCourseId = (int) $weightCourseStmt->fetchColumn();
$weightClassStmt = $pdo->prepare(
    "INSERT INTO class_sections (cs_name, course_id, instructor_user_id, semester, school_year, status)
     VALUES (?, ?, ?, '1st', '2027-2028', 'Active')
     RETURNING cs_id"
);
$weightClassStmt->execute(['Grade Weights Primary ' . $weightFixtureSuffix, $weightCourseId, $userId]);
$weightClassId = (int) $weightClassStmt->fetchColumn();
$weightClassStmt->execute(['Grade Weights Shared ' . $weightFixtureSuffix, $weightCourseId, $userId]);
$weightSharedClassId = (int) $weightClassStmt->fetchColumn();
$weightForeignClassStmt = $pdo->prepare(
    "INSERT INTO class_sections (cs_name, course_id, instructor_user_id, semester, school_year, status)
     VALUES (?, ?, ?, '1st', '2027-2028', 'Active')
     RETURNING cs_id"
);
$weightForeignClassStmt->execute(['Grade Weights Foreign ' . $weightFixtureSuffix, $weightCourseId, $seedFacultyId]);
$weightForeignClassId = (int) $weightForeignClassStmt->fetchColumn();

$weightConfigPath = '/api/faculty/grading-config?' . http_build_query([
    'courseId' => $weightCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
]);
[$weightInitialGetStatus, $weightInitialGetBody] = integration_http_get_json($weightConfigPath, $facultyAccessToken);
expect_same(200, $weightInitialGetStatus, 'Unconfigured Faculty offering returns HTTP 200');
expect_same(null, $weightInitialGetBody['configuration'] ?? null, 'Unconfigured Faculty offering is explicit rather than fabricated');
expect_same('periods', $weightInitialGetBody['defaults']['schemaMode'] ?? null, 'Unconfigured Faculty offering exposes editable period defaults');
expect_same('lecture_laboratory', $weightInitialGetBody['defaults']['componentMode'] ?? null, 'Unconfigured Faculty defaults require separate components');
expect_same(['lecture' => 60, 'laboratory' => 40], $weightInitialGetBody['defaults']['componentWeights'] ?? null, 'Unconfigured Faculty defaults use a 60/40 component ratio');
expect_same(['midterm' => 50, 'final' => 50], $weightInitialGetBody['defaults']['termRatio'] ?? null, 'Unconfigured Faculty defaults use a 50/50 period ratio');
$weightDefaultCategoryRows = static fn(array $categories): array => array_map(
    static fn(array $category): array => [
        $category['name'] ?? null,
        $category['weight'] ?? null,
        $category['component'] ?? null,
        $category['sourceKind'] ?? null,
    ],
    $categories
);
$expectedWeightDefaultCategoryRows = [
    ['Term Exam', 50, 'Lecture', 'assessment'],
    ['Quiz', 20, 'Lecture', 'assessment'],
    ['Outputs', 20, 'Lecture', 'assessment'],
    ['Participation', 10, 'Lecture', 'assessment'],
    ['Practical Exam', 50, 'Laboratory', 'assessment'],
    ['Laboratory Exercises', 30, 'Laboratory', 'assessment'],
    ['Quiz', 10, 'Laboratory', 'assessment'],
    ['Recitation', 10, 'Laboratory', 'assessment'],
];
expect_same($expectedWeightDefaultCategoryRows, $weightDefaultCategoryRows($weightInitialGetBody['defaults']['midtermCategories'] ?? []), 'Unconfigured Faculty Midterm defaults match the supplied component syllabus');
expect_same($expectedWeightDefaultCategoryRows, $weightDefaultCategoryRows($weightInitialGetBody['defaults']['finalCategories'] ?? []), 'Unconfigured Faculty Finals defaults match the supplied component syllabus');

[$weightInvalidRatioStatus] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $weightCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'schemaMode' => 'periods',
    'componentMode' => 'lecture_laboratory',
    'componentWeights' => ['lecture' => 60, 'laboratory' => 40],
    'termRatio' => true,
    'midtermCategories' => [
        ['name' => 'Quiz', 'weight' => 100, 'sortOrder' => 1],
    ],
    'finalCategories' => [
        ['name' => 'Exam', 'weight' => 100, 'sortOrder' => 1],
    ],
]);
expect_same(422, $weightInvalidRatioStatus, 'Period grading save rejects scalar term ratios as validation errors');

[$weightInvalidTotalStatus, $weightInvalidTotalBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $weightCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'categories' => [
        ['name' => 'Short Quiz', 'weight' => 60, 'sortOrder' => 1],
        ['name' => 'Exam', 'weight' => 30, 'sortOrder' => 2],
    ],
]);
expect_same(422, $weightInvalidTotalStatus, 'Grade-weight save rejects totals other than exactly 100%');
expect_same('error', $weightInvalidTotalBody['status'] ?? null, 'Invalid grade-weight total returns a structured error');

[$weightInvalidNameStatus] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $weightCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'categories' => [
        ['name' => '', 'weight' => 60, 'sortOrder' => 1],
        ['name' => 'Exam', 'weight' => 40, 'sortOrder' => 2],
    ],
]);
expect_same(422, $weightInvalidNameStatus, 'Grade-weight save rejects blank category names');

[$weightCreateStatus, $weightCreateBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $weightCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'categories' => [
        ['name' => 'Quiz', 'weight' => 60, 'sortOrder' => 1],
        ['name' => 'Exam', 'weight' => 40, 'sortOrder' => 2],
    ],
]);
expect_same(201, $weightCreateStatus, 'Faculty can create an authoritative grade-weight configuration');
$weightConfiguration = $weightCreateBody['configuration'] ?? [];
$weightConfigId = (int) ($weightConfiguration['id'] ?? 0);
$weightConfigVersion = (int) ($weightConfiguration['version'] ?? 0);
$weightCategoriesByName = [];
foreach (($weightConfiguration['categories'] ?? []) as $weightCategory) {
    $weightCategoriesByName[(string) ($weightCategory['name'] ?? '')] = $weightCategory;
}
$weightQuizCategoryId = (int) ($weightCategoriesByName['Quiz']['id'] ?? 0);
$weightExamCategoryId = (int) ($weightCategoriesByName['Exam']['id'] ?? 0);
expect_true($weightConfigId > 0 && $weightConfigVersion === 1, 'Created grade-weight configuration has a stable ID and initial version');
expect_true($weightQuizCategoryId > 0 && $weightExamCategoryId > 0, 'Created grade-weight categories have stable database IDs');

[$weightSharedGetStatus, $weightSharedGetBody] = integration_http_get_json($weightConfigPath, $facultyAccessToken);
expect_same(200, $weightSharedGetStatus, 'Second section reads the Faculty/course/term/year configuration');
expect_same((string) $weightConfigId, (string) ($weightSharedGetBody['configuration']['id'] ?? ''), 'Sections under one Faculty/course/term/year share one configuration');

[$weightForeignGetStatus, $weightForeignGetBody] = integration_http_get_json($weightConfigPath, $seedFacultyAccessToken);
expect_same(200, $weightForeignGetStatus, 'A different Faculty can inspect its own unconfigured offering');
expect_same(null, $weightForeignGetBody['configuration'] ?? null, 'Configuration ownership is scoped to Faculty as well as course and term');
[$weightForeignCreateStatus, $weightForeignCreateBody] = integration_http_put_json('/api/faculty/grading-config', $seedFacultyAccessToken, [
    'courseId' => $weightCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'categories' => [
        ['name' => 'Quiz', 'weight' => 20, 'sortOrder' => 1],
        ['name' => 'Exam', 'weight' => 80, 'sortOrder' => 2],
    ],
]);
expect_same(201, $weightForeignCreateStatus, 'A different Faculty can create its own same-course configuration');
expect_true(
    (string) ($weightForeignCreateBody['configuration']['id'] ?? '') !== (string) $weightConfigId,
    'Different Faculty ownership creates a distinct configuration'
);

[$weightStaleStatus, $weightStaleBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $weightCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'version' => 999,
    'categories' => [
        ['id' => $weightQuizCategoryId, 'name' => 'Quiz', 'weight' => 60, 'sortOrder' => 1],
        ['id' => $weightExamCategoryId, 'name' => 'Exam', 'weight' => 40, 'sortOrder' => 2],
    ],
]);
expect_same(409, $weightStaleStatus, 'Grade-weight save rejects a stale configuration version');
expect_same('GRADING_CONFIGURATION_VERSION_CONFLICT', $weightStaleBody['code'] ?? null, 'Stale grade-weight save returns the version conflict code');

[$weightRenameStatus, $weightRenameBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $weightCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'version' => $weightConfigVersion,
    'categories' => [
        ['id' => $weightQuizCategoryId, 'name' => 'Short Quiz', 'weight' => 60, 'sortOrder' => 1],
        ['id' => $weightExamCategoryId, 'name' => 'Exam', 'weight' => 40, 'sortOrder' => 2],
    ],
]);
expect_same(200, $weightRenameStatus, 'Faculty can rename an unused grading category');
$weightConfigVersion = (int) ($weightRenameBody['configuration']['version'] ?? 0);
expect_same(2, $weightConfigVersion, 'Renaming a category advances the configuration version');

[$weightReorderStatus, $weightReorderBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $weightCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'version' => $weightConfigVersion,
    'categories' => [
        ['id' => $weightExamCategoryId, 'name' => 'Exam', 'weight' => 40, 'sortOrder' => 1],
        ['id' => $weightQuizCategoryId, 'name' => 'Short Quiz', 'weight' => 60, 'sortOrder' => 2],
    ],
]);
expect_same(200, $weightReorderStatus, 'Faculty can reorder existing grading categories');
$weightConfigVersion = (int) ($weightReorderBody['configuration']['version'] ?? 0);
expect_same(3, $weightConfigVersion, 'Reordering advances the configuration version');

$weightStudentStmt = $pdo->prepare(
    "INSERT INTO students (student_number, first_name, last_name, bu_email, status)
     VALUES (?, ?, 'Fixture', ?, 'active')
     RETURNING student_id"
);
$weightStudentStmt->execute(['GW-' . $weightFixtureSuffix . '-A', 'Weights A', 'weights-a-' . $weightFixtureSuffix . '@bicol-u.edu.ph']);
$weightStudentA = (int) $weightStudentStmt->fetchColumn();
$weightStudentStmt->execute(['GW-' . $weightFixtureSuffix . '-B', 'Weights B', 'weights-b-' . $weightFixtureSuffix . '@bicol-u.edu.ph']);
$weightStudentB = (int) $weightStudentStmt->fetchColumn();
$weightEnrollmentStmt = $pdo->prepare(
    "INSERT INTO enrollments (student_id, cs_id, status, date_enrolled)
     VALUES (?, ?, 'Active', CURRENT_DATE)
     RETURNING enrollment_id"
);
$weightEnrollmentStmt->execute([$weightStudentA, $weightClassId]);
$weightEnrollmentA = (int) $weightEnrollmentStmt->fetchColumn();
$weightEnrollmentStmt->execute([$weightStudentB, $weightSharedClassId]);
$weightEnrollmentB = (int) $weightEnrollmentStmt->fetchColumn();

[$weightMissingCategoryStatus, $weightMissingCategoryBody] = integration_http_json('/api/faculty/assessments', $facultyAccessToken, [[
    'title' => 'Rejected Missing Stable Category ' . $weightFixtureSuffix,
    'type' => 'Legacy Type',
    'classId' => (string) $weightClassId,
    'gradingPeriod' => 'Midterm',
    'maxScore' => 10,
    'status' => 'Active',
    'transmutationEnabled' => false,
]]);
expect_same(422, $weightMissingCategoryStatus, 'Saved configuration rejects an assessment without a stable category');
expect_same('error', $weightMissingCategoryBody['status'] ?? null, 'Missing stable assessment category returns a structured error');

[$weightApiAssessmentStatus, $weightApiAssessmentBody] = integration_http_json('/api/faculty/assessments', $facultyAccessToken, [[
    'title' => 'Authoritative Quiz API ' . $weightFixtureSuffix,
    'type' => 'Quiz',
    'classId' => (string) $weightClassId,
    'gradingCategoryId' => (string) $weightQuizCategoryId,
    'gradingPeriod' => 'Midterm',
    'maxScore' => 10,
    'weight' => 1,
    'status' => 'Active',
    'transmutationEnabled' => false,
]]);
expect_same(200, $weightApiAssessmentStatus, 'Assessment save accepts a stable category from the authoritative configuration');
$weightApiAssessmentId = (int) ($weightApiAssessmentBody['assessments'][0]['id'] ?? 0);
expect_true($weightApiAssessmentId > 0, 'Category-linked assessment save returns a database ID');

$weightAssessmentStmt = $pdo->prepare(
    "INSERT INTO assessments
        (cs_id, title, type, grading_category_id, grading_period, max_score, weight, status)
     VALUES (?, ?, ?, ?, 'Midterm', ?, ?, 'Active')
     RETURNING assessment_id"
);
$weightAssessmentStmt->execute([$weightClassId, 'Authoritative Quiz Points ' . $weightFixtureSuffix, 'Quiz', $weightQuizCategoryId, 20, 999]);
$weightQuizTwoId = (int) $weightAssessmentStmt->fetchColumn();
$weightAssessmentStmt->execute([$weightClassId, 'Authoritative Exam Points ' . $weightFixtureSuffix, 'Exam', $weightExamCategoryId, 10, 2]);
$weightExamId = (int) $weightAssessmentStmt->fetchColumn();
$weightAssessmentStmt->execute([$weightClassId, 'Legacy Categoryless Assessment ' . $weightFixtureSuffix, 'Legacy', null, 5, 1]);
$weightLegacyAssessmentId = (int) $weightAssessmentStmt->fetchColumn();
$weightAssessmentStmt->execute([$weightSharedClassId, 'Shared Section Quiz ' . $weightFixtureSuffix, 'Quiz', $weightQuizCategoryId, 10, 1]);
$weightSharedAssessmentId = (int) $weightAssessmentStmt->fetchColumn();
$weightFinalAssessmentStmt = $pdo->prepare(
    "INSERT INTO assessments
        (cs_id, title, type, grading_category_id, grading_period, max_score, weight, status)
     VALUES (?, ?, ?, ?, 'Final', ?, ?, 'Active')
     RETURNING assessment_id"
);
$weightFinalAssessmentStmt->execute([$weightSharedClassId, 'Shared Section Final Quiz ' . $weightFixtureSuffix, 'Quiz', $weightQuizCategoryId, 10, 1]);
$weightLegacyFinalAssessmentId = (int) $weightFinalAssessmentStmt->fetchColumn();
$weightScoreStmt = $pdo->prepare(
    'INSERT INTO assessment_scores (assessment_id, student_id, score, submitted_at, remarks)
     VALUES (?, ?, ?, CURRENT_TIMESTAMP(6), ?)'
);
$weightScoreStmt->execute([$weightApiAssessmentId, $weightStudentA, 8, 'Authoritative category ratio fixture']);
$weightScoreStmt->execute([$weightQuizTwoId, $weightStudentA, 16, 'Assessment weight must be ignored']);
$weightScoreStmt->execute([$weightExamId, $weightStudentA, 5, 'Authoritative exam ratio fixture']);
$weightScoreStmt->execute([$weightSharedAssessmentId, $weightStudentB, 5, 'Shared configuration fixture']);

[$weightInvalidComputeStatus, $weightInvalidComputeBody] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, [
    'classId' => (string) $weightClassId,
]);
expect_same(422, $weightInvalidComputeStatus, 'Grade computation rejects an active assessment without a valid category');
expect_same('GRADING_ASSESSMENT_CATEGORY_INVALID', $weightInvalidComputeBody['code'] ?? null, 'Invalid assessment category computation error is explicit');
$pdo->prepare("UPDATE assessments SET status = 'Archived' WHERE assessment_id = ?")->execute([$weightLegacyAssessmentId]);

[$weightComputeStatus, $weightComputeBody] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, [
    'classId' => (string) $weightClassId,
]);
expect_same(200, $weightComputeStatus, 'Authoritative grade computation returns HTTP 200');
$weightPrimaryResult = null;
foreach (($weightComputeBody['results'] ?? []) as $weightResult) {
    if ((string) ($weightResult['enrollmentId'] ?? '') === (string) $weightEnrollmentA) {
        $weightPrimaryResult = $weightResult;
        break;
    }
}
expect_same('computed', $weightPrimaryResult['status'] ?? null, 'Authoritative category computation returns a computed enrollment result');
expect_same(68.0, (float) ($weightPrimaryResult['percentage'] ?? -1), 'Authoritative grade uses category point ratios and ignores assessment weights');
expect_same('authoritative_categories', $weightPrimaryResult['breakdown']['calculationMode'] ?? null, 'Authoritative grade response identifies the category calculation mode');

[$weightSharedComputeStatus, $weightSharedComputeBody] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, [
    'classId' => (string) $weightSharedClassId,
]);
expect_same(200, $weightSharedComputeStatus, 'Shared-section authoritative grade computation returns HTTP 200');
$weightSharedResult = $weightSharedComputeBody['results'][0] ?? [];
expect_same(30.0, (float) ($weightSharedResult['percentage'] ?? -1), 'Second section reuses the same Faculty/course/term/year category configuration');

[$weightAssessmentsGetStatus, $weightAssessmentsGetBody] = integration_http_get_json('/api/faculty/assessments', $facultyAccessToken);
expect_same(200, $weightAssessmentsGetStatus, 'Assessment GET remains available after category linkage');
$weightApiRead = array_values(array_filter(
    $weightAssessmentsGetBody,
    static fn(array $assessment): bool => (string) ($assessment['id'] ?? '') === (string) $weightApiAssessmentId,
));
expect_same((string) $weightQuizCategoryId, $weightApiRead[0]['gradingCategoryId'] ?? null, 'Assessment GET returns the stable grading category ID');

[$weightDeleteInUseStatus, $weightDeleteInUseBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $weightCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'version' => $weightConfigVersion,
    'categories' => [
        ['id' => $weightQuizCategoryId, 'name' => 'Short Quiz', 'weight' => 100, 'sortOrder' => 1],
    ],
]);
expect_same(409, $weightDeleteInUseStatus, 'Grade-weight save blocks deletion of a category referenced by an assessment');
expect_same('GRADING_CATEGORY_IN_USE', $weightDeleteInUseBody['code'] ?? null, 'In-use category deletion returns the conflict code');

[$weightConversionRequiredStatus, $weightConversionRequiredBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $weightCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'version' => $weightConfigVersion,
    'schemaMode' => 'periods',
    'componentMode' => 'lecture_laboratory',
    'componentWeights' => ['lecture' => 60, 'laboratory' => 40],
    'termRatio' => ['midterm' => 40, 'final' => 60],
    'midtermCategories' => [
        ['id' => $weightQuizCategoryId, 'name' => 'Short Quiz', 'weight' => 25, 'sortOrder' => 1, 'component' => 'Lecture'],
        ['id' => $weightExamCategoryId, 'name' => 'Exam', 'weight' => 75, 'sortOrder' => 2, 'component' => 'Lecture'],
        ['name' => 'Laboratory Exercises', 'weight' => 100, 'sortOrder' => 1, 'component' => 'Laboratory'],
    ],
    'finalCategories' => [
        ['id' => $weightQuizCategoryId, 'name' => 'Final Quiz', 'weight' => 20, 'sortOrder' => 1, 'component' => 'Lecture'],
        ['id' => $weightExamCategoryId, 'name' => 'Final Exam', 'weight' => 80, 'sortOrder' => 2, 'component' => 'Lecture'],
        ['name' => 'Laboratory Exercises', 'weight' => 100, 'sortOrder' => 1, 'component' => 'Laboratory'],
    ],
]);
expect_same(409, $weightConversionRequiredStatus, 'Overall-to-period conversion requires an explicit flag');
expect_same('GRADING_PERIOD_CONVERSION_REQUIRED', $weightConversionRequiredBody['code'] ?? null, 'Missing conversion flag returns the explicit conversion code');

$pdo->prepare("UPDATE assessments SET status = 'Active' WHERE assessment_id = ?")->execute([$weightLegacyAssessmentId]);
$weightCategorylessConversionBeforeConfigStmt = $pdo->prepare(
    'SELECT schema_mode, version FROM grading_configs WHERE config_id = ?'
);
$weightCategorylessConversionBeforeConfigStmt->execute([$weightConfigId]);
$weightCategorylessConversionBeforeConfig = $weightCategorylessConversionBeforeConfigStmt->fetch(PDO::FETCH_ASSOC);
$weightCategorylessConversionBeforeGradeStmt = $pdo->prepare(
    'SELECT final_percentage FROM enrollments WHERE enrollment_id = ?'
);
$weightCategorylessConversionBeforeGradeStmt->execute([$weightEnrollmentA]);
$weightCategorylessConversionBeforeGrade = $weightCategorylessConversionBeforeGradeStmt->fetchColumn();
[$weightCategorylessConversionStatus, $weightCategorylessConversionBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $weightCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'version' => $weightConfigVersion,
    'schemaMode' => 'periods',
    'componentMode' => 'lecture_laboratory',
    'componentWeights' => ['lecture' => 60, 'laboratory' => 40],
    'convertToLectureLaboratory' => true,
    'convertFromOverall' => true,
    'termRatio' => ['midterm' => 40, 'final' => 60],
    'midtermCategories' => [
        ['id' => $weightQuizCategoryId, 'name' => 'Short Quiz', 'weight' => 25, 'sortOrder' => 1, 'component' => 'Lecture'],
        ['id' => $weightExamCategoryId, 'name' => 'Exam', 'weight' => 75, 'sortOrder' => 2, 'component' => 'Lecture'],
        ['name' => 'Laboratory Exercises', 'weight' => 100, 'sortOrder' => 1, 'component' => 'Laboratory'],
    ],
    'finalCategories' => [
        ['id' => $weightQuizCategoryId, 'name' => 'Final Quiz', 'weight' => 20, 'sortOrder' => 1, 'component' => 'Lecture'],
        ['id' => $weightExamCategoryId, 'name' => 'Final Exam', 'weight' => 80, 'sortOrder' => 2, 'component' => 'Lecture'],
        ['name' => 'Laboratory Exercises', 'weight' => 100, 'sortOrder' => 1, 'component' => 'Laboratory'],
    ],
]);
expect_same(422, $weightCategorylessConversionStatus, 'Conversion rejects an active categoryless assessment');
expect_same('GRADING_COMPONENT_MAPPING_REQUIRED', $weightCategorylessConversionBody['code'] ?? null, 'Active categoryless grouped conversion requires a component mapping');
$weightCategorylessMappings = array_values(array_filter(
    $weightCategorylessConversionBody['assessments'] ?? [],
    static fn(array $assessment): bool => (int) ($assessment['assessmentId'] ?? 0) === $weightLegacyAssessmentId
));
expect_same(1, count($weightCategorylessMappings), 'Component-mapping details identify the active categoryless assessment');
expect_same('Midterm', $weightCategorylessMappings[0]['gradingPeriod'] ?? null, 'Component-mapping details preserve the assessment period');
expect_same('no_matching_category', $weightCategorylessMappings[0]['mappingReason'] ?? null, 'Component-mapping details explain why the legacy assessment needs a faculty choice');
$weightCategorylessConversionAfterConfigStmt = $pdo->prepare(
    'SELECT schema_mode, version FROM grading_configs WHERE config_id = ?'
);
$weightCategorylessConversionAfterConfigStmt->execute([$weightConfigId]);
$weightCategorylessConversionAfterConfig = $weightCategorylessConversionAfterConfigStmt->fetch(PDO::FETCH_ASSOC);
expect_same($weightCategorylessConversionBeforeConfig, $weightCategorylessConversionAfterConfig, 'Rejected categoryless conversion preserves configuration mode and version');
$weightCategorylessConversionAfterGradeStmt = $pdo->prepare(
    'SELECT final_percentage FROM enrollments WHERE enrollment_id = ?'
);
$weightCategorylessConversionAfterGradeStmt->execute([$weightEnrollmentA]);
expect_same((string) $weightCategorylessConversionBeforeGrade, (string) $weightCategorylessConversionAfterGradeStmt->fetchColumn(), 'Rejected categoryless conversion preserves the prior persisted grade');
$weightCategorylessRefStmt = $pdo->prepare('SELECT grading_category_id FROM assessments WHERE assessment_id = ?');
$weightCategorylessRefStmt->execute([$weightLegacyAssessmentId]);
expect_same(null, $weightCategorylessRefStmt->fetchColumn(), 'Rejected categoryless conversion does not invent an assessment category reference');
$pdo->prepare("UPDATE assessments SET status = 'Archived' WHERE assessment_id = ?")->execute([$weightLegacyAssessmentId]);

$weightConversionMissingMappingBeforeStmt = $pdo->prepare('SELECT grading_category_id FROM assessments WHERE assessment_id = ?');
$weightConversionMissingMappingBeforeStmt->execute([$weightLegacyFinalAssessmentId]);
$weightConversionMissingMappingBefore = $weightConversionMissingMappingBeforeStmt->fetchColumn();
[$weightMissingMappingStatus, $weightMissingMappingBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $weightCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'version' => $weightConfigVersion,
    'schemaMode' => 'periods',
    'componentMode' => 'lecture_laboratory',
    'componentWeights' => ['lecture' => 60, 'laboratory' => 40],
    'convertToLectureLaboratory' => true,
    'convertFromOverall' => true,
    'termRatio' => ['midterm' => 40, 'final' => 60],
    'midtermCategories' => [
        ['id' => $weightQuizCategoryId, 'name' => 'Short Quiz', 'weight' => 25, 'sortOrder' => 1, 'component' => 'Lecture'],
        ['id' => $weightExamCategoryId, 'name' => 'Exam', 'weight' => 75, 'sortOrder' => 2, 'component' => 'Lecture'],
        ['name' => 'Laboratory Exercises', 'weight' => 100, 'sortOrder' => 1, 'component' => 'Laboratory'],
    ],
    'finalCategories' => [
        ['name' => 'Final Quiz', 'weight' => 20, 'sortOrder' => 1, 'component' => 'Lecture'],
        ['id' => $weightExamCategoryId, 'name' => 'Final Exam', 'weight' => 80, 'sortOrder' => 2, 'component' => 'Lecture'],
        ['name' => 'Laboratory Exercises', 'weight' => 100, 'sortOrder' => 1, 'component' => 'Laboratory'],
    ],
]);
expect_same(422, $weightMissingMappingStatus, 'Conversion rejects an existing assessment reference without a component membership');
expect_same('GRADING_COMPONENT_MAPPING_REQUIRED', $weightMissingMappingBody['code'] ?? null, 'Missing component membership returns the explicit grouped mapping error');
$weightMissingComponentMappings = array_values(array_filter(
    $weightMissingMappingBody['assessments'] ?? [],
    static fn(array $assessment): bool => (int) ($assessment['assessmentId'] ?? 0) === $weightLegacyFinalAssessmentId
));
expect_same(1, count($weightMissingComponentMappings), 'Grouped mapping details identify the existing Finals assessment');
expect_same('category_component_missing', $weightMissingComponentMappings[0]['mappingReason'] ?? null, 'Grouped mapping details identify the missing Lecture/Laboratory membership');
$weightConversionMissingMappingAfterStmt = $pdo->prepare('SELECT grading_category_id FROM assessments WHERE assessment_id = ?');
$weightConversionMissingMappingAfterStmt->execute([$weightLegacyFinalAssessmentId]);
expect_same((string) $weightConversionMissingMappingBefore, (string) $weightConversionMissingMappingAfterStmt->fetchColumn(), 'Rejected conversion preserves the existing assessment category reference');

[$weightConversionStatus, $weightConversionBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, [
    'courseId' => $weightCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'version' => $weightConfigVersion,
    'schemaMode' => 'periods',
    'componentMode' => 'lecture_laboratory',
    'componentWeights' => ['lecture' => 60, 'laboratory' => 40],
    'convertToLectureLaboratory' => true,
    'convertFromOverall' => true,
    'termRatio' => ['midterm' => 40, 'final' => 60],
    'midtermCategories' => [
        ['id' => $weightQuizCategoryId, 'name' => 'Short Quiz', 'weight' => 25, 'sortOrder' => 1, 'component' => 'Lecture'],
        ['id' => $weightExamCategoryId, 'name' => 'Exam', 'weight' => 75, 'sortOrder' => 2, 'component' => 'Lecture'],
        ['name' => 'Laboratory Exercises', 'weight' => 100, 'sortOrder' => 1, 'component' => 'Laboratory'],
    ],
    'finalCategories' => [
        ['id' => $weightQuizCategoryId, 'name' => 'Final Quiz', 'weight' => 20, 'sortOrder' => 1, 'component' => 'Lecture'],
        ['id' => $weightExamCategoryId, 'name' => 'Final Exam', 'weight' => 80, 'sortOrder' => 2, 'component' => 'Lecture'],
        ['name' => 'Laboratory Exercises', 'weight' => 100, 'sortOrder' => 1, 'component' => 'Laboratory'],
    ],
]);
expect_same(200, $weightConversionStatus, 'Overall-to-period conversion succeeds when explicitly confirmed');
expect_same('periods', $weightConversionBody['configuration']['schemaMode'] ?? null, 'Converted configuration reports period mode');
expect_same('lecture_laboratory', $weightConversionBody['configuration']['componentMode'] ?? null, 'Converted period configuration uses the mandatory grouped structure');
expect_same(40, $weightConversionBody['configuration']['termRatio']['midterm'] ?? null, 'Converted configuration preserves the requested Midterm ratio');
$weightConvertedMidtermCategories = $weightConversionBody['configuration']['midtermCategories'] ?? [];
$weightConvertedFinalCategories = $weightConversionBody['configuration']['finalCategories'] ?? [];
$weightConvertedQuiz = array_values(array_filter($weightConvertedMidtermCategories, static fn(array $category): bool => (int) ($category['id'] ?? 0) === $weightQuizCategoryId));
$weightConvertedFinalQuiz = array_values(array_filter($weightConvertedFinalCategories, static fn(array $category): bool => (int) ($category['id'] ?? 0) === $weightQuizCategoryId));
expect_same(3, count($weightConvertedMidtermCategories), 'Converted Midterm includes both required component lists');
expect_same(3, count($weightConvertedFinalCategories), 'Converted Finals includes both required component lists');
expect_same(1, count($weightConvertedQuiz), 'Conversion preserves the existing Midterm category reference');
expect_same(25.0, (float) ($weightConvertedQuiz[0]['weight'] ?? -1), 'Conversion preserves the existing category weight within its assigned component');
expect_same('Lecture', $weightConvertedQuiz[0]['component'] ?? null, 'Conversion reports the explicit component assignment');
expect_same(1, count($weightConvertedFinalQuiz), 'Conversion preserves the existing Finals category reference');
expect_same('Final Quiz', $weightConvertedFinalQuiz[0]['name'] ?? null, 'Legacy Finals category keeps its converted name');
expect_same(20.0, (float) ($weightConvertedFinalQuiz[0]['weight'] ?? -1), 'Conversion preserves the existing Finals category weight');
$weightConfigVersion = (int) ($weightConversionBody['configuration']['version'] ?? 0);

$lockPdo = create_pdo([
    'db' => [
        'host' => $host,
        'port' => $port,
        'name' => $name,
        'user' => $user,
        'pass' => $pass,
    ],
]);
$lockPdo->beginTransaction();
$lockConfigStmt = $lockPdo->prepare('SELECT config_id FROM grading_configs WHERE config_id = ? FOR UPDATE');
$lockConfigStmt->execute([$weightConfigId]);
$lockSocket = integration_http_async_json('/api/faculty/assessments', $facultyAccessToken, [[
    'title' => 'Concurrent Period Assessment ' . $weightFixtureSuffix,
    'type' => 'Quiz',
    'classId' => (string) $weightClassId,
    'gradingCategoryId' => (string) $weightQuizCategoryId,
    'gradingPeriod' => 'Midterm',
    'maxScore' => 10,
    'weight' => 1,
    'status' => 'Active',
    'transmutationEnabled' => false,
]]);
$lockObserved = true;
for ($lockAttempt = 0; $lockAttempt < 50; $lockAttempt++) {
    $readSockets = [$lockSocket];
    $writeSockets = null;
    $exceptionSockets = null;
    $readySockets = @stream_select($readSockets, $writeSockets, $exceptionSockets, 0, 20000);
    if ($readySockets === false || $readySockets > 0) {
        $lockObserved = false;
        break;
    }
}
$lockPdo->commit();
[$weightConcurrentAssessmentStatus, $weightConcurrentAssessmentBody] = integration_http_async_read($lockSocket);
expect_true($lockObserved, 'Assessment save waits on the locked existing grading configuration');
expect_same(200, $weightConcurrentAssessmentStatus, 'Assessment save completes after the grading configuration lock is released');
$weightConcurrentAssessmentId = (int) ($weightConcurrentAssessmentBody['assessments'][0]['id'] ?? 0);
expect_true($weightConcurrentAssessmentId > 0, 'Concurrent period assessment save returns a database ID');

// GRD-002 period date-range and attendance computation coverage. Keep this
// offering separate from the conversion fixture above so an overall-mode
// regression remains observable independently of the new period path.
$periodFixtureSuffix = bin2hex(random_bytes(4));
$periodCourseCode = 'PD' . strtoupper($periodFixtureSuffix);
$periodCourseStmt = $pdo->prepare(
    "INSERT INTO courses (course_code, name, units, semester, grading_config)
     VALUES (?, 'Period Dates Integration Course', 3.0, '1ST', '{}'::jsonb)
     RETURNING course_id"
);
$periodCourseStmt->execute([$periodCourseCode]);
$periodCourseId = (int) $periodCourseStmt->fetchColumn();
$periodClassStmt = $pdo->prepare(
    "INSERT INTO class_sections (cs_name, course_id, instructor_user_id, semester, school_year, status)
     VALUES (?, ?, ?, '1st', '2027-2028', 'Active')
     RETURNING cs_id"
);
$periodClassStmt->execute(['Period Dates ' . $periodFixtureSuffix, $periodCourseId, $userId]);
$periodClassId = (int) $periodClassStmt->fetchColumn();

$periodDatePayload = [
    'midtermStartDate' => '2027-08-15',
    'midtermEndDate' => '2027-09-30',
    'finalStartDate' => '2027-10-15',
    'finalEndDate' => '2027-12-01',
];
$periodDateRangesPayload = [
    'attendanceDateRanges' => [
        'midterm' => [
            'startDate' => $periodDatePayload['midtermStartDate'],
            'endDate' => $periodDatePayload['midtermEndDate'],
        ],
        'final' => [
            'startDate' => $periodDatePayload['finalStartDate'],
            'endDate' => $periodDatePayload['finalEndDate'],
        ],
    ],
];
$periodCreatePayload = array_merge([
    'courseId' => $periodCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'schemaMode' => 'periods',
    'componentMode' => 'lecture_laboratory',
    'componentWeights' => ['lecture' => 50, 'laboratory' => 50],
    'termRatio' => ['midterm' => 40, 'final' => 60],
    'midtermCategories' => [
        ['name' => 'Quiz', 'weight' => 100, 'sortOrder' => 1, 'component' => 'Lecture'],
        ['name' => 'Attendance', 'weight' => 100, 'sortOrder' => 1, 'sourceKind' => 'attendance', 'component' => 'Laboratory'],
    ],
    'finalCategories' => [
        ['name' => 'Exam', 'weight' => 100, 'sortOrder' => 1, 'component' => 'Lecture'],
        ['name' => 'Attendance', 'weight' => 100, 'sortOrder' => 1, 'sourceKind' => 'attendance', 'component' => 'Laboratory'],
    ],
], $periodDateRangesPayload);
[$periodCreateStatus, $periodCreateBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, $periodCreatePayload);
expect_same(201, $periodCreateStatus, 'Period offering accepts inclusive attendance date ranges on first save');
$periodConfiguration = $periodCreateBody['configuration'] ?? [];
$periodConfigId = (int) ($periodConfiguration['id'] ?? 0);
$periodConfigVersion = (int) ($periodConfiguration['version'] ?? 0);
expect_true($periodConfigId > 0 && $periodConfigVersion === 1, 'Period date configuration has an authoritative ID and version');
expect_same($periodCreatePayload['componentMode'], $periodConfiguration['componentMode'] ?? null, 'Period fixture persists its grouped component mode');
expect_same($periodCreatePayload['componentWeights'], $periodConfiguration['componentWeights'] ?? null, 'Period fixture persists its standalone grouped component weights');
$periodConfigDatesStmt = $pdo->prepare(
    'SELECT midterm_start_date, midterm_end_date, final_start_date, final_end_date FROM grading_configs WHERE config_id = ?'
);
$periodConfigDatesStmt->execute([$periodConfigId]);
$periodConfigDates = $periodConfigDatesStmt->fetch(PDO::FETCH_ASSOC);
expect_same(
    [$periodDatePayload['midtermStartDate'], $periodDatePayload['midtermEndDate'], $periodDatePayload['finalStartDate'], $periodDatePayload['finalEndDate']],
    [
        (string) ($periodConfigDates['midterm_start_date'] ?? ''),
        (string) ($periodConfigDates['midterm_end_date'] ?? ''),
        (string) ($periodConfigDates['final_start_date'] ?? ''),
        (string) ($periodConfigDates['final_end_date'] ?? ''),
    ],
    'Period date ranges persist in the PostgreSQL configuration row'
);
foreach (['midterm', 'final'] as $periodKey) {
    $expectedStart = $periodDatePayload[$periodKey . 'StartDate'];
    $expectedEnd = $periodDatePayload[$periodKey . 'EndDate'];
    expect_same($expectedStart, integration_period_date($periodConfiguration, ucfirst($periodKey), 'start'), ucfirst($periodKey) . ' start date round-trips through the save response');
    expect_same($expectedEnd, integration_period_date($periodConfiguration, ucfirst($periodKey), 'end'), ucfirst($periodKey) . ' end date round-trips through the save response');
}
$periodMidtermCategories = [];
foreach (($periodConfiguration['midtermCategories'] ?? []) as $category) {
    $periodMidtermCategories[(string) ($category['name'] ?? '')] = $category;
}
$periodFinalCategories = [];
foreach (($periodConfiguration['finalCategories'] ?? []) as $category) {
    $periodFinalCategories[(string) ($category['name'] ?? '')] = $category;
}
$periodMidtermQuizId = (int) ($periodMidtermCategories['Quiz']['id'] ?? 0);
$periodMidtermAttendanceId = (int) ($periodMidtermCategories['Attendance']['id'] ?? 0);
$periodFinalExamId = (int) ($periodFinalCategories['Exam']['id'] ?? 0);
$periodFinalAttendanceId = (int) ($periodFinalCategories['Attendance']['id'] ?? 0);
expect_true(
    $periodMidtermQuizId > 0 && $periodMidtermAttendanceId > 0
        && $periodFinalExamId > 0 && $periodFinalAttendanceId > 0,
    'Period categories expose stable identifiers for assessments and attendance sources'
);
$periodSourceKindStmt = $pdo->prepare(
    'SELECT grading_period, source_kind FROM grading_category_periods WHERE config_id = ? ORDER BY grading_period, sort_order'
);
$periodSourceKindStmt->execute([$periodConfigId]);
$periodSourceKinds = $periodSourceKindStmt->fetchAll(PDO::FETCH_ASSOC);
$periodSourceKindsByPeriod = [];
foreach ($periodSourceKinds as $periodSourceKind) {
    $periodSourceKindsByPeriod[(string) ($periodSourceKind['grading_period'] ?? '')][] = (string) ($periodSourceKind['source_kind'] ?? '');
}
expect_true(in_array('attendance', $periodSourceKindsByPeriod['Midterm'] ?? [], true), 'Midterm Attendance category is persisted as an attendance source');
expect_true(in_array('attendance', $periodSourceKindsByPeriod['Final'] ?? [], true), 'Final Attendance category is persisted as an attendance source');

$canonicalPeriodConfigColumnStmt = $pdo->prepare(
    "SELECT COUNT(*) FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'grading_category_period_memberships'
        AND column_name = 'config_id'"
);
$canonicalPeriodConfigColumnStmt->execute();
expect_same(0, (int) $canonicalPeriodConfigColumnStmt->fetchColumn(), 'Canonical period memberships derive ownership through grading_categories');
$periodRoundTripCategoryStmt = $pdo->prepare(
    "INSERT INTO grading_categories (config_id, name, weight, sort_order, grading_period)
     VALUES (?, ?, 10, 9, NULL)
     RETURNING category_id"
);
$pdo->beginTransaction();
$periodRoundTripCategoryStmt->execute([$periodConfigId, 'Rollback period fixture ' . $periodFixtureSuffix]);
$periodRoundTripCategoryId = (int) $periodRoundTripCategoryStmt->fetchColumn();
$periodRoundTripMembershipStmt = $pdo->prepare(
    "INSERT INTO grading_category_period_memberships
        (category_id, grading_period, name, weight, sort_order, source_kind)
     VALUES (?, 'Midterm', ?, 10, 9, 'assessment')
     RETURNING category_period_id"
);
$periodRoundTripMembershipStmt->execute([$periodRoundTripCategoryId, 'Rollback membership ' . $periodFixtureSuffix]);
$periodRoundTripMembershipId = (int) $periodRoundTripMembershipStmt->fetchColumn();
$periodRoundTripOwnerStmt = $pdo->prepare(
    'SELECT gc.config_id, gcp.name
       FROM grading_category_period_memberships gcp
       JOIN grading_categories gc ON gc.category_id = gcp.category_id
      WHERE gcp.category_period_id = ?'
);
$periodRoundTripOwnerStmt->execute([$periodRoundTripMembershipId]);
$periodRoundTripOwner = $periodRoundTripOwnerStmt->fetch(PDO::FETCH_ASSOC);
expect_same((string) $periodConfigId, (string) ($periodRoundTripOwner['config_id'] ?? ''), 'Canonical period membership resolves configuration ownership from its category');
expect_same('Rollback membership ' . $periodFixtureSuffix, $periodRoundTripOwner['name'] ?? null, 'Canonical period membership create is readable');
$pdo->exec('SAVEPOINT period_membership_null_probe');
$periodNullRejected = false;
$periodRoundTripMembershipStmt = $pdo->prepare(
    'UPDATE grading_category_period_memberships SET name = ?, weight = NULL WHERE category_period_id = ?'
);
// The relation intentionally rejects a null weight; verify the transaction is
// still recoverable through a savepoint, then exercise a valid update/delete.
try {
    $periodRoundTripMembershipStmt->execute(['Updated rollback membership ' . $periodFixtureSuffix, $periodRoundTripMembershipId]);
} catch (PDOException $e) {
    $periodNullRejected = true;
    $pdo->exec('ROLLBACK TO SAVEPOINT period_membership_null_probe');
}
expect_true($periodNullRejected, 'Canonical period membership rejects null weights without poisoning the transaction');
$periodRoundTripMembershipStmt = $pdo->prepare(
    'UPDATE grading_category_period_memberships SET name = ?, updated_at = CURRENT_TIMESTAMP(6) WHERE category_period_id = ?'
);
$periodRoundTripMembershipStmt->execute(['Updated rollback membership ' . $periodFixtureSuffix, $periodRoundTripMembershipId]);
$periodLegacyRoundTripStmt = $pdo->prepare(
    'SELECT config_id, name FROM grading_category_periods WHERE category_period_id = ?'
);
$periodLegacyRoundTripStmt->execute([$periodRoundTripMembershipId]);
$periodLegacyRoundTrip = $periodLegacyRoundTripStmt->fetch(PDO::FETCH_ASSOC);
expect_same((string) $periodConfigId, (string) ($periodLegacyRoundTrip['config_id'] ?? ''), 'Compatibility period projection derives the same category owner');
expect_same('Updated rollback membership ' . $periodFixtureSuffix, $periodLegacyRoundTrip['name'] ?? null, 'Canonical period update synchronizes the compatibility projection');
$pdo->exec('SAVEPOINT legacy_period_projection_guard');
$legacyPeriodWriteRejected = false;
try {
    $legacyPeriodWriteStmt = $pdo->prepare(
        'UPDATE grading_category_periods SET name = ? WHERE category_period_id = ?'
    );
    $legacyPeriodWriteStmt->execute(['Unauthorized legacy write ' . $periodFixtureSuffix, $periodRoundTripMembershipId]);
} catch (PDOException $e) {
    $legacyPeriodWriteRejected = true;
    $pdo->exec('ROLLBACK TO SAVEPOINT legacy_period_projection_guard');
}
expect_true($legacyPeriodWriteRejected, 'Legacy grading-period projection rejects direct writes');
$pdo->prepare('DELETE FROM grading_category_period_memberships WHERE category_period_id = ?')->execute([$periodRoundTripMembershipId]);
expect_same(0, (int) $pdo->query("SELECT COUNT(*) FROM grading_category_periods WHERE category_period_id = {$periodRoundTripMembershipId}")->fetchColumn(), 'Canonical period delete removes its compatibility projection');
$pdo->rollBack();
expect_same(0, (int) $pdo->query("SELECT COUNT(*) FROM grading_categories WHERE category_id = {$periodRoundTripCategoryId}")->fetchColumn(), 'Rolled-back canonical period fixture preserves existing data');

[$periodAttendanceAssessmentStatus, $periodAttendanceAssessmentBody] = integration_http_json('/api/faculty/assessments', $facultyAccessToken, [[
    'title' => 'Rejected attendance-source assessment ' . $periodFixtureSuffix,
    'type' => 'Quiz',
    'classId' => (string) $periodClassId,
    'gradingCategoryId' => (string) $periodMidtermAttendanceId,
    'gradingPeriod' => 'Midterm',
    'maxScore' => 10,
    'weight' => 1,
    'status' => 'Active',
    'transmutationEnabled' => false,
]]);
expect_same(422, $periodAttendanceAssessmentStatus, 'Assessment save rejects a period Attendance source category');
expect_true(($periodAttendanceAssessmentBody['status'] ?? null) === 'error', 'Attendance-source assessment rejection remains structured');

[$periodGetStatus, $periodGetBody] = integration_http_get_json(
    '/api/faculty/grading-config?' . http_build_query([
        'courseId' => $periodCourseId,
        'semester' => '1st',
        'schoolYear' => '2027-2028',
    ]),
    $facultyAccessToken
);
expect_same(200, $periodGetStatus, 'Period date configuration can be reloaded through the public API');
foreach (['midterm', 'final'] as $periodKey) {
    expect_same(
        $periodDatePayload[$periodKey . 'StartDate'],
        integration_period_date($periodGetBody['configuration'] ?? [], ucfirst($periodKey), 'start'),
        ucfirst($periodKey) . ' start date persists in PostgreSQL and reloads through the API'
    );
    expect_same(
        $periodDatePayload[$periodKey . 'EndDate'],
        integration_period_date($periodGetBody['configuration'] ?? [], ucfirst($periodKey), 'end'),
        ucfirst($periodKey) . ' end date persists in PostgreSQL and reloads through the API'
    );
}

// Renaming the source rows must not change which stable category receives
// authoritative attendance. Assessments remain attached only to Quiz/Exam.
$periodVersionBeforeRename = $periodConfigVersion;
$periodRenamePayload = array_merge([
    'courseId' => $periodCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'schemaMode' => 'periods',
    'componentMode' => 'lecture_laboratory',
    'componentWeights' => ['lecture' => 50, 'laboratory' => 50],
    'version' => $periodConfigVersion,
    'termRatio' => ['midterm' => 40, 'final' => 60],
    'midtermCategories' => [
        ['id' => $periodMidtermQuizId, 'name' => 'Quiz', 'weight' => 100, 'sortOrder' => 1, 'component' => 'Lecture'],
        ['id' => $periodMidtermAttendanceId, 'name' => 'Participation', 'weight' => 100, 'sortOrder' => 1, 'sourceKind' => 'attendance', 'component' => 'Laboratory'],
    ],
    'finalCategories' => [
        ['id' => $periodFinalExamId, 'name' => 'Exam', 'weight' => 100, 'sortOrder' => 1, 'component' => 'Lecture'],
        ['id' => $periodFinalAttendanceId, 'name' => 'Participation', 'weight' => 100, 'sortOrder' => 1, 'sourceKind' => 'attendance', 'component' => 'Laboratory'],
    ],
], $periodDateRangesPayload);
[$periodRenameStatus, $periodRenameBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, $periodRenamePayload);
expect_same(200, $periodRenameStatus, 'Renaming period attendance categories preserves the saved date ranges');
$periodConfigVersion = (int) ($periodRenameBody['configuration']['version'] ?? 0);
expect_same($periodVersionBeforeRename + 1, $periodConfigVersion, 'Period category rename advances the versioned configuration');
expect_same(
    $periodDatePayload['midtermStartDate'],
    integration_period_date($periodRenameBody['configuration'] ?? [], 'Midterm', 'start'),
    'Category rename preserves the Midterm date range'
);

$periodAuditStmt = $pdo->prepare(
    "SELECT target_type, target_id, after_state_json, previous_event_mac, event_mac
       FROM audit_events
      WHERE module_code = 'faculty_grading'
        AND action_code = 'grading_config_update'
        AND target_id = ?
      ORDER BY sequence_number DESC
      LIMIT 1"
);
$periodAuditStmt->execute([(string) $periodConfigId]);
$periodAudit = $periodAuditStmt->fetch(PDO::FETCH_ASSOC);
expect_true(is_array($periodAudit), 'Period date/category save writes a configuration audit event');
expect_same('grading_config', $periodAudit['target_type'] ?? null, 'Period date audit targets the grading configuration');
expect_same((string) $periodConfigId, (string) ($periodAudit['target_id'] ?? ''), 'Period date audit targets the persisted configuration ID');
expect_true((string) ($periodAudit['after_state_json'] ?? '') !== '', 'Period date audit stores the canonical after-state');
expect_true(str_contains((string) ($periodAudit['after_state_json'] ?? ''), 'attendanceDateRanges'), 'Period date audit records the saved attendance date ranges');
expect_true(strlen((string) ($periodAudit['previous_event_mac'] ?? '')) > 0 && strlen((string) ($periodAudit['event_mac'] ?? '')) > 0, 'Period date audit remains HMAC chained');

// An update that omits date fields must preserve the server-side dates.
$periodOmittedPayload = [
    'courseId' => $periodCourseId,
    'semester' => '1st',
    'schoolYear' => '2027-2028',
    'schemaMode' => 'periods',
    'componentMode' => 'lecture_laboratory',
    'componentWeights' => ['lecture' => 50, 'laboratory' => 50],
    'version' => $periodConfigVersion,
    'termRatio' => ['midterm' => 40, 'final' => 60],
    'midtermCategories' => [
        ['id' => $periodMidtermQuizId, 'name' => 'Quiz', 'weight' => 100, 'sortOrder' => 1, 'component' => 'Lecture'],
        ['id' => $periodMidtermAttendanceId, 'name' => 'Participation', 'weight' => 100, 'sortOrder' => 1, 'sourceKind' => 'attendance', 'component' => 'Laboratory'],
    ],
    'finalCategories' => [
        ['id' => $periodFinalExamId, 'name' => 'Exam', 'weight' => 100, 'sortOrder' => 1, 'component' => 'Lecture'],
        ['id' => $periodFinalAttendanceId, 'name' => 'Participation', 'weight' => 100, 'sortOrder' => 1, 'sourceKind' => 'attendance', 'component' => 'Laboratory'],
    ],
];
[$periodOmittedStatus, $periodOmittedBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, $periodOmittedPayload);
expect_same(200, $periodOmittedStatus, 'Omitting date fields keeps a saved period configuration valid');
$periodConfigVersion = (int) ($periodOmittedBody['configuration']['version'] ?? 0);
expect_same(
    $periodDatePayload['finalEndDate'],
    integration_period_date($periodOmittedBody['configuration'] ?? [], 'Final', 'end'),
    'Omitting date fields preserves the Final end date'
);

$periodDuplicateAttendancePayload = array_merge($periodOmittedPayload, ['version' => $periodConfigVersion]);
$periodDuplicateAttendancePayload['midtermCategories'][0]['weight'] = 50;
$periodDuplicateAttendancePayload['midtermCategories'][] = [
    'name' => 'Duplicate participation', 'weight' => 50, 'sortOrder' => 2, 'sourceKind' => 'attendance', 'component' => 'Lecture',
];
[$periodDuplicateStatus, $periodDuplicateBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, $periodDuplicateAttendancePayload);
expect_same(422, $periodDuplicateStatus, 'A second authoritative attendance category in the same period is rejected');
expect_same('GRADING_ATTENDANCE_CATEGORY_DUPLICATE', $periodDuplicateBody['code'] ?? null, 'Duplicate attendance sources report a specific error');
$periodVersionAfterDuplicate = $pdo->prepare('SELECT version FROM grading_configs WHERE config_id = ?');
$periodVersionAfterDuplicate->execute([$periodConfigId]);
expect_same($periodConfigVersion, (int) $periodVersionAfterDuplicate->fetchColumn(), 'Rejected duplicate attendance source does not change the saved configuration version');

$periodInvalidPayload = array_merge($periodOmittedPayload, ['version' => $periodConfigVersion, 'attendanceDateRanges' => [
    'midterm' => ['startDate' => '2027-02-30', 'endDate' => '2027-09-30'],
    'final' => ['startDate' => '2027-10-15', 'endDate' => '2027-12-01'],
]]);
[$periodInvalidDateStatus, $periodInvalidDateBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, $periodInvalidPayload);
expect_same(422, $periodInvalidDateStatus, 'Invalid calendar dates are rejected by the period configuration API');
expect_same('GRADING_PERIOD_DATE_RANGE_INVALID', $periodInvalidDateBody['code'] ?? null, 'Invalid calendar dates use the explicit period date-range error code');
$periodInvalidPayload = array_merge($periodOmittedPayload, ['version' => $periodConfigVersion, 'attendanceDateRanges' => [
    'midterm' => ['startDate' => '2027-10-01', 'endDate' => '2027-09-30'],
    'final' => ['startDate' => '2027-10-15', 'endDate' => '2027-12-01'],
]]);
[$periodReversedStatus, $periodReversedBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, $periodInvalidPayload);
expect_same(422, $periodReversedStatus, 'A period start after its end is rejected');
expect_same('GRADING_PERIOD_DATE_RANGE_INVALID', $periodReversedBody['code'] ?? null, 'Reversed period dates use the explicit period date-range error code');
$periodInvalidPayload = array_merge($periodOmittedPayload, ['version' => $periodConfigVersion, 'attendanceDateRanges' => [
    'midterm' => ['startDate' => '2027-08-15', 'endDate' => '2027-10-15'],
    'final' => ['startDate' => '2027-10-15', 'endDate' => '2027-12-01'],
]]);
[$periodOverlapStatus, $periodOverlapBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, $periodInvalidPayload);
expect_same(422, $periodOverlapStatus, 'Midterm end equal to Final start is rejected while gaps remain allowed');
expect_same('GRADING_PERIOD_DATE_RANGE_INVALID', $periodOverlapBody['code'] ?? null, 'Overlapping period dates use the explicit period date-range error code');
[$periodAfterInvalidGetStatus, $periodAfterInvalidGetBody] = integration_http_get_json(
    '/api/faculty/grading-config?' . http_build_query(['courseId' => $periodCourseId, 'semester' => '1st', 'schoolYear' => '2027-2028']),
    $facultyAccessToken
);
expect_same(200, $periodAfterInvalidGetStatus, 'Rejected date ranges leave the saved configuration readable');
expect_same(
    $periodDatePayload['midtermStartDate'],
    integration_period_date($periodAfterInvalidGetBody['configuration'] ?? [], 'Midterm', 'start'),
    'Rejected date ranges do not mutate the persisted Midterm start date'
);

$periodStudentStmt = $pdo->prepare(
    "INSERT INTO students (student_number, first_name, last_name, bu_email, status)
     VALUES (?, ?, 'Period Fixture', ?, 'active')
     RETURNING student_id"
);
$periodStudentStmt->execute(['PD-' . $periodFixtureSuffix . '-A', 'Complete', 'period-complete-' . $periodFixtureSuffix . '@bicol-u.edu.ph']);
$periodStudentA = (int) $periodStudentStmt->fetchColumn();
$periodStudentStmt->execute(['PD-' . $periodFixtureSuffix . '-B', 'Incomplete', 'period-incomplete-' . $periodFixtureSuffix . '@bicol-u.edu.ph']);
$periodStudentB = (int) $periodStudentStmt->fetchColumn();
$periodEnrollmentStmt = $pdo->prepare(
    "INSERT INTO enrollments (student_id, cs_id, status, date_enrolled)
     VALUES (?, ?, 'Active', CURRENT_DATE)
     RETURNING enrollment_id"
);
$periodEnrollmentStmt->execute([$periodStudentA, $periodClassId]);
$periodEnrollmentA = (int) $periodEnrollmentStmt->fetchColumn();
$periodEnrollmentStmt->execute([$periodStudentB, $periodClassId]);
$periodEnrollmentB = (int) $periodEnrollmentStmt->fetchColumn();

$periodAssessmentStmt = $pdo->prepare(
    "INSERT INTO assessments
        (cs_id, title, type, grading_category_id, grading_period, max_score, weight, status,
         transmutation_enabled, transmutation_minimum_percentage, transmutation_maximum_percentage,
         attendance_session_date, attendance_session_code)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?, ?, ?)
     RETURNING assessment_id"
);
$periodAssessmentIds = [];
$periodAssessmentStmt->execute([
    $periodClassId, 'Linked transmutation quiz ' . $periodFixtureSuffix, 'Quiz', $periodMidtermQuizId, 'Midterm',
    100, 999, 'true', 50, 100, '2027-07-31', 'PERIOD-TRANS-LINK',
]);
$periodAssessmentIds[] = (int) $periodAssessmentStmt->fetchColumn();
$periodAssessmentStmt->execute([
    $periodClassId, 'Regular quiz ' . $periodFixtureSuffix, 'Quiz', $periodMidtermQuizId, 'Midterm',
    100, 1, 'false', 50, 100, null, null,
]);
$periodAssessmentIds[] = (int) $periodAssessmentStmt->fetchColumn();
$periodAssessmentStmt->execute([
    $periodClassId, 'Final exam ' . $periodFixtureSuffix, 'Exam', $periodFinalExamId, 'Final',
    100, 1, 'false', 50, 100, null, null,
]);
$periodAssessmentIds[] = (int) $periodAssessmentStmt->fetchColumn();
$periodLinkedAssessmentId = $periodAssessmentIds[0];
$periodRegularAssessmentId = $periodAssessmentIds[1];
$periodFinalAssessmentId = $periodAssessmentIds[2];

$periodScoreStmt = $pdo->prepare(
    'INSERT INTO assessment_scores (assessment_id, student_id, score, submitted_at, remarks)
     VALUES (?, ?, ?, CURRENT_TIMESTAMP(6), ?)'
);
// 50/100 transmuted with a present exact-linked session becomes 75%; the
// regular 80/100 quiz keeps raw points authoritative; the Final is 90/100.
$periodScoreStmt->execute([$periodLinkedAssessmentId, $periodStudentA, 50, 'GRD-001 linked transmutation']);
$periodScoreStmt->execute([$periodRegularAssessmentId, $periodStudentA, 80, 'Period category ratio']);
$periodScoreStmt->execute([$periodFinalAssessmentId, $periodStudentA, 90, 'Period term ratio']);
$periodScoreStmt->execute([$periodLinkedAssessmentId, $periodStudentB, 50, 'Incomplete linked attendance']);
$periodScoreStmt->execute([$periodRegularAssessmentId, $periodStudentB, 80, 'Incomplete period category ratio']);
$periodScoreStmt->execute([$periodFinalAssessmentId, $periodStudentB, 90, 'Incomplete period term ratio']);

$periodSecretaryId = (int) $pdo->query(
    "SELECT user_id FROM user_accounts WHERE login_email = 'secretary@bicol-u.edu.ph' LIMIT 1"
)->fetchColumn();
expect_true($periodSecretaryId > 0, 'Period attendance fixture has a valid Secretary source');
$periodSessionStmt = $pdo->prepare(
    "INSERT INTO attendance_sessions
        (cs_id, secretary_user_id, session_date, session_code, status, ended_at)
     VALUES (?, ?, ?, ?, 'ended', CURRENT_TIMESTAMP(6))
     RETURNING session_id"
);
$periodSessionIds = [];
$periodSessionRows = [
    ['2027-08-15', 'PERIOD-M-START'],
    ['2027-09-30', 'PERIOD-M-END'],
    ['2027-10-01', 'PERIOD-GAP'],
    ['2027-08-14', 'PERIOD-OUT-BEFORE'],
    ['2027-10-15', 'PERIOD-F-START'],
    ['2027-12-01', 'PERIOD-F-END'],
    ['2027-12-02', 'PERIOD-OUT-AFTER'],
    ['2027-07-31', 'PERIOD-TRANS-LINK'],
];
foreach ($periodSessionRows as [$periodSessionDate, $periodSessionCode]) {
    $periodSessionStmt->execute([$periodClassId, $periodSecretaryId, $periodSessionDate, $periodSessionCode]);
    $periodSessionIds[$periodSessionCode] = (int) $periodSessionStmt->fetchColumn();
}
$periodAttendanceStmt = $pdo->prepare(
    "INSERT INTO attendance_records
        (enrollment_id, attendance_session_id, session_date, session_code, status, verification_method)
     VALUES (?, ?, ?, ?, ?, 'manual_faculty')"
);
$periodAttendanceRows = [
    [$periodEnrollmentA, '2027-08-15', 'PERIOD-M-START', 'present'], // inclusive Midterm start
    [$periodEnrollmentA, '2027-09-30', 'PERIOD-M-END', 'late'], // inclusive Midterm end; Late counts 100 (Laboratory = (100+100)/2 = 100)
    [$periodEnrollmentA, '2027-10-01', 'PERIOD-GAP', 'absent'], // allowed gap, ignored
    [$periodEnrollmentA, '2027-08-14', 'PERIOD-OUT-BEFORE', 'absent'], // outside before
    [$periodEnrollmentA, '2027-10-15', 'PERIOD-F-START', 'present'], // inclusive Final start
    [$periodEnrollmentA, '2027-12-01', 'PERIOD-F-END', 'late'], // inclusive Final end
    [$periodEnrollmentA, '2027-12-02', 'PERIOD-OUT-AFTER', 'present'], // outside after
    [$periodEnrollmentA, '2027-07-31', 'PERIOD-TRANS-LINK', 'present'], // GRD-001 exact link, outside range
];
foreach ($periodAttendanceRows as $periodAttendanceRow) {
    [$periodEnrollment, $periodSessionDate, $periodSessionCode, $periodAttendanceStatus] = $periodAttendanceRow;
    $periodAttendanceStmt->execute([
        $periodEnrollment,
        $periodSessionIds[$periodSessionCode],
        $periodSessionDate,
        $periodSessionCode,
        $periodAttendanceStatus,
    ]);
}
$periodAttendanceCountStmt = $pdo->prepare(
    'SELECT COUNT(*) FROM attendance_records WHERE enrollment_id = ? AND session_date BETWEEN ? AND ?'
);
$periodAttendanceCountStmt->execute([$periodEnrollmentA, '2027-08-15', '2027-09-30']);
expect_same(2, (int) $periodAttendanceCountStmt->fetchColumn(), 'Inclusive Midterm boundaries select exactly the two in-range sessions');
$periodAttendanceCountStmt->execute([$periodEnrollmentA, '2027-10-15', '2027-12-01']);
expect_same(2, (int) $periodAttendanceCountStmt->fetchColumn(), 'Inclusive Final boundaries select exactly the two in-range sessions');

$periodRevokedSessionStmt = $pdo->prepare(
    "INSERT INTO attendance_sessions
        (cs_id, secretary_user_id, session_date, session_code, status, revoked_at)
     VALUES (?, ?, '2027-09-15', ?, 'revoked', CURRENT_TIMESTAMP(6))
     RETURNING session_id"
);
$periodRevokedSessionStmt->execute([$periodClassId, $periodSecretaryId, 'PERIOD-REVOKED-' . $periodFixtureSuffix]);
$periodRevokedSessionId = (int) $periodRevokedSessionStmt->fetchColumn();
$periodAttendanceStmt->execute([
    $periodEnrollmentA,
    $periodRevokedSessionId,
    '2027-09-15',
    'PERIOD-REVOKED-' . $periodFixtureSuffix,
    'absent',
]);

$periodAssessmentCategoryCountStmt = $pdo->prepare(
    'SELECT COUNT(*) FROM assessments WHERE grading_category_id IN (?, ?)'
);
$periodAssessmentCategoryCountStmt->execute([$periodMidtermAttendanceId, $periodFinalAttendanceId]);
expect_same(0, (int) $periodAssessmentCategoryCountStmt->fetchColumn(), 'No assessment is assigned to an attendance-source category');

[$periodInitialComputeStatus, $periodInitialComputeBody] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, [
    'classId' => (string) $periodClassId,
]);
expect_same(200, $periodInitialComputeStatus, 'Period grading recomputation accepts valid date ranges');
$periodInitialComplete = integration_find_enrollment_result($periodInitialComputeBody, $periodEnrollmentA);
$periodInitialIncomplete = integration_find_enrollment_result($periodInitialComputeBody, $periodEnrollmentB);
expect_same('computed', $periodInitialComplete['status'] ?? null, 'Enrollment with period sessions receives a complete result');
// 2026-10-26 amendment: Lecture = plain average (75 + 80) / 2 = 77.5 -> 78; Laboratory = 100; Midterm = 78*.5 + 100*.5 = 89 (whole percent).
expect_same(89.0, integration_period_percentage($periodInitialComplete ?? [], 'Midterm'), 'Midterm category/attendance math uses inclusive boundaries, GRD-001 transmutation, and no double attendance');
expect_same(89.0, integration_period_percentage($periodInitialComplete ?? [], 'Midterm'), 'Revoked attendance sessions do not contribute to period attendance');
// The exact pre-rounding Lecture value (75 transmuted + 80) / 2 = 77.5 keeps the proof of GRD-001 transmutation and inclusive boundaries; Laboratory 100 proves single attendance.
expect_same(77.5, (float) ($periodInitialComplete['periods']['midterm']['components']['lecture']['rawPercentage'] ?? -1), 'Midterm Lecture rawPercentage keeps the exact plain-average category math');
expect_same(100.0, (float) ($periodInitialComplete['periods']['midterm']['components']['laboratory']['rawPercentage'] ?? -1), 'Midterm Laboratory rawPercentage counts attendance exactly once');
expect_same(89.0, (float) ($periodInitialComplete['periods']['midterm']['rawPercentage'] ?? -1), 'Midterm rawPercentage is the weighted sum of the whole-percent components (78*.5 + 100*.5)');
expect_same(95.0, integration_period_percentage($periodInitialComplete ?? [], 'Final'), 'Final category/attendance math is independent of Midterm math');
// Course = round(round(89*.4 = 35.6 -> 36) + round(95*.6 = 57)) = 93 (2026-10-26 amendment).
expect_same(93.0, (float) ($periodInitialComplete['percentage'] ?? -1), 'Overall term ratio combines distinct Midterm and Final results');
$periodReadRowA = ['enrollment_id' => $periodEnrollmentA, 'student_id' => $periodStudentA, 'cs_id' => $periodClassId];
$periodReadRowB = ['enrollment_id' => $periodEnrollmentB, 'student_id' => $periodStudentB, 'cs_id' => $periodClassId];
$periodReadCache = [];
faculty_retention_preload($pdo, [$periodReadRowA, $periodReadRowB], $periodReadCache);
foreach ([$periodReadRowA, $periodReadRowB] as $periodReadRow) {
    foreach ([['2027-01-01', '2027-12-31'], ['2027-08-15', '2027-09-30'], ['1900-01-01', '1900-01-02'], [null, null]] as [$periodReadStart, $periodReadEnd]) {
        expect_same(
            faculty_period_attendance_summary($pdo, $periodClassId, (int) $periodReadRow['enrollment_id'], $periodReadStart, $periodReadEnd),
            faculty_period_attendance_summary($pdo, $periodClassId, (int) $periodReadRow['enrollment_id'], $periodReadStart, $periodReadEnd, $periodReadCache['attendanceRows'][$periodReadRow['enrollment_id']]),
            'Batched attendance preserves standalone records, unresolved sessions, date boundaries and missing ranges'
        );
    }
}
$periodInitialWatchlistCached = faculty_watchlist_midterm($pdo, $periodReadRowA, $periodReadCache);
$periodInitialWatchlistUncached = faculty_watchlist_midterm($pdo, $periodReadRowA);
expect_same($periodInitialWatchlistUncached, $periodInitialWatchlistCached, 'Shared retention read inputs preserve the exact grouped Midterm result with or without batch caching');
expect_same(
    ['complete' => true, 'percentage' => 89.0],
    array_intersect_key($periodInitialWatchlistCached, ['complete' => true, 'percentage' => true]),
    'Shared retention read inputs preserve exact complete Midterm status and math'
);
expect_same(78.0, $periodInitialWatchlistCached['components']['lecture']['percentage'] ?? null, 'Shared retention read uses the saved Lecture category math');
expect_same(100.0, $periodInitialWatchlistCached['components']['laboratory']['percentage'] ?? null, 'Shared retention read uses the saved Laboratory attendance math');
$periodIncompleteWatchlistCached = faculty_watchlist_midterm($pdo, $periodReadRowB, $periodReadCache);
$periodIncompleteWatchlistUncached = faculty_watchlist_midterm($pdo, $periodReadRowB);
expect_same($periodIncompleteWatchlistUncached, $periodIncompleteWatchlistCached, 'Grouped Midterm incompleteness matches with or without batch caching');
expect_same(
    ['complete' => false, 'percentage' => null],
    array_intersect_key($periodIncompleteWatchlistCached, ['complete' => true, 'percentage' => true]),
    'The next enrollment does not inherit another Student attendance completeness or receive a fabricated percentage'
);
expect_same('computed', $periodIncompleteWatchlistCached['components']['lecture']['status'] ?? null, 'The ended GRD-001 linked session resolves the Lecture component');
expect_same(40.0, $periodIncompleteWatchlistCached['components']['lecture']['percentage'] ?? null, 'The ended linked session contributes zero while the regular Quiz remains scored');
expect_same('incomplete', $periodIncompleteWatchlistCached['components']['laboratory']['status'] ?? null, 'The unresolved attendance leaves the Laboratory component incomplete');
$periodMidtermAttendanceCategories = array_values(array_filter(
    $periodInitialComplete['periods']['midterm']['categories'] ?? [],
    static fn(array $category): bool => ($category['sourceKind'] ?? null) === 'attendance'
));
$periodFinalAttendanceCategories = array_values(array_filter(
    $periodInitialComplete['periods']['final']['categories'] ?? [],
    static fn(array $category): bool => ($category['sourceKind'] ?? null) === 'attendance'
));
expect_same(1, count($periodMidtermAttendanceCategories), 'Midterm computation has one authoritative attendance category');
expect_same(2, count($periodMidtermAttendanceCategories[0]['sessions'] ?? []), 'Midterm computation includes only its two inclusive boundary sessions');
expect_same(1, count($periodFinalAttendanceCategories), 'Final computation has one authoritative attendance category');
expect_same(2, count($periodFinalAttendanceCategories[0]['sessions'] ?? []), 'Final computation includes only its two inclusive boundary sessions');
$periodMidtermAssessmentCategories = array_values(array_filter(
    $periodInitialComplete['periods']['midterm']['categories'] ?? [],
    static fn(array $category): bool => ($category['sourceKind'] ?? null) === 'assessment'
));
// 2026-10-26 amendment: category % is the plain average (75 + 80) / 2 = 77.5, reported as earnedPoints out of 100.
expect_same(77.5, (float) ($periodMidtermAssessmentCategories[0]['earnedPoints'] ?? -1), 'GRD-001 exact-linked transmutation contributes 75% while the regular quiz contributes 80% to the plain category average');
expect_same(100.0, (float) ($periodMidtermAssessmentCategories[0]['possiblePoints'] ?? -1), 'Assessment category math reports the plain-average percentage out of 100 regardless of assessment maximum points');

// Guard against a legacy or manually restored configuration that predates the
// save-time duplicate Attendance source validation. Recompute must surface the
// invalid state as incomplete instead of adding the same attendance records
// once for each duplicate membership.
$periodDuplicatePersistedCategoryStmt = $pdo->prepare(
    "INSERT INTO grading_categories (config_id, name, weight, sort_order)
     VALUES (?, ?, ?, ?)
     RETURNING category_id"
);
$periodDuplicatePersistedCategoryStmt->execute([
    $periodConfigId,
    'Persisted duplicate participation ' . $periodFixtureSuffix,
    25,
    3,
]);
$periodDuplicatePersistedCategoryId = (int) $periodDuplicatePersistedCategoryStmt->fetchColumn();
$periodDuplicatePersistedMembershipStmt = $pdo->prepare(
    "INSERT INTO grading_category_period_memberships
        (category_id, grading_period, name, weight, sort_order, source_kind)
     VALUES (?, 'Midterm', ?, ?, ?, 'attendance')
     RETURNING category_period_id"
);
$periodDuplicatePersistedMembershipStmt->execute([
    $periodDuplicatePersistedCategoryId,
    'Persisted duplicate participation ' . $periodFixtureSuffix,
    25,
    3,
]);
$periodDuplicatePersistedMembershipId = (int) $periodDuplicatePersistedMembershipStmt->fetchColumn();
[$periodDuplicateComputeStatus, $periodDuplicateComputeBody] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, [
    'classId' => (string) $periodClassId,
]);
expect_same(200, $periodDuplicateComputeStatus, 'Recomputation accepts a legacy duplicate-source fixture and returns a structured result');
$periodDuplicateResult = integration_find_enrollment_result($periodDuplicateComputeBody, $periodEnrollmentA);
expect_same('incomplete_period', $periodDuplicateResult['status'] ?? null, 'Legacy duplicate Attendance sources do not produce a computed grade');
expect_true(
    in_array('duplicate_attendance_sources', array_column($periodDuplicateResult['periods']['midterm']['incomplete'] ?? [], 'reason'), true),
    'Legacy duplicate Attendance sources report an explicit incomplete reason'
);
$pdo->prepare('DELETE FROM grading_category_period_memberships WHERE category_period_id = ?')->execute([$periodDuplicatePersistedMembershipId]);
$pdo->prepare('DELETE FROM grading_categories WHERE category_id = ?')->execute([$periodDuplicatePersistedCategoryId]);

expect_same('incomplete_period', $periodInitialIncomplete['status'] ?? null, 'Enrollment with no usable attendance remains incomplete');
expect_same('incomplete', $periodInitialIncomplete['periods']['midterm']['status'] ?? null, 'Missing Midterm attendance is reported as an incomplete period');
expect_true(
    in_array('unresolved_attendance', array_column($periodInitialIncomplete['periods']['midterm']['incomplete'] ?? [], 'reason'), true),
    'Missing attendance records for ended sessions remain explicitly unresolved'
);

$periodPersistedBeforeCorrectionStmt = $pdo->prepare('SELECT final_percentage, grade_components_json FROM enrollments WHERE enrollment_id = ?');
$periodPersistedBeforeCorrectionStmt->execute([$periodEnrollmentA]);
$periodPersistedBeforeCorrection = $periodPersistedBeforeCorrectionStmt->fetch(PDO::FETCH_ASSOC);
expect_same('93.00', (string) ($periodPersistedBeforeCorrection['final_percentage'] ?? ''), 'Explicit recomputation persists the overall period result');

// Late counts 100 like Present, so the correction goes Late -> Absent (Laboratory (100+0)/2 = 50). Correct one attendance record. Persistence must remain unchanged until the
// explicit compute endpoint is called again.
$pdo->prepare('UPDATE attendance_records SET status = ? WHERE enrollment_id = ? AND session_code = ?')
    ->execute(['absent', $periodEnrollmentA, 'PERIOD-M-END']);
$periodPersistedBeforeCorrectionStmt->execute([$periodEnrollmentA]);
$periodPersistedAfterAttendanceEdit = $periodPersistedBeforeCorrectionStmt->fetch(PDO::FETCH_ASSOC);
expect_same((string) $periodPersistedBeforeCorrection['final_percentage'], (string) ($periodPersistedAfterAttendanceEdit['final_percentage'] ?? ''), 'Attendance corrections do not rewrite persisted grades before explicit recomputation');
$periodFreshReadCache = [];
faculty_retention_preload($pdo, [$periodReadRowA], $periodFreshReadCache);
$periodCorrectedWatchlistCached = faculty_watchlist_midterm($pdo, $periodReadRowA, $periodFreshReadCache);
$periodCorrectedWatchlistUncached = faculty_watchlist_midterm($pdo, $periodReadRowA);
expect_same($periodCorrectedWatchlistUncached, $periodCorrectedWatchlistCached, 'A fresh grouped retention read matches with or without batch caching after attendance correction');
expect_same(
    ['complete' => true, 'percentage' => 64.0],
    array_intersect_key($periodCorrectedWatchlistCached, ['complete' => true, 'percentage' => true]),
    'A fresh retention read observes an attendance correction without carrying the previous read cache'
);
expect_same(78.0, $periodCorrectedWatchlistCached['components']['lecture']['percentage'] ?? null, 'Attendance correction leaves Lecture math unchanged');
expect_same(50.0, $periodCorrectedWatchlistCached['components']['laboratory']['percentage'] ?? null, 'Attendance correction updates Laboratory math');
$pdo->beginTransaction();
try {
    $pdo->prepare('UPDATE assessment_scores SET score = 0 WHERE assessment_id = ? AND student_id = ?')->execute([$periodRegularAssessmentId, $periodStudentA]);
    $periodFreshReadCache = [];
    faculty_retention_preload($pdo, [$periodReadRowA], $periodFreshReadCache);
    $freshScoreRead = faculty_watchlist_midterm($pdo, $periodReadRowA, $periodFreshReadCache);
    $freshScoreReadUncached = faculty_watchlist_midterm($pdo, $periodReadRowA);
    // Quiz and attendance each weigh 50%: round((75 + 0) / 2 = 37.5) = 38, so 38 * .5 + 50 * .5 = 44 (Laboratory 50 after the Late -> Absent correction).
    expect_same($freshScoreReadUncached, $freshScoreRead, 'A fresh grouped zero-score read matches with or without batch caching');
    expect_same(
        ['complete' => true, 'percentage' => 44.0],
        array_intersect_key($freshScoreRead, ['complete' => true, 'percentage' => true]),
        'A new retention read observes a saved zero score instead of the old assessment inputs'
    );
    expect_same(37.5, (float) ($freshScoreRead['components']['lecture']['rawPercentage'] ?? -1), 'The zero-score Lecture keeps the exact plain-average value (75 + 0) / 2');
    expect_same(38.0, $freshScoreRead['components']['lecture']['percentage'] ?? null, 'An entered zero updates the Lecture component rather than becoming a missing score');
    expect_same(50.0, $freshScoreRead['components']['laboratory']['percentage'] ?? null, 'The Laboratory component remains complete after the Lecture zero');
} finally {
    $pdo->rollBack();
}

[$periodCorrectedComputeStatus, $periodCorrectedComputeBody] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, [
    'classId' => (string) $periodClassId,
]);
expect_same(200, $periodCorrectedComputeStatus, 'Explicit recomputation applies corrected attendance');
$periodCorrectedComplete = integration_find_enrollment_result($periodCorrectedComputeBody, $periodEnrollmentA);
// Midterm = 78*.5 + 50*.5 = 64; course = round(round(64*.4 = 25.6 -> 26) + 57) = 83.
expect_same(64.0, integration_period_percentage($periodCorrectedComplete ?? [], 'Midterm'), 'Corrected Midterm attendance changes only the affected period');
expect_same(83.0, (float) ($periodCorrectedComplete['percentage'] ?? -1), 'Corrected period result updates the overall term ratio');

// Change dates to a valid gap with no usable sessions. Saving the new dates
// must preserve the recorded grade until explicit recomputation.
$periodNoSessionDatePayload = [
    'attendanceDateRanges' => [
        'midterm' => ['startDate' => '2027-08-16', 'endDate' => '2027-09-29'],
        'final' => ['startDate' => $periodDatePayload['finalStartDate'], 'endDate' => $periodDatePayload['finalEndDate']],
    ],
];
$periodNoSessionPayload = array_merge($periodOmittedPayload, ['version' => $periodConfigVersion], $periodNoSessionDatePayload);
[$periodNoSessionSaveStatus, $periodNoSessionSaveBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, $periodNoSessionPayload);
expect_same(200, $periodNoSessionSaveStatus, 'Valid disjoint ranges with an allowed gap save successfully');
$periodConfigVersion = (int) ($periodNoSessionSaveBody['configuration']['version'] ?? 0);
$periodPersistedBeforeNoSessionStmt = $pdo->prepare('SELECT final_percentage FROM enrollments WHERE enrollment_id = ?');
$periodPersistedBeforeNoSessionStmt->execute([$periodEnrollmentA]);
expect_same('83.00', (string) $periodPersistedBeforeNoSessionStmt->fetchColumn(), 'Changing saved dates preserves the prior recorded overall result');
[$periodNoSessionComputeStatus, $periodNoSessionComputeBody] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, [
    'classId' => (string) $periodClassId,
]);
expect_same(200, $periodNoSessionComputeStatus, 'Recomputation with a valid range and no usable attendance returns a result set');
$periodNoSessionResult = integration_find_enrollment_result($periodNoSessionComputeBody, $periodEnrollmentA);
expect_same('incomplete_period', $periodNoSessionResult['status'] ?? null, 'A valid range with no usable attendance remains incomplete');
expect_same('incomplete', $periodNoSessionResult['periods']['midterm']['status'] ?? null, 'A range with no usable attendance reports an incomplete Midterm period');

// Restore the date range and recompute after the attendance correction. This
// also proves that the exact linked GRD-001 session outside both ranges still
// contributes its transmuted score.
$periodRestorePayload = array_merge($periodOmittedPayload, ['version' => $periodConfigVersion], $periodDateRangesPayload);
[$periodRestoreStatus, $periodRestoreBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, $periodRestorePayload);
expect_same(200, $periodRestoreStatus, 'Restoring the saved period date ranges succeeds with the current version');
$periodConfigVersion = (int) ($periodRestoreBody['configuration']['version'] ?? 0);
[$periodFinalComputeStatus, $periodFinalComputeBody] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, [
    'classId' => (string) $periodClassId,
]);
expect_same(200, $periodFinalComputeStatus, 'Final explicit recomputation restores complete period results');
$periodFinalComplete = integration_find_enrollment_result($periodFinalComputeBody, $periodEnrollmentA);
expect_same(64.0, integration_period_percentage($periodFinalComplete ?? [], 'Midterm'), 'Stable attendance-source category survives rename and date-range restore');
expect_same(83.0, (float) ($periodFinalComplete['percentage'] ?? -1), 'GRD-001 exact-linked transmutation remains independent of period date attribution');

$periodBreakdownJson = json_encode($periodFinalComplete, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
expect_true(str_contains((string) $periodBreakdownJson, 'Participation'), 'Period response identifies the renamed attendance source by stable category');
expect_true(!str_contains((string) $periodBreakdownJson, 'attendanceWeight'), 'Period response does not add a second independent attendance contribution');

// Explicitly clear the Midterm range to verify missing ranges remain honest
// incomplete results, then leave the disposable fixture in a valid state for
// cleanup below.
$periodMissingRangePayload = array_merge($periodOmittedPayload, ['version' => $periodConfigVersion, 'attendanceDateRanges' => [
    'midterm' => ['startDate' => null, 'endDate' => null],
    'final' => ['startDate' => $periodDatePayload['finalStartDate'], 'endDate' => $periodDatePayload['finalEndDate']],
]]);
[$periodMissingRangeSaveStatus, $periodMissingRangeSaveBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, $periodMissingRangePayload);
expect_same(200, $periodMissingRangeSaveStatus, 'Period configuration accepts an explicitly missing range');
$periodConfigVersion = (int) ($periodMissingRangeSaveBody['configuration']['version'] ?? 0);
[$periodMissingRangeComputeStatus, $periodMissingRangeComputeBody] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, [
    'classId' => (string) $periodClassId,
]);
expect_same(200, $periodMissingRangeComputeStatus, 'Missing period range returns an explicit incomplete result');
$periodMissingRangeResult = integration_find_enrollment_result($periodMissingRangeComputeBody, $periodEnrollmentA);
expect_same('incomplete_period', $periodMissingRangeResult['status'] ?? null, 'Missing period range does not fabricate a zero or overall replacement');
expect_same('missing_date_range', $periodMissingRangeResult['periods']['midterm']['incomplete'][0]['reason'] ?? null, 'Missing period range reports the explicit incomplete reason');

// A period with zero term weight is not required for the overall result. The
// positive-weight Final remains authoritative even when Midterm has no range.
$periodZeroWeightPayload = array_merge($periodOmittedPayload, [
    'version' => $periodConfigVersion,
    'termRatio' => ['midterm' => 0, 'final' => 100],
    'attendanceDateRanges' => [
        'midterm' => ['startDate' => null, 'endDate' => null],
        'final' => ['startDate' => $periodDatePayload['finalStartDate'], 'endDate' => $periodDatePayload['finalEndDate']],
    ],
]);
[$periodZeroWeightSaveStatus, $periodZeroWeightSaveBody] = integration_http_put_json('/api/faculty/grading-config', $facultyAccessToken, $periodZeroWeightPayload);
expect_same(200, $periodZeroWeightSaveStatus, 'A zero-weight period with no date range is a valid configuration');
$periodConfigVersion = (int) ($periodZeroWeightSaveBody['configuration']['version'] ?? 0);
[$periodZeroWeightComputeStatus, $periodZeroWeightComputeBody] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, [
    'classId' => (string) $periodClassId,
]);
expect_same(200, $periodZeroWeightComputeStatus, 'Zero-weight period computation returns a usable result');
$periodZeroWeightResult = integration_find_enrollment_result($periodZeroWeightComputeBody, $periodEnrollmentA);
expect_same('computed', $periodZeroWeightResult['status'] ?? null, 'Missing zero-weight Midterm does not block the positive-weight Final');
expect_same('incomplete', $periodZeroWeightResult['periods']['midterm']['status'] ?? null, 'Zero-weight Midterm remains transparently incomplete');
expect_same('computed', $periodZeroWeightResult['periods']['final']['status'] ?? null, 'Positive-weight Final remains complete');
expect_same(95.0, (float) ($periodZeroWeightResult['percentage'] ?? -1), 'Overall result uses the positive-weight Final at 100 percent');
$periodZeroWeightPersistedStmt = $pdo->prepare('SELECT final_percentage FROM enrollments WHERE enrollment_id = ?');
$periodZeroWeightPersistedStmt->execute([$periodEnrollmentA]);
expect_same('95.00', (string) $periodZeroWeightPersistedStmt->fetchColumn(), 'Zero-weight period computation persists the positive-weight overall grade');

$pdo->beginTransaction();
$periodAssessmentPlaceholders = implode(',', array_fill(0, count($periodAssessmentIds), '?'));
$pdo->prepare("DELETE FROM assessment_scores WHERE assessment_id IN ({$periodAssessmentPlaceholders})")->execute($periodAssessmentIds);
$pdo->prepare("DELETE FROM assessments WHERE assessment_id IN ({$periodAssessmentPlaceholders})")->execute($periodAssessmentIds);
$pdo->prepare('DELETE FROM attendance_records WHERE enrollment_id IN (?, ?)')->execute([$periodEnrollmentA, $periodEnrollmentB]);
$pdo->prepare('DELETE FROM enrollments WHERE enrollment_id IN (?, ?)')->execute([$periodEnrollmentA, $periodEnrollmentB]);
$pdo->prepare('DELETE FROM students WHERE student_id IN (?, ?)')->execute([$periodStudentA, $periodStudentB]);
$pdo->prepare('DELETE FROM attendance_sessions WHERE cs_id = ?')->execute([$periodClassId]);
$pdo->prepare('DELETE FROM grading_configs WHERE config_id = ?')->execute([$periodConfigId]);
integration_retire_fixture_classes($pdo, [$periodClassId], [$periodCourseId]);
$pdo->commit();
echo "PASS: GRD-002 period date-range and computation integration coverage completed.\n";

[$weightPeriodComputeStatus, $weightPeriodComputeBody] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, [
    'classId' => (string) $weightClassId,
]);
expect_same(200, $weightPeriodComputeStatus, 'Period grade computation returns implemented complete/incomplete semantics');
$weightPeriodResult = integration_find_enrollment_result($weightPeriodComputeBody, $weightEnrollmentA);
expect_same('incomplete_period', $weightPeriodResult['status'] ?? null, 'Period computation reports an incomplete enrollment result rather than the removed pending-phase error');
$weightPersistedPercentageStmt = $pdo->prepare('SELECT final_percentage FROM enrollments WHERE enrollment_id = ?');
$weightPersistedPercentageStmt->execute([$weightEnrollmentA]);
expect_same('68.00', (string) $weightPersistedPercentageStmt->fetchColumn(), 'Period computation leaves the legacy persisted grade unchanged when the result is incomplete');
$pdo->prepare("UPDATE class_sections SET status = 'Archived' WHERE cs_id = ?")->execute([$weightClassId]);
[$weightArchivedPeriodComputeStatus, $weightArchivedPeriodComputeBody] = integration_http_json('/api/faculty/grades/compute', $facultyAccessToken, []);
expect_same(200, $weightArchivedPeriodComputeStatus, 'Batch period computation handles archived period offerings through the implemented result contract');
expect_same('ok', $weightArchivedPeriodComputeBody['status'] ?? null, 'Archived period batch returns the normal computation status');
$weightPersistedPercentageStmt->execute([$weightEnrollmentA]);
expect_same('68.00', (string) $weightPersistedPercentageStmt->fetchColumn(), 'Archived period batch preserves the prior persisted grade');

$weightAuditStmt = $pdo->prepare(
    "SELECT actor_user_id, actor_display_name, target_type, target_id,
            before_state_json, after_state_json, previous_event_mac, event_mac
       FROM audit_events
      WHERE module_code = 'faculty_grading'
        AND action_code = 'grading_config_update'
        AND target_id = ?
      ORDER BY sequence_number DESC
      LIMIT 1"
);
$weightAuditStmt->execute([(string) $weightConfigId]);
$weightAudit = $weightAuditStmt->fetch(PDO::FETCH_ASSOC);
expect_true(is_array($weightAudit), 'Authoritative grade-weight save writes an audit event');
expect_same((string) $userId, (string) ($weightAudit['actor_user_id'] ?? ''), 'Grade-weight audit preserves the authenticated Faculty actor');
expect_same('grading_config', $weightAudit['target_type'] ?? null, 'Grade-weight audit targets the normalized configuration');
expect_true((string) ($weightAudit['after_state_json'] ?? '') !== '', 'Grade-weight audit stores normalized after-state');
expect_true(strlen((string) ($weightAudit['previous_event_mac'] ?? '')) > 0 && strlen((string) ($weightAudit['event_mac'] ?? '')) > 0, 'Grade-weight audit remains HMAC chained');

$pdo->beginTransaction();
$weightAllAssessmentIds = [$weightApiAssessmentId, $weightQuizTwoId, $weightExamId, $weightLegacyAssessmentId, $weightSharedAssessmentId, $weightLegacyFinalAssessmentId, $weightConcurrentAssessmentId];
$weightAssessmentPlaceholders = implode(',', array_fill(0, count($weightAllAssessmentIds), '?'));
$pdo->prepare("DELETE FROM assessment_scores WHERE assessment_id IN ({$weightAssessmentPlaceholders})")->execute($weightAllAssessmentIds);
$pdo->prepare("DELETE FROM assessments WHERE assessment_id IN ({$weightAssessmentPlaceholders})")->execute($weightAllAssessmentIds);
$pdo->prepare('DELETE FROM enrollments WHERE enrollment_id IN (?, ?)')->execute([$weightEnrollmentA, $weightEnrollmentB]);
$pdo->prepare('DELETE FROM students WHERE student_id IN (?, ?)')->execute([$weightStudentA, $weightStudentB]);
$pdo->prepare('DELETE FROM grading_configs WHERE course_id = ?')->execute([$weightCourseId]);
integration_retire_fixture_classes($pdo, [$weightClassId, $weightSharedClassId, $weightForeignClassId], [$weightCourseId]);
$pdo->commit();
echo "PASS: Authoritative grade-weight integration coverage completed.\n";

$pdo->beginTransaction();
$pdo->prepare('DELETE FROM assessment_scores WHERE assessment_id IN (?, ?)')->execute([$gradeAssessmentId, $rawAssessmentId]);
$pdo->prepare(
    'DELETE FROM attendance_record_corrections
      WHERE record_id IN (SELECT record_id FROM attendance_records WHERE enrollment_id IN (?, ?, ?))'
)->execute([$gradeEnrollmentA, $gradeEnrollmentB, $gradeEnrollmentC]);
$pdo->prepare('DELETE FROM attendance_records WHERE enrollment_id IN (?, ?, ?)')->execute([$gradeEnrollmentA, $gradeEnrollmentB, $gradeEnrollmentC]);
$pdo->prepare('DELETE FROM enrollments WHERE enrollment_id IN (?, ?, ?)')->execute([$gradeEnrollmentA, $gradeEnrollmentB, $gradeEnrollmentC]);
$pdo->prepare('DELETE FROM students WHERE student_id IN (?, ?, ?)')->execute([$gradeStudentA, $gradeStudentB, $gradeStudentC]);
$pdo->prepare('DELETE FROM assessments WHERE assessment_id IN (?, ?, ?, ?)')->execute([
    $gradeAssessmentId,
    $rawAssessmentId,
    (int) $disabledAssessmentId,
    (int) $enabledAssessmentId,
]);
// Faculty attendance mutations are audited with a class-section scope. The
// append-only audit foreign key intentionally prevents deleting those sections;
// archive all disposable sections and preserve their truthful history. The
// old timestamp keeps later live tests selecting the seeded active sections.
$pdo->prepare(
    "UPDATE class_sections
        SET status = 'Archived', created_at = TIMESTAMP '2000-01-01 00:00:00'
      WHERE cs_id IN (?, ?, ?, ?, ?, ?, ?)"
)->execute([
    $classEditOwnedId,
    $classEditForeignId,
    $attendanceClassId,
    $attendanceOtherClassId,
    $gradeClassId,
    $gradeOtherClassId,
    $unownedGradeClassId,
]);
$pdo->prepare(
    "UPDATE system_settings SET setting_value = ?, updated_at = CURRENT_TIMESTAMP(6)
     WHERE setting_key = 'grading_defaults'"
)->execute([$originalGradingDefaultsJson]);
$pdo->commit();
echo "PASS: Persisted assessment-transmutation integration coverage completed.\n";

// Authenticated password-change coverage uses a disposable account so the
// documented demo credentials remain available to the rest of this suite.
$passwordChangeEmail = 'password-change-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph';
$passwordChangeOld = 'OldPassword1!';
$passwordChangeNew = 'NewPassword2@';
$passwordChangeInsert = $pdo->prepare(
    "INSERT INTO user_accounts (login_email, password_hash, role, display_name, status)
     VALUES (?, ?, 'faculty', 'Password Change Integration User', 'Active')
     RETURNING user_id"
);
$passwordChangeInsert->execute([$passwordChangeEmail, password_hash($passwordChangeOld, PASSWORD_DEFAULT)]);
$passwordChangeUserId = (int) $passwordChangeInsert->fetchColumn();
$passwordChangeDirectLogin = auth_runtime_login($pdo, $config, [
    'email' => $passwordChangeEmail,
    'password' => $passwordChangeOld,
], [
    'request_id' => 'password-change-refresh-' . bin2hex(random_bytes(4)),
    'ip_address' => '127.0.0.1',
    'user_agent' => 'Password Change Integration Test',
    'http_method' => 'POST',
    'endpoint' => '/api/auth/login',
]);
expect_same('direct_login', $passwordChangeDirectLogin['type'], 'Password-change fixture issues a real refresh credential');
$passwordChangeRefreshToken = (string) $passwordChangeDirectLogin['credentials']['refresh_token'];

// 9.26 Remember me carries through the 2FA code step in the challenge token claim `remember`.
$mfaRememberKey = config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY');
$mfaRememberContext = [
    'request_id' => 'remember-mfa-' . bin2hex(random_bytes(4)),
    'ip_address' => '127.0.0.1',
    'user_agent' => 'Remember Me MFA Integration Test',
    'http_method' => 'POST',
    'endpoint' => '/api/auth/login',
];
$mfaRememberFlag = $pdo->prepare('SELECT remembered FROM auth_sessions WHERE session_id = ?');
$mfaRememberAudit = $pdo->prepare('SELECT description FROM audit_events WHERE action_code = ? AND actor_user_id = ? ORDER BY sequence_number DESC LIMIT 1');
$mfaRememberChallenge = static function (string $label, ?bool $remember) use ($pdo, $config, $createMfaFixture, $mfaRememberContext, $mfaRememberKey): array {
    $fixture = $createMfaFixture($pdo, $config, "remember-mfa-{$label}-" . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph');
    if ($remember === null) {
        // A token issued before this feature has no `remember` claim at all.
        $userStmt = $pdo->prepare('SELECT user_id, login_email, role, display_name, status, token_version FROM user_accounts WHERE user_id = ?');
        $userStmt->execute([$fixture['user_id']]);
        $token = auth_issue_two_factor_challenge($config, $userStmt->fetch(PDO::FETCH_ASSOC))['two_factor_challenge_token'];
        $claims = jwt_decode($token, $mfaRememberKey, 'mfa_challenge');
        unset($claims['remember']);
    } else {
        $body = ['email' => '', 'password' => 'GoogleMfaPass1!', 'remember' => $remember];
        $emailStmt = $pdo->prepare('SELECT login_email FROM user_accounts WHERE user_id = ?');
        $emailStmt->execute([$fixture['user_id']]);
        $body['email'] = (string) $emailStmt->fetchColumn();
        $login = auth_runtime_login($pdo, $config, $body, $mfaRememberContext);
        expect_same('two_factor_required', $login['type'], "Remember me 2FA ({$label}): password step asks for the code");
        $claims = jwt_decode($login['two_factor_challenge_token'], $mfaRememberKey, 'mfa_challenge');
        expect_same($remember, $claims['remember'] ?? null, "Remember me 2FA ({$label}): challenge token carries remember={$label}");
    }
    return [$fixture, $claims];
};
$mfaRememberCode = static fn(array $fixture): string => mfa_compute_totp($fixture['secret'], intdiv(time(), 30))['code'];
foreach ([['on', true], ['off', false], ['legacy', null]] as [$label, $remember]) {
    [$fixture, $claims] = $mfaRememberChallenge("verify-{$label}", $remember);
    $result = mfa_runtime_verify($pdo, $config, $claims, $mfaRememberCode($fixture), $mfaRememberContext + ['endpoint' => '/api/auth/mfa/verify']);
    $expectOn = $remember === true;
    $mfaRememberFlag->execute([(int) $result['credentials']['session']['session_id']]);
    expect_true(filter_var($mfaRememberFlag->fetchColumn(), FILTER_VALIDATE_BOOLEAN) === $expectOn, "Remember me 2FA: TOTP verify ({$label}) stores remembered=" . ($expectOn ? 'true' : 'false'));
    expect_true($expectOn ? is_int($result['credentials']['cookie_ttl']) : $result['credentials']['cookie_ttl'] === null, "Remember me 2FA: TOTP verify ({$label}) cookie TTL " . ($expectOn ? 'is an int' : 'is null'));
    $mfaRememberAudit->execute(['mfa_verification_success', $fixture['user_id']]);
    expect_true(str_ends_with((string) $mfaRememberAudit->fetchColumn(), $expectOn ? ' Remember me: on.' : ' Remember me: off.'), "Remember me 2FA: TOTP verify ({$label}) audit suffix");
}
foreach ([['on', true], ['off', false]] as [$label, $remember]) {
    [$fixture, $claims] = $mfaRememberChallenge("recover-{$label}", $remember);
    $result = mfa_runtime_recover($pdo, $config, $claims, $fixture['recovery_code'], $mfaRememberContext + ['endpoint' => '/api/auth/mfa/recover']);
    $mfaRememberFlag->execute([(int) $result['credentials']['session']['session_id']]);
    expect_true(filter_var($mfaRememberFlag->fetchColumn(), FILTER_VALIDATE_BOOLEAN) === $remember, "Remember me 2FA: recovery code ({$label}) stores remembered flag");
    expect_true($remember ? is_int($result['credentials']['cookie_ttl']) : $result['credentials']['cookie_ttl'] === null, "Remember me 2FA: recovery code ({$label}) cookie TTL");
    $mfaRememberAudit->execute(['mfa_recovery_success', $fixture['user_id']]);
    expect_true(str_ends_with((string) $mfaRememberAudit->fetchColumn(), $remember ? ' Remember me: on.' : ' Remember me: off.'), "Remember me 2FA: recovery code ({$label}) audit suffix");
}

// 9.26 Remember me: a remembered session has no idle limit but keeps its fixed 7-day end and every revocation.
$rememberContext = [
    'request_id' => 'remember-me-' . bin2hex(random_bytes(4)),
    'ip_address' => '127.0.0.1',
    'user_agent' => 'Remember Me Integration Test',
    'http_method' => 'POST',
    'endpoint' => '/api/auth/login',
];
$rememberEmail = 'remember-me-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph';
$rememberPassword = 'RememberPass1!';
$rememberInsert = $pdo->prepare(
    "INSERT INTO user_accounts (login_email, password_hash, role, display_name, status)
     VALUES (?, ?, 'faculty', 'Remember Me Integration User', 'Active')
     RETURNING user_id"
);
$rememberInsert->execute([$rememberEmail, password_hash($rememberPassword, PASSWORD_DEFAULT)]);
$rememberUserId = (int) $rememberInsert->fetchColumn();
$rememberFlag = $pdo->prepare('SELECT remembered FROM auth_sessions WHERE session_id = ?');
$rememberAuditLast = $pdo->prepare(
    "SELECT description FROM audit_events WHERE action_code = 'login_success' AND actor_user_id = ? ORDER BY sequence_number DESC LIMIT 1"
);
$rememberSigningKey = config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY');
$rememberAge = static fn(PDO $pdo, int $sessionId, string $interval) => $pdo
    ->prepare("UPDATE auth_sessions SET last_seen_at = CURRENT_TIMESTAMP(6) - INTERVAL '{$interval}' WHERE session_id = ?")
    ->execute([$sessionId]);

$rememberOn = auth_runtime_login($pdo, $config, ['email' => $rememberEmail, 'password' => $rememberPassword, 'remember' => true], $rememberContext);
$rememberOff = auth_runtime_login($pdo, $config, ['email' => $rememberEmail, 'password' => $rememberPassword], $rememberContext);
expect_same('direct_login', $rememberOn['type'], 'Remember me: ticked password sign-in is direct');
$rememberOnCreds = $rememberOn['credentials'];
$rememberOffCreds = $rememberOff['credentials'];
$rememberFlag->execute([(int) $rememberOnCreds['session']['session_id']]);
expect_true(filter_var($rememberFlag->fetchColumn(), FILTER_VALIDATE_BOOLEAN) === true, 'Remember me: ticked sign-in stores remembered=true');
$rememberFlag->execute([(int) $rememberOffCreds['session']['session_id']]);
expect_true(filter_var($rememberFlag->fetchColumn(), FILTER_VALIDATE_BOOLEAN) === false, 'Remember me: unticked sign-in stores remembered=false');
expect_true(is_int($rememberOnCreds['cookie_ttl']) && $rememberOnCreds['cookie_ttl'] > 604000 && $rememberOnCreds['cookie_ttl'] <= 604799, 'Remember me: ticked cookie keeps Max-Age until the fixed 7-day end');
expect_same(null, $rememberOffCreds['cookie_ttl'], 'Remember me: unticked cookie has no Max-Age (browser-session cookie)');

// Audit suffix on the password sign-in success event.
$rememberAuditLast->execute([$rememberUserId]);
expect_true(str_ends_with((string) $rememberAuditLast->fetchColumn(), ' Remember me: off.'), 'Remember me: unticked sign-in audit ends with "Remember me: off."');
$rememberOnAudit = auth_runtime_login($pdo, $config, ['email' => $rememberEmail, 'password' => $rememberPassword, 'remember' => true], $rememberContext);
$rememberAuditLast->execute([$rememberUserId]);
expect_true(str_ends_with((string) $rememberAuditLast->fetchColumn(), ' Remember me: on.'), 'Remember me: ticked sign-in audit ends with "Remember me: on."');

// Idle: 2 hours without activity.
$rememberAge($pdo, (int) $rememberOnCreds['session']['session_id'], '2 hours');
$rememberAge($pdo, (int) $rememberOffCreds['session']['session_id'], '2 hours');
$rememberOffExpired = false;
try {
    auth_verify_access_token($pdo, $config, $rememberOffCreds['access_token'], $rememberSigningKey);
} catch (AuthException) {
    $rememberOffExpired = true;
}
expect_true($rememberOffExpired, 'Remember me: an idle unremembered session is rejected by access-token verification');
// The activity touch (X-DentiSys-User-Activity) works on a remembered idle session and is refused for an unremembered one.
$_SERVER['HTTP_X_DENTISYS_USER_ACTIVITY'] = '1';
$rememberOnContext = auth_verify_access_token($pdo, $config, $rememberOnCreds['access_token'], $rememberSigningKey);
$rememberTouch = $pdo->prepare("SELECT last_seen_at > CURRENT_TIMESTAMP(6) - INTERVAL '1 hour' FROM auth_sessions WHERE session_id = ?");
$rememberTouch->execute([(int) $rememberOnCreds['session']['session_id']]);
expect_true(filter_var($rememberTouch->fetchColumn(), FILTER_VALIDATE_BOOLEAN), 'Remember me: activity touch still updates last_seen_at on a remembered session');
$rememberOffTouchRefused = false;
try {
    auth_verify_access_token($pdo, $config, $rememberOffCreds['access_token'], $rememberSigningKey);
} catch (AuthException) {
    $rememberOffTouchRefused = true;
}
expect_true($rememberOffTouchRefused, 'Remember me: activity touch is refused for an idle unremembered session');
unset($_SERVER['HTTP_X_DENTISYS_USER_ACTIVITY']);
expect_true($rememberOnContext['remembered'] === true, 'Remember me: an idle remembered session still verifies and reports remembered=true');
$rememberMe = auth_runtime_me($pdo, $config, $rememberContext + ['auth_header' => 'Bearer ' . $rememberOnCreds['access_token']]);
expect_same(true, $rememberMe['remembered'], 'Remember me: /api/auth/me returns remembered=true');

$rememberAge($pdo, (int) $rememberOnCreds['session']['session_id'], '2 hours');
$rememberAge($pdo, (int) $rememberOffCreds['session']['session_id'], '2 hours');
$rememberOnRefresh = auth_runtime_refresh($pdo, $config, $rememberContext, $rememberOnCreds['refresh_token']);
expect_same('rotated', $rememberOnRefresh['type'], 'Remember me: refresh of an idle remembered session succeeds');
expect_true(is_int($rememberOnRefresh['cookie_ttl']) && $rememberOnRefresh['cookie_ttl'] <= 604799, 'Remember me: refresh keeps the cookie Max-Age at the fixed session end');
$rememberOffRefresh = auth_runtime_refresh($pdo, $config, $rememberContext, $rememberOffCreds['refresh_token']);
expect_same('expired', $rememberOffRefresh['type'], 'Remember me: refresh of an idle unremembered session expires');
$rememberOffRevoked = $pdo->prepare('SELECT revoked_at FROM auth_sessions WHERE session_id = ?');
$rememberOffRevoked->execute([(int) $rememberOffCreds['session']['session_id']]);
expect_true($rememberOffRevoked->fetchColumn() !== null, 'Remember me: the idle unremembered session is revoked by the expired refresh');

// Refreshing an unremembered session keeps a session cookie.
$rememberFresh = auth_runtime_login($pdo, $config, ['email' => $rememberEmail, 'password' => $rememberPassword], $rememberContext)['credentials'];
$rememberFreshRefresh = auth_runtime_refresh($pdo, $config, $rememberContext, $rememberFresh['refresh_token']);
expect_same(null, $rememberFreshRefresh['cookie_ttl'], 'Remember me: refresh of an unremembered session still has no Max-Age');

// Sign-out ends a remembered session.
$rememberLogout = auth_runtime_logout($pdo, $config, $rememberContext, $rememberOnRefresh['child_raw_token']);
expect_same('completed', $rememberLogout['type'], 'Remember me: sign-out completes for a remembered session');
$rememberLoggedOut = false;
try {
    auth_verify_access_token($pdo, $config, $rememberOnCreds['access_token'], $rememberSigningKey);
} catch (AuthException) {
    $rememberLoggedOut = true;
}
expect_true($rememberLoggedOut, 'Remember me: sign-out ends the remembered session');

// API: non-boolean remember is a 400; a ticked sign-in survives a revocation path only until it happens (password change).
[$rememberBadStatus] = integration_http_json('/api/auth/login', '', ['email' => $rememberEmail, 'password' => $rememberPassword, 'remember' => 'yes']);
expect_same(400, $rememberBadStatus, 'Remember me: non-boolean remember on login is rejected with 400');
[$rememberHttpStatus, $rememberHttpBody] = integration_http_json('/api/auth/login', '', ['email' => $rememberEmail, 'password' => $rememberPassword, 'remember' => true]);
expect_same(200, $rememberHttpStatus, 'Remember me: ticked HTTP sign-in succeeds');
$rememberHttpToken = (string) ($rememberHttpBody['access_token'] ?? '');
[$rememberHttpMeStatus, $rememberHttpMe] = integration_http_get_json('/api/auth/me', $rememberHttpToken);
expect_same(true, $rememberHttpMe['remembered'] ?? null, 'Remember me: GET /api/auth/me over HTTP returns remembered=true');
[$rememberPwStatus] = integration_http_json('/api/auth/password/change', $rememberHttpToken, [
    'current_password' => $rememberPassword,
    'new_password' => 'RememberNew2@',
    'confirm_password' => 'RememberNew2@',
]);
expect_same(200, $rememberPwStatus, 'Remember me: password change succeeds on a remembered session');
[$rememberPwMeStatus] = integration_http_get_json('/api/auth/me', $rememberHttpToken);
expect_same(401, $rememberPwMeStatus, 'Remember me: password change ends the remembered session');

// The Superadmin is never remembered.
$pdo->beginTransaction();
$rememberSuperLocked = auth_lock_user_for_session($pdo, $superUserId);
$rememberSuperCreds = auth_issue_credentials($pdo, $rememberSuperLocked, $config, $rememberContext, 'password', null, true);
$pdo->commit();
$rememberFlag->execute([(int) $rememberSuperCreds['session']['session_id']]);
expect_true(filter_var($rememberFlag->fetchColumn(), FILTER_VALIDATE_BOOLEAN) === false, 'Remember me: Superadmin remember=true stores remembered=false');
expect_same(null, $rememberSuperCreds['cookie_ttl'], 'Remember me: Superadmin cookie has no Max-Age');
$pdo->beginTransaction();
auth_revoke_session($pdo, (int) $rememberSuperCreds['session']['session_id'], 'Remember me test cleanup', new DateTimeImmutable('now', new DateTimeZone('UTC')));
$pdo->commit();


[$passwordChangeLoginStatus, $passwordChangeLoginBody] = integration_http_json('/api/auth/login', '', [
    'email' => $passwordChangeEmail,
    'password' => $passwordChangeOld,
]);
expect_same(200, $passwordChangeLoginStatus, 'Password-change fixture can sign in');
$passwordChangeAccessToken = (string) ($passwordChangeLoginBody['access_token'] ?? '');
expect_true($passwordChangeAccessToken !== '', 'Password-change fixture receives an access token');

[$passwordChangeWrongStatus, $passwordChangeWrongBody] = integration_http_json('/api/auth/password/change', $passwordChangeAccessToken, [
    'current_password' => 'WrongPassword3#',
    'new_password' => $passwordChangeNew,
    'confirm_password' => $passwordChangeNew,
]);
expect_same(422, $passwordChangeWrongStatus, 'Wrong current password is rejected');
expect_same('current_password', $passwordChangeWrongBody['errors'][0]['field'] ?? null, 'Wrong current password identifies the current_password field');

[$passwordChangeReuseStatus, $passwordChangeReuseBody] = integration_http_json('/api/auth/password/change', $passwordChangeAccessToken, [
    'current_password' => $passwordChangeOld,
    'new_password' => $passwordChangeOld,
    'confirm_password' => $passwordChangeOld,
]);
expect_same(422, $passwordChangeReuseStatus, 'Exact current-password reuse is rejected');
expect_same('new_password', $passwordChangeReuseBody['errors'][0]['field'] ?? null, 'Password reuse identifies the new_password field');

[$passwordChangeStatus, $passwordChangeBody] = integration_http_json('/api/auth/password/change', $passwordChangeAccessToken, [
    'current_password' => $passwordChangeOld,
    'new_password' => $passwordChangeNew,
    'confirm_password' => $passwordChangeNew,
]);
expect_same(200, $passwordChangeStatus, 'Authenticated password change succeeds');
expect_same(true, $passwordChangeBody['sign_in_again'] ?? null, 'Password change asks the client to sign in again');

[$passwordChangeMeStatus] = integration_http_get_json('/api/auth/me', $passwordChangeAccessToken);
expect_same(401, $passwordChangeMeStatus, 'Password change invalidates the existing access token');
$passwordChangeRefreshRejected = false;
try {
    auth_runtime_refresh($pdo, $config, [
        'request_id' => 'password-change-refresh-check-' . bin2hex(random_bytes(4)),
        'ip_address' => '127.0.0.1',
        'user_agent' => 'Password Change Integration Test',
        'http_method' => 'POST',
        'endpoint' => '/api/auth/refresh',
    ], $passwordChangeRefreshToken);
} catch (ChallengeException) {
    $passwordChangeRefreshRejected = true;
}
expect_true($passwordChangeRefreshRejected, 'Password change invalidates an existing refresh credential');

[$passwordChangeOldLoginStatus] = integration_http_json('/api/auth/login', '', [
    'email' => $passwordChangeEmail,
    'password' => $passwordChangeOld,
]);
expect_same(401, $passwordChangeOldLoginStatus, 'Old password no longer authenticates after change');

[$passwordChangeNewLoginStatus, $passwordChangeNewLoginBody] = integration_http_json('/api/auth/login', '', [
    'email' => $passwordChangeEmail,
    'password' => $passwordChangeNew,
]);
expect_same(200, $passwordChangeNewLoginStatus, 'New password authenticates after change');
$passwordChangeVersionStmt = $pdo->prepare('SELECT token_version, password_hash FROM user_accounts WHERE user_id = ?');
$passwordChangeVersionStmt->execute([$passwordChangeUserId]);
$passwordChangeAccount = $passwordChangeVersionStmt->fetch(PDO::FETCH_ASSOC);
expect_same(1, (int) ($passwordChangeAccount['token_version'] ?? -1), 'Password change increments token_version exactly once');
expect_true(password_verify($passwordChangeNew, (string) ($passwordChangeAccount['password_hash'] ?? '')), 'Password change stores the new password hash');
$passwordChangeAuditStmt = $pdo->prepare(
    "SELECT description, before_state_json, after_state_json
       FROM audit_events
      WHERE action_code = 'password_changed' AND actor_user_id = ?
      ORDER BY sequence_number DESC
      LIMIT 1"
);
$passwordChangeAuditStmt->execute([$passwordChangeUserId]);
$passwordChangeAudit = $passwordChangeAuditStmt->fetch(PDO::FETCH_ASSOC);
expect_true(is_array($passwordChangeAudit), 'Password change writes an audit event');
expect_same(null, $passwordChangeAudit['before_state_json'] ?? null, 'Password audit does not store a before password state');
expect_same(null, $passwordChangeAudit['after_state_json'] ?? null, 'Password audit does not store an after password state');
expect_true(!str_contains((string) json_encode($passwordChangeAudit), $passwordChangeOld)
    && !str_contains((string) json_encode($passwordChangeAudit), $passwordChangeNew), 'Password audit contains no password values');

// Audit coverage: security and academic mutations append audit events.
$auditCountStmt = $pdo->prepare('SELECT COUNT(*) FROM audit_events WHERE action_code = ?');
$auditCount = static function (string $actionCode) use ($auditCountStmt): int {
    $auditCountStmt->execute([$actionCode]);
    return (int) $auditCountStmt->fetchColumn();
};
$loginFailedBefore = $auditCount('login_failed');
[$wrongPasswordStatus] = integration_http_json('/api/auth/login', '', [
    'email' => 'faculty@bicol-u.edu.ph',
    'password' => 'Definitely-Wrong-Password-1!',
]);
expect_same(401, $wrongPasswordStatus, 'Wrong password sign-in is rejected');
expect_same($loginFailedBefore + 1, $auditCount('login_failed'), 'Failed password sign-in is audited');
$failedLoginAudit = $pdo->query(
    "SELECT description, before_state_json, after_state_json FROM audit_events
      WHERE action_code = 'login_failed' ORDER BY sequence_number DESC LIMIT 1"
)->fetch(PDO::FETCH_ASSOC);
expect_true(!str_contains((string) json_encode($failedLoginAudit), 'Definitely-Wrong-Password-1!'), 'Failed sign-in audit never stores the password');

$revokeMfaFixture = $createMfaFixture($pdo, $config, 'mfa-revoke-' . bin2hex(random_bytes(4)) . '@bicol-u.edu.ph');
$pdo->beginTransaction();
$revokeMfaLocked = auth_lock_user_for_session($pdo, (int) $revokeMfaFixture['user_id']);
$revokeMfaSession = auth_create_session($pdo, $revokeMfaLocked, '127.0.0.1', 'PostgreSQL Integration Test', null, new DateTimeImmutable('+1 hour', new DateTimeZone('UTC')));
$pdo->commit();
$revokeMfaToken = auth_issue_access_token(
    ['user_id' => $revokeMfaLocked['user_id'], 'role' => $revokeMfaLocked['role'], 'token_version' => $revokeMfaLocked['token_version']],
    $revokeMfaSession,
    config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY')
)['token'];
[$mfaRevokeStatus] = integration_http_json('/api/auth/mfa/settings/revoke', $revokeMfaToken, [
    'code' => mfa_compute_totp($revokeMfaFixture['secret'], intdiv(time(), 30))['code'],
]);
expect_same(200, $mfaRevokeStatus, 'Account owner can disable authenticator 2FA with a current code');
$mfaRevokeAuditStmt = $pdo->prepare("SELECT COUNT(*) FROM audit_events WHERE action_code = 'mfa_revoked' AND target_id = ?");
$mfaRevokeAuditStmt->execute([(string) $revokeMfaFixture['user_id']]);
expect_same(1, (int) $mfaRevokeAuditStmt->fetchColumn(), 'Disabling authenticator 2FA is audited');

// Dean audit trail: server-side filters and paging, with target, reason and
// the display name recorded at the time.
[$auditTrailStatus, $auditTrailBody] = integration_http_get_json('/api/admin/audit-logs?area=' . rawurlencode('Sign-in & security') . '&q=' . rawurlencode('mfa-revoke-'), $superAccessToken);
expect_same(200, $auditTrailStatus, 'Superadmin audit trail loads');
$auditTrailRevoke = null;
foreach ($auditTrailBody['entries'] ?? [] as $auditTrailRow) {
    if (($auditTrailRow['details']['technical']['actionCode'] ?? null) === 'mfa_revoked' && str_starts_with((string) ($auditTrailRow['who']['email'] ?? ''), 'mfa-revoke-')) {
        $auditTrailRevoke = $auditTrailRow;
    }
}
expect_true(is_array($auditTrailRevoke), 'Dean audit trail returns the MFA revoke event');
expect_same('2FA turned off', $auditTrailRevoke['what'] ?? null, 'Audit trail rows carry the readable label');
expect_same('Sign-in & security', $auditTrailRevoke['area'] ?? null, 'Audit trail rows carry their area');
expect_same('Revoked by account owner', $auditTrailRevoke['details']['reason'] ?? null, 'Audit trail rows include the reason');
expect_same('Google MFA Integration User', $auditTrailRevoke['who']['name'] ?? null, 'Audit trail rows include the display name recorded at the time');
expect_true(preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/', (string) ($auditTrailRevoke['occurredAt'] ?? '')) === 1, 'Audit trail times are Asia/Manila ISO-8601');
expect_true(in_array('Sign-in & security', $auditTrailBody['areas'] ?? [], true) && in_array('People & accounts', $auditTrailBody['areas'] ?? [], true), 'Audit trail area list is not narrowed by the area filter');
expect_true(($auditTrailBody['attention']['mfaTurnedOff'] ?? 0) >= 1, 'Audit trail attention counts include the 2FA turned off event');
[$auditPageOneStatus, $auditPageOne] = integration_http_get_json('/api/admin/audit-logs?page=1', $superAccessToken);
[$auditPageTwoStatus, $auditPageTwo] = integration_http_get_json('/api/admin/audit-logs?page=2', $superAccessToken);
expect_same([200, 200], [$auditPageOneStatus, $auditPageTwoStatus], 'Audit trail pages load');
expect_same(min(50, (int) ($auditPageOne['total'] ?? 0)), count($auditPageOne['entries'] ?? []), 'Audit trail pages hold 50 entries');
expect_true(($auditPageOne['entries'][0]['id'] ?? null) !== ($auditPageTwo['entries'][0]['id'] ?? ''), 'Audit trail page 2 returns different rows');
[$auditBadDateStatus] = integration_http_get_json('/api/admin/audit-logs?from=yesterday', $superAccessToken);
expect_same(422, $auditBadDateStatus, 'Audit trail rejects a malformed date');

// BIO-002 / BIO-005: the Dean can revoke an enrollment, an inactive Student's
// enrollment is deleted, and the sweep expires ended references and dates undated ones. Fixtures use
// "enrolling" profiles (no stored reference); the biometric sidecar is off in
// the test environment, so a stored reference cannot be deleted here.
$bioStudentStmt = $pdo->prepare(
    "INSERT INTO students (student_number, first_name, last_name, bu_email, status)
     VALUES (?, 'Biometric', ?, ?, 'active') RETURNING student_id"
);
$bioEnrollStmt = $pdo->prepare("INSERT INTO enrollments (student_id, cs_id, status) VALUES (?, ?, 'Active')");
$bioProfileStmt = $pdo->prepare(
    "INSERT INTO biometric_profiles (student_id, consent_status, face_enrolled, enrollment_status, reference_expires_on)
     VALUES (?, 'approved', 0, 'enrolling', ?)"
);
$bioStatusStmt = $pdo->prepare('SELECT enrollment_status, consent_status FROM biometric_profiles WHERE student_id = ?');
$bioStudents = [];
foreach (['Dean', 'Inactive', 'Expired', 'Stored', 'Dated'] as $bioLabel) {
    $bioSuffix = strtolower(bin2hex(random_bytes(3)));
    $bioStudentStmt->execute(['BIO-' . strtoupper($bioSuffix), $bioLabel, "bio-{$bioSuffix}@bicol-u.edu.ph"]);
    $bioStudents[$bioLabel] = (int) $bioStudentStmt->fetchColumn();
    $bioEnrollStmt->execute([$bioStudents[$bioLabel], $studentClassId]);
}
$bioProfileStmt->execute([$bioStudents['Dean'], '2099-12-31']);
$bioProfileStmt->execute([$bioStudents['Inactive'], '2099-12-31']);
$bioProfileStmt->execute([$bioStudents['Expired'], '2020-12-31']);
$bioProfileStmt->execute([$bioStudents['Dated'], null]); // enrolled while faces did not expire: no stored date
$bioExpectedEnd = academic_latest_term_end(academic_student_term_dates($pdo, $bioStudents['Dated']))['endDate'] ?? null;
$pdo->prepare(
    "INSERT INTO biometric_profiles
        (student_id, consent_status, face_enrolled, enrollment_status, protected_object_reference, reference_expires_on, enrolled_at)
     VALUES (?, 'approved', 1, 'active', 'integration-stored-reference', '2099-12-31', CURRENT_TIMESTAMP(6))"
)->execute([$bioStudents['Stored']]);

[$deanRevokeStatus] = integration_http_json('/api/admin/biometrics/revoke', $superAccessToken, [
    'studentId' => $bioStudents['Dean'],
    'reason' => 'Enrollment captured in poor lighting',
]);
expect_same(200, $deanRevokeStatus, 'The Superadmin can revoke a Student biometric enrollment');
$bioStatusStmt->execute([$bioStudents['Dean']]);
expect_same(['enrollment_status' => 'revoked', 'consent_status' => 'approved'], $bioStatusStmt->fetch(PDO::FETCH_ASSOC), 'Dean revocation deletes the enrollment and keeps consent so the Student can re-enroll');
[$deanRevokeAgainStatus] = integration_http_json('/api/admin/biometrics/revoke', $superAccessToken, [
    'studentId' => $bioStudents['Dean'],
    'reason' => 'Enrollment captured in poor lighting',
]);
expect_same(409, $deanRevokeAgainStatus, 'Revoking an enrollment that is no longer active is refused');
[$facultyRevokeStatus] = integration_http_json('/api/admin/biometrics/revoke', $facultyAccessToken, [
    'studentId' => $bioStudents['Inactive'],
    'reason' => 'Faculty must not revoke enrollments',
]);
expect_same(403, $facultyRevokeStatus, 'Faculty cannot revoke a Student biometric enrollment');
[$deanRevokeDeniedStatus] = integration_http_json('/api/admin/biometrics/revoke', $adminAccessToken, ['studentId' => $bioStudents['Inactive'], 'reason' => 'The Dean no longer revokes enrollments']);
expect_same(403, $deanRevokeDeniedStatus, 'Only the Superadmin can revoke a Student biometric enrollment (4.1)');
[$storedRevokeStatus] = integration_http_json('/api/admin/biometrics/revoke', $superAccessToken, [
    'studentId' => $bioStudents['Stored'],
    'reason' => 'Stored reference cannot be deleted here',
]);
expect_same(503, $storedRevokeStatus, 'Revocation is refused when the stored reference cannot be deleted');
$bioStatusStmt->execute([$bioStudents['Stored']]);
expect_same('active', $bioStatusStmt->fetch(PDO::FETCH_ASSOC)['enrollment_status'] ?? null, 'A refused revocation leaves the enrollment unchanged');

[$inactiveStatus] = integration_http_put_json('/api/faculty/students/' . $bioStudents['Inactive'], $seedFacultyAccessToken, ['status' => 'disabled']);
expect_same(200, $inactiveStatus, 'Faculty can set a Student inactive');
$bioStatusStmt->execute([$bioStudents['Inactive']]);
expect_same('revoked', $bioStatusStmt->fetch(PDO::FETCH_ASSOC)['enrollment_status'] ?? null, 'Setting a Student inactive deletes their biometric enrollment');

exec(escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__DIR__ . '/../../backend/bin/expire-biometrics.php') . ' 2>&1', $bioSweepOutput);
$bioStatusStmt->execute([$bioStudents['Expired']]);
expect_same('expired', $bioStatusStmt->fetch(PDO::FETCH_ASSOC)['enrollment_status'] ?? null, 'The sweep expires an enrollment whose validity ended: ' . implode(' | ', array_slice($bioSweepOutput, -3)));
// The sweep stores the resolved term end on a profile without a date and leaves its status alone.
expect_true($bioExpectedEnd !== null && $bioExpectedEnd >= date('Y-m-d'), 'The Dated fixture class has a term that has not ended');
$bioDatedStmt = $pdo->prepare('SELECT enrollment_status, reference_expires_on FROM biometric_profiles WHERE student_id = ?');
$bioDatedStmt->execute([$bioStudents['Dated']]);
expect_same(['enrollment_status' => 'enrolling', 'reference_expires_on' => $bioExpectedEnd], $bioDatedStmt->fetch(PDO::FETCH_ASSOC), 'The sweep dates a profile that has no expiry yet');
$bioAuditStmt = $pdo->prepare('SELECT COUNT(*) FROM audit_events WHERE action_code = ?');
foreach (['biometric_enrollment_revoked_by_dean', 'biometric_enrollment_revoked_inactive', 'biometric_enrollment_expired'] as $bioAction) {
    $bioAuditStmt->execute([$bioAction]);
    expect_true((int) $bioAuditStmt->fetchColumn() > 0, "Biometric deletion is audited ({$bioAction})");
}
$pdo->prepare("UPDATE biometric_profiles SET enrollment_status = 'not_enrolled', face_enrolled = 0, protected_object_reference = NULL, reference_expires_on = NULL, enrolled_at = NULL WHERE student_id = ?")
    ->execute([$bioStudents['Stored']]);

// Score matrix saves are all or nothing, and clearing a cell deletes the score
// while the audit event keeps the removed value.
$batchAssessmentStmt = $pdo->prepare(
    "INSERT INTO assessments (cs_id, title, type, grading_period, max_score, weight, status)
     VALUES (?, ?, 'Quiz', 'Midterm', 10, 1, 'Active') RETURNING assessment_id"
);
$batchAssessmentStmt->execute([$studentClassId, 'Batch Fixture A']);
$batchAssessmentA = (int) $batchAssessmentStmt->fetchColumn();
$batchAssessmentStmt->execute([$studentClassId, 'Batch Fixture B']);
$batchAssessmentB = (int) $batchAssessmentStmt->fetchColumn();
$batchScoreStmt = $pdo->prepare('SELECT score FROM assessment_scores WHERE assessment_id = ? AND student_id = ?');
$batchScore = static function (int $assessmentId) use ($batchScoreStmt, $invitedStudentId): ?string {
    $batchScoreStmt->execute([$assessmentId, $invitedStudentId]);
    $value = $batchScoreStmt->fetchColumn();
    return $value === false ? null : (string) $value;
};
[$batchSaveStatus, $batchSaveBody] = integration_http_json('/api/faculty/scores', $seedFacultyAccessToken, ['batches' => [
    ['assessmentId' => $batchAssessmentA, 'scores' => [['studentId' => (string) $invitedStudentId, 'score' => 5]]],
    ['assessmentId' => $batchAssessmentB, 'scores' => [['studentId' => (string) $invitedStudentId, 'score' => 7]]],
]]);
expect_same(200, $batchSaveStatus, 'Faculty can save scores for several assessments in one request');
expect_same(2, $batchSaveBody['savedCount'] ?? null, 'Batch save reports every saved score');
expect_same(['5.00', '7.00'], [$batchScore($batchAssessmentA), $batchScore($batchAssessmentB)], 'Batch save stores both assessments');
[$batchInvalidStatus] = integration_http_json('/api/faculty/scores', $seedFacultyAccessToken, ['batches' => [
    ['assessmentId' => $batchAssessmentA, 'scores' => [['studentId' => (string) $invitedStudentId, 'score' => 6]]],
    ['assessmentId' => $batchAssessmentB, 'scores' => [['studentId' => (string) $invitedStudentId, 'score' => 99]]],
]]);
expect_same(422, $batchInvalidStatus, 'A batch with one invalid score is rejected');
expect_same('5.00', $batchScore($batchAssessmentA), 'A rejected batch saves nothing, not even its valid scores');
[$clearScoreStatus, $clearScoreBody] = integration_http_json('/api/faculty/scores', $seedFacultyAccessToken, [
    'assessmentId' => $batchAssessmentA,
    'scores' => [['studentId' => (string) $invitedStudentId, 'score' => null]],
]);
expect_same(200, $clearScoreStatus, 'Faculty can clear a stored score');
expect_same(1, $clearScoreBody['clearedCount'] ?? null, 'Clearing reports the cleared score');
expect_same(null, $batchScore($batchAssessmentA), 'A cleared score is deleted');
$clearAuditStmt = $pdo->prepare(
    "SELECT after_state_json FROM audit_events
      WHERE action_code = 'assessment_scores_saved' AND target_id = ? ORDER BY sequence_number DESC LIMIT 1"
);
$clearAuditStmt->execute([(string) $batchAssessmentA]);
expect_true(str_contains((string) $clearAuditStmt->fetchColumn(), '5.00'), 'The audit event keeps the value of the cleared score');

$auditDeleteAssessmentStmt = $pdo->prepare(
    "INSERT INTO assessments (cs_id, title, type, grading_period, max_score, weight, status)
     VALUES (?, 'Audit Delete Fixture', 'Quiz', 'Midterm', 10, 1, 'Active')
     RETURNING assessment_id"
);
$auditDeleteAssessmentStmt->execute([$studentClassId]);
$auditDeleteAssessmentId = (int) $auditDeleteAssessmentStmt->fetchColumn();
[$auditDeleteStatus] = integration_http_json('/api/faculty/assessments/delete', $seedFacultyAccessToken, [
    'assessmentId' => $auditDeleteAssessmentId,
]);
expect_same(200, $auditDeleteStatus, 'Faculty can delete an assessment in a current class');
[$deletedScoresStatus, $deletedScoresBody] = integration_http_get_json('/api/faculty/scores?assessmentId=' . $auditDeleteAssessmentId, $seedFacultyAccessToken);
expect_same(200, $deletedScoresStatus, 'Scores of a just-deleted assessment read as empty instead of failing');
expect_same([], $deletedScoresBody['scores'] ?? null, 'A deleted assessment has no scores');
$foreignAssessmentId = (int) $pdo->query(
    "SELECT a.assessment_id FROM assessments a
       JOIN class_sections cs ON cs.cs_id = a.cs_id
       JOIN user_accounts ua ON ua.user_id = cs.instructor_user_id
      WHERE ua.login_email <> 'faculty@bicol-u.edu.ph'
      ORDER BY a.assessment_id LIMIT 1"
)->fetchColumn();
expect_true($foreignAssessmentId > 0, 'Another Faculty member owns an assessment');
[$foreignScoresStatus] = integration_http_get_json('/api/faculty/scores?assessmentId=' . $foreignAssessmentId, $seedFacultyAccessToken);
expect_same(404, $foreignScoresStatus, 'Scores of another Faculty member\'s assessment stay hidden');
[$allScoresStatus, $allScoresBody] = integration_http_get_json('/api/faculty/scores', $seedFacultyAccessToken);
expect_same(200, $allScoresStatus, 'Faculty can read all own scores in one request');
$ownScoreRows = $pdo->query(
    "SELECT sc.assessment_id, sc.student_id FROM assessment_scores sc
       JOIN assessments a ON a.assessment_id = sc.assessment_id
       JOIN class_sections cs ON cs.cs_id = a.cs_id
       JOIN user_accounts ua ON ua.user_id = cs.instructor_user_id
      WHERE ua.login_email = 'faculty@bicol-u.edu.ph'
      ORDER BY sc.assessment_id, sc.student_id"
)->fetchAll(PDO::FETCH_NUM);
$allScoreKeys = array_map(static fn(array $s): string => $s['assessmentId'] . '|' . $s['studentId'], $allScoresBody['scores'] ?? []);
expect_same(
    array_map(static fn(array $r): string => $r[0] . '|' . $r[1], $ownScoreRows),
    $allScoreKeys,
    'All-scores response is exactly the own scores, ordered by assessment then student'
);
expect_true(
    count(array_unique(array_map(static fn(array $s): string => $s['assessmentId'], $allScoresBody['scores'] ?? []))) >= 2,
    'All-scores response spans more than one assessment'
);
$foreignScoreCount = (int) $pdo->query(
    "SELECT COUNT(*) FROM assessment_scores WHERE assessment_id = " . $foreignAssessmentId
)->fetchColumn();
expect_true(
    !in_array($foreignAssessmentId, array_map(static fn(array $s): int => (int) $s['assessmentId'], $allScoresBody['scores'] ?? []), true),
    'All-scores response excludes another Faculty member\'s scores (foreign assessment had ' . $foreignScoreCount . ')'
);
$auditDeleteEventStmt = $pdo->prepare("SELECT COUNT(*) FROM audit_events WHERE action_code = 'assessment_deleted' AND target_id = ?");
$auditDeleteEventStmt->execute([(string) $auditDeleteAssessmentId]);
expect_same(1, (int) $auditDeleteEventStmt->fetchColumn(), 'Deleting the assessment appends one audit event');

foreach ([
    'login_success' => 'Password sign-in',
    'assessment_created' => 'Assessment creation',
    'assessment_deleted' => 'Assessment deletion',
    'assessment_scores_saved' => 'Score saving',
    'grades_recomputed' => 'Grade recomputation',
    'retention_remedial_save' => 'Remedial attempt recording',
    'student_created' => 'Faculty Student registration',
    'profile_updated' => 'Own profile update',
    'system_settings_updated' => 'System settings update',
    'attendance_session_started' => 'Attendance session start',
] as $expectedAuditAction => $expectedAuditLabel) {
    expect_true($auditCount($expectedAuditAction) > 0, "{$expectedAuditLabel} is audited ({$expectedAuditAction})");
}

// The bootstrap creates the grouped syllabus default for an unconfigured
// offering with no assessments. An offering with an ambiguous Quiz assessment
// stays unconfigured until Faculty supplies its period and component mapping.
$bootstrapFixtureSuffix = strtoupper(bin2hex(random_bytes(4)));
$bootstrapSyllabusCourseCode = 'BS' . $bootstrapFixtureSuffix;
$bootstrapSyllabusCourseStmt = $pdo->prepare(
    "INSERT INTO courses (course_code, name, units, semester, grading_config)
     VALUES (?, 'Bootstrap Syllabus Course', 3.0, '1ST', '{}'::jsonb)
     RETURNING course_id"
);
$bootstrapSyllabusCourseStmt->execute([$bootstrapSyllabusCourseCode]);
$bootstrapSyllabusCourseId = (int) $bootstrapSyllabusCourseStmt->fetchColumn();
$bootstrapClassStmt = $pdo->prepare(
    "INSERT INTO class_sections (cs_name, course_id, instructor_user_id, semester, school_year, status)
     VALUES (?, ?, ?, '1st', '2027-2028', 'Active')
     RETURNING cs_id"
);
$bootstrapClassStmt->execute(['Bootstrap Syllabus ' . $bootstrapFixtureSuffix, $bootstrapSyllabusCourseId, $userId]);
$bootstrapSyllabusClassId = (int) $bootstrapClassStmt->fetchColumn();

$bootstrapAmbiguousCourseCode = 'BA' . $bootstrapFixtureSuffix;
$bootstrapAmbiguousCourseStmt = $pdo->prepare(
    "INSERT INTO courses (course_code, name, units, semester, grading_config)
     VALUES (?, 'Bootstrap Ambiguous Course', 3.0, '1ST', '{}'::jsonb)
     RETURNING course_id"
);
$bootstrapAmbiguousCourseStmt->execute([$bootstrapAmbiguousCourseCode]);
$bootstrapAmbiguousCourseId = (int) $bootstrapAmbiguousCourseStmt->fetchColumn();
$bootstrapClassStmt->execute(['Bootstrap Ambiguous ' . $bootstrapFixtureSuffix, $bootstrapAmbiguousCourseId, $userId]);
$bootstrapAmbiguousClassId = (int) $bootstrapClassStmt->fetchColumn();
$bootstrapStudentStmt = $pdo->prepare(
    "INSERT INTO students (student_number, first_name, last_name, bu_email, status)
     VALUES (?, 'Bootstrap', 'Student', ?, 'active')
     RETURNING student_id"
);
$bootstrapStudentStmt->execute([
    'BS-' . $bootstrapFixtureSuffix,
    'bootstrap-' . strtolower($bootstrapFixtureSuffix) . '@bicol-u.edu.ph',
]);
$bootstrapStudentId = (int) $bootstrapStudentStmt->fetchColumn();
$pdo->prepare(
    "INSERT INTO enrollments (student_id, cs_id, status, date_enrolled)
     VALUES (?, ?, 'Active', CURRENT_DATE)"
)->execute([$bootstrapStudentId, $bootstrapAmbiguousClassId]);
$bootstrapAmbiguousAssessmentStmt = $pdo->prepare(
    "INSERT INTO assessments
        (cs_id, title, type, grading_category_id, grading_period, max_score, weight, status,
         transmutation_enabled, transmutation_minimum_percentage, transmutation_maximum_percentage,
         attendance_session_date, attendance_session_code)
     VALUES (?, ?, 'Quiz', NULL, 'Midterm', 10, 1, 'Active', false, 0, 100, NULL, NULL)
     RETURNING assessment_id"
);
$bootstrapAmbiguousAssessmentStmt->execute([
    $bootstrapAmbiguousClassId,
    'Ambiguous Quiz ' . $bootstrapFixtureSuffix,
]);
$bootstrapAmbiguousAssessmentId = (int) $bootstrapAmbiguousAssessmentStmt->fetchColumn();
$pdo->prepare(
    'INSERT INTO assessment_scores (assessment_id, student_id, score, submitted_at, remarks)
     VALUES (?, ?, 8, CURRENT_TIMESTAMP(6), ?)'
)->execute([$bootstrapAmbiguousAssessmentId, $bootstrapStudentId, 'Bootstrap preservation sentinel']);

$bootstrapExistingConfigSnapshotStmt = $pdo->prepare(
    'SELECT config_id, version, schema_mode, component_mode, term_midterm_weight, term_final_weight,
            component_lecture_weight, component_laboratory_weight
       FROM grading_configs WHERE config_id = ANY (CAST(? AS INTEGER[])) ORDER BY config_id'
);
$bootstrapExistingConfigSnapshotStmt->execute(['{' . implode(',', [$weightConfigId, $periodConfigId]) . '}']);
$bootstrapExistingConfigSnapshot = $bootstrapExistingConfigSnapshotStmt->fetchAll(PDO::FETCH_ASSOC);
$bootstrapExistingCategorySnapshotStmt = $pdo->prepare(
    'SELECT gc.config_id, gc.category_id, gc.name, gc.weight, gcp.grading_period, gcp.component, gcp.source_kind
       FROM grading_categories gc
       LEFT JOIN grading_category_period_memberships gcp ON gcp.category_id = gc.category_id
      WHERE gc.config_id = ANY (CAST(? AS INTEGER[]))
      ORDER BY gc.config_id, gc.category_id, gcp.grading_period'
);
$bootstrapExistingCategorySnapshotStmt->execute(['{' . implode(',', [$weightConfigId, $periodConfigId]) . '}']);
$bootstrapExistingCategorySnapshot = $bootstrapExistingCategorySnapshotStmt->fetchAll(PDO::FETCH_ASSOC);
$bootstrapAmbiguousAssessmentBeforeStmt = $pdo->prepare(
    'SELECT a.grading_category_id, a.grading_period, a.max_score, a.weight, sc.score
       FROM assessments a JOIN assessment_scores sc ON sc.assessment_id = a.assessment_id
      WHERE a.assessment_id = ? AND sc.student_id = ?'
);
$bootstrapAmbiguousAssessmentBeforeStmt->execute([$bootstrapAmbiguousAssessmentId, $bootstrapStudentId]);
$bootstrapAmbiguousAssessmentBefore = $bootstrapAmbiguousAssessmentBeforeStmt->fetch(PDO::FETCH_ASSOC);

$bootstrapCommand = escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__DIR__ . '/../../backend/bin/bootstrap-grade-weights.php');
exec($bootstrapCommand . ' 2>&1', $bootstrapOutput, $bootstrapExit);
$bootstrapOutputText = implode("\n", $bootstrapOutput);
expect_same(1, $bootstrapExit, 'Bootstrap reports unresolved grouped assessment mappings instead of guessing');
expect_true(str_contains($bootstrapOutputText, $bootstrapAmbiguousCourseCode), 'Bootstrap identifies the unconfigured offering that needs an explicit mapping');
expect_true(str_contains($bootstrapOutputText, 'explicit assessment, period, and component mapping'), 'Bootstrap explains how an ambiguous Quiz must be resolved');
$bootstrapSyllabusConfigStmt = $pdo->prepare(
    'SELECT config_id, schema_mode, component_mode, term_midterm_weight, term_final_weight,
            component_lecture_weight, component_laboratory_weight
       FROM grading_configs WHERE faculty_user_id = ? AND course_id = ? AND semester = ? AND school_year = ?'
);
$bootstrapSyllabusConfigStmt->execute([$userId, $bootstrapSyllabusCourseId, '1ST', '2027-2028']);
$bootstrapSyllabusConfig = $bootstrapSyllabusConfigStmt->fetch(PDO::FETCH_ASSOC);
expect_true(is_array($bootstrapSyllabusConfig), 'Bootstrap creates the grouped default when the new offering has no assessments');
expect_same('periods', $bootstrapSyllabusConfig['schema_mode'] ?? null, 'Bootstrap stores period defaults');
expect_same('lecture_laboratory', $bootstrapSyllabusConfig['component_mode'] ?? null, 'Bootstrap never creates a new combined period configuration');
expect_same(50.0, (float) ($bootstrapSyllabusConfig['term_midterm_weight'] ?? 0), 'Bootstrap stores the default Midterm contribution');
expect_same(50.0, (float) ($bootstrapSyllabusConfig['term_final_weight'] ?? 0), 'Bootstrap stores the default Finals contribution');
expect_same(60.0, (float) ($bootstrapSyllabusConfig['component_lecture_weight'] ?? 0), 'Bootstrap stores the default Lecture contribution');
expect_same(40.0, (float) ($bootstrapSyllabusConfig['component_laboratory_weight'] ?? 0), 'Bootstrap stores the default Laboratory contribution');
$bootstrapMembershipStmt = $pdo->prepare(
    'SELECT gcp.grading_period, gcp.name, gcp.weight, gcp.sort_order, gcp.component, gcp.source_kind
       FROM grading_category_period_memberships gcp
       JOIN grading_categories gc ON gc.category_id = gcp.category_id
      WHERE gc.config_id = ? ORDER BY gcp.grading_period, gcp.component, gcp.sort_order'
);
$bootstrapMembershipStmt->execute([(int) $bootstrapSyllabusConfig['config_id']]);
$bootstrapMemberships = $bootstrapMembershipStmt->fetchAll(PDO::FETCH_ASSOC);
expect_same(16, count($bootstrapMemberships), 'Bootstrap saves the eight approved assessment categories in both periods');
expect_same(
    ['Laboratory', 'Lecture'],
    array_values(array_unique(array_map(static fn(array $row): string => (string) $row['component'], $bootstrapMemberships))),
    'Bootstrap saves categories for both separate components'
);
$bootstrapAmbiguousConfigCountStmt = $pdo->prepare(
    'SELECT COUNT(*) FROM grading_configs WHERE faculty_user_id = ? AND course_id = ? AND semester = ? AND school_year = ?'
);
$bootstrapAmbiguousConfigCountStmt->execute([$userId, $bootstrapAmbiguousCourseId, '1ST', '2027-2028']);
expect_same(0, (int) $bootstrapAmbiguousConfigCountStmt->fetchColumn(), 'Bootstrap does not save a configuration when an assessment has two Quiz components');
$bootstrapAmbiguousAssessmentAfterStmt = $pdo->prepare(
    'SELECT a.grading_category_id, a.grading_period, a.max_score, a.weight, sc.score
       FROM assessments a JOIN assessment_scores sc ON sc.assessment_id = a.assessment_id
      WHERE a.assessment_id = ? AND sc.student_id = ?'
);
$bootstrapAmbiguousAssessmentAfterStmt->execute([$bootstrapAmbiguousAssessmentId, $bootstrapStudentId]);
expect_same($bootstrapAmbiguousAssessmentBefore, $bootstrapAmbiguousAssessmentAfterStmt->fetch(PDO::FETCH_ASSOC), 'Bootstrap preserves an ambiguous assessment mapping, period, maximum and raw score');
$bootstrapExistingConfigSnapshotStmt->execute(['{' . implode(',', [$weightConfigId, $periodConfigId]) . '}']);
expect_same($bootstrapExistingConfigSnapshot, $bootstrapExistingConfigSnapshotStmt->fetchAll(PDO::FETCH_ASSOC), 'Bootstrap leaves existing saved grading configurations unchanged');
$bootstrapExistingCategorySnapshotStmt->execute(['{' . implode(',', [$weightConfigId, $periodConfigId]) . '}']);
expect_same($bootstrapExistingCategorySnapshot, $bootstrapExistingCategorySnapshotStmt->fetchAll(PDO::FETCH_ASSOC), 'Bootstrap preserves existing saved category identifiers, weights and memberships');
$bootstrapUnknownPeriodAssessmentTitle = 'Unspecified Period Outputs ' . $bootstrapFixtureSuffix;
$bootstrapUnknownPeriodAssessmentStmt = $pdo->prepare(
    "INSERT INTO assessments
        (cs_id, title, type, grading_category_id, grading_period, max_score, weight, status)
     VALUES (?, ?, 'Outputs', NULL, NULL, 10, 1, 'Active')
     RETURNING assessment_id"
);
$bootstrapUnknownPeriodAssessmentStmt->execute([$bootstrapSyllabusClassId, $bootstrapUnknownPeriodAssessmentTitle]);
$bootstrapUnknownPeriodAssessmentId = (int) $bootstrapUnknownPeriodAssessmentStmt->fetchColumn();
exec($bootstrapCommand . ' 2>&1', $secondBootstrapOutput, $secondBootstrapExit);
expect_same(1, $secondBootstrapExit, 'A repeated bootstrap leaves unresolved grouped assessment mapping visible');
$secondBootstrapOutputText = implode("\n", $secondBootstrapOutput);
expect_true(str_contains($secondBootstrapOutputText, $bootstrapAmbiguousCourseCode), 'Repeated bootstrap still identifies the unresolved offering');
expect_true(str_contains($secondBootstrapOutputText, $bootstrapUnknownPeriodAssessmentTitle), 'Grouped bootstrap identifies an assessment with no period');
expect_true(str_contains($secondBootstrapOutputText, 'explicit Midterm/Final period and Lecture/Laboratory category mapping'), 'Grouped bootstrap requires a period instead of guessing Midterm');
$bootstrapUnknownPeriodAfterStmt = $pdo->prepare('SELECT grading_category_id, grading_period FROM assessments WHERE assessment_id = ?');
$bootstrapUnknownPeriodAfterStmt->execute([$bootstrapUnknownPeriodAssessmentId]);
expect_same(['grading_category_id' => null, 'grading_period' => null], $bootstrapUnknownPeriodAfterStmt->fetch(PDO::FETCH_ASSOC), 'Grouped bootstrap preserves an unknown period and leaves its assessment unlinked');
$bootstrapSyllabusConfigStmt->execute([$userId, $bootstrapSyllabusCourseId, '1ST', '2027-2028']);
$bootstrapSyllabusConfigAfterSecondRun = $bootstrapSyllabusConfigStmt->fetch(PDO::FETCH_ASSOC);
expect_same($bootstrapSyllabusConfig, $bootstrapSyllabusConfigAfterSecondRun, 'A repeated bootstrap never rewrites its saved grouped default');

// REG-006 / BIO-010: a Class Secretary is a Student appointed with their own
// account. The demo Student (account 10) is appointed to a fresh section,
// removed, appointed again, and the appointment ends when the section is
// archived. The account ends as a plain Student again.
$appointFacultyId = (int) $pdo->query("SELECT user_id FROM user_accounts WHERE login_email = 'faculty@bicol-u.edu.ph'")->fetchColumn();
$appointClassStmt = $pdo->prepare(
    "INSERT INTO class_sections
        (cs_name, course_id, instructor_user_id, secretary_user_id, semester, school_year, year_level, block, status, term_code, created_at)
     SELECT ?, course_id, ?, NULL, '1ST', '2026-2027', 1, 'S', 'Active', '2026-2027-1ST', CURRENT_TIMESTAMP(6)
       FROM class_sections WHERE instructor_user_id = ? ORDER BY cs_id LIMIT 1
     RETURNING cs_id"
);
$appointClassStmt->execute(['Appointment Section ' . strtoupper(bin2hex(random_bytes(3))), $appointFacultyId, $appointFacultyId]);
$appointClassId = (int) $appointClassStmt->fetchColumn();
$pdo->prepare("INSERT INTO enrollments (student_id, cs_id, status, date_enrolled) VALUES (26, ?, 'Active', CURRENT_DATE)")->execute([$appointClassId]);
$appointStudent = $pdo->query(
    "SELECT s.student_number, s.bu_email,
            CONCAT_WS(' ', NULLIF(pi.name_prefix, ''), NULLIF(pi.first_name, ''), NULLIF(pi.middle_name, ''), NULLIF(pi.last_name, ''), NULLIF(pi.name_suffix, '')) AS name
       FROM students s JOIN person_identities pi ON pi.person_id = s.person_id WHERE s.student_id = 26"
)->fetch(PDO::FETCH_ASSOC);
$appointPayload = ['student_name' => $appointStudent['name'], 'student_number' => $appointStudent['student_number'], 'cs_id' => $appointClassId, 'email' => $appointStudent['bu_email']];
$appointRole = static function () use ($pdo): array {
    return $pdo->query("SELECT ua.role, s.user_id, s.student_account_user_id FROM students s JOIN user_accounts ua ON ua.user_id = s.student_account_user_id WHERE s.student_id = 26")->fetch(PDO::FETCH_ASSOC);
};
[$appointStatus, $appointBody] = integration_http_json('/api/secretary/invite', $seedFacultyAccessToken, $appointPayload);
expect_same(201, $appointStatus, 'Faculty appoint a Student with an existing account as Class Secretary');
expect_same('Appointed', $appointBody['delivery_status'] ?? null, 'The existing account is appointed directly, without a second account');
expect_same(['role' => 'secretary', 'user_id' => 10, 'student_account_user_id' => 10], $appointRole(), 'The Student\'s own account becomes the Secretary account');
expect_same(10, (int) $pdo->query("SELECT secretary_user_id FROM class_sections WHERE cs_id = {$appointClassId}")->fetchColumn(), 'The section records the appointed account');
[$secretaryLinkedRenameStatus, $secretaryLinkedRenameBody] = integration_http_put_json('/api/faculty/students/26', $seedFacultyAccessToken, [
    'firstName' => 'Secretary Override',
    'middleName' => 'Linked',
    'lastName' => 'Student',
]);
expect_same(409, $secretaryLinkedRenameStatus, 'Faculty cannot rename a Secretary-linked Student');
expect_same('CONFLICT', $secretaryLinkedRenameBody['code'] ?? null, 'Secretary-linked Student name change returns a conflict envelope');
[$secondAppointStatus] = integration_http_json('/api/secretary/invite', $seedFacultyAccessToken, $appointPayload);
expect_same(409, $secondAppointStatus, 'A section has at most one Class Secretary');
[$appointedLoginStatus, $appointedLoginBody] = integration_http_json('/api/auth/login', '', ['email' => 'student@bicol-u.edu.ph', 'password' => $demoPasswords['student@bicol-u.edu.ph']]);
expect_same(200, $appointedLoginStatus, 'The appointed Student signs in with the same account');
$appointedToken = (string) ($appointedLoginBody['access_token'] ?? '');
[$appointedSecretaryStatus] = integration_http_get_json('/api/secretary/dashboard/kpis', $appointedToken);
expect_same(200, $appointedSecretaryStatus, 'The appointed account opens the Secretary pages');
[$appointedStudentStatus] = integration_http_get_json('/api/student/dashboard', $appointedToken);
expect_same(200, $appointedStudentStatus, 'The Secretary keeps their own Student pages (BIO-010)');
// REG-006 (2026-10-18): one Student may be Secretary of several sections.
$appointClassStmt->execute(['Appointment Section ' . strtoupper(bin2hex(random_bytes(3))), $appointFacultyId, $appointFacultyId]);
$appointClassId2 = (int) $appointClassStmt->fetchColumn();
$pdo->prepare("INSERT INTO enrollments (student_id, cs_id, status, date_enrolled) VALUES (26, ?, 'Active', CURRENT_DATE)")->execute([$appointClassId2]);
[$multiAppointStatus] = integration_http_json('/api/secretary/invite', $seedFacultyAccessToken, ['cs_id' => $appointClassId2] + $appointPayload);
expect_same(201, $multiAppointStatus, 'A Student can be Class Secretary of a second section');
expect_same([10, 10], array_map('intval', $pdo->query("SELECT secretary_user_id FROM class_sections WHERE cs_id IN ({$appointClassId}, {$appointClassId2}) ORDER BY cs_id")->fetchAll(PDO::FETCH_COLUMN)), 'Both sections record the same Secretary account');
[$multiDuplicateStatus] = integration_http_json('/api/secretary/invite', $seedFacultyAccessToken, ['cs_id' => $appointClassId2] + $appointPayload);
expect_same(409, $multiDuplicateStatus, 'The second section still has at most one Class Secretary');
[$removeFirstStatus] = integration_http_json('/api/faculty/secretary-appointments/remove', $seedFacultyAccessToken, ['studentId' => 26, 'csId' => $appointClassId]);
expect_same(200, $removeFirstStatus, 'Faculty remove one of two Secretary appointments');
expect_same('secretary', $appointRole()['role'] ?? null, 'The account stays Secretary while another appointment remains');
expect_same(10, (int) $pdo->query("SELECT secretary_user_id FROM class_sections WHERE cs_id = {$appointClassId2}")->fetchColumn(), 'The other appointment is kept');
expect_same(null, $pdo->query("SELECT secretary_user_id FROM class_sections WHERE cs_id = {$appointClassId}")->fetchColumn() ?: null, 'The removed section no longer has a Secretary');
[$removeAgainStatus] = integration_http_json('/api/faculty/secretary-appointments/remove', $seedFacultyAccessToken, ['studentId' => 26, 'csId' => $appointClassId]);
expect_same(404, $removeAgainStatus, 'Removing an appointment the Student does not hold is refused');
[$removeStatus] = integration_http_json('/api/faculty/secretary-appointments/remove', $seedFacultyAccessToken, ['studentId' => 26, 'csId' => $appointClassId2]);
expect_same(200, $removeStatus, 'Faculty remove the Secretary appointment');
expect_same(['role' => 'student', 'user_id' => null, 'student_account_user_id' => 10], $appointRole(), 'After removal the account is a plain Student again');
expect_same(null, $pdo->query("SELECT secretary_user_id FROM class_sections WHERE cs_id = {$appointClassId}")->fetchColumn() ?: null, 'The section no longer has a Secretary');
[$reappointStatus] = integration_http_json('/api/secretary/invite', $seedFacultyAccessToken, $appointPayload);
expect_same(201, $reappointStatus, 'The Student can be appointed again');
[$reloginStatus, $reloginBody] = integration_http_json('/api/auth/login', '', ['email' => 'student@bicol-u.edu.ph', 'password' => $demoPasswords['student@bicol-u.edu.ph']]);
expect_same(200, $reloginStatus, 'The re-appointed Secretary signs in');
$pdo->prepare("UPDATE class_sections SET status = 'Archived' WHERE cs_id = ?")->execute([$appointClassId]);
[$endedSecretaryStatus] = integration_http_get_json('/api/secretary/dashboard/kpis', (string) ($reloginBody['access_token'] ?? ''));
expect_same(403, $endedSecretaryStatus, 'An appointment ends when its section is archived');
expect_same('student', $appointRole()['role'] ?? null, 'The ended appointment returns the account to Student access');
$endedAuditStmt = $pdo->prepare("SELECT COUNT(*) FROM audit_events WHERE action_code IN ('secretary_appointed', 'secretary_appointment_ended') AND target_id = '10'");
$endedAuditStmt->execute();
expect_true((int) $endedAuditStmt->fetchColumn() >= 4, 'Appointments and their end are audited');

require __DIR__ . '/grouped_grading_integration.php';
integration_only_after('grouped_grading');
require __DIR__ . '/lecture_only_grading_integration.php';
integration_only_after('lecture_only_grading');
require __DIR__ . '/audit_read_integration.php';
integration_only_after('audit_read');
require __DIR__ . '/superadmin_integration.php';
integration_only_after('superadmin');
require __DIR__ . '/superadmin_split_integration.php';
integration_only_after('superadmin_split');
require __DIR__ . '/superadmin_classes_integration.php';
integration_only_after('superadmin_classes');
require __DIR__ . '/grade_submission_integration.php';
integration_only_after('grade_submission');
require __DIR__ . '/grade_change_integration.php';
integration_only_after('grade_change');
require __DIR__ . '/grade_release_gates_integration.php';
integration_only_after('grade_release_gates');
require __DIR__ . '/face_flags_integration.php';
integration_only_after('face_flags');
require __DIR__ . '/audit_chain_integration.php';
integration_only_after('audit_chain');
require __DIR__ . '/trusted_devices_integration.php';
integration_only_after('trusted_devices');
require __DIR__ . '/notifications_per_role_integration.php';
integration_only_after('notifications_per_role');
require __DIR__ . '/faculty_attendance_sessions_integration.php';
integration_only_after('faculty_attendance_sessions');
require __DIR__ . '/assessment_presets_integration.php';
integration_only_after('assessment_presets');

if ($integrationOnly !== '') {
    fwrite(STDERR, "INTEGRATION_ONLY={$integrationOnly}: the run never reached a stop point for this file; add integration_only_after('{$integrationOnly}') after its require.\n");
    exit(1);
}
echo "ALL POSTGRESQL INTEGRATION TESTS PASSED.\n";
