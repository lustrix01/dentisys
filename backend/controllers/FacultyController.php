<?php

declare(strict_types=1);

require_once dirname(__DIR__) . '/app/remedial_attempts.php';
require_once dirname(__DIR__) . '/app/academic_year.php';
require_once dirname(__DIR__) . '/app/class_meetings.php';
require_once dirname(__DIR__) . '/app/notifications.php';
require_once dirname(__DIR__) . '/app/account_identity.php';
require_once dirname(__DIR__) . '/app/class_join.php';
require_once dirname(__DIR__) . '/app/grade_release_gates.php';

if (!function_exists('sanitize_for_log')) {
    function sanitize_for_log(\Throwable $e): string
    {
        return get_class($e) . ' [' . ($e->getCode() > 0 ? $e->getCode() : 0) . ']';
    }
}

function faculty_verify_auth(PDO $pdo, array $config): array
{
    $authHeader = request_header('Authorization') ?? '';
    if ($authHeader === '') {
        auth_error_response('Authorization header required.', 401);
        exit;
    }

    try {
        $token = auth_extract_bearer_token($authHeader);
        $jwtKey = config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY');
        $authCtx = auth_verify_access_token($pdo, $config, $token, $jwtKey);
    } catch (AuthException | \RuntimeException $e) {
        auth_error_response($e->getMessage(), 401);
        exit;
    }

    if ($authCtx['role'] !== 'faculty') {
        safe_error_response('Access denied. Faculty privileges required.', 403);
        exit;
    }

    return $authCtx;
}

/**
 * My Activity: the Faculty member's own audit rows only (class work included),
 * filtered, grouped and paged on the server (docs/contracts/audit-logging.md).
 * Attendance changes made by others are in Class Attendance Activity.
 */
function faculty_activity_rows(PDO $pdo, int $userId, array $query): array
{
    return audit_read_entries($pdo, ['user_id' => $userId, 'role' => 'faculty'], audit_read_params($query, 'faculty'));
}

function handle_faculty_activity_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        json_response(['status' => 'ok'] + faculty_activity_rows($pdo, (int) $authCtx['user_id'], $_GET), 200);
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (\Throwable $e) {
        error_log('Faculty activity error: ' . sanitize_for_log($e));
        safe_error_response('Unable to read Faculty activity.', 500);
    }
}

/**
 * Class Attendance Activity: attendance status changes in the Faculty member's
 * classes, newest first. Corrections of existing records carry the old and
 * new status; manual records (Faculty or Secretary) have no old status.
 */
function faculty_attendance_activity_rows(PDO $pdo, int $userId, int $limit = 100): array
{
    $limit = max(1, min(200, $limit));
    $stmt = $pdo->prepare(
        "SELECT * FROM (
            SELECT 'correction-' || ac.correction_id AS id, ac.corrected_at AS occurred_at,
                   ac.previous_status, ac.new_status, ac.reason,
                   ac.corrected_by_role AS actor_role, ac.corrected_by_user_id AS actor_user_id,
                   r.record_id, r.session_date, r.session_code, e.enrollment_id
              FROM attendance_record_corrections ac
              JOIN attendance_records r ON r.record_id = ac.record_id
              JOIN enrollments e ON e.enrollment_id = r.enrollment_id
              JOIN class_sections cs ON cs.cs_id = e.cs_id
             WHERE cs.instructor_user_id = :faculty_id
               AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
            UNION ALL
            -- A manual record as first entered: a later correction keeps its
            -- original status as previous_status and overwrites the reason.
            SELECT 'record-' || r.record_id, r.created_at,
                   NULL,
                   COALESCE(first_fix.previous_status, r.status),
                   CASE WHEN first_fix.previous_status IS NULL THEN r.override_reason END,
                   CASE WHEN r.verification_method IN ('manual_secretary', 'secretary_approved') THEN 'secretary' ELSE 'faculty' END,
                   CASE WHEN r.verification_method IN ('manual_secretary', 'secretary_approved') THEN COALESCE(r.secretary_user_id, r.override_by_user_id)
                        ELSE r.override_by_user_id END,
                   r.record_id, r.session_date, r.session_code, e.enrollment_id
              FROM attendance_records r
              LEFT JOIN LATERAL (
                  SELECT fx.previous_status FROM attendance_record_corrections fx
                   WHERE fx.record_id = r.record_id ORDER BY fx.correction_id LIMIT 1
              ) first_fix ON TRUE
              JOIN enrollments e ON e.enrollment_id = r.enrollment_id
              JOIN class_sections cs ON cs.cs_id = e.cs_id
             WHERE cs.instructor_user_id = :faculty_id2
               AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
               AND r.verification_method IN ('manual_secretary', 'manual_faculty', 'secretary_approved')
         ) activity
         ORDER BY occurred_at DESC, id DESC
         LIMIT {$limit}"
    );
    $stmt->execute([':faculty_id' => $userId, ':faculty_id2' => $userId]);
    $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
    if ($rows === []) {
        return [];
    }
    $details = $pdo->prepare(
        "SELECT e.enrollment_id, s.student_number,
                COALESCE(pi.name_prefix, s.name_prefix) AS name_prefix,
                COALESCE(pi.first_name, s.first_name) AS first_name,
                COALESCE(pi.middle_name, s.middle_name) AS middle_name,
                COALESCE(pi.last_name, s.last_name) AS last_name,
                COALESCE(pi.name_suffix, s.name_suffix) AS name_suffix,
                cs.cs_id, cs.cs_name, c.course_code
           FROM enrollments e
           JOIN students s ON s.student_id = e.student_id
           LEFT JOIN person_identities pi ON pi.person_id = s.person_id
           JOIN class_sections cs ON cs.cs_id = e.cs_id
           JOIN courses c ON c.course_id = cs.course_id
          WHERE e.enrollment_id = ANY (CAST(? AS INTEGER[]))"
    );
    $details->execute(['{' . implode(',', array_unique(array_map(static fn(array $row): int => (int) $row['enrollment_id'], $rows))) . '}']);
    $byEnrollment = [];
    foreach ($details->fetchAll(PDO::FETCH_ASSOC) as $detail) {
        $byEnrollment[(int) $detail['enrollment_id']] = $detail;
    }
    $actors = $pdo->prepare('SELECT user_id, display_name FROM user_accounts WHERE user_id = ANY (CAST(? AS INTEGER[]))');
    $actorIds = array_filter(array_unique(array_map(static fn(array $row): int => (int) $row['actor_user_id'], $rows)));
    $actors->execute(['{' . implode(',', $actorIds) . '}']);
    $actorNames = [];
    foreach ($actors->fetchAll(PDO::FETCH_ASSOC) as $actor) {
        $actorNames[(int) $actor['user_id']] = $actor['display_name'];
    }

    return array_map(static function (array $row) use ($byEnrollment, $actorNames): array {
        $detail = $byEnrollment[(int) $row['enrollment_id']] ?? [];
        return [
            'id' => (string) $row['id'],
            'occurredAt' => attendance_session_timestamp((string) $row['occurred_at']),
            'studentName' => $detail !== [] ? account_identity_display_name($detail) : null,
            'studentNumber' => $detail['student_number'] ?? null,
            'classId' => isset($detail['cs_id']) ? (string) $detail['cs_id'] : null,
            'className' => $detail['cs_name'] ?? null,
            'courseCode' => $detail['course_code'] ?? null,
            'sessionDate' => $row['session_date'],
            'sessionCode' => $row['session_code'],
            'previousStatus' => $row['previous_status'],
            'newStatus' => $row['new_status'],
            'reason' => $row['reason'],
            'actorRole' => $row['actor_role'],
            'actorName' => $actorNames[(int) $row['actor_user_id']] ?? null,
        ];
    }, $rows);
}

function handle_faculty_attendance_activity_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        json_response([
            'status' => 'ok',
            'activity' => faculty_attendance_activity_rows($pdo, (int) $authCtx['user_id'], (int) ($_GET['limit'] ?? 100)),
        ], 200);
    } catch (\Throwable $e) {
        error_log('Faculty attendance activity error: ' . sanitize_for_log($e));
        safe_error_response('Unable to read class attendance activity.', 500);
    }
}

function handle_faculty_dashboard_kpis(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        attendance_sessions_end_overdue($pdo, $config, attendance_session_request_context());
        $currentSchoolYear = academic_current_school_year($pdo);
        $schoolYear = academic_resolve_school_year_filter($pdo, $_GET['schoolYear'] ?? null);
        $yearFilter = $schoolYear === null ? '' : 'AND UPPER(cs.school_year) = UPPER(:school_year)';
        $yearParams = $schoolYear === null ? [] : [':school_year' => $schoolYear];
        // Current school year: only classes with no archive reason, as on Classes & Rosters' Assigned tab. Past years keep Finished classes.
        $classVisible = "(cs.archive_reason IS NULL OR (cs.archive_reason = 'finished' AND UPPER(cs.school_year) IS DISTINCT FROM UPPER(:current_year)))";
        $yearsStmt = $pdo->prepare(
            "SELECT DISTINCT school_year FROM class_sections WHERE instructor_user_id = ? AND school_year IS NOT NULL AND (archive_reason IS NULL OR archive_reason = 'finished')"
        );
        $yearsStmt->execute([$authCtx['user_id']]);
        $availableSchoolYears = academic_school_year_options($yearsStmt->fetchAll(PDO::FETCH_COLUMN), $currentSchoolYear);

        // One row per Student (their most serious submitted state across this Faculty's
        // classes) so a Student in two classes is not counted twice.
        $studentStmt = $pdo->prepare("
            SELECT
                s.student_id,
                CASE MAX(CASE WHEN cs.grades_submitted_at IS NOT NULL THEN
                        CASE " . retention_effective_state_sql('e', 'COALESCE(egb.retention_state, e.retention_state)', 'COALESCE(egb.final_gwa, e.final_gwa)') . "
                            WHEN 'remedial' THEN 3 WHEN 'irregular_reenrollment' THEN 2 ELSE 1 END
                    ELSE 0 END)
                    WHEN 3 THEN 'remedial' WHEN 2 THEN 'irregular_reenrollment' WHEN 1 THEN 'active' ELSE 'no_grade' END AS retention_state
            FROM students s
            JOIN enrollments e ON s.student_id = e.student_id
            JOIN class_sections cs ON e.cs_id = cs.cs_id
            LEFT JOIN enrollment_grade_breakdowns egb ON egb.enrollment_id = e.enrollment_id
            WHERE cs.instructor_user_id = :faculty_id
              AND {$classVisible}
              AND LOWER(e.status) = 'active'
              {$yearFilter}
            GROUP BY s.student_id
        ");
        $studentStmt->execute([':faculty_id' => $authCtx['user_id'], ':current_year' => (string) $currentSchoolYear] + $yearParams);
        $students = $studentStmt ? $studentStmt->fetchAll(PDO::FETCH_ASSOC) : [];

        $classStmt = $pdo->prepare("
            SELECT
                cs.cs_id,
                cs.cs_name,
                c.course_code,
                c.name AS course_name,
                COUNT(DISTINCT e.student_id) AS student_count,
                COUNT(ar.record_id) AS attendance_total,
                SUM(CASE WHEN ar.status IN ('present', 'late', 'excused') THEN 1 ELSE 0 END) AS attendance_met
            FROM class_sections cs
            JOIN courses c ON c.course_id = cs.course_id
            LEFT JOIN enrollments e ON e.cs_id = cs.cs_id AND LOWER(e.status) = 'active'
            LEFT JOIN attendance_records ar ON ar.enrollment_id = e.enrollment_id
                AND NOT EXISTS (SELECT 1 FROM attendance_sessions rs WHERE rs.session_id = ar.attendance_session_id AND rs.status = 'revoked')
            WHERE cs.instructor_user_id = :faculty_id
              AND (LOWER(cs.status) = 'active' OR cs.status IS NULL)
              AND {$classVisible}
              {$yearFilter}
            GROUP BY cs.cs_id, cs.cs_name, c.course_code, c.name
            ORDER BY cs.cs_id
        ");
        $classStmt->execute([':faculty_id' => $authCtx['user_id'], ':current_year' => (string) $currentSchoolYear] + $yearParams);
        $classesList = $classStmt ? $classStmt->fetchAll(PDO::FETCH_ASSOC) : [];
        $activeClassesCount = count($classesList);

        $totalStudents = count($students);
        $goodStanding = 0;
        $remedial = 0;
        $irregularReenrollment = 0;

        // Students with a published Midterm At Risk course (current school year only).
        $midtermStmt = $pdo->prepare("
            SELECT e.enrollment_id, e.student_id, e.cs_id,
                   CASE WHEN cs.grades_submitted_at IS NOT NULL THEN COALESCE(egb.final_gwa, e.final_gwa) ELSE NULL END AS final_gwa,
                   e.remedial_state_json,
                   cs.grades_submitted_at, cs.midterm_published_at, cs.midterm_published_snapshot
            FROM enrollments e
            JOIN class_sections cs ON cs.cs_id = e.cs_id
            LEFT JOIN enrollment_grade_breakdowns egb ON egb.enrollment_id = e.enrollment_id
            WHERE cs.instructor_user_id = :faculty_id AND LOWER(e.status) = 'active'
              AND cs.archive_reason IS NULL
              AND cs.grades_submitted_at IS NULL
              AND cs.midterm_published_at IS NOT NULL
              AND UPPER(cs.school_year) = UPPER(:current_year) {$yearFilter}
        ");
        $midtermStmt->execute([':faculty_id' => $authCtx['user_id'], ':current_year' => (string) $currentSchoolYear] + $yearParams);
        $midtermRows = $midtermStmt->fetchAll(PDO::FETCH_ASSOC);
        $midtermIds = faculty_midterm_at_risk_ids($pdo, $midtermRows);
        $atRisk = count(array_unique(array_map(
            static fn(array $row): int => (int) $row['student_id'],
            array_filter($midtermRows, static fn(array $row): bool => isset($midtermIds[(int) $row['enrollment_id']]))
        )));

        foreach ($students as $s) {
            $st = strtolower((string) ($s['retention_state'] ?? 'no_grade'));
            if ($st === 'no_grade') {
                continue;
            }
            if ($st === 'active' || $st === 'good standing') {
                $goodStanding++;
            } elseif ($st === 'remedial') {
                $remedial++;
            } elseif ($st === 'irregular_reenrollment') {
                $irregularReenrollment++;
            } else {
                $goodStanding++;
            }
        }

        $attendanceTotal = 0;
        $attendanceMet = 0;
        $mappedClasses = array_map(function ($c) use (&$attendanceTotal, &$attendanceMet) {
            $classTotal = (int) ($c['attendance_total'] ?? 0);
            $classMet = (int) ($c['attendance_met'] ?? 0);
            $attendanceTotal += $classTotal;
            $attendanceMet += $classMet;
            return [
                'id' => (string)$c['cs_id'],
                'name' => $c['cs_name'],
                'courseCode' => $c['course_code'],
                'courseName' => $c['course_name'],
                'students' => (int) ($c['student_count'] ?? 0),
                'attendance' => $classTotal > 0
                    ? round(($classMet / $classTotal) * 100, 1)
                    : null,
            ];
        }, $classesList);

        json_response([
            'status' => 'ok',
            'currentSchoolYear' => $currentSchoolYear,
            'schoolYearFilter' => $schoolYear ?? 'all',
            'availableSchoolYears' => $availableSchoolYears,
            'kpis' => [
                'assignedStudents' => $totalStudents,
                'activeClasses' => $activeClassesCount,
                'averageAttendance' => $attendanceTotal > 0
                    ? round(($attendanceMet / $attendanceTotal) * 100, 1)
                    : null,
                'retentionAlerts' => $atRisk,
                'goodStanding' => $goodStanding,
                'remedialCount' => $remedial,
                'irregularReenrollmentCount' => $irregularReenrollment,
            ],
            'classes' => $mappedClasses,
        ], 200);
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (\Throwable $e) {
        error_log('Faculty dashboard error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

/**
 * Account state shown on the Faculty roster: none (never invited or no login),
 * pending (invitation sent, not accepted), active (registered), secretary
 * (linked to a Class Secretary account) or disabled.
 */
function faculty_student_account_status(array $row): string
{
    if (($row['linked_secretary_user_id'] ?? null) !== null) {
        return 'secretary';
    }
    if (($row['student_account_user_id'] ?? null) === null || ($row['account_status'] ?? null) === null) {
        return 'none';
    }
    return match ((string) $row['account_status']) {
        'Active' => 'active',
        'Pending Activation' => 'pending',
        default => 'disabled',
    };
}

function faculty_student_name_edit_locked(array $row): bool
{
    if (($row['linked_secretary_user_id'] ?? $row['user_id'] ?? null) !== null) {
        return true;
    }
    if (($row['student_account_user_id'] ?? null) === null) {
        return false;
    }
    return strtolower(trim((string) ($row['account_status'] ?? ''))) !== 'pending activation';
}

function faculty_map_student_rows(array $rows, ?float $retentionThreshold = null): array
{
    $byStudent = [];
    $statusPriority = ['active' => 0, 'cleared' => 1, 'irregular_reenrollment' => 2, 'remedial' => 3];
    foreach ($rows as $row) {
        $id = (string) $row['student_id'];
        if (!isset($byStudent[$id])) {
            $fullName = account_identity_normalized_composed_name([
                'prefix' => $row['name_prefix'] ?? null,
                'firstName' => $row['first_name'] ?? null,
                'middleName' => $row['middle_name'] ?? null,
                'lastName' => $row['last_name'] ?? null,
                'suffix' => $row['name_suffix'] ?? null,
            ]);
            $byStudent[$id] = [
                'id' => $id,
                'studentId' => $row['student_number'],
                'name' => $fullName,
                'prefix' => $row['name_prefix'] ?? null,
                'firstName' => $row['first_name'],
                'middleName' => $row['middle_name'] ?? '',
                'lastName' => $row['last_name'],
                'suffix' => $row['name_suffix'] ?? null,
                'email' => $row['bu_email'] ?? '',
                'contact' => $row['contact'] ?? '',
                'sex' => $row['sex'] ?? '',
                'yearLevel' => $row['year_level'] !== null ? (int) $row['year_level'] : null,
                'status' => 'active',
                'admissionDate' => $row['admission_date'] ?? '',
                'birthdate' => $row['birthdate'] ?? '',
                'faceEnrolled' => (bool) ($row['face_enrolled'] ?? false),
                'consentStatus' => strtolower($row['consent_status'] ?? 'pending'),
                'accountStatus' => faculty_student_account_status($row),
                'accountActivated' => faculty_student_name_edit_locked($row),
                'overallGWA' => null,
                'clinicHoursCompleted' => 0,
                'classSections' => [],
                'enrolledSubjects' => [],
                '_grades' => [],
            ];
            if ($retentionThreshold !== null) {
                $byStudent[$id]['retentionThreshold'] = $retentionThreshold;
            }
        }
        $entry = &$byStudent[$id];
        $state = strtolower((string) ($row['retention_state'] ?? 'active'));
        if (($statusPriority[$state] ?? 0) > ($statusPriority[$entry['status']] ?? 0)) {
            $entry['status'] = $state;
        }
        if ($row['final_gwa'] !== null) {
            $entry['_grades'][] = (float) $row['final_gwa'];
        }
        $entry['clinicHoursCompleted'] += (int) ($row['clinic_hours_completed'] ?? 0);
        $entry['classSections'][] = [
            'classId' => (string) $row['cs_id'],
            'className' => $row['cs_name'],
            'enrollmentId' => (string) $row['enrollment_id'],
            'isSecretary' => ($row['secretary_user_id'] ?? null) !== null
                && (int) $row['secretary_user_id'] === (int) ($row['student_account_user_id'] ?? $row['linked_secretary_user_id'] ?? 0),
        ];
        $entry['enrolledSubjects'][] = [
            'code' => $row['course_code'],
            'name' => $row['course_name'],
            'units' => (float) $row['units'],
            'isClinical' => (bool) $row['is_clinical'],
            'classId' => (string) $row['cs_id'],
            'enrollmentId' => (string) $row['enrollment_id'],
            'components' => $row['grade_components_json']
                ? json_decode($row['grade_components_json'], true)
                : null,
            'grade' => $row['final_gwa'] !== null ? (float) $row['final_gwa'] : null,
            'hasRemedial' => $state === 'remedial',
        ];
        unset($entry);
    }

    $mapped = array_values($byStudent);
    foreach ($mapped as &$student) {
        $student['overallGWA'] = count($student['_grades']) > 0
            ? array_sum($student['_grades']) / count($student['_grades'])
            : null;
        unset($student['_grades']);
    }
    unset($student);
    return $mapped;
}

function handle_faculty_students(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $stmt = $pdo->prepare("
            SELECT DISTINCT
                s.student_id, s.student_number,
                COALESCE(pi.name_prefix, s.name_prefix) AS name_prefix,
                COALESCE(pi.first_name, s.first_name) AS first_name,
                COALESCE(pi.middle_name, s.middle_name) AS middle_name,
                COALESCE(pi.last_name, s.last_name) AS last_name,
                COALESCE(pi.name_suffix, s.name_suffix) AS name_suffix,
                s.bu_email, s.contact, s.sex, s.year_level, s.status, s.admission_date,
                s.birthdate, b.consent_status, b.face_enrolled,
                s.student_account_user_id, s.user_id AS linked_secretary_user_id,
                ua.status AS account_status,
                cs.cs_id, cs.cs_name, cs.secretary_user_id, e.enrollment_id,
                " . grade_change_draft_sql($pdo, 'e', 'gwa', 'COALESCE(egb.final_gwa, e.final_gwa)') . " AS final_gwa,
                " . grade_change_draft_sql($pdo, 'e', 'components', 'e.grade_components_json') . " AS grade_components_json,
                " . retention_effective_state_sql('e', grade_change_draft_sql($pdo, 'e', 'retention', 'COALESCE(egb.retention_state, e.retention_state)'), grade_change_draft_sql($pdo, 'e', 'gwa', 'COALESCE(egb.final_gwa, e.final_gwa)')) . " AS retention_state,
                e.clinic_hours_completed, c.course_code,
                c.name AS course_name, c.units, c.is_clinical
            FROM students s
            JOIN enrollments e ON s.student_id = e.student_id
            JOIN class_sections cs ON e.cs_id = cs.cs_id
            JOIN courses c ON c.course_id = cs.course_id
            LEFT JOIN person_identities pi ON pi.person_id = s.person_id
            LEFT JOIN enrollment_grade_breakdowns egb ON egb.enrollment_id = e.enrollment_id
            LEFT JOIN biometric_profiles b ON s.student_id = b.student_id
            LEFT JOIN user_accounts ua ON ua.user_id = s.student_account_user_id
             WHERE cs.instructor_user_id = :faculty_id
               AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
               AND LOWER(e.status) = 'active'
        ");
        $stmt->execute([':faculty_id' => $authCtx['user_id']]);
        $students = $stmt ? $stmt->fetchAll(PDO::FETCH_ASSOC) : [];

        $retentionThreshold = remedial_attempts_course_grade_threshold($pdo);
        $mapped = faculty_map_student_rows($students, $retentionThreshold);

        json_response($mapped, 200);
    } catch (\Throwable $e) {
        error_log('Faculty students error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_student_create(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }

        $data = $body['data'];
        $allowed = [
            'studentNumber', 'studentId', 'prefix', 'firstName', 'middleName', 'lastName', 'suffix',
            'email', 'contact', 'sex', 'yearLevel', 'status', 'admissionDate',
            'birthdate', 'classId',
        ];
        $unknown = array_values(array_diff(array_keys($data), $allowed));
        if ($unknown !== []) {
            $errors = [];
            foreach ($unknown as $field) {
                $errors[$field] = 'Whole-name input is not supported; provide firstName, middleName, and lastName fields.';
            }
            validation_error_response($errors);
            return;
        }
        $studentNumber = trim((string) ($data['studentNumber'] ?? $data['studentId'] ?? ''));
        $prefix = array_key_exists('prefix', $data) && $data['prefix'] !== null
            ? validate_optional_name_affix($data, 'prefix')
            : null;
        $firstName = normalize_person_name((string) ($data['firstName'] ?? ''));
        $middleName = normalize_person_name((string) ($data['middleName'] ?? ''));
        $lastName = normalize_person_name((string) ($data['lastName'] ?? ''));
        $suffix = array_key_exists('suffix', $data) && $data['suffix'] !== null
            ? validate_optional_name_affix($data, 'suffix')
            : null;

        $email = trim((string) ($data['email'] ?? ''));
        $errors = [];
        try {
            $contact = validate_optional_ph_mobile($data, 'contact');
        } catch (ValidationException $e) {
            $contact = null;
            $errors['contact'] = $e->getErrors()[0]['message'];
        }
        try {
            $sex = validate_optional_sex($data, 'sex');
        } catch (ValidationException $e) {
            $sex = null;
            $errors['sex'] = $e->getErrors()[0]['message'];
        }
        $yearLevel = array_key_exists('yearLevel', $data) && $data['yearLevel'] !== null && $data['yearLevel'] !== ''
            ? (int) $data['yearLevel']
            : null;
        $status = strtolower(trim((string) ($data['status'] ?? 'active')));
        $admissionDate = !empty($data['admissionDate']) ? $data['admissionDate'] : null;
        $birthdate = !empty($data['birthdate']) ? $data['birthdate'] : null;

        if (empty($studentNumber) || empty($firstName) || empty($lastName)) {
            safe_error_response('Student Number, first name, and last name are required.', 400);
            return;
        }

        if (mb_strlen($studentNumber, 'UTF-8') < 3) {
            $errors['studentId'] = 'Student Number must be at least 3 characters.';
        } elseif (mb_strlen($studentNumber, 'UTF-8') > 50) {
            $errors['studentId'] = 'Student Number must be no more than 50 characters.';
        } elseif (preg_match('/[\x00-\x1F\x7F]/', $studentNumber)) {
            $errors['studentId'] = 'Student number cannot contain line breaks or control characters.';
        }
        if (empty($firstName) || strlen($firstName) < 2) {
            $errors['firstName'] = 'First name must be at least 2 characters.';
        }
        if (empty($lastName) || strlen($lastName) < 2) {
            $errors['lastName'] = 'Last name must be at least 2 characters.';
        }
        // Names use letters, spaces, hyphens, apostrophes and periods; a middle
        // name may be a single initial.
        foreach (['firstName' => $firstName, 'middleName' => $middleName, 'lastName' => $lastName] as $nameField => $nameValue) {
            if ($nameValue === '' || isset($errors[$nameField])) {
                continue;
            }
            try {
                validate_person_name([$nameField => $nameValue], $nameField, 1, 100);
            } catch (ValidationException $e) {
                $errors[$nameField] = $e->getErrors()[0]['message'] ?? 'Name is not valid.';
            }
        }
        if (!empty($email)) {
            try {
                $email = validate_institutional_email($email);
                email_assert_not_retired($pdo, $email);
            } catch (ValidationException $e) {
                $errors['email'] = $e->getErrors()[0]['message'] ?? 'Email is not valid.';
            }
        }
        if ($yearLevel !== null && ($yearLevel < 1 || $yearLevel > 6)) {
            $errors['yearLevel'] = 'Year level must be between 1 and 6.';
        }
        if (!in_array(strtolower($status), ['active', 'disabled', 'archived'], true)) {
            $errors['status'] = 'Student status must be active, disabled, or archived.';
        }

        if (!empty($errors)) {
            validation_error_response($errors);
            return;
        }

        $classRef = $data['classId'] ?? '';
        $csId = $classRef !== ''
            ? faculty_owned_class_id($pdo, (int) $authCtx['user_id'], $classRef)
            : 0;
        if ($classRef !== '' && $csId <= 0) {
            safe_error_response('Selected class is not assigned to this faculty member.', 403);
            return;
        }
        if ($csId <= 0) {
            $classStmt = $pdo->prepare("SELECT cs_id FROM class_sections WHERE instructor_user_id = ? AND status = 'Active' ORDER BY cs_id LIMIT 1");
            $classStmt->execute([$authCtx['user_id']]);
            $csId = (int) ($classStmt->fetchColumn() ?: 0);
        }
        if ($csId <= 0) {
            safe_error_response('Create or select an assigned class before registering a student.', 422);
            return;
        }
        $classYearStmt = $pdo->prepare('SELECT school_year FROM class_sections WHERE cs_id = ?');
        $classYearStmt->execute([$csId]);
        $classSchoolYear = $classYearStmt->fetchColumn();
        if (!is_string($classSchoolYear) || academic_class_section_is_closed($pdo, $csId)) {
            safe_error_response(academic_view_only_message($pdo, $csId, 'Historical class sections are view-only and cannot add Students.'), 409);
            return;
        }

        $duplicateNumber = $pdo->prepare('SELECT 1 FROM students WHERE lower(student_number) = lower(?) LIMIT 1');
        $duplicateNumber->execute([$studentNumber]);
        if ($duplicateNumber->fetchColumn() !== false) {
            safe_error_response('A student with this student number already exists. Enter their Student Number in Add Student to enroll the existing student in this class.', 409);
            return;
        }
        if (!empty($email)) {
            $duplicateEmail = $pdo->prepare('SELECT 1 FROM students WHERE lower(bu_email) = lower(?) LIMIT 1');
            $duplicateEmail->execute([$email]);
            if ($duplicateEmail->fetchColumn() !== false) {
                safe_error_response('A student with this email already exists. Enter their Student Number in Add Student to enroll the existing student in this class.', 409);
                return;
            }
            $roleConflict = account_identity_email_role_conflict($pdo, $email, 'student');
            if ($roleConflict !== null) {
                safe_error_response($roleConflict, 409);
                return;
            }
        }

        $pdo->beginTransaction();
        $stmt = $pdo->prepare("INSERT INTO students (student_number, name_prefix, first_name, middle_name, last_name, name_suffix, bu_email, contact, sex, year_level, status, admission_date, birthdate, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(6)) RETURNING student_id");
        $stmt->execute([
            $studentNumber, $prefix, $firstName, $middleName ?: null, $lastName, $suffix, $email ?: null,
            $contact ?: null, $sex ?: null, $yearLevel, $status, $admissionDate, $birthdate
        ]);
        $newId = (int) $stmt->fetchColumn();
        $enroll = $pdo->prepare("INSERT INTO enrollments (student_id, cs_id, status, date_enrolled) VALUES (?, ?, 'Active', CURRENT_DATE) RETURNING enrollment_id");
        $enroll->execute([$newId, $csId]);
        $enrollmentId = (int) $enroll->fetchColumn();
        $classInfo = $pdo->prepare("SELECT cs_name FROM class_sections WHERE cs_id = ?");
        $classInfo->execute([$csId]);
        $className = (string) $classInfo->fetchColumn();
        audit_record_action(
            $pdo, $config, $authCtx, 'student', 'student_created', 'student', (string) $newId,
            "Registered " . audit_student_label($pdo, $newId) . " and enrolled them in {$className}.",
            ['scope_cs_id' => $csId, 'after' => ['studentNumber' => $studentNumber, 'enrollmentId' => $enrollmentId]]
        );

        $studentUserStmt = $pdo->prepare('
            SELECT DISTINCT u.user_id
              FROM user_accounts u
             WHERE EXISTS (
                 SELECT 1 FROM students s WHERE s.student_id = ?
                   AND ((s.student_account_user_id = u.user_id AND u.role IN (\'student\', \'secretary\'))
                     OR (s.user_id = u.user_id AND u.role = \'secretary\'))
             ) AND LOWER(u.status) = \'active\'
        ');
        $studentUserStmt->execute([$newId]);
        $recipientUserIds = $studentUserStmt->fetchAll(PDO::FETCH_COLUMN);
        foreach ($recipientUserIds as $rUid) {
            $targetUid = (int) $rUid;
            if ($targetUid > 0) {
                notification_create_idempotent(
                    $pdo,
                    $targetUid,
                    'class_enrollment',
                    'Enrolled in ' . $className,
                    "{$authCtx['display_name']} has added you to {$className}.",
                    'class_section',
                    (string) $csId,
                    "class_enrollment:{$csId}:{$targetUid}"
                );
            }
        }

        $pdo->commit();

        $fullName = normalize_person_name(trim(implode(' ', array_filter(
            [$prefix, $firstName, $middleName, $lastName, $suffix],
            static fn(mixed $part): bool => $part !== null && trim((string) $part) !== ''
        ))));

        json_response([
            'status' => 'ok',
            'message' => 'Student registered successfully with all database fields.',
            'student' => [
                'id' => (string) $newId,
                'studentId' => $studentNumber,
                'name' => $fullName,
                'prefix' => $prefix,
                'firstName' => $firstName,
                'middleName' => $middleName,
                'lastName' => $lastName,
                'suffix' => $suffix,
                'email' => $email,
                'contact' => $contact ?? '',
                'sex' => $sex ?? '',
                'yearLevel' => $yearLevel,
                'status' => $status,
                'admissionDate' => $admissionDate,
                'birthdate' => $birthdate,
                'faceEnrolled' => false,
                'consentStatus' => 'pending',
                'classSections' => [[
                    'classId' => (string) $csId,
                    'className' => $className,
                    'enrollmentId' => (string) $enrollmentId,
                ]],
                'enrolledSubjects' => [],
            ],
        ], 201);
    } catch (\Throwable $e) {
        if (isset($pdo) && $pdo->inTransaction()) { $pdo->rollBack(); }
        error_log('Faculty student create error: ' . sanitize_for_log($e));
        if ($e instanceof ValidationException) {
            validation_error_response($e->getErrors());
            return;
        }
        if ($e instanceof PDOException && in_array((string) $e->getCode(), ['23000', '23505'], true)) {
            safe_error_response('Student number or email already exists.', 409);
            return;
        }
        safe_error_response('Failed to register student.', 500);
    }
}

/**
 * Update a canonical Student profile only when the Faculty owns at least one
 * class-section enrollment for that Student. Student number and enrollment
 * membership are intentionally outside this profile contract.
 */
function handle_faculty_student_update(array $params = []): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];
    $pdo = null;
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }

        $rawId = $params['student_id'] ?? $body['data']['studentId'] ?? $body['data']['id'] ?? null;
        $studentId = is_int($rawId) ? $rawId : (is_string($rawId) && ctype_digit(trim($rawId)) ? (int) trim($rawId) : 0);
        if ($studentId <= 0) {
            throw new ValidationException([['field' => 'studentId', 'message' => 'A valid Student id is required.']]);
        }

        $data = $body['data'];
        $allowed = [
            'studentId', 'id', 'prefix', 'firstName', 'middleName', 'lastName', 'suffix', 'email',
            'contact', 'sex', 'yearLevel', 'status', 'admissionDate', 'birthdate',
        ];
        $errors = [];
        foreach (array_keys($data) as $field) {
            if (!in_array($field, $allowed, true)) {
                $errors[$field] = 'This field is not editable through the Student roster contract.';
            }
        }
        if (array_key_exists('studentNumber', $data)) {
            $errors['studentNumber'] = 'Student number is the canonical identity and cannot be edited here.';
        }
        if ($errors !== []) {
            throw new ValidationException($errors);
        }

        $pdo->beginTransaction();
        $select = $pdo->prepare(
            'SELECT s.student_id, s.student_number, s.person_id, s.name_prefix, s.first_name, s.middle_name, s.last_name, s.name_suffix,
                    s.bu_email, s.student_account_user_id, s.user_id, s.contact, s.sex, s.year_level, s.status,
                    ua.status AS account_status,
                    s.admission_date, s.birthdate
               FROM students s
               LEFT JOIN user_accounts ua ON ua.user_id = s.student_account_user_id
              WHERE s.student_id = ?
                AND EXISTS (
                    SELECT 1 FROM enrollments e
                    JOIN class_sections cs ON cs.cs_id = e.cs_id
                    WHERE e.student_id = s.student_id
                      AND cs.instructor_user_id = ? AND UPPER(cs.school_year) = UPPER(?)
                )
              FOR UPDATE OF s'
        );
        $select->execute([$studentId, (int) $authCtx['user_id'], academic_current_school_year($pdo)]);
        $before = $select->fetch(PDO::FETCH_ASSOC);
        if (!is_array($before)) {
            $pdo->rollBack();
            safe_error_response('Student is not in a class assigned to this Faculty member.', 403);
            return;
        }

        $updates = [];
        $values = [];
        $namePartsChanged = false;
        $nameParts = [
            'prefix' => $before['name_prefix'],
            'firstName' => $before['first_name'],
            'middleName' => $before['middle_name'],
            'lastName' => $before['last_name'],
            'suffix' => $before['name_suffix'],
        ];
        if (array_key_exists('prefix', $data)) {
            $namePartsChanged = true;
            $nameParts['prefix'] = $data['prefix'] === null ? null : validate_optional_name_affix($data, 'prefix');
        }
        if (array_key_exists('firstName', $data)) {
            $namePartsChanged = true;
            $nameParts['firstName'] = validate_person_name($data, 'firstName', 2, 100);
        }
        if (array_key_exists('middleName', $data)) {
            $namePartsChanged = true;
            $nameParts['middleName'] = validate_optional_person_name($data, 'middleName', 1, 100);
        }
        if (array_key_exists('lastName', $data)) {
            $namePartsChanged = true;
            $nameParts['lastName'] = validate_person_name($data, 'lastName', 2, 100);
        }
        if (array_key_exists('suffix', $data)) {
            $namePartsChanged = true;
            $nameParts['suffix'] = $data['suffix'] === null ? null : validate_optional_name_affix($data, 'suffix');
        }
        if (array_key_exists('email', $data)) {
            $email = trim((string) $data['email']);
            if ($before['student_account_user_id'] !== null
                && strtolower(trim((string) $before['bu_email'])) !== strtolower($email)) {
                throw new DomainException('Email for an activated Student is controlled by the canonical account identity.');
            }
            $newEmail = $email === '' ? null : validate_institutional_email($email);
            if ($newEmail !== null) {
                email_assert_not_retired($pdo, $newEmail);
                $roleConflict = account_identity_email_role_conflict($pdo, $newEmail, 'student');
                if ($roleConflict !== null) {
                    throw new DomainException($roleConflict);
                }
            }
            $updates[] = 'bu_email = ?';
            $values[] = $newEmail;
        }
        if (array_key_exists('contact', $data)) {
            $updates[] = 'contact = ?';
            $values[] = validate_optional_ph_mobile($data, 'contact');
        }
        if (array_key_exists('sex', $data)) {
            $updates[] = 'sex = ?';
            $values[] = validate_optional_sex($data, 'sex');
        }
        if (array_key_exists('yearLevel', $data)) {
            $yearLevel = $data['yearLevel'];
            if ($yearLevel === null || $yearLevel === '') {
                $updates[] = 'year_level = ?';
                $values[] = null;
            } else {
                $yearLevel = is_int($yearLevel) ? $yearLevel : (is_string($yearLevel) && ctype_digit(trim($yearLevel)) ? (int) trim($yearLevel) : 0);
                if ($yearLevel < 1 || $yearLevel > 6) {
                    throw new ValidationException([['field' => 'yearLevel', 'message' => 'Year level must be between 1 and 6.']]);
                }
                $updates[] = 'year_level = ?';
                $values[] = $yearLevel;
            }
        }
        if (array_key_exists('status', $data)) {
            $status = strtolower(trim((string) $data['status']));
            if (!in_array($status, ['active', 'disabled', 'archived'], true)) {
                throw new ValidationException([['field' => 'status', 'message' => 'Student status must be active, disabled, or archived.']]);
            }
            $updates[] = 'status = ?';
            $values[] = $status;
        }
        foreach (['admissionDate' => 'admission_date', 'birthdate' => 'birthdate'] as $input => $column) {
            if (array_key_exists($input, $data)) {
                $value = $data[$input];
                if ($value !== null && $value !== '' && (!is_string($value) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $value))) {
                    throw new ValidationException([['field' => $input, 'message' => 'Date must use YYYY-MM-DD format.']]);
                }
                $updates[] = $column . ' = ?';
                $values[] = ($value === '' ? null : $value);
            }
        }
        $studentAccountActivated = faculty_student_name_edit_locked($before);
        if ($namePartsChanged && $studentAccountActivated) {
            $nameColumns = [
                'prefix' => 'name_prefix',
                'firstName' => 'first_name',
                'middleName' => 'middle_name',
                'lastName' => 'last_name',
                'suffix' => 'name_suffix',
            ];
            foreach ($nameColumns as $part => $column) {
                if (!account_identity_parts_match($before[$column] ?? null, $nameParts[$part] ?? null)) {
                    throw new DomainException('The Student changes their name from their own profile.');
                }
            }
        }
        if ($updates === [] && !$namePartsChanged) {
            throw new ValidationException([['field' => 'fields', 'message' => 'At least one editable Student field is required.']]);
        }

        if ($namePartsChanged) {
            account_identity_sync_canonical_person($pdo, (int) $before['person_id'], $nameParts);
        }

        if ($updates !== []) {
            $values[] = $studentId;
            $pdo->prepare('UPDATE students SET ' . implode(', ', $updates) . ', updated_at = CURRENT_TIMESTAMP(6) WHERE student_id = ?')
                ->execute($values);
        }
        $select->execute([$studentId, (int) $authCtx['user_id'], academic_current_school_year($pdo)]);
        $after = $select->fetch(PDO::FETCH_ASSOC);
        if (!is_array($after)) {
            throw new RuntimeException('Updated Student could not be reloaded.');
        }

        // R3/R4: no row when nothing changed; otherwise only the changed fields.
        $changed = audit_changed_fields($before, $after);
        if ($changed !== null) {
            $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
            $auditCtx = audit_begin_operation($pdo);
            audit_finish_operation($pdo, $auditCtx, [
                'module_code' => 'class_management',
                'action_code' => 'student_update',
                'event_status' => 'Success',
                'actor_user_id' => $authCtx['user_id'],
                'actor_username' => $authCtx['login_email'],
                'actor_role' => $authCtx['role'],
                'actor_display_name' => $authCtx['display_name'],
                'session_id' => $authCtx['session_id'],
                'target_type' => 'student',
                'target_id' => (string) $studentId,
                'description' => 'Updated roster profile of ' . audit_student_label($pdo, $studentId) . '.',
                'reason' => null,
                'http_method' => $context['http_method'],
                'endpoint' => $context['endpoint'],
                'request_id' => $context['request_id'],
                'ip_address' => $context['ip_address'],
                'user_agent' => $context['user_agent'],
            ], $macKey, $changed[0], $changed[1]);
        }
        // BIO-005: an inactive Student's usable biometric reference is deleted.
        if (isset($status) && $status !== 'active') {
            student_biometric_invalidate(
                $pdo, $config, $authCtx, $context, (int) $before['student_id'], 'revoked',
                'biometric_enrollment_revoked_inactive',
                'Biometric enrollment deleted because the Student is no longer active.',
                "Student status set to {$status}"
            );
        }
        $pdo->commit();

        json_response([
            'status' => 'ok',
            'student' => [
                'id' => (string) $after['student_id'],
                'studentId' => (string) $after['student_number'],
                'prefix' => $after['name_prefix'],
                'firstName' => $after['first_name'],
                'middleName' => $after['middle_name'],
                'lastName' => $after['last_name'],
                'suffix' => $after['name_suffix'],
                'name' => account_identity_normalized_composed_name([
                    'prefix' => $after['name_prefix'], 'firstName' => $after['first_name'], 'middleName' => $after['middle_name'],
                    'lastName' => $after['last_name'], 'suffix' => $after['name_suffix'],
                ]),
                'email' => $after['bu_email'],
                'contact' => $after['contact'],
                'sex' => $after['sex'],
                'yearLevel' => $after['year_level'] !== null ? (int) $after['year_level'] : null,
                'status' => $after['status'],
                'admissionDate' => $after['admission_date'],
                'birthdate' => $after['birthdate'],
            ],
        ], 200);
    } catch (ValidationException $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        validation_error_response($e->getErrors());
    } catch (DomainException $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        safe_error_response($e->getMessage(), 409);
    } catch (StudentBiometricException $e) {
        // The status change is not saved while the biometric reference cannot be deleted.
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        safe_error_response($e->getMessage(), 503);
    } catch (Throwable $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        error_log('Faculty student update error: ' . sanitize_for_log($e));
        safe_error_response('Failed to update Student.', 500);
    }
}

function handle_faculty_facial_enroll(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }

        $studentId = (int) ($body['data']['studentId'] ?? 0);
        $owner = $pdo->prepare(
            "SELECT 1 FROM enrollments e JOIN class_sections cs ON cs.cs_id = e.cs_id
             WHERE e.student_id = ? AND cs.instructor_user_id = ? LIMIT 1"
        );
        $owner->execute([$studentId, $authCtx['user_id']]);
        if ($studentId <= 0 || !$owner->fetchColumn()) {
            safe_error_response('Student not found in an assigned class.', 404);
            return;
        }
        safe_error_response('Biometric integration is not configured. Use manual attendance controls.', 501);
    } catch (\Throwable $e) {
        error_log('Faculty facial enroll error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function get_assessments_storage_path(): string
{
    $dir = dirname(__DIR__) . '/storage';
    if (!is_dir($dir)) {
        @mkdir($dir, 0777, true);
    }
    return $dir . '/faculty_assessments.json';
}

function faculty_owned_class_id(PDO $pdo, int $facultyId, mixed $classRef): int
{
    $value = trim((string) $classRef);
    if ($value === '') {
        return 0;
    }
    $stmt = ctype_digit($value)
        ? $pdo->prepare("SELECT cs_id FROM class_sections WHERE cs_id = ? AND instructor_user_id = ?")
        : $pdo->prepare("SELECT cs_id FROM class_sections WHERE cs_name = ? AND instructor_user_id = ?");
    $stmt->execute([ctype_digit($value) ? (int) $value : $value, $facultyId]);
    return (int) ($stmt->fetchColumn() ?: 0);
}

final class FacultyGradingConfigurationException extends RuntimeException
{
    public function __construct(
        string $message,
        public readonly int $statusCode = 422,
        public readonly string $errorCode = 'GRADING_CONFIGURATION_INVALID',
        public readonly array $details = []
    ) {
        parent::__construct($message, $statusCode);
    }
}

function faculty_grading_configuration_error(FacultyGradingConfigurationException $e): void
{
    $payload = [
        'status' => 'error',
        'code' => $e->errorCode,
        'message' => $e->getMessage(),
        'requestId' => function_exists('request_id') ? request_id() : null,
    ];
    foreach ($e->details as $key => $value) {
        $payload[$key] = $value;
    }
    emit_response(build_json_response($payload, $e->statusCode));
}

function faculty_grading_required_text(mixed $value, string $field, int $maxLength): string
{
    if (!is_scalar($value)) {
        throw new FacultyGradingConfigurationException("{$field} is required.");
    }
    $text = trim((string) $value);
    if ($text === '' || strlen($text) > $maxLength) {
        throw new FacultyGradingConfigurationException("{$field} is required and must be at most {$maxLength} characters.");
    }
    return $text;
}

function faculty_grading_normalize_semester(mixed $value): string
{
    return strtoupper(faculty_grading_required_text($value, 'semester', 50));
}

function faculty_grading_normalize_school_year(mixed $value): string
{
    return strtoupper(faculty_grading_required_text($value, 'schoolYear', 20));
}

function faculty_grading_positive_id(mixed $value, string $field): int
{
    if (is_int($value) && $value > 0) {
        return $value;
    }
    if (is_string($value) && ctype_digit($value) && (int) $value > 0) {
        return (int) $value;
    }
    if (is_float($value) && is_finite($value) && $value > 0 && floor($value) === $value) {
        return (int) $value;
    }
    throw new FacultyGradingConfigurationException("{$field} must be a positive integer.");
}

function faculty_grading_version(mixed $value): int
{
    if (is_int($value) && $value >= 0) {
        return $value;
    }
    if (is_string($value) && ctype_digit($value)) {
        return (int) $value;
    }
    if (is_float($value) && is_finite($value) && $value >= 0 && floor($value) === $value) {
        return (int) $value;
    }
    throw new FacultyGradingConfigurationException('version must be a nonnegative integer.');
}

function faculty_grading_weight_basis_points(mixed $value): ?int
{
    if (is_int($value)) {
        return $value > 0 && $value <= 100 ? $value * 10000 : null;
    }
    if (is_float($value) && is_finite($value)) {
        $value = rtrim(rtrim(number_format($value, 4, '.', ''), '0'), '.');
    }
    if (!is_string($value)) {
        return null;
    }
    $text = trim($value);
    if (!preg_match('/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?$/', $text)) {
        return null;
    }
    [$whole, $fraction] = array_pad(explode('.', $text, 2), 2, '');
    $basisPoints = ((int) $whole * 10000) + (int) str_pad($fraction, 4, '0');
    return $basisPoints > 0 && $basisPoints <= 1000000 ? $basisPoints : null;
}

function faculty_grading_category_id(mixed $value): ?int
{
    if ($value === null || $value === '') {
        return null;
    }
    if (is_int($value) && $value > 0) {
        return $value;
    }
    if (is_string($value) && ctype_digit($value) && (int) $value > 0) {
        return (int) $value;
    }
    return null;
}

function faculty_grading_category_name_key(mixed $value): string
{
    $name = trim((string) $value);
    return function_exists('mb_strtolower') ? mb_strtolower($name, 'UTF-8') : strtolower($name);
}

/**
 * Looser key used only to link existing assessments to new categories by name:
 * case, spacing and punctuation are ignored and simple plurals are folded, so
 * an assessment of type "Quiz" matches a category named "Quizzes".
 */
function faculty_grading_category_match_key(mixed $value): string
{
    $key = preg_replace('/[^a-z0-9]+/', '', faculty_grading_category_name_key($value)) ?? '';
    if (strlen($key) > 4 && str_ends_with($key, 'zzes')) {
        return substr($key, 0, -3);
    }
    if (strlen($key) > 3 && str_ends_with($key, 'ies')) {
        return substr($key, 0, -3) . 'y';
    }
    if (strlen($key) > 3 && preg_match('/(s|x|z|ch|sh)es$/', $key) === 1) {
        return substr($key, 0, -2);
    }
    if (strlen($key) > 3 && str_ends_with($key, 's') && !str_ends_with($key, 'ss')) {
        return substr($key, 0, -1);
    }
    return $key;
}

/** Faculty-chosen categories for existing assessments, optionally disambiguated by ID, period and component. */
function faculty_grading_assessment_assignments(mixed $raw): array
{
    if ($raw === null) {
        return [];
    }
    if (!is_array($raw) || !array_is_list($raw) || count($raw) > 500) {
        throw new FacultyGradingConfigurationException('assessmentAssignments must be a list.');
    }
    $assignments = [];
    foreach ($raw as $item) {
        if ($item instanceof stdClass) {
            $item = (array) $item; // nested JSON objects arrive as stdClass
        }
        $assessmentId = is_array($item) ? ($item['assessmentId'] ?? null) : null;
        if (is_string($assessmentId) && ctype_digit($assessmentId)) {
            $assessmentId = (int) $assessmentId;
        }
        $categoryName = is_array($item) ? trim((string) ($item['categoryName'] ?? '')) : '';
        $categoryId = is_array($item) ? faculty_grading_category_id($item['categoryId'] ?? null) : null;
        $gradingPeriod = is_array($item) ? ($item['gradingPeriod'] ?? null) : null;
        if (is_string($gradingPeriod)) {
            $gradingPeriod = ucfirst(strtolower(trim($gradingPeriod)));
        }
        $component = is_array($item) ? ($item['component'] ?? null) : null;
        if (is_string($component)) {
            $component = ucfirst(strtolower(trim($component)));
        }
        if (!is_int($assessmentId) || $assessmentId <= 0
            || ($categoryName === '' && $categoryId === null)
            || ($gradingPeriod !== null && !in_array($gradingPeriod, ['Midterm', 'Final'], true))
            || ($component !== null && !in_array($component, ['Combined', 'Lecture', 'Laboratory'], true))) {
            throw new FacultyGradingConfigurationException(
                'Each assessment assignment needs a valid assessmentId and category target.',
                422,
                'GRADING_ASSESSMENT_ASSIGNMENT_INVALID'
            );
        }
        $assignments[$assessmentId] = [
            'categoryName' => $categoryName,
            'categoryId' => $categoryId,
            'gradingPeriod' => $gradingPeriod,
            'component' => $component,
        ];
    }
    return $assignments;
}

function faculty_grading_source_kind(mixed $value, mixed $categoryName = null): string
{
    if ($value === null || $value === '') {
        return faculty_grading_category_name_key($categoryName) === 'attendance'
            ? 'attendance'
            : 'assessment';
    }
    if (!is_scalar($value) || !in_array((string) $value, ['attendance', 'assessment'], true)) {
        throw new FacultyGradingConfigurationException(
            'Category sourceKind must be attendance or assessment.',
            422,
            'GRADING_CATEGORY_SOURCE_KIND_INVALID'
        );
    }
    return (string) $value;
}

function faculty_grading_normalize_component_mode(mixed $value): string
{
    if ($value === null || $value === '') {
        return 'combined';
    }
    if (!is_string($value) || !in_array($value, ['combined', 'lecture_laboratory', 'lecture'], true)) {
        throw new FacultyGradingConfigurationException(
            'componentMode must be combined, lecture_laboratory or lecture.',
            422,
            'GRADING_COMPONENT_CATEGORY_INVALID'
        );
    }
    return $value;
}

function faculty_grading_normalize_component_weights(mixed $value): array
{
    if ($value instanceof \stdClass) {
        $value = get_object_vars($value);
    }
    if (!is_array($value)) {
        throw new FacultyGradingConfigurationException(
            'componentWeights with positive lecture and laboratory contributions is required.',
            422,
            'GRADING_COMPONENT_WEIGHTS_INVALID'
        );
    }
    $lecture = faculty_grading_percentage_basis_points($value['lecture'] ?? null);
    $laboratory = faculty_grading_percentage_basis_points($value['laboratory'] ?? null);
    if ($lecture === null || $laboratory === null || $lecture <= 0 || $laboratory <= 0
        || $lecture + $laboratory !== 1000000) {
        throw new FacultyGradingConfigurationException(
            'Lecture and Laboratory contributions must be positive and total exactly 100%.',
            422,
            'GRADING_COMPONENT_WEIGHTS_INVALID'
        );
    }
    return [
        'lecture' => number_format($lecture / 10000, 4, '.', ''),
        'laboratory' => number_format($laboratory / 10000, 4, '.', ''),
        'lectureBasisPoints' => $lecture,
        'laboratoryBasisPoints' => $laboratory,
    ];
}

function faculty_grading_normalize_categories(mixed $value, string $componentMode = 'combined'): array
{
    if (!is_array($value) || $value === []) {
        throw new FacultyGradingConfigurationException('At least one grading category is required.');
    }

    $categories = [];
    $ids = [];
    $names = [];
    $sortOrders = [];
    $totalBasisPoints = 0;
    $componentTotals = ['Lecture' => 0, 'Laboratory' => 0];
    $grouped = $componentMode !== 'combined';
    $lectureOnly = $componentMode === 'lecture';

    foreach (array_values($value) as $index => $rawCategory) {
        if ($rawCategory instanceof \stdClass) {
            $rawCategory = get_object_vars($rawCategory);
        }
        if (!is_array($rawCategory)) {
            throw new FacultyGradingConfigurationException('Each grading category must be an object.');
        }

        $categoryId = faculty_grading_category_id($rawCategory['id'] ?? null);
        if ($categoryId !== null) {
            if (isset($ids[$categoryId])) {
                throw new FacultyGradingConfigurationException('Category identifiers must be unique.');
            }
            $ids[$categoryId] = true;
        }

        $name = faculty_grading_required_text($rawCategory['name'] ?? '', 'Category name', 255);
        $nameKey = faculty_grading_category_name_key($name);
        $componentValue = $rawCategory['component'] ?? null;
        if ($grouped) {
            if (!is_string($componentValue) || !in_array($componentValue, $lectureOnly ? ['Lecture'] : ['Lecture', 'Laboratory'], true)) {
                throw new FacultyGradingConfigurationException(
                    $lectureOnly
                        ? 'Every category of a Lecture-only course must be a Lecture category.'
                        : 'Each grouped category must identify Lecture or Laboratory.',
                    422,
                    'GRADING_COMPONENT_CATEGORY_INVALID'
                );
            }
            $component = $componentValue;
        } else {
            if ($componentValue !== null && $componentValue !== '' && $componentValue !== 'Combined') {
                throw new FacultyGradingConfigurationException(
                    'Combined categories cannot be assigned to Lecture or Laboratory.',
                    422,
                    'GRADING_COMPONENT_CATEGORY_INVALID'
                );
            }
            $component = 'Combined';
        }
        $nameScope = $grouped ? $component . ':' . $nameKey : $nameKey;
        if (isset($names[$nameScope])) {
            throw new FacultyGradingConfigurationException(
                'Category names must be unique within their component and grading period.',
                422,
                $grouped
                    ? 'GRADING_COMPONENT_CATEGORY_INVALID'
                    : 'GRADING_CONFIGURATION_INVALID'
            );
        }
        $names[$nameScope] = true;

        $weightBasisPoints = faculty_grading_weight_basis_points($rawCategory['weight'] ?? null);
        if ($weightBasisPoints === null) {
            throw new FacultyGradingConfigurationException(
                'Category weights must be positive numbers between 0 and 100.',
                422,
                $grouped
                    ? 'GRADING_COMPONENT_CATEGORY_INVALID'
                    : 'GRADING_CONFIGURATION_INVALID'
            );
        }
        $totalBasisPoints += $weightBasisPoints;
        if ($grouped) {
            $componentTotals[$component] += $weightBasisPoints;
        }

        $sortOrder = $rawCategory['sortOrder'] ?? ($index + 1);
        if (is_string($sortOrder) && ctype_digit($sortOrder)) {
            $sortOrder = (int) $sortOrder;
        }
        if (!is_int($sortOrder) || $sortOrder <= 0) {
            throw new FacultyGradingConfigurationException('Category sortOrder values must be unique positive integers.');
        }
        $sortScope = $grouped
            ? $component . ':' . $sortOrder
            : (string) $sortOrder;
        if (isset($sortOrders[$sortScope])) {
            throw new FacultyGradingConfigurationException('Category sortOrder values must be unique positive integers.');
        }
        $sortOrders[$sortScope] = true;

        $sourceKind = faculty_grading_source_kind($rawCategory['sourceKind'] ?? null, $name);
        if ($lectureOnly && ($sourceKind === 'attendance' || $nameKey === 'attendance')) {
            throw new FacultyGradingConfigurationException(
                'Attendance cannot be a grading category for a Lecture-only course. Use assessment categories for grades; attendance stays in Attendance Monitoring.',
                422,
                'GRADING_ATTENDANCE_CATEGORY_NOT_GRADED'
            );
        }

        $categories[] = [
            'id' => $categoryId,
            'name' => $name,
            'weight' => number_format($weightBasisPoints / 10000, 4, '.', ''),
            'weightBasisPoints' => $weightBasisPoints,
            'sortOrder' => $sortOrder,
            'sourceKind' => $sourceKind,
            'sourceKindExplicit' => array_key_exists('sourceKind', $rawCategory)
                && $rawCategory['sourceKind'] !== null
                && $rawCategory['sourceKind'] !== '',
            'component' => $component,
        ];
    }

    if ($grouped) {
        if ($componentTotals['Lecture'] !== 1000000 || (!$lectureOnly && $componentTotals['Laboratory'] !== 1000000)) {
            throw new FacultyGradingConfigurationException(
                'Each component category list must total exactly 100%.',
                422,
                'GRADING_COMPONENT_CATEGORY_INVALID'
            );
        }
    } elseif ($totalBasisPoints !== 1000000) {
        throw new FacultyGradingConfigurationException('Category weights must total exactly 100%.');
    }

    return $categories;
}

/**
 * Lecture-only (lecture > 0, lab = 0), unrecorded (both NULL) or lecture_laboratory
 * (everything else, including Laboratory-only) from the shared course units.
 */
function faculty_course_structure(mixed $lectureUnits, mixed $labUnits): string
{
    if ($lectureUnits === null && $labUnits === null) {
        return 'unrecorded';
    }
    return (float) $lectureUnits > 0 && (float) $labUnits == 0 ? 'lecture' : 'lecture_laboratory';
}

function faculty_grading_default_period_template(string $structure = 'lecture_laboratory'): array
{
    $categories = [
        ['name' => 'Term Exam', 'weight' => 50, 'sortOrder' => 1, 'sourceKind' => 'assessment', 'component' => 'Lecture'],
        ['name' => 'Quiz', 'weight' => 20, 'sortOrder' => 2, 'sourceKind' => 'assessment', 'component' => 'Lecture'],
        ['name' => 'Outputs', 'weight' => 20, 'sortOrder' => 3, 'sourceKind' => 'assessment', 'component' => 'Lecture'],
        ['name' => 'Participation', 'weight' => 10, 'sortOrder' => 4, 'sourceKind' => 'assessment', 'component' => 'Lecture'],
        ['name' => 'Practical Exam', 'weight' => 50, 'sortOrder' => 1, 'sourceKind' => 'assessment', 'component' => 'Laboratory'],
        ['name' => 'Laboratory Exercises', 'weight' => 30, 'sortOrder' => 2, 'sourceKind' => 'assessment', 'component' => 'Laboratory'],
        ['name' => 'Quiz', 'weight' => 10, 'sortOrder' => 3, 'sourceKind' => 'assessment', 'component' => 'Laboratory'],
        ['name' => 'Recitation', 'weight' => 10, 'sortOrder' => 4, 'sourceKind' => 'assessment', 'component' => 'Laboratory'],
    ];
    if ($structure === 'lecture') {
        $categories = array_slice($categories, 0, 4);
    }
    return [
        'schemaMode' => 'periods',
        'componentMode' => $structure === 'lecture' ? 'lecture' : 'lecture_laboratory',
        ...($structure === 'lecture' ? [] : ['componentWeights' => [
            'lecture' => 60,
            'laboratory' => 40,
        ]]),
        'termRatio' => [
            'midterm' => 50,
            'final' => 50,
        ],
        'midtermCategories' => $categories,
        'finalCategories' => $categories,
        'attendanceDateRanges' => [
            'midterm' => ['startDate' => null, 'endDate' => null],
            'final' => ['startDate' => null, 'endDate' => null],
        ],
    ];
}

function faculty_grading_normalize_term_ratio(mixed $value): array
{
    if ($value instanceof \stdClass) {
        $value = get_object_vars($value);
    }
    if (!is_array($value)) {
        throw new FacultyGradingConfigurationException('termRatio with midterm and final values is required.');
    }
    $midtermBasisPoints = faculty_grading_percentage_basis_points($value['midterm'] ?? null);
    $finalBasisPoints = faculty_grading_percentage_basis_points($value['final'] ?? null);
    if ($midtermBasisPoints === null || $finalBasisPoints === null || $midtermBasisPoints + $finalBasisPoints !== 1000000) {
        throw new FacultyGradingConfigurationException('Term contribution weights must be between 0 and 100 and total exactly 100%.');
    }
    return [
        'midterm' => number_format($midtermBasisPoints / 10000, 4, '.', ''),
        'final' => number_format($finalBasisPoints / 10000, 4, '.', ''),
        'midtermBasisPoints' => $midtermBasisPoints,
        'finalBasisPoints' => $finalBasisPoints,
    ];
}

function faculty_grading_percentage_basis_points(mixed $value): ?int
{
    if ($value === null || $value === '') {
        return null;
    }
    if (!is_int($value) && !is_float($value) && !is_string($value)) {
        return null;
    }
    $text = is_int($value) || is_float($value) ? (string) $value : trim((string) $value);
    if (!preg_match('/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?$/', $text)) {
        return null;
    }
    [$whole, $fraction] = array_pad(explode('.', $text, 2), 2, '');
    $basisPoints = ((int) $whole * 10000) + (int) str_pad($fraction, 4, '0');
    return $basisPoints >= 0 && $basisPoints <= 1000000 ? $basisPoints : null;
}

function faculty_grading_normalize_period_categories(mixed $value, string $period, string $componentMode = 'combined'): array
{
    $categories = faculty_grading_normalize_categories($value, $componentMode);
    foreach ($categories as &$category) {
        $category['gradingPeriod'] = $period;
    }
    unset($category);
    return $categories;
}

function faculty_grading_date_value(mixed $value, string $field): ?string
{
    if ($value === null || $value === '') {
        return null;
    }
    if (!is_string($value) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $value)) {
        throw new FacultyGradingConfigurationException(
            "{$field} must be a calendar date in YYYY-MM-DD format.",
            422,
            'GRADING_PERIOD_DATE_RANGE_INVALID'
        );
    }
    $date = DateTimeImmutable::createFromFormat('!Y-m-d', $value);
    $errors = DateTimeImmutable::getLastErrors();
    if (!$date || ($errors !== false && ($errors['warning_count'] > 0 || $errors['error_count'] > 0)) || $date->format('Y-m-d') !== $value) {
        throw new FacultyGradingConfigurationException(
            "{$field} must be a valid calendar date.",
            422,
            'GRADING_PERIOD_DATE_RANGE_INVALID'
        );
    }
    return $value;
}

function faculty_grading_date_range_input(mixed $value, array $existing, string $period): array
{
    if ($value === null) {
        return ['startDate' => null, 'endDate' => null];
    }
    if ($value instanceof \stdClass) {
        $value = get_object_vars($value);
    }
    if (!is_array($value)) {
        throw new FacultyGradingConfigurationException(
            "{$period} attendance date range must be an object.",
            422,
            'GRADING_PERIOD_DATE_RANGE_INVALID'
        );
    }
    $startValue = array_key_exists('startDate', $value) ? $value['startDate'] : $existing['startDate'];
    $endValue = array_key_exists('endDate', $value) ? $value['endDate'] : $existing['endDate'];
    $start = faculty_grading_date_value($startValue, "{$period}.startDate");
    $end = faculty_grading_date_value($endValue, "{$period}.endDate");
    if ($start !== null && $end !== null && $start > $end) {
        throw new FacultyGradingConfigurationException(
            "{$period} attendance startDate must be on or before endDate.",
            422,
            'GRADING_PERIOD_DATE_RANGE_INVALID'
        );
    }
    return ['startDate' => $start, 'endDate' => $end];
}

function faculty_grading_date_ranges_from_row(array $row): array
{
    return [
        'midterm' => [
            'startDate' => $row['midterm_start_date'] ?? null,
            'endDate' => $row['midterm_end_date'] ?? null,
        ],
        'final' => [
            'startDate' => $row['final_start_date'] ?? null,
            'endDate' => $row['final_end_date'] ?? null,
        ],
    ];
}

function faculty_grading_normalize_date_ranges(mixed $value, array $existing): array
{
    if ($value === null) {
        return [
            'midterm' => ['startDate' => null, 'endDate' => null],
            'final' => ['startDate' => null, 'endDate' => null],
        ];
    }
    if ($value instanceof \stdClass) {
        $value = get_object_vars($value);
    }
    if (!is_array($value)) {
        throw new FacultyGradingConfigurationException(
            'attendanceDateRanges must contain midterm and final objects.',
            422,
            'GRADING_PERIOD_DATE_RANGE_INVALID'
        );
    }
    $ranges = [];
    foreach (['midterm', 'final'] as $period) {
        $ranges[$period] = array_key_exists($period, $value)
            ? faculty_grading_date_range_input($value[$period], $existing[$period] ?? ['startDate' => null, 'endDate' => null], ucfirst($period))
            : ($existing[$period] ?? ['startDate' => null, 'endDate' => null]);
    }
    $midtermEnd = $ranges['midterm']['endDate'];
    $finalStart = $ranges['final']['startDate'];
    if ($midtermEnd !== null && $finalStart !== null && $midtermEnd >= $finalStart) {
        throw new FacultyGradingConfigurationException(
            'Midterm attendance must end before Finals attendance starts.',
            422,
            'GRADING_PERIOD_DATE_RANGE_INVALID'
        );
    }
    return $ranges;
}

function faculty_grading_require_offering(PDO $pdo, int $facultyId, mixed $courseValue, mixed $semesterValue, mixed $schoolYearValue): array
{
    $courseId = faculty_grading_positive_id($courseValue, 'courseId');
    $semester = faculty_grading_normalize_semester($semesterValue);
    $schoolYear = faculty_grading_normalize_school_year($schoolYearValue);
    $stmt = $pdo->prepare(
        "SELECT c.course_id, c.course_code, c.name AS course_name, c.lecture_units, c.lab_units
           FROM class_sections cs
           JOIN courses c ON c.course_id = cs.course_id
          WHERE cs.instructor_user_id = ?
            AND cs.course_id = ?
            AND UPPER(cs.semester) = ?
            AND UPPER(cs.school_year) = ?
            AND cs.status = 'Active'
            AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
          ORDER BY cs.cs_id
          LIMIT 1"
    );
    $stmt->execute([$facultyId, $courseId, $semester, $schoolYear]);
    $course = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!$course) {
        throw new FacultyGradingConfigurationException(
            'Faculty is not assigned to the requested course, semester, and school year.',
            403,
            'FACULTY_COURSE_ACCESS_DENIED'
        );
    }

    return [
        'facultyUserId' => $facultyId,
        'courseId' => (int) $course['course_id'],
        'courseCode' => $course['course_code'],
        'courseName' => $course['course_name'],
        'lectureUnits' => $course['lecture_units'] !== null ? (float) $course['lecture_units'] : null,
        'labUnits' => $course['lab_units'] !== null ? (float) $course['lab_units'] : null,
        'semester' => $semester,
        'schoolYear' => $schoolYear,
    ];
}

function faculty_grading_find_config(PDO $pdo, array $offering, bool $forUpdate = false): ?array
{
    $sql = "SELECT config_id, faculty_user_id, course_id, semester, school_year, version,
                   schema_mode, term_midterm_weight, term_final_weight,
                   component_mode, component_lecture_weight, component_laboratory_weight,
                   midterm_start_date, midterm_end_date, final_start_date, final_end_date,
                   created_at, updated_at, updated_by_user_id
              FROM grading_configs
             WHERE faculty_user_id = ? AND course_id = ? AND semester = ? AND school_year = ?";
    if ($forUpdate) {
        $sql .= ' FOR UPDATE';
    }
    $stmt = $pdo->prepare($sql);
    $stmt->execute([
        $offering['facultyUserId'],
        $offering['courseId'],
        $offering['semester'],
        $offering['schoolYear'],
    ]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    return $row ?: null;
}

function faculty_grading_offering_for_class(PDO $pdo, int $facultyId, int $csId): array
{
    $stmt = $pdo->prepare(
        'SELECT course_id, semester, school_year
           FROM class_sections
          WHERE cs_id = ? AND instructor_user_id = ?'
    );
    $stmt->execute([$csId, $facultyId]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!$row) {
        throw new FacultyGradingConfigurationException(
            'Class is not assigned to this faculty member.',
            403,
            'FACULTY_SECTION_ACCESS_DENIED'
        );
    }
    return faculty_grading_require_offering(
        $pdo,
        $facultyId,
        $row['course_id'],
        $row['semester'],
        $row['school_year'],
    );
}

function faculty_grading_snapshot(PDO $pdo, array $offering, array $configRow): array
{
    $schemaMode = (string) ($configRow['schema_mode'] ?? 'overall');
    $componentMode = (string) ($configRow['component_mode'] ?? 'combined');
    if ($schemaMode === 'periods') {
        $stmt = $pdo->prepare(
            "SELECT gcp.category_id, gcp.name, gcp.weight, gcp.sort_order, gcp.grading_period,
                    gcp.source_kind, gcp.component,
                    EXISTS (
                        SELECT 1
                          FROM assessments a
                          JOIN class_sections cs ON cs.cs_id = a.cs_id
                         WHERE a.grading_category_id = gcp.category_id
                           AND a.grading_period = gcp.grading_period
                           AND cs.instructor_user_id = ?
                           AND cs.course_id = ?
                           AND UPPER(cs.semester) = ?
                           AND UPPER(cs.school_year) = ?
                           AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
                    ) AS in_use
               FROM grading_category_period_memberships gcp
               JOIN grading_categories gc_config ON gc_config.category_id = gcp.category_id
              WHERE gc_config.config_id = ?
              ORDER BY gcp.grading_period, gcp.sort_order, gcp.category_period_id"
        );
        $stmt->execute([
            $offering['facultyUserId'],
            $offering['courseId'],
            $offering['semester'],
            $offering['schoolYear'],
            (int) $configRow['config_id'],
        ]);
    } else {
        $stmt = $pdo->prepare(
            "SELECT gc.category_id, gc.name, gc.weight, gc.sort_order, gc.grading_period,
                    NULL AS source_kind, NULL AS component,
                    EXISTS (
                        SELECT 1
                          FROM assessments a
                          JOIN class_sections cs ON cs.cs_id = a.cs_id
                         WHERE a.grading_category_id = gc.category_id
                           AND cs.instructor_user_id = ?
                           AND cs.course_id = ?
                           AND UPPER(cs.semester) = ?
                           AND UPPER(cs.school_year) = ?
                           AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
                    ) AS in_use
               FROM grading_categories gc
              WHERE gc.config_id = ?
              ORDER BY gc.sort_order, gc.category_id"
        );
        $stmt->execute([
            $offering['facultyUserId'],
            $offering['courseId'],
            $offering['semester'],
            $offering['schoolYear'],
            (int) $configRow['config_id'],
        ]);
    }
    $categories = array_map(static function (array $row) use ($componentMode): array {
        $category = [
            'id' => (int) $row['category_id'],
            'name' => $row['name'],
            'weight' => (float) $row['weight'],
            'sortOrder' => (int) $row['sort_order'],
            'gradingPeriod' => $row['grading_period'] !== null ? (string) $row['grading_period'] : null,
            'sourceKind' => $row['source_kind'] !== null ? (string) $row['source_kind'] : null,
            'inUse' => filter_var($row['in_use'], FILTER_VALIDATE_BOOLEAN),
        ];
        if ($componentMode !== 'combined') {
            $category['component'] = (string) ($row['component'] ?? 'Combined');
        }
        return $category;
    }, $stmt->fetchAll(PDO::FETCH_ASSOC));

    $snapshot = [
        'id' => (string) $configRow['config_id'],
        'course' => [
            'id' => (int) $offering['courseId'],
            'code' => $offering['courseCode'],
            'name' => $offering['courseName'],
        ],
        'semester' => $offering['semester'],
        'schoolYear' => $offering['schoolYear'],
        'version' => (int) $configRow['version'],
        'categories' => $categories,
        'schemaMode' => $schemaMode,
    ];

    if ($schemaMode === 'periods') {
        $snapshot['termRatio'] = [
            'midterm' => (float) $configRow['term_midterm_weight'],
            'final' => (float) $configRow['term_final_weight'],
        ];
        if ($componentMode === 'lecture') {
            $snapshot['componentMode'] = $componentMode;
        }
        if ($componentMode === 'lecture_laboratory') {
            $snapshot['componentMode'] = $componentMode;
            $snapshot['componentWeights'] = [
                'lecture' => (float) $configRow['component_lecture_weight'],
                'laboratory' => (float) $configRow['component_laboratory_weight'],
            ];
        }
        $snapshot['attendanceDateRanges'] = faculty_grading_date_ranges_from_row($configRow);
        $snapshot['midtermCategories'] = array_values(array_filter(
            $categories,
            static fn(array $category): bool => $category['gradingPeriod'] === null || $category['gradingPeriod'] === 'Midterm'
        ));
        $snapshot['finalCategories'] = array_values(array_filter(
            $categories,
            static fn(array $category): bool => $category['gradingPeriod'] === null || $category['gradingPeriod'] === 'Final'
        ));
    }

    return $snapshot;
}

function faculty_grading_legacy_assessment_mappings(PDO $pdo, array $offering, array $categories, array $assignments = []): array
{
    // Lock the offering sections before inspecting assessments. New assessment
    // inserts reference these rows and therefore cannot race the first-save
    // transition into an uncategorized authoritative state.
    $sectionLock = $pdo->prepare(
        "SELECT cs_id
           FROM class_sections
          WHERE instructor_user_id = ?
            AND course_id = ?
            AND UPPER(semester) = ?
            AND UPPER(school_year) = ?
            AND status = 'Active'
          ORDER BY cs_id
          FOR UPDATE"
    );
    $sectionLock->execute([
        $offering['facultyUserId'],
        $offering['courseId'],
        $offering['semester'],
        $offering['schoolYear'],
    ]);

    $assessmentStmt = $pdo->prepare(
        "SELECT a.assessment_id, a.title, a.type, a.grading_category_id, a.grading_period
           FROM assessments a
           JOIN class_sections cs ON cs.cs_id = a.cs_id
          WHERE cs.instructor_user_id = ?
            AND cs.course_id = ?
            AND UPPER(cs.semester) = ?
            AND UPPER(cs.school_year) = ?
            AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
            AND cs.status = 'Active'
            AND a.status <> 'Archived'
            AND (a.grading_category_id IS NULL OR a.grading_period IS NULL)
          ORDER BY a.assessment_id
          FOR UPDATE OF a"
    );
    $assessmentStmt->execute([
        $offering['facultyUserId'],
        $offering['courseId'],
        $offering['semester'],
        $offering['schoolYear'],
    ]);

    $mappings = [];
    $unmatched = [];
    foreach ($assessmentStmt->fetchAll(PDO::FETCH_ASSOC) as $assessment) {
        $assessmentId = (int) $assessment['assessment_id'];
        $legacyType = (string) ($assessment['type'] ?? '');
        $legacyPeriod = (string) ($assessment['grading_period'] ?? '');
        $linkedCategoryId = $assessment['grading_category_id'] !== null
            ? (int) $assessment['grading_category_id']
            : null;
        $assignment = $assignments[$assessmentId] ?? null;
        $explicit = $assignment !== null;
        if ($linkedCategoryId !== null && $legacyPeriod === '' && !$explicit) {
            $unmatched[] = [
                'assessmentId' => $assessmentId,
                'title' => (string) $assessment['title'],
                'legacyType' => $assessment['type'],
                'gradingPeriod' => null,
                'mappingReason' => 'linked_category_period_missing',
            ];
            continue;
        }
        if ($linkedCategoryId !== null
            && ($assignment['categoryId'] ?? null) !== null
            && (int) $assignment['categoryId'] !== $linkedCategoryId) {
            throw new FacultyGradingConfigurationException(
                'An existing assessment category link cannot be changed during period conversion.',
                422,
                'GRADING_ASSESSMENT_ASSIGNMENT_INVALID',
                ['assessmentId' => $assessmentId]
            );
        }
        $chosenName = $explicit
            ? (string) ($assignment['categoryName'] ?? '')
            : $legacyType;
        $candidates = [];
        foreach ($categories as $index => $category) {
            if ($linkedCategoryId !== null && (int) ($category['id'] ?? 0) !== $linkedCategoryId) {
                continue;
            }
            $categoryPeriod = (string) ($category['gradingPeriod'] ?? '');
            if ($categoryPeriod !== '' && $legacyPeriod !== '' && $categoryPeriod !== $legacyPeriod) {
                continue;
            }
            if ($explicit && ($assignment['gradingPeriod'] ?? null) !== null
                && (string) $assignment['gradingPeriod'] !== $categoryPeriod) {
                continue;
            }
            if ($explicit && ($assignment['component'] ?? null) !== null
                && (string) $assignment['component'] !== (string) ($category['component'] ?? 'Combined')) {
                continue;
            }
            if ($explicit && ($assignment['categoryId'] ?? null) !== null) {
                if ((int) ($category['id'] ?? 0) !== (int) $assignment['categoryId']) {
                    continue;
                }
            } elseif (faculty_grading_category_name_key($category['name']) !== faculty_grading_category_name_key($chosenName)) {
                if ($explicit
                    || ($category['sourceKind'] ?? 'assessment') === 'attendance'
                    || faculty_grading_category_match_key($category['name']) !== faculty_grading_category_match_key($chosenName)) {
                    continue;
                }
            }
            $candidates[] = (int) $index;
        }
        if (count($candidates) > 1) {
            $unmatched[] = [
                'assessmentId' => $assessmentId,
                'title' => (string) $assessment['title'],
                'legacyType' => $assessment['type'],
                'gradingPeriod' => $legacyPeriod !== '' ? $legacyPeriod : null,
                'mappingReason' => 'ambiguous_component_mapping',
                'candidates' => array_map(static fn(int $index): array => [
                    'categoryId' => $categories[$index]['id'] ?? null,
                    'categoryName' => $categories[$index]['name'],
                    'component' => $categories[$index]['component'] ?? 'Combined',
                ], $candidates),
            ];
            continue;
        }
        if ($candidates === []) {
            if ($explicit) {
                throw new FacultyGradingConfigurationException(
                    'The category chosen for an existing assessment is not in this configuration for its grading period and component.',
                    422,
                    'GRADING_ASSESSMENT_ASSIGNMENT_INVALID',
                    ['assessmentId' => $assessmentId]
                );
            }
            $unmatched[] = [
                'assessmentId' => $assessmentId,
                'title' => (string) $assessment['title'],
                'legacyType' => $assessment['type'],
                'gradingPeriod' => $legacyPeriod !== '' ? $legacyPeriod : null,
                'mappingReason' => 'no_matching_category',
            ];
            continue;
        }
        $categoryIndex = $candidates[0];
        if (($categories[$categoryIndex]['sourceKind'] ?? 'assessment') === 'attendance') {
            throw new FacultyGradingConfigurationException(
                'An existing assessment cannot be assigned to the authoritative Attendance category.',
                422,
                'GRADING_ATTENDANCE_CATEGORY_ASSESSMENT_INVALID',
                ['assessmentId' => (int) $assessment['assessment_id']]
            );
        }
        $mappings[] = [
            'assessmentId' => (int) $assessment['assessment_id'],
            'existingCategoryId' => $linkedCategoryId,
            'categoryIndex' => $categoryIndex,
            'gradingPeriod' => $categories[$categoryIndex]['gradingPeriod'] ?? null,
        ];
    }

    if ($unmatched !== []) {
        $groupedMapping = array_filter(
            $unmatched,
            static fn(array $item): bool => ($item['mappingReason'] ?? '') === 'ambiguous_component_mapping'
        ) !== [] || array_filter($categories, static fn(array $category): bool => isset($category['component'])
            && $category['component'] !== 'Combined') !== [];
        throw new FacultyGradingConfigurationException(
            'Existing assessments require matching grading categories before this configuration can be activated.',
            422,
            $groupedMapping ? 'GRADING_COMPONENT_MAPPING_REQUIRED' : 'GRADING_CATEGORY_ASSIGNMENT_REQUIRED',
            ['assessments' => $unmatched]
        );
    }

    return $mappings;
}

function faculty_grading_apply_legacy_assessment_mappings(PDO $pdo, array $mappings, array $categoryIds): void
{
    if ($mappings === []) {
        return;
    }

    $update = $pdo->prepare(
        'UPDATE assessments
            SET grading_category_id = COALESCE(grading_category_id, ?),
                grading_period = COALESCE(?, grading_period)
          WHERE assessment_id = ?
            AND grading_category_id IS NOT DISTINCT FROM ?'
    );
    foreach ($mappings as $mapping) {
        $categoryId = $categoryIds[$mapping['categoryIndex']] ?? null;
        if ($categoryId === null) {
            throw new FacultyGradingConfigurationException(
                'Existing assessments could not be linked to the new grading categories.'
            );
        }
        if (($mapping['existingCategoryId'] ?? null) !== null && $categoryId !== (int) $mapping['existingCategoryId']) {
            throw new FacultyGradingConfigurationException(
                'An existing assessment category link cannot be changed during period conversion.',
                422,
                'GRADING_ASSESSMENT_ASSIGNMENT_INVALID',
                ['assessmentId' => (int) $mapping['assessmentId']]
            );
        }
        $update->execute([
            $categoryId,
            $mapping['gradingPeriod'] ?? null,
            $mapping['assessmentId'],
            $mapping['existingCategoryId'] ?? null,
        ]);
        if ($update->rowCount() !== 1) {
            throw new FacultyGradingConfigurationException(
                'Existing assessments changed while the grading configuration was being created.'
            );
        }
    }
}

function faculty_grading_audit_state(array $snapshot): array
{
    $auditState = $snapshot;
    $auditState['categories'] = array_map(static function (array $category): array {
        $category['weight'] = number_format((float) $category['weight'], 4, '.', '');
        return $category;
    }, $snapshot['categories'] ?? []);
    if (isset($auditState['termRatio']) && is_array($auditState['termRatio'])) {
        foreach ($auditState['termRatio'] as $key => $value) {
            $auditState['termRatio'][$key] = number_format((float) $value, 4, '.', '');
        }
    }
    if (isset($auditState['componentWeights']) && is_array($auditState['componentWeights'])) {
        foreach ($auditState['componentWeights'] as $key => $value) {
            $auditState['componentWeights'][$key] = number_format((float) $value, 4, '.', '');
        }
    }
    foreach (['midtermCategories', 'finalCategories'] as $periodKey) {
        if (isset($auditState[$periodKey]) && is_array($auditState[$periodKey])) {
            $auditState[$periodKey] = array_map(static function (array $category): array {
                if (isset($category['weight'])) {
                    $category['weight'] = number_format((float) $category['weight'], 4, '.', '');
                }
                return $category;
            }, $auditState[$periodKey]);
        }
    }
    return $auditState;
}

function handle_faculty_grading_config_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $offering = faculty_grading_require_offering(
            $pdo,
            (int) $authCtx['user_id'],
            $_GET['courseId'] ?? null,
            $_GET['semester'] ?? null,
            $_GET['schoolYear'] ?? null,
        );
        $configRow = faculty_grading_find_config($pdo, $offering);
        $structure = faculty_course_structure($offering['lectureUnits'], $offering['labUnits']);
        $courseUnits = ['lecture' => $offering['lectureUnits'], 'laboratory' => $offering['labUnits']];
        $configuration = $configRow ? faculty_grading_snapshot($pdo, $offering, $configRow) : null;
        if ($configuration !== null) {
            $configuration['courseStructure'] = $structure;
            $configuration['courseUnits'] = $courseUnits;
        }
        $response = [
            'status' => 'ok',
            'configuration' => $configuration,
            'courseStructure' => $structure,
            'courseUnits' => $courseUnits,
        ];
        if ($configRow === null) {
            $response['defaults'] = faculty_grading_default_period_template($structure === 'lecture' ? 'lecture' : 'lecture_laboratory');
        }
        json_response($response, 200);
    } catch (FacultyGradingConfigurationException $e) {
        faculty_grading_configuration_error($e);
    } catch (\Throwable $e) {
        error_log('Faculty grading configuration get error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

/**
 * Validate and persist one Faculty grade-weight configuration (create or
 * versioned update), link existing assessments on first save and write the
 * audit event. Runs its own transaction; throws FacultyGradingConfigurationException
 * for request problems. Shared by the API handler and bin/bootstrap-grade-weights.php.
 *
 * @return array{created: bool, configuration: array}
 */
function faculty_grading_save_configuration(PDO $pdo, array $config, array $authCtx, array $data, array $context, bool $recomputeGrades = false): array
{
        $offering = faculty_grading_require_offering(
            $pdo,
            (int) $authCtx['user_id'],
            $data['courseId'] ?? null,
            $data['semester'] ?? null,
            $data['schoolYear'] ?? null,
        );
        $hasPeriodPayload = array_key_exists('midtermCategories', $data) || array_key_exists('finalCategories', $data);
        $schemaMode = (string) ($data['schemaMode'] ?? ($hasPeriodPayload ? 'periods' : 'overall'));
        if (!in_array($schemaMode, ['overall', 'periods'], true)) {
            throw new FacultyGradingConfigurationException('schemaMode must be overall or periods.');
        }
        $componentMode = faculty_grading_normalize_component_mode($data['componentMode'] ?? null);
        $isLectureCourse = faculty_course_structure($offering['lectureUnits'], $offering['labUnits']) === 'lecture';
        if ($isLectureCourse !== ($componentMode === 'lecture')) {
            throw new FacultyGradingConfigurationException(
                $isLectureCourse
                    ? 'This course is Lecture only. Save it without a Laboratory part.'
                    : 'This course has Laboratory units. Add the Laboratory part before saving.',
                422,
                'GRADING_STRUCTURE_MISMATCH'
            );
        }
        if ($schemaMode === 'periods' && $componentMode === 'combined') {
            throw new FacultyGradingConfigurationException(
                'Period grading requires the separate Lecture/Laboratory structure.',
                422,
                'GRADING_COMPONENT_MODE_REQUIRED'
            );
        }
        if ($componentMode !== 'combined' && $schemaMode !== 'periods') {
            throw new FacultyGradingConfigurationException(
                'Lecture/Laboratory grading requires period categories.',
                422,
                'GRADING_COMPONENT_CATEGORY_INVALID'
            );
        }
        $componentWeights = match ($componentMode) {
            'lecture_laboratory' => faculty_grading_normalize_component_weights($data['componentWeights'] ?? null),
            'lecture' => ['lecture' => '100.0000', 'laboratory' => null], // Lecture-only: Laboratory share stays empty
            default => null,
        };
        $termRatio = null;
        if ($schemaMode === 'periods') {
            $termRatio = faculty_grading_normalize_term_ratio($data['termRatio'] ?? null);
            $midtermCategories = faculty_grading_normalize_period_categories($data['midtermCategories'] ?? null, 'Midterm', $componentMode);
            $finalCategories = faculty_grading_normalize_period_categories($data['finalCategories'] ?? null, 'Final', $componentMode);
            $categories = array_merge($midtermCategories, $finalCategories);
        } else {
            $categories = faculty_grading_normalize_categories($data['categories'] ?? null);
            foreach ($categories as &$category) {
                $category['gradingPeriod'] = null;
                $category['sourceKind'] = 'assessment';
            }
            unset($category);
        }
        $requestedVersion = null;
        if (array_key_exists('version', $data) && $data['version'] !== null && $data['version'] !== '') {
            $requestedVersion = faculty_grading_version($data['version']);
        }

        $dateRangesSupplied = array_key_exists('attendanceDateRanges', $data);
        $dateRanges = null;

        $pdo->beginTransaction();
        $existing = faculty_grading_find_config($pdo, $offering, true);
        $beforeState = null;
        $isCreate = $existing === null;
        if ($existing !== null) {
            if ($requestedVersion === null || $requestedVersion !== (int) $existing['version']) {
                throw new FacultyGradingConfigurationException(
                    'The grading configuration is stale. Reload it before saving.',
                    409,
                    'GRADING_CONFIGURATION_VERSION_CONFLICT'
                );
            }
            $existingSchemaMode = (string) ($existing['schema_mode'] ?? 'overall');
            $existingComponentMode = (string) ($existing['component_mode'] ?? 'combined');
            if ($existingSchemaMode !== $schemaMode) {
                if ($existingSchemaMode === 'overall' && $schemaMode === 'periods') {
                    if (($data['convertFromOverall'] ?? false) !== true) {
                        throw new FacultyGradingConfigurationException(
                            'Converting an overall configuration to period categories requires explicit confirmation.',
                            409,
                            'GRADING_PERIOD_CONVERSION_REQUIRED'
                        );
                    }
                } else {
                    throw new FacultyGradingConfigurationException(
                        'An existing period configuration cannot be changed back to overall categories.',
                        409,
                        'GRADING_SCHEMA_MODE_CONFLICT'
                    );
                }
            }
            if ($existingComponentMode === 'lecture_laboratory' && $componentMode === 'lecture') {
                $labAssessments = $pdo->prepare(
                    "SELECT 1
                       FROM assessments a
                       JOIN class_sections cs ON cs.cs_id = a.cs_id
                       JOIN grading_category_period_memberships gcp
                         ON gcp.category_id = a.grading_category_id AND gcp.grading_period = a.grading_period
                      WHERE gcp.component = 'Laboratory'
                        AND cs.instructor_user_id = ?
                        AND cs.course_id = ?
                        AND UPPER(cs.semester) = ?
                        AND UPPER(cs.school_year) = ?
                        AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
                      LIMIT 1"
                );
                $labAssessments->execute([$offering['facultyUserId'], $offering['courseId'], $offering['semester'], $offering['schoolYear']]);
                if ($labAssessments->fetchColumn()) {
                    throw new FacultyGradingConfigurationException(
                        'Laboratory categories still have assessments. Delete them in Grade Computation before removing the Laboratory part.',
                        422,
                        'GRADING_LABORATORY_ASSESSMENTS_EXIST'
                    );
                }
            } elseif ($existingComponentMode !== $componentMode) {
                if ($existingComponentMode === 'combined' && $componentMode !== 'combined') {
                    $legacyCombinedLectureOnly = $isLectureCourse && $componentMode === 'lecture';
                    if (!$legacyCombinedLectureOnly && ($data['convertToLectureLaboratory'] ?? false) !== true) {
                        throw new FacultyGradingConfigurationException(
                            'Converting combined period categories to Lecture/Laboratory grading requires explicit confirmation.',
                            409,
                            'GRADING_COMPONENT_CONVERSION_REQUIRED'
                        );
                    }
                } elseif ($existingComponentMode === 'lecture' && $componentMode === 'lecture_laboratory') {
                    // Laboratory units added later: Lecture categories are kept, the Laboratory part is saved now.
                } elseif ($existingComponentMode === 'lecture_laboratory' && $componentMode === 'combined') {
                    throw new FacultyGradingConfigurationException(
                        'Period grading requires the separate Lecture/Laboratory structure.',
                        422,
                        'GRADING_COMPONENT_MODE_REQUIRED'
                    );
                } else {
                    throw new FacultyGradingConfigurationException(
                        'Lecture/Laboratory grading cannot be changed back to combined categories.',
                        409,
                        'GRADING_COMPONENT_MODE_CONFLICT'
                    );
                }
            }
            $beforeState = faculty_grading_snapshot($pdo, $offering, $existing);
        } elseif ($requestedVersion !== null && $requestedVersion !== 0) {
            throw new FacultyGradingConfigurationException(
                'The grading configuration was created concurrently. Reload it before saving.',
                409,
                'GRADING_CONFIGURATION_VERSION_CONFLICT'
            );
        }

        if ($schemaMode === 'periods') {
            $existingDateRanges = $existing !== null
                ? faculty_grading_date_ranges_from_row($existing)
                : [
                    'midterm' => ['startDate' => null, 'endDate' => null],
                    'final' => ['startDate' => null, 'endDate' => null],
                ];
            if ($dateRangesSupplied) {
                $dateRanges = faculty_grading_normalize_date_ranges(
                    $data['attendanceDateRanges'],
                    $existingDateRanges
                );
            } else {
                $dateRanges = $existingDateRanges;
            }
        }

        $assessmentAssignments = faculty_grading_assessment_assignments($data['assessmentAssignments'] ?? null);
        $legacyAssessmentMappings = ($existing === null
            || $componentMode !== 'combined'
            || (($existing['component_mode'] ?? 'combined') === 'lecture_laboratory' && $componentMode === 'combined'))
            ? faculty_grading_legacy_assessment_mappings(
                $pdo,
                $offering,
                $categories,
                $assessmentAssignments
            )
            : [];

        if ($existing === null) {
            $insertConfig = $pdo->prepare(
                "INSERT INTO grading_configs
                    (faculty_user_id, course_id, semester, school_year, version,
                     schema_mode, term_midterm_weight, term_final_weight,
                     component_mode, component_lecture_weight, component_laboratory_weight,
                     midterm_start_date, midterm_end_date, final_start_date, final_end_date,
                     updated_by_user_id)
                 VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (faculty_user_id, course_id, semester, school_year) DO NOTHING
                 RETURNING config_id, faculty_user_id, course_id, semester, school_year,
                           version, schema_mode, term_midterm_weight, term_final_weight,
                           component_mode, component_lecture_weight, component_laboratory_weight,
                           midterm_start_date, midterm_end_date, final_start_date, final_end_date,
                           created_at, updated_at, updated_by_user_id"
            );
            $insertConfig->execute([
                $offering['facultyUserId'],
                $offering['courseId'],
                $offering['semester'],
                $offering['schoolYear'],
                $schemaMode,
                $termRatio['midterm'] ?? null,
                $termRatio['final'] ?? null,
                $componentMode,
                $componentWeights['lecture'] ?? null,
                $componentWeights['laboratory'] ?? null,
                $dateRanges['midterm']['startDate'] ?? null,
                $dateRanges['midterm']['endDate'] ?? null,
                $dateRanges['final']['startDate'] ?? null,
                $dateRanges['final']['endDate'] ?? null,
                $authCtx['user_id'],
            ]);
            $existing = $insertConfig->fetch(PDO::FETCH_ASSOC) ?: null;
            if ($existing === null) {
                throw new FacultyGradingConfigurationException(
                    'The grading configuration was created concurrently. Reload it before saving.',
                    409,
                    'GRADING_CONFIGURATION_VERSION_CONFLICT'
                );
            }
        }

        $configId = (int) $existing['config_id'];
        $existingCategoryStmt = $pdo->prepare('SELECT category_id, grading_period FROM grading_categories WHERE config_id = ?');
        $existingCategoryStmt->execute([$configId]);
        $existingCategoryRows = [];
        foreach ($existingCategoryStmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
            $existingCategoryRows[(int) $row['category_id']] = [
                'gradingPeriod' => $row['grading_period'] !== null ? (string) $row['grading_period'] : null,
            ];
        }
        $existingCategoryIds = array_keys($existingCategoryRows);
        $incomingCategoryIds = [];
        $categoriesForSave = [];
        $incomingById = [];
        foreach ($categories as $category) {
            if ($category['id'] === null) {
                $categoriesForSave[] = $category;
                continue;
            }
            $categoryId = (int) $category['id'];
            if (isset($incomingById[$categoryId])) {
                continue;
            }
            $incomingById[$categoryId] = $category;
            $categoriesForSave[] = $category;
            $incomingCategoryIds[] = $categoryId;
        }
        $existingCategoryIdSet = array_fill_keys($existingCategoryIds, true);
        foreach ($incomingCategoryIds as $categoryId) {
            if (!isset($existingCategoryIdSet[$categoryId])) {
                throw new FacultyGradingConfigurationException('Category identifier does not belong to this configuration.');
            }
        }

        foreach ($categoriesForSave as $category) {
            if ($category['id'] === null) {
                continue;
            }
            $existingPeriod = $existingCategoryRows[(int) $category['id']]['gradingPeriod'];
            if ($schemaMode === 'periods'
                && $existingPeriod !== null
                && $existingPeriod !== $category['gradingPeriod']) {
                throw new FacultyGradingConfigurationException(
                    'A period category can only be edited in its own grading period.',
                    422,
                    'GRADING_CATEGORY_PERIOD_MAPPING_INVALID'
                );
            }
        }

        $removedCategoryIds = array_values(array_diff($existingCategoryIds, $incomingCategoryIds));
        if ($removedCategoryIds !== []) {
            $placeholders = implode(',', array_fill(0, count($removedCategoryIds), '?'));
            $inUseStmt = $pdo->prepare(
                "SELECT COUNT(*)
                   FROM assessments a
                   JOIN class_sections cs ON cs.cs_id = a.cs_id
                  WHERE a.grading_category_id IN ({$placeholders})
                    AND cs.instructor_user_id = ?
                    AND cs.course_id = ?
                    AND UPPER(cs.semester) = ?
                    AND UPPER(cs.school_year) = ?
                    AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')"
            );
            $inUseStmt->execute(array_merge($removedCategoryIds, [
                $offering['facultyUserId'],
                $offering['courseId'],
                $offering['semester'],
                $offering['schoolYear'],
            ]));
            if ((int) $inUseStmt->fetchColumn() > 0) {
                throw new FacultyGradingConfigurationException(
                    'A grading category referenced by an assessment cannot be deleted.',
                    409,
                    'GRADING_CATEGORY_IN_USE'
                );
            }
            if ($schemaMode === 'periods') {
                $deleteRemovedMemberships = $pdo->prepare(
                    "DELETE FROM grading_category_period_memberships
                      WHERE category_id IN ({$placeholders})"
                );
                $deleteRemovedMemberships->execute($removedCategoryIds);
            }
            $deleteCategory = $pdo->prepare("DELETE FROM grading_categories WHERE config_id = ? AND category_id IN ({$placeholders})");
            $deleteCategory->execute(array_merge([$configId], $removedCategoryIds));
        }

        if ($existingCategoryIds !== [] && $schemaMode !== 'periods') {
            $temporaryName = $pdo->prepare(
                "UPDATE grading_categories SET name = ? WHERE config_id = ? AND category_id = ?"
            );
            foreach ($categoriesForSave as $category) {
                if ($category['id'] !== null) {
                    $temporaryName->execute([
                        '__grading_pending_' . $category['id'],
                        $configId,
                        $category['id'],
                    ]);
                }
            }
        }

        $categoryIds = [];
        $insertedCategoryIds = [];
        $periodCategoryNonce = $schemaMode === 'periods'
            ? bin2hex(random_bytes(8))
            : null;
        $insertCategory = $pdo->prepare(
            "INSERT INTO grading_categories (config_id, name, weight, sort_order, grading_period)
             VALUES (?, ?, ?, ?, ?) RETURNING category_id"
        );
        $updateCategory = $pdo->prepare(
            "UPDATE grading_categories
                SET name = ?, weight = ?, sort_order = ?
              WHERE config_id = ? AND category_id = ?"
        );
        foreach ($categoriesForSave as $category) {
            if ($category['id'] === null) {
                $insertCategory->execute([
                    $configId,
                    $schemaMode === 'periods'
                        ? '__grading_period_category_' . $configId . '_' . $periodCategoryNonce . '_' . (count($insertedCategoryIds) + 1)
                        : $category['name'],
                    $category['weight'],
                    $category['sortOrder'],
                    null,
                ]);
                $categoryIds[] = (int) $insertCategory->fetchColumn();
                $insertedCategoryIds[] = $categoryIds[array_key_last($categoryIds)];
            } elseif ($schemaMode === 'periods') {
                $categoryIds[] = $category['id'];
            } else {
                $updateCategory->execute([
                    $category['name'],
                    $category['weight'],
                    $category['sortOrder'],
                    $configId,
                    $category['id'],
                ]);
                if ($updateCategory->rowCount() !== 1) {
                    throw new FacultyGradingConfigurationException('Category update failed.');
                }
                $categoryIds[] = $category['id'];
            }
        }

        if ($schemaMode === 'periods') {
            $existingMembershipStmt = $pdo->prepare(
                'SELECT gcp.category_period_id, gcp.category_id, gcp.grading_period, gcp.source_kind, gcp.component
                   FROM grading_category_period_memberships gcp
                   JOIN grading_categories gc ON gc.category_id = gcp.category_id
                  WHERE gc.config_id = ?'
            );
            $existingMembershipStmt->execute([$configId]);
            $existingMemberships = [];
            foreach ($existingMembershipStmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
                $existingMemberships[(int) $row['category_id'] . ':' . $row['grading_period']] = [
                    'categoryPeriodId' => (int) $row['category_period_id'],
                    'categoryId' => (int) $row['category_id'],
                    'gradingPeriod' => (string) $row['grading_period'],
                    'sourceKind' => (string) $row['source_kind'],
                    'component' => (string) ($row['component'] ?? 'Combined'),
                ];
            }

            $incomingMemberships = [];
            $sourceKindChanges = [];
            $newCategoryIndex = 0;
            $assessmentMembershipKeys = [];
            $mappedLegacyAssessmentIds = array_fill_keys(
                array_map(static fn(array $mapping): int => (int) $mapping['assessmentId'], $legacyAssessmentMappings),
                true
            );
            if (!$isCreate && (string) ($existing['schema_mode'] ?? 'overall') === 'overall') {
                $assessmentMembershipStmt = $pdo->prepare(
                    "SELECT DISTINCT a.grading_category_id, a.grading_period
                       FROM assessments a
                       JOIN class_sections cs ON cs.cs_id = a.cs_id
                      WHERE a.grading_category_id IS NOT NULL
                        AND a.grading_period IN ('Midterm', 'Final')
                        AND cs.instructor_user_id = ?
                        AND cs.course_id = ?
                        AND UPPER(cs.semester) = ?
                        AND UPPER(cs.school_year) = ?
                        AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')"
                );
                $assessmentMembershipStmt->execute([
                    $offering['facultyUserId'],
                    $offering['courseId'],
                    $offering['semester'],
                    $offering['schoolYear'],
                ]);
                foreach ($assessmentMembershipStmt->fetchAll(PDO::FETCH_ASSOC) as $assessmentMembership) {
                    $assessmentMembershipKeys[
                        (int) $assessmentMembership['grading_category_id'] . ':' . (string) $assessmentMembership['grading_period']
                    ] = true;
                }
            }
            foreach ($categories as $category) {
                $categoryId = $category['id'] !== null
                    ? (int) $category['id']
                    : (int) $insertedCategoryIds[$newCategoryIndex++];
                $membershipKey = $categoryId . ':' . $category['gradingPeriod'];
                $existingMembership = $existingMemberships[$membershipKey] ?? null;
                $requestedSourceKind = faculty_grading_source_kind($category['sourceKind'] ?? null, $category['name']);
                $sourceKind = $existingMembership !== null && !($category['sourceKindExplicit'] ?? false)
                    ? $existingMembership['sourceKind']
                    : $requestedSourceKind;
                if ($existingMembership !== null && $sourceKind !== $existingMembership['sourceKind']) {
                    $sourceKindChanges[] = [
                        'categoryId' => $categoryId,
                        'gradingPeriod' => $category['gradingPeriod'],
                    ];
                }
                if ($existingMembership === null
                    && $sourceKind === 'attendance'
                    && isset($assessmentMembershipKeys[$membershipKey])) {
                    // An overall configuration can contain a legacy category
                    // named Attendance that is already assessment-backed.
                    // Preserve that association during explicit conversion.
                    $sourceKind = 'assessment';
                }
                $incomingMemberships[$membershipKey] = [
                    'categoryId' => $categoryId,
                    'gradingPeriod' => $category['gradingPeriod'],
                    'name' => $category['name'],
                    'weight' => $category['weight'],
                    'sortOrder' => $category['sortOrder'],
                    'sourceKind' => $sourceKind,
                    'component' => $category['component'] ?? 'Combined',
                ];
            }

            $attendancePeriods = [];
            foreach ($incomingMemberships as $membership) {
                if ($membership['sourceKind'] !== 'attendance') {
                    continue;
                }
                $period = $membership['gradingPeriod'];
                if (isset($attendancePeriods[$period])) {
                    throw new FacultyGradingConfigurationException(
                        'Each period may contain only one authoritative attendance category.',
                        422,
                        'GRADING_ATTENDANCE_CATEGORY_DUPLICATE'
                    );
                }
                $attendancePeriods[$period] = true;
            }

            $attendanceMembershipInUse = $pdo->prepare(
                "SELECT 1
                   FROM assessments a
                   JOIN class_sections cs ON cs.cs_id = a.cs_id
                  WHERE a.grading_category_id = ?
                    AND a.grading_period = ?
                    AND cs.instructor_user_id = ?
                    AND cs.course_id = ?
                    AND UPPER(cs.semester) = ?
                    AND UPPER(cs.school_year) = ?
                    AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
                  LIMIT 1"
            );
            foreach ($incomingMemberships as $membership) {
                if ($membership['sourceKind'] !== 'attendance') {
                    continue;
                }
                $attendanceMembershipInUse->execute([
                    $membership['categoryId'],
                    $membership['gradingPeriod'],
                    $offering['facultyUserId'],
                    $offering['courseId'],
                    $offering['semester'],
                    $offering['schoolYear'],
                ]);
                if ($attendanceMembershipInUse->fetchColumn()) {
                    throw new FacultyGradingConfigurationException(
                        'The authoritative Attendance category cannot be associated with an assessment.',
                        422,
                        'GRADING_ATTENDANCE_CATEGORY_ASSESSMENT_INVALID'
                    );
                }
            }

            if ($sourceKindChanges !== []) {
                $assessmentMembershipChangeInUse = $pdo->prepare(
                    "SELECT 1
                       FROM assessments a
                       JOIN class_sections cs ON cs.cs_id = a.cs_id
                      WHERE a.grading_category_id = ?
                        AND a.grading_period = ?
                        AND cs.instructor_user_id = ?
                        AND cs.course_id = ?
                        AND UPPER(cs.semester) = ?
                        AND UPPER(cs.school_year) = ?
                        AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
                      LIMIT 1"
                );
                foreach ($sourceKindChanges as $sourceKindChange) {
                    // The Attendance-source validation above retains its
                    // established error for assessment-backed memberships.
                    $membership = $incomingMemberships[
                        $sourceKindChange['categoryId'] . ':' . $sourceKindChange['gradingPeriod']
                    ];
                    if ($membership['sourceKind'] === 'attendance') {
                        continue;
                    }
                    $assessmentMembershipChangeInUse->execute([
                        $sourceKindChange['categoryId'],
                        $sourceKindChange['gradingPeriod'],
                        $offering['facultyUserId'],
                        $offering['courseId'],
                        $offering['semester'],
                        $offering['schoolYear'],
                    ]);
                    if ($assessmentMembershipChangeInUse->fetchColumn()) {
                        throw new FacultyGradingConfigurationException(
                            'A category source cannot be changed while assessments use that category and period.',
                            409,
                            'GRADING_CATEGORY_SOURCE_IN_USE'
                        );
                    }
                }
            }

            if (!$isCreate && (string) ($existing['schema_mode'] ?? 'overall') === 'overall') {
                $assessmentRefsStmt = $pdo->prepare(
                    "SELECT a.assessment_id, a.grading_category_id, a.grading_period, a.status
                       FROM assessments a
                       JOIN class_sections cs ON cs.cs_id = a.cs_id
                      WHERE (a.grading_category_id IS NOT NULL OR LOWER(COALESCE(a.status, '')) = 'active')
                        AND cs.instructor_user_id = ?
                        AND cs.course_id = ?
                        AND UPPER(cs.semester) = ?
                        AND UPPER(cs.school_year) = ?
                        AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')"
                );
                $assessmentRefsStmt->execute([
                    $offering['facultyUserId'],
                    $offering['courseId'],
                    $offering['semester'],
                    $offering['schoolYear'],
                ]);
                $missingAssessmentRefs = [];
                foreach ($assessmentRefsStmt->fetchAll(PDO::FETCH_ASSOC) as $assessmentRef) {
                    if (isset($mappedLegacyAssessmentIds[(int) $assessmentRef['assessment_id']])) {
                        continue;
                    }
                    $categoryId = $assessmentRef['grading_category_id'] !== null
                        ? (int) $assessmentRef['grading_category_id']
                        : null;
                    if ($categoryId === null) {
                        $missingAssessmentRefs[] = [
                            'assessmentId' => (int) $assessmentRef['assessment_id'],
                            'categoryId' => null,
                            'gradingPeriod' => (string) ($assessmentRef['grading_period'] ?? ''),
                            'status' => (string) ($assessmentRef['status'] ?? ''),
                        ];
                        continue;
                    }
                    $membershipKey = $categoryId . ':' . (string) $assessmentRef['grading_period'];
                    if (!isset($incomingMemberships[$membershipKey])) {
                        $missingAssessmentRefs[] = [
                            'assessmentId' => (int) $assessmentRef['assessment_id'],
                            'categoryId' => $categoryId,
                            'gradingPeriod' => (string) $assessmentRef['grading_period'],
                            'status' => (string) ($assessmentRef['status'] ?? ''),
                        ];
                    }
                }
                if ($missingAssessmentRefs !== []) {
                    if ($componentMode !== 'combined') {
                        throw new FacultyGradingConfigurationException(
                            'Every existing assessment must resolve to one Lecture or Laboratory category for its grading period.',
                            422,
                            'GRADING_COMPONENT_MAPPING_REQUIRED',
                            ['assessments' => array_map(static fn(array $reference): array => [
                                'assessmentId' => $reference['assessmentId'],
                                'title' => null,
                                'legacyType' => null,
                                'gradingPeriod' => $reference['gradingPeriod'] !== '' ? $reference['gradingPeriod'] : null,
                                'categoryId' => $reference['categoryId'],
                                'mappingReason' => 'category_component_missing',
                                'candidates' => array_values(array_map(static fn(array $membership): array => [
                                    'categoryId' => $membership['categoryId'],
                                    'categoryName' => $membership['name'],
                                    'component' => $membership['component'],
                                ], array_filter($incomingMemberships, static fn(array $membership): bool =>
                                    $membership['gradingPeriod'] === $reference['gradingPeriod']
                                    && ($reference['categoryId'] === null || $membership['categoryId'] === $reference['categoryId'])
                                ))),
                            ], $missingAssessmentRefs)]
                        );
                    }
                    throw new FacultyGradingConfigurationException(
                        'Every existing assessment must have a category mapping for its grading period during conversion.',
                        422,
                        'GRADING_CATEGORY_PERIOD_MAPPING_REQUIRED',
                        ['assessmentReferences' => $missingAssessmentRefs]
                    );
                }
            }

            $removedMemberships = array_diff_key($existingMemberships, $incomingMemberships);
            foreach ($removedMemberships as $removedMembership) {
                $membershipInUseStmt = $pdo->prepare(
                    "SELECT COUNT(*)
                       FROM assessments a
                       JOIN class_sections cs ON cs.cs_id = a.cs_id
                      WHERE a.grading_category_id = ?
                        AND a.grading_period = ?
                        AND cs.instructor_user_id = ?
                        AND cs.course_id = ?
                        AND UPPER(cs.semester) = ?
                        AND UPPER(cs.school_year) = ?
                        AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')"
                );
                $membershipInUseStmt->execute([
                    $removedMembership['categoryId'],
                    $removedMembership['gradingPeriod'],
                    $offering['facultyUserId'],
                    $offering['courseId'],
                    $offering['semester'],
                    $offering['schoolYear'],
                ]);
                if ((int) $membershipInUseStmt->fetchColumn() > 0) {
                    throw new FacultyGradingConfigurationException(
                        'A period grading category referenced by an assessment cannot be deleted.',
                        409,
                        'GRADING_CATEGORY_IN_USE'
                    );
                }
            }

            if ($existingMemberships !== []) {
                $temporaryMembershipName = $pdo->prepare(
                    'UPDATE grading_category_period_memberships SET name = ? WHERE category_period_id = ?'
                );
                foreach ($existingMemberships as $existingMembership) {
                    $temporaryMembershipName->execute([
                        '__grading_period_pending_' . $existingMembership['categoryId'] . '_' . $existingMembership['gradingPeriod'],
                        $existingMembership['categoryPeriodId'],
                    ]);
                }
            }

            $deleteMissingMembership = $pdo->prepare(
                'DELETE FROM grading_category_period_memberships
                  WHERE category_id = ? AND grading_period = ?'
            );
            foreach ($removedMemberships as $removedMembership) {
                $deleteMissingMembership->execute([
                    $removedMembership['categoryId'],
                    $removedMembership['gradingPeriod'],
                ]);
            }

            // The canonical relation owns active configuration writes. Its
            // one-way projection trigger keeps the config_id-bearing legacy
            // relation synchronized without a circular trigger path.
            $upsertMembership = $pdo->prepare(
                "INSERT INTO grading_category_period_memberships
                    (category_id, grading_period, name, weight, sort_order, source_kind, component)
                 VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (category_id, grading_period) DO UPDATE
                 SET name = EXCLUDED.name,
                     weight = EXCLUDED.weight,
                     sort_order = EXCLUDED.sort_order,
                     source_kind = EXCLUDED.source_kind,
                     component = EXCLUDED.component,
                     updated_at = CURRENT_TIMESTAMP(6)"
            );
            foreach ($incomingMemberships as $membership) {
                $upsertMembership->execute([
                    $membership['categoryId'],
                    $membership['gradingPeriod'],
                    $membership['name'],
                    $membership['weight'],
                    $membership['sortOrder'],
                    $membership['sourceKind'],
                    $membership['component'],
                ]);
            }
        }

        if ($legacyAssessmentMappings !== []) {
            $newCategoryIdByIdentity = [];
            foreach ($categoriesForSave as $saveIndex => $category) {
                if ($category['id'] !== null) {
                    continue;
                }
                $identity = implode(':', [
                    (string) ($category['gradingPeriod'] ?? ''),
                    (string) ($category['component'] ?? 'Combined'),
                    faculty_grading_category_name_key($category['name']),
                ]);
                $newCategoryIdByIdentity[$identity] = (int) $categoryIds[$saveIndex];
            }
            $categoryIdsByInputIndex = [];
            foreach ($categories as $index => $category) {
                if ($category['id'] !== null) {
                    $categoryIdsByInputIndex[$index] = (int) $category['id'];
                    continue;
                }
                $identity = implode(':', [
                    (string) ($category['gradingPeriod'] ?? ''),
                    (string) ($category['component'] ?? 'Combined'),
                    faculty_grading_category_name_key($category['name']),
                ]);
                $categoryIdsByInputIndex[$index] = $newCategoryIdByIdentity[$identity] ?? null;
            }
            faculty_grading_apply_legacy_assessment_mappings($pdo, $legacyAssessmentMappings, $categoryIdsByInputIndex);
        }

        $newVersion = $isCreate ? 1 : ((int) $existing['version'] + 1);
        $updateConfig = $pdo->prepare(
            "UPDATE grading_configs
                SET version = ?, schema_mode = ?, term_midterm_weight = ?, term_final_weight = ?,
                    component_mode = ?, component_lecture_weight = ?, component_laboratory_weight = ?,
                    midterm_start_date = ?, midterm_end_date = ?, final_start_date = ?, final_end_date = ?,
                    updated_by_user_id = ?, updated_at = CURRENT_TIMESTAMP(6)
              WHERE config_id = ? AND version = ?"
        );
        $expectedVersion = $isCreate ? 1 : (int) $existing['version'];
        $updateConfig->execute([
            $newVersion,
            $schemaMode,
            $termRatio['midterm'] ?? null,
            $termRatio['final'] ?? null,
            $componentMode,
            $componentWeights['lecture'] ?? null,
            $componentWeights['laboratory'] ?? null,
            $dateRanges['midterm']['startDate'] ?? null,
            $dateRanges['midterm']['endDate'] ?? null,
            $dateRanges['final']['startDate'] ?? null,
            $dateRanges['final']['endDate'] ?? null,
            $authCtx['user_id'],
            $configId,
            $expectedVersion,
        ]);
        if ($updateConfig->rowCount() !== 1) {
            throw new FacultyGradingConfigurationException(
                'The grading configuration is stale. Reload it before saving.',
                409,
                'GRADING_CONFIGURATION_VERSION_CONFLICT'
            );
        }

        $afterRow = faculty_grading_find_config($pdo, $offering, true);
        $afterState = faculty_grading_snapshot($pdo, $offering, $afterRow);
        $auditBeforeState = $beforeState !== null ? faculty_grading_audit_state($beforeState) : null;
        $auditAfterState = faculty_grading_audit_state($afterState);
        $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
        $auditCtx = audit_begin_operation($pdo);
        audit_finish_operation($pdo, $auditCtx, [
            'module_code' => 'faculty_grading',
            'action_code' => 'grading_config_update',
            'event_status' => 'Success',
            'actor_user_id' => $authCtx['user_id'],
            'actor_username' => $authCtx['login_email'],
            'actor_role' => $authCtx['role'],
            'actor_display_name' => $authCtx['display_name'],
            'session_id' => $authCtx['session_id'],
            'target_type' => 'grading_config',
            'target_id' => (string) $configId,
            'description' => sprintf(
                'Updated Grade Weights for %s, %s, %s.',
                $offering['courseCode'],
                $offering['semester'],
                $offering['schoolYear']
            ),
            'reason' => null,
            'http_method' => $context['http_method'],
            'endpoint' => $context['endpoint'],
            'request_id' => $context['request_id'],
            'ip_address' => $context['ip_address'],
            'user_agent' => $context['user_agent'],
        ], $macKey, $auditBeforeState, $auditAfterState);
        if ($recomputeGrades) {
            // Saved grades follow the new weights; a not-yet-computable setup is skipped, not an error.
            $sections = $pdo->prepare(
                "SELECT cs_id FROM class_sections
                  WHERE instructor_user_id = ? AND course_id = ? AND UPPER(semester) = ? AND UPPER(school_year) = ?"
            );
            $sections->execute([$offering['facultyUserId'], $offering['courseId'], $offering['semester'], $offering['schoolYear']]);
            faculty_recompute_after_change($pdo, $config, $authCtx, $sections->fetchAll(PDO::FETCH_COLUMN));
        }
        $pdo->commit();

        return ['created' => $isCreate, 'configuration' => $afterState];
}

function handle_faculty_grading_config_save(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];
    $pdo = null;

    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $body = request_body();
        if (!$body['has_body']) {
            throw new FacultyGradingConfigurationException('Request body required.', 400, 'BAD_REQUEST');
        }
        // Checked here, not in the shared save path: the grade-weight bootstrap
        // may still backfill weights for past offerings. GRD-004: weights lock while any section is submitted.
        $submittedSection = $pdo->prepare(
            "SELECT c.course_code, cs.cs_name
               FROM class_sections cs JOIN courses c ON c.course_id = cs.course_id
              WHERE cs.instructor_user_id = ? AND cs.course_id = ? AND UPPER(cs.semester) = ? AND UPPER(cs.school_year) = ?
                AND cs.grades_submitted_at IS NOT NULL
              ORDER BY cs.cs_id LIMIT 1"
        );
        $submittedSection->execute([
            (int) $authCtx['user_id'],
            faculty_grading_positive_id($body['data']['courseId'] ?? null, 'courseId'),
            faculty_grading_normalize_semester($body['data']['semester'] ?? null),
            faculty_grading_normalize_school_year($body['data']['schoolYear'] ?? null),
        ]);
        $submitted = $submittedSection->fetch(PDO::FETCH_ASSOC);
        if ($submitted) {
            throw new FacultyGradingConfigurationException(
                "Grades for {$submitted['course_code']} ({$submitted['cs_name']}) are submitted; weights are locked.",
                409,
                'GRADES_SUBMITTED'
            );
        }
        $saved = faculty_grading_save_configuration($pdo, $config, $authCtx, $body['data'], $context, true);

        json_response([
            'status' => 'ok',
            'configuration' => $saved['configuration'],
        ], $saved['created'] ? 201 : 200);
    } catch (FacultyGradingConfigurationException $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) {
            $pdo->rollBack();
        }
        faculty_grading_configuration_error($e);
    } catch (\Throwable $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) {
            $pdo->rollBack();
        }
        error_log('Faculty grading configuration save error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

/**
 * Official BUCDM grade sheet (spec 2026-10-26): round a percentage to a whole
 * percent, .5 up. The inner round guards float noise (74.49999999 -> 75).
 */
function faculty_round_percent(float $value): float
{
    return floor(round($value, 9) + 0.5);
}

/**
 * Course grade from the whole-percent Midterm and Final grades. Lecture + Laboratory (official sheet):
 * round(round(Midterm x share) + round(Final x share)). Lecture-only: round(Midterm x share + Final x share),
 * rounded ONCE. The lecture-only formula is provisional until confirmed against OA LEC.xlsx (contract L9).
 */
function faculty_course_grade_percentage(string $componentMode, float $midterm, float $final, float $midtermShare, float $finalShare): float
{
    if ($componentMode === 'lecture') {
        return faculty_round_percent($midterm * $midtermShare / 100 + $final * $finalShare / 100);
    }
    return faculty_round_percent(
        faculty_round_percent($midterm * $midtermShare / 100)
        + faculty_round_percent($final * $finalShare / 100)
    );
}

/**
 * Whole percent -> one-decimal grade (2026-10-17 table). Below 75 is 5.0 for
 * Midterm, Final and course grades; $period is kept for existing callers.
 */
function faculty_percentage_to_gwa_exact(float $percentage, string $period = 'Final'): float
{
    if (!is_finite($percentage)) return 5.0;
    $t = (int) floor($percentage + 1e-9); // callers pass whole percents; epsilon guards float drift
    if ($t >= 99) $tenths = 10;
    elseif ($t >= 84) $tenths = 109 - $t;
    elseif ($t >= 76) $tenths = 26 + intdiv(83 - $t, 2);
    elseif ($t === 75) $tenths = 30;
    else $tenths = 50;
    return $tenths / 10;
}

function faculty_percentage_to_gwa(float $percentage, string $period = 'Final'): float
{
    return round(faculty_percentage_to_gwa_exact($percentage, $period), 2);
}

/**
 * Apply the provisional professional-course trigger to an authoritative GWA.
 * The comparison intentionally uses the stored precision: no one-decimal
 * rounding is performed before the inclusive threshold comparison.
 */
function faculty_course_grade_retention_state(?float $gwa, float $threshold): ?string
{
    if ($gwa === null || !is_finite($gwa) || !is_finite($threshold)) {
        return null;
    }

    return $gwa >= $threshold ? 'remedial' : 'active';
}

function faculty_remedial_attempt_outcome(float $percentage): string
{
    return $percentage >= 75.0 ? 'passed' : 'failed';
}

function faculty_remedial_grade_is_eligible(?float $gwa, float $threshold = 2.5): bool
{
    return $gwa !== null && is_finite($gwa) && $gwa >= $threshold && $gwa < 5.0;
}

function faculty_transmutation_defaults(PDO $pdo): array
{
    return ['minimumPercentage' => 50.0, 'maximumPercentage' => 100.0];
}

/**
 * GRD-001 linked attendance for assessment alias `a` and the given enrollment
 * id expression. NULL when the assessment has no session link or the linked
 * session is revoked (attendance not considered); the student's attendance
 * status for the linked session; 'absent' when the linked session has ended
 * without a record for the student; otherwise 'unresolved' (incomplete).
 * There is no exam-date matching.
 */
function faculty_linked_attendance_sql(string $enrollmentIdExpression, string $records = 'attendance_records'): string
{
    $session = "SELECT 1 FROM attendance_sessions ls
                 WHERE ls.cs_id = a.cs_id
                   AND ls.session_date = a.attendance_session_date
                   AND ls.session_code = a.attendance_session_code";
    return "CASE
        WHEN a.attendance_session_date IS NULL OR a.attendance_session_code IS NULL THEN NULL
        WHEN EXISTS ({$session} AND ls.status = 'revoked') THEN NULL
        ELSE COALESCE(
            (SELECT lr.status FROM {$records} lr
              WHERE lr.enrollment_id = {$enrollmentIdExpression}
                AND lr.session_date = a.attendance_session_date
                AND lr.session_code = a.attendance_session_code
              ORDER BY lr.record_id DESC LIMIT 1),
            CASE WHEN EXISTS ({$session} AND ls.status = 'ended') THEN 'absent' ELSE 'unresolved' END)
    END";
}

function faculty_effective_assessment_percentage(
    float $rawScore,
    float $maxScore,
    bool $enabled,
    float $minimumPercentage,
    float $maximumPercentage,
    ?string $attendanceStatus
): ?float {
    if ($maxScore <= 0) {
        throw new InvalidArgumentException('Assessment maximum score must be positive.');
    }
    $rawPercentage = ($rawScore / $maxScore) * 100;
    if (!$enabled) {
        return $rawPercentage;
    }
    if ($attendanceStatus === 'absent') {
        return 0.0;
    }
    // GRD-001: the linked session's attendance is still unresolved.
    if ($attendanceStatus === 'unresolved') {
        return null;
    }
    // No link (or a revoked linked session): attendance is not considered.
    if ($attendanceStatus === null || in_array($attendanceStatus, ['present', 'late', 'excused'], true)) {
        return 50.0 + ($rawPercentage / 2.0);
    }
    throw new InvalidArgumentException('Attendance status is invalid for transmutation.');
}

function faculty_period_attendance_summary(
    PDO $pdo,
    int $csId,
    int $enrollmentId,
    ?string $startDate,
    ?string $endDate,
    ?array $preloadedRows = null,
    string $records = 'attendance_records'
): array {
    if ($startDate === null || $endDate === null) {
        return [
            'status' => 'incomplete',
            'reason' => 'missing_date_range',
            'percentage' => null,
            'sessions' => [],
        ];
    }

    if ($preloadedRows !== null) {
        $rows = array_values(array_filter($preloadedRows, static fn(array $row): bool =>
            $row['session_date'] >= $startDate && $row['session_date'] <= $endDate
        ));
    } else {
        $recordStmt = $pdo->prepare(
            "SELECT COALESCE(r.attendance_session_id, 0) AS session_id,
                    r.session_date, r.session_code, r.status AS attendance_status,
                    COALESCE(s.status, 'recorded') AS session_status
               FROM {$records} r
               JOIN enrollments e ON e.enrollment_id = r.enrollment_id
               LEFT JOIN attendance_sessions s
                 ON s.session_id = r.attendance_session_id
              WHERE r.enrollment_id = ?
                AND e.cs_id = ?
                AND r.session_date BETWEEN ? AND ?
                AND (s.session_id IS NULL OR s.status <> 'revoked')
              ORDER BY r.session_date, r.record_id"
        );
        $recordStmt->execute([$enrollmentId, $csId, $startDate, $endDate]);
        $rows = $recordStmt->fetchAll(PDO::FETCH_ASSOC);

        // A created/ended session with no attendance record is an
        // unresolved expected result. Include it alongside direct/manual records.
        $sessionStmt = $pdo->prepare(
            "SELECT s.session_id, s.session_date, s.session_code,
                    s.status AS session_status, NULL AS attendance_status
               FROM attendance_sessions s
              WHERE s.cs_id = ?
                AND s.session_date BETWEEN ? AND ?
                AND s.status <> 'revoked'
                AND NOT EXISTS (
                    SELECT 1
                      FROM {$records} r
                     WHERE r.enrollment_id = ?
                       AND (
                           r.attendance_session_id = s.session_id
                           OR (r.attendance_session_id IS NULL
                               AND r.session_date = s.session_date
                               AND COALESCE(r.session_code, '') = COALESCE(s.session_code, ''))
                       )
                )
              ORDER BY s.session_date, s.session_id"
        );
        $sessionStmt->execute([$csId, $startDate, $endDate, $enrollmentId]);
        $rows = array_merge($rows, $sessionStmt->fetchAll(PDO::FETCH_ASSOC));
    }
    usort($rows, static fn(array $left, array $right): int => strcmp(
        (string) $left['session_date'] . ':' . (string) $left['session_id'],
        (string) $right['session_date'] . ':' . (string) $right['session_id']
    ));
    if ($rows === []) {
        return [
            'status' => 'incomplete',
            'reason' => 'no_sessions',
            'percentage' => null,
            'sessions' => [],
        ];
    }

    $points = [];
    $missing = [];
    foreach ($rows as $row) {
        $attendanceStatus = $row['attendance_status'] !== null
            ? strtolower((string) $row['attendance_status'])
            : null;
        $pointsForStatus = [
            'present' => 100.0,
            'excused' => 100.0,
            'late' => 100.0,
            'absent' => 0.0,
        ];
        if ($attendanceStatus === null || !array_key_exists($attendanceStatus, $pointsForStatus)) {
            $missing[] = [
                'sessionId' => (string) $row['session_id'],
                'sessionDate' => $row['session_date'],
                'sessionCode' => $row['session_code'],
                'sessionStatus' => $row['session_status'],
            ];
            continue;
        }
        $points[] = $pointsForStatus[$attendanceStatus];
    }
    if ($missing !== []) {
        return [
            'status' => 'incomplete',
            'reason' => 'unresolved_attendance',
            'percentage' => null,
            'sessions' => $missing,
        ];
    }
    return [
        'status' => 'computed',
        'reason' => null,
        'percentage' => array_sum($points) / count($points),
        'sessions' => array_map(static fn(array $row): array => [
            'sessionId' => (string) $row['session_id'],
            'sessionDate' => $row['session_date'],
            'sessionCode' => $row['session_code'],
            'status' => strtolower((string) $row['attendance_status']),
            'sessionStatus' => $row['session_status'],
        ], $rows),
    ];
}

/**
 * Read-only per-assessment steps (raw %, transmuted %, attendance) for the matrix.
 * Covers every assessment of an assessment-sourced category of the period, even in
 * incomplete categories. Never feeds a grade.
 */
function faculty_period_assessment_steps(array $group, string $period, array $memberships): array
{
    $categoryIds = [];
    foreach ($memberships as $membership) {
        if ((string) ($membership['source_kind'] ?? 'assessment') !== 'attendance') {
            $categoryIds[(int) $membership['category_id']] = true;
        }
    }
    $steps = [];
    foreach ($group['assessments'] as $assessment) {
        $categoryId = (int) ($assessment['grading_category_id'] ?? 0);
        if (!isset($categoryIds[$categoryId]) || (string) ($assessment['grading_period'] ?? '') !== $period) {
            continue;
        }
        $enabled = filter_var($assessment['transmutation_enabled'], FILTER_VALIDATE_BOOLEAN);
        $status = $assessment['linked_attendance_status'] !== null
            ? strtolower((string) $assessment['linked_attendance_status']) : null;
        $raw = null;
        $effective = null;
        if ($assessment['_has_score'] ?? false) {
            $raw = round(((float) $assessment['score'] / (float) $assessment['max_score']) * 100, 4);
            $effective = faculty_effective_assessment_percentage(
                (float) $assessment['score'],
                (float) $assessment['max_score'],
                $enabled,
                (float) $assessment['transmutation_minimum_percentage'],
                (float) $assessment['transmutation_maximum_percentage'],
                $status
            );
            $effective = $effective !== null ? round($effective, 4) : null;
        }
        $steps[] = [
            'assessmentId' => (string) $assessment['assessment_id'],
            'categoryId' => $categoryId,
            'rawPercentage' => $raw,
            'transmuted' => $enabled,
            'effectivePercentage' => $effective,
            'attendanceStatus' => $status,
        ];
    }
    return $steps;
}

function faculty_compute_period_result(PDO $pdo, array $group, string $period, ?array $memberships = null, ?array $attendanceSummary = null): array
{
    if ($memberships === null) {
        $membershipStmt = $pdo->prepare(
            'SELECT gcp.category_id, gcp.name, gcp.weight, gcp.sort_order, gcp.source_kind, gcp.component
           FROM grading_category_period_memberships gcp
           JOIN grading_categories gc ON gc.category_id = gcp.category_id
          WHERE gc.config_id = ? AND gcp.grading_period = ?
          ORDER BY gcp.sort_order, gcp.category_period_id'
        );
        $membershipStmt->execute([(int) $group['configId'], $period]);
        $memberships = $membershipStmt->fetchAll(PDO::FETCH_ASSOC);
    }
    if (($group['componentMode'] ?? 'combined') !== 'combined') {
        return faculty_compute_grouped_period_result($pdo, $group, $period, $memberships, $attendanceSummary);
    }
    $dateKey = strtolower($period);
    $range = $group['attendanceDateRanges'][$dateKey] ?? ['startDate' => null, 'endDate' => null];
    $categories = [];
    $incomplete = [];
    $unroundedContributions = [];

    $attendanceMemberships = array_values(array_filter(
        $memberships,
        static fn(array $membership): bool => (string) ($membership['source_kind'] ?? 'assessment') === 'attendance'
    ));
    if (count($attendanceMemberships) > 1) {
        $incomplete[] = [
            'categoryId' => (int) $attendanceMemberships[0]['category_id'],
            'name' => 'Attendance',
            'sourceKind' => 'attendance',
            'reason' => 'duplicate_attendance_sources',
            'categoryIds' => array_map(
                static fn(array $membership): int => (int) $membership['category_id'],
                $attendanceMemberships
            ),
        ];
        // Invalid legacy rows must never cause the same attendance records to
        // be added more than once during a direct recomputation.
        $memberships = array_values(array_filter(
            $memberships,
            static fn(array $membership): bool => (string) ($membership['source_kind'] ?? 'assessment') !== 'attendance'
        ));
    }

    foreach ($memberships as $membership) {
        $categoryId = (int) $membership['category_id'];
        $sourceKind = (string) ($membership['source_kind'] ?? 'assessment');
        $weight = (float) $membership['weight'];
        if ($sourceKind === 'attendance') {
            $attendance = $attendanceSummary ?? faculty_period_attendance_summary(
                $pdo,
                (int) $group['csId'],
                (int) $group['enrollmentId'],
                $range['startDate'] ?? null,
                $range['endDate'] ?? null,
            );
            if ($attendance['status'] !== 'computed') {
                $incomplete[] = [
                    'categoryId' => $categoryId,
                    'name' => (string) $membership['name'],
                    'sourceKind' => $sourceKind,
                    'reason' => $attendance['reason'],
                    'sessions' => $attendance['sessions'],
                ];
                continue;
            }
            $ratio = ((float) $attendance['percentage']) / 100;
            $contribution = $ratio * $weight;
            $unroundedContributions[] = $contribution;
            $categories[] = [
                'categoryId' => $categoryId,
                'name' => (string) $membership['name'],
                'sourceKind' => $sourceKind,
                'earnedPoints' => round((float) $attendance['percentage'], 4),
                'possiblePoints' => 100.0,
                'ratio' => round($ratio, 6),
                'weight' => round($weight, 4),
                'contribution' => round($contribution, 4),
                'sessions' => $attendance['sessions'],
            ];
            continue;
        }

        $categoryRows = array_values(array_filter(
            $group['assessments'],
            static fn(array $assessment): bool => (int) ($assessment['grading_category_id'] ?? 0) === $categoryId
                && (string) ($assessment['grading_period'] ?? '') === $period
        ));
        if ($categoryRows === []) {
            $incomplete[] = [
                'categoryId' => $categoryId,
                'name' => (string) $membership['name'],
                'sourceKind' => $sourceKind,
                'reason' => 'no_assessment_results',
            ];
            continue;
        }
        $percentSum = 0.0; // plain average of effective percentages (spec 2026-10-26)
        $itemCount = 0;
        foreach ($categoryRows as $assessment) {
            if (!($assessment['_has_score'] ?? false)) {
                $incomplete[] = [
                    'categoryId' => $categoryId,
                    'name' => (string) $membership['name'],
                    'sourceKind' => $sourceKind,
                    'reason' => 'missing_assessment_score',
                    'assessmentId' => (string) $assessment['assessment_id'],
                ];
                continue 2;
            }
            $enabled = filter_var($assessment['transmutation_enabled'], FILTER_VALIDATE_BOOLEAN);
            $effectivePercentage = faculty_effective_assessment_percentage(
                (float) $assessment['score'],
                (float) $assessment['max_score'],
                $enabled,
                (float) $assessment['transmutation_minimum_percentage'],
                (float) $assessment['transmutation_maximum_percentage'],
                $assessment['linked_attendance_status'] !== null
                    ? (string) $assessment['linked_attendance_status'] : null
            );
            if ($effectivePercentage === null) {
                $incomplete[] = [
                    'categoryId' => $categoryId,
                    'name' => (string) $membership['name'],
                    'sourceKind' => $sourceKind,
                    'reason' => 'unresolved_assessment_attendance',
                    'assessmentId' => (string) $assessment['assessment_id'],
                ];
                continue 2;
            }
            $percentSum += $effectivePercentage;
            $itemCount++;
        }
        if ($itemCount <= 0) {
            $incomplete[] = [
                'categoryId' => $categoryId,
                'name' => (string) $membership['name'],
                'sourceKind' => $sourceKind,
                'reason' => 'no_assessment_results',
            ];
            continue;
        }
        $ratio = $percentSum / $itemCount / 100;
        $contribution = $ratio * $weight;
        $unroundedContributions[] = $contribution;
        $categories[] = [
            'categoryId' => $categoryId,
            'name' => (string) $membership['name'],
            'sourceKind' => $sourceKind,
            'earnedPoints' => round($ratio * 100, 4), // category average percent
            'possiblePoints' => 100.0,
            'ratio' => round($ratio, 6),
            'weight' => round($weight, 4),
            'contribution' => round($contribution, 4),
        ];
    }

    $periodBreakdown = [
        'period' => $period,
        'status' => $incomplete === [] ? 'computed' : 'incomplete',
        'categories' => $categories,
        'incomplete' => $incomplete,
        'attendanceDateRange' => $range,
        'assessmentSteps' => faculty_period_assessment_steps($group, $period, $memberships),
    ];
    if ($incomplete !== []) {
        $periodBreakdown['percentage'] = null;
        return [
            'status' => 'incomplete',
            'percentage' => null,
            'unroundedPercentage' => null,
            'breakdown' => $periodBreakdown,
        ];
    }
    $raw = array_sum($unroundedContributions);
    $percentage = faculty_round_percent($raw);
    $periodBreakdown['percentage'] = $percentage;
    $periodBreakdown['rawPercentage'] = round($raw, 4);
    return [
        'status' => 'computed',
        'percentage' => $percentage,
        'unroundedPercentage' => $raw,
        'breakdown' => $periodBreakdown,
    ];
}

/** Compute a period from its independently normalized Lecture and Laboratory lists. */
function faculty_compute_grouped_period_result(
    PDO $pdo,
    array $group,
    string $period,
    array $memberships,
    ?array $attendanceSummary = null
): array {
    $componentWeights = $group['componentWeights'] ?? [];
    $lectureOnly = ($group['componentMode'] ?? '') === 'lecture';
    $weights = $lectureOnly
        ? ['lecture' => 100.0] // Lecture-only: the period grade is the Lecture period grade; no Laboratory values
        : [
            'lecture' => (float) ($componentWeights['lecture'] ?? 0),
            'laboratory' => (float) ($componentWeights['laboratory'] ?? 0),
        ];
    $attendanceMemberships = array_values(array_filter(
        $memberships,
        static fn(array $membership): bool => (string) ($membership['source_kind'] ?? 'assessment') === 'attendance'
    ));
    $duplicateAttendance = count($attendanceMemberships) > 1;
    $componentResults = [];
    $periodCategories = [];
    $periodIncomplete = [];
    $unroundedPercentage = 0.0;

    foreach ($lectureOnly ? ['lecture' => 'Lecture'] : ['lecture' => 'Lecture', 'laboratory' => 'Laboratory'] as $key => $component) {
        $componentMemberships = array_values(array_filter(
            $memberships,
            static fn(array $membership): bool => (string) ($membership['component'] ?? 'Combined') === $component
        ));
        if ($componentMemberships === []) {
            $componentResult = [
                'status' => 'incomplete',
                'percentage' => null,
                'unroundedPercentage' => null,
                'breakdown' => ['categories' => [], 'incomplete' => [[
                    'reason' => 'missing_component_categories',
                    'component' => $component,
                ]]],
            ];
        } else {
            $componentGroup = $group;
            $componentGroup['componentMode'] = 'combined';
            $componentResult = faculty_compute_period_result(
                $pdo,
                $componentGroup,
                $period,
                $componentMemberships,
                $attendanceSummary
            );
        }

        $componentCategories = array_map(static function (array $category) use ($component): array {
            $category['component'] = $component;
            return $category;
        }, $componentResult['breakdown']['categories'] ?? []);
        $componentIncomplete = array_map(static function (array $reason) use ($component): array {
            $reason['component'] = $component;
            return $reason;
        }, $componentResult['breakdown']['incomplete'] ?? []);
        $componentStatus = $componentResult['status'];
        $componentPercentage = $componentStatus === 'computed'
            ? (float) $componentResult['percentage'] // whole percent
            : null;
        if ($duplicateAttendance) {
            $componentStatus = 'incomplete';
            $componentPercentage = null;
            $componentIncomplete[] = [
                'name' => 'Attendance',
                'sourceKind' => 'attendance',
                'reason' => 'duplicate_attendance_sources',
                'component' => $component,
                'categoryIds' => array_map(
                    static fn(array $membership): int => (int) $membership['category_id'],
                    $attendanceMemberships
                ),
            ];
        }
        $componentResults[$key] = [
            'component' => $component,
            'status' => $componentStatus,
            'percentage' => $componentPercentage,
            'rawPercentage' => $componentStatus === 'computed' ? ($componentResult['breakdown']['rawPercentage'] ?? null) : null,
            'categories' => $componentCategories,
            'incomplete' => $componentIncomplete,
        ];
        $periodCategories = array_merge($periodCategories, $componentCategories);
        $periodIncomplete = array_merge($periodIncomplete, $componentIncomplete);
        if ($componentStatus === 'computed') {
            $unroundedPercentage += $componentPercentage * $weights[$key] / 100;
        }
    }

    $range = $group['attendanceDateRanges'][strtolower($period)] ?? ['startDate' => null, 'endDate' => null];
    $status = $periodIncomplete === [] ? 'computed' : 'incomplete';
    $periodBreakdown = [
        'period' => $period,
        'status' => $status,
        'percentage' => $status === 'computed' ? faculty_round_percent($unroundedPercentage) : null,
        'rawPercentage' => $status === 'computed' ? round($unroundedPercentage, 4) : null,
        'categories' => $periodCategories,
        'incomplete' => $periodIncomplete,
        'attendanceDateRange' => $range,
        'components' => $componentResults,
        'componentWeights' => $weights,
        'assessmentSteps' => faculty_period_assessment_steps($group, $period, $memberships),
    ];
    return [
        'status' => $status,
        'percentage' => $periodBreakdown['percentage'],
        'unroundedPercentage' => $status === 'computed' ? $unroundedPercentage : null,
        'breakdown' => $periodBreakdown,
    ];
}

function handle_faculty_assessments_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $stmt = $pdo->prepare(
            "SELECT a.assessment_id, a.title, a.type, a.grading_category_id, a.grading_period, a.max_score,
                    a.weight, a.due_date, a.instructions, a.status, a.created_at,
                    a.transmutation_enabled, a.transmutation_minimum_percentage,
                    a.transmutation_maximum_percentage, a.attendance_session_date,
                    a.attendance_session_code,
                    cs.cs_id, cs.cs_name, c.course_code,
                    gc.component_mode, gcp.component
             FROM assessments a
             JOIN class_sections cs ON cs.cs_id = a.cs_id
             JOIN courses c ON c.course_id = cs.course_id
             LEFT JOIN grading_configs gc
                    ON gc.faculty_user_id = cs.instructor_user_id
                   AND gc.course_id = cs.course_id
                   AND gc.semester = UPPER(cs.semester)
                   AND gc.school_year = UPPER(cs.school_year)
             LEFT JOIN grading_category_period_memberships gcp
                    ON gcp.category_id = a.grading_category_id
                   AND gcp.grading_period = a.grading_period
             WHERE cs.instructor_user_id = ?
               AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
             ORDER BY a.created_at DESC, a.assessment_id DESC"
        );
        $stmt->execute([$authCtx['user_id']]);
        $assessments = array_map(static function (array $row): array {
            $assessment = [
                'id' => (string) $row['assessment_id'],
                'title' => $row['title'],
                'type' => $row['type'],
                'gradingCategoryId' => $row['grading_category_id'] !== null ? (string) $row['grading_category_id'] : null,
                'gradingPeriod' => $row['grading_period'],
                'maxScore' => (float) $row['max_score'],
                'weight' => $row['weight'] !== null ? (float) $row['weight'] : null,
                'dueDate' => $row['due_date'],
                'instructions' => $row['instructions'],
                'status' => $row['status'],
                'transmutationEnabled' => filter_var($row['transmutation_enabled'], FILTER_VALIDATE_BOOLEAN),
                'transmutationMinimumPercentage' => 50.0,
                'transmutationMaximumPercentage' => 100.0,
                'attendanceSessionDate' => $row['attendance_session_date'],
                'attendanceSessionCode' => $row['attendance_session_code'],
                'classId' => (string) $row['cs_id'],
                'className' => $row['cs_name'],
                'subjectCode' => $row['course_code'],
                'createdAt' => $row['created_at'],
            ];
            if (($row['component_mode'] ?? 'combined') !== 'combined') {
                $assessment['component'] = $row['component'] !== null ? (string) $row['component'] : null;
            }
            return $assessment;
        }, $stmt->fetchAll(PDO::FETCH_ASSOC));

        json_response($assessments, 200);
    } catch (\Throwable $e) {
        error_log('Faculty assessments get error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_assessments_save(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }

        $items = $body['data'];
        if (!is_array($items)) {
            safe_error_response('Assessments must be an array.', 422);
            return;
        }

        $persisted = [];
        $transmutationDefaults = faculty_transmutation_defaults($pdo);
        $pdo->beginTransaction();
        foreach ($items as $item) {
            if ($item instanceof \stdClass) {
                $item = get_object_vars($item);
            }
            if (!is_array($item)) {
                $pdo->rollBack();
                safe_error_response('Assessment entry is invalid.', 422);
                return;
            }
            $csId = faculty_owned_class_id($pdo, (int) $authCtx['user_id'], $item['classId'] ?? '');
            if ($csId <= 0) {
                $pdo->rollBack();
                safe_error_response('Assessment class is not assigned to this faculty member.', 403);
                return;
            }
            if (academic_class_section_is_past($pdo, $csId)) {
                $pdo->rollBack();
                safe_error_response(academic_view_only_message($pdo, $csId), 409);
                return;
            }
            $title = trim((string) ($item['title'] ?? ''));
            $type = (string) ($item['type'] ?? '');
            $period = (string) ($item['gradingPeriod'] ?? '');
            $maxScore = (float) ($item['maxScore'] ?? 0);
            $weight = isset($item['weight']) ? (float) $item['weight'] : null;
            if ($title === '' || $maxScore <= 0 || !in_array($period, ['Midterm', 'Final'], true)) {
                $pdo->rollBack();
                safe_error_response('Assessment title, valid period, and positive maximum score are required.', 422);
                return;
            }
            if (mb_strlen($title, 'UTF-8') > 255) {
                $pdo->rollBack();
                validation_error_response(['title' => 'Assessment title must be no more than 255 characters. Shorten it and try again.']);
                return;
            }
            $assessmentId = ctype_digit((string) ($item['id'] ?? '')) ? (int) $item['id'] : 0;
            $existing = null;
            if ($assessmentId > 0) {
                $existingStmt = $pdo->prepare(
                    "SELECT a.cs_id, a.grading_category_id, a.transmutation_enabled, a.transmutation_minimum_percentage,
                            a.transmutation_maximum_percentage, a.attendance_session_date,
                            a.attendance_session_code, a.title, a.type, a.grading_period, a.max_score,
                            a.weight, a.due_date, a.instructions, a.status
                     FROM assessments a
                     JOIN class_sections cs ON cs.cs_id = a.cs_id
                     WHERE a.assessment_id = ? AND cs.instructor_user_id = ?"
                );
                $existingStmt->execute([$assessmentId, $authCtx['user_id']]);
                $existing = $existingStmt->fetch(PDO::FETCH_ASSOC) ?: null;
                if (!$existing) {
                    $pdo->rollBack();
                    safe_error_response('Assessment not found.', 404);
                    return;
                }
                if (academic_class_section_is_past($pdo, (int) $existing['cs_id'])) {
                    $pdo->rollBack();
                    safe_error_response(academic_view_only_message($pdo, (int) $existing['cs_id']), 409);
                    return;
                }
                if ((int) $existing['cs_id'] !== $csId) {
                    $pdo->rollBack();
                    safe_error_response('An assessment cannot be moved to another class.', 422);
                    return;
                }
                if ($maxScore < (float) $existing['max_score']) {
                    $highestStmt = $pdo->prepare('SELECT MAX(score) FROM assessment_scores WHERE assessment_id = ?');
                    $highestStmt->execute([$assessmentId]);
                    $highest = $highestStmt->fetchColumn();
                    if ($highest !== false && $highest !== null && (float) $highest > $maxScore) {
                        $pdo->rollBack();
                        safe_error_response('Maximum score cannot be lower than a score already saved for this assessment (highest saved score: ' . rtrim(rtrim(number_format((float) $highest, 2, '.', ''), '0'), '.') . ').', 422);
                        return;
                    }
                }
            }
            $offering = faculty_grading_offering_for_class($pdo, (int) $authCtx['user_id'], $csId);
            $gradingConfig = faculty_grading_find_config($pdo, $offering, true);
            $categoryWasSupplied = array_key_exists('gradingCategoryId', $item);
            $gradingCategoryId = $categoryWasSupplied
                ? faculty_grading_category_id($item['gradingCategoryId'])
                : faculty_grading_category_id($existing['grading_category_id'] ?? null);
            if ($categoryWasSupplied && $gradingCategoryId === null) {
                $pdo->rollBack();
                safe_error_response('A valid grading category is required.', 422);
                return;
            }
            if ($gradingConfig !== null) {
                if ($gradingCategoryId === null) {
                    $pdo->rollBack();
                    safe_error_response('A saved grading configuration requires a stable grading category.', 422);
                    return;
                }
                $categoryStmt = $pdo->prepare(
                    "SELECT gc.grading_period,
                            gcp.source_kind,
                            EXISTS (
                                SELECT 1
                                  FROM grading_category_period_memberships gcp
                                 WHERE gcp.category_id = gc.category_id
                                   AND gcp.grading_period = ?
                            ) AS period_membership
                       FROM grading_categories gc
                       LEFT JOIN grading_category_period_memberships gcp
                         ON gcp.category_id = gc.category_id
                        AND gcp.grading_period = ?
                      WHERE gc.config_id = ? AND gc.category_id = ?"
                );
                $categoryStmt->execute([$period, $period, (int) $gradingConfig['config_id'], $gradingCategoryId]);
                $categoryRow = $categoryStmt->fetch(PDO::FETCH_ASSOC) ?: null;
                if ($categoryRow === null) {
                    $pdo->rollBack();
                    safe_error_response('Grading category does not belong to this course configuration.', 422);
                    return;
                }
                $categoryPeriod = $categoryRow['grading_period'];
                if (($gradingConfig['schema_mode'] ?? 'overall') === 'periods'
                    && !filter_var($categoryRow['period_membership'], FILTER_VALIDATE_BOOLEAN)) {
                    $pdo->rollBack();
                    safe_error_response('Grading category does not belong to the assessment period.', 422);
                    return;
                }
                if (($gradingConfig['schema_mode'] ?? 'overall') === 'periods'
                    && $categoryPeriod !== null
                    && (string) $categoryPeriod !== $period) {
                    $pdo->rollBack();
                    safe_error_response('Grading category does not belong to the assessment period.', 422);
                    return;
                }
                if (($gradingConfig['schema_mode'] ?? 'overall') === 'periods'
                    && (string) ($categoryRow['source_kind'] ?? 'assessment') === 'attendance') {
                    $pdo->rollBack();
                    safe_error_response('The authoritative Attendance category cannot be used for an assessment.', 422);
                    return;
                }
            } else {
                $gradingCategoryId = null;
                $allowedTypes = ['Quiz', 'Activity', 'Assignment', 'Laboratory', 'Midterm Exam', 'Final Exam', 'Others'];
                if (!in_array($type, $allowedTypes, true)) {
                    // If custom category name was entered, allow it as type
                    if (empty($type)) {
                        $pdo->rollBack();
                        safe_error_response('Assessment type is invalid.', 422);
                        return;
                    }
                }
            }
            $transmutationEnabled = array_key_exists('transmutationEnabled', $item)
                ? filter_var($item['transmutationEnabled'], FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE)
                : ($existing ? filter_var($existing['transmutation_enabled'], FILTER_VALIDATE_BOOLEAN) : false);
            // Old clients may still submit bound fields. They are ignored.
            $minimumPercentage = 50.0;
            $maximumPercentage = 100.0;
            $attendanceSessionDate = array_key_exists('attendanceSessionDate', $item)
                ? trim((string) ($item['attendanceSessionDate'] ?? ''))
                : (string) ($existing['attendance_session_date'] ?? '');
            $attendanceSessionCode = array_key_exists('attendanceSessionCode', $item)
                ? trim((string) ($item['attendanceSessionCode'] ?? ''))
                : (string) ($existing['attendance_session_code'] ?? '');
            $attendanceSessionDate = $attendanceSessionDate !== '' ? $attendanceSessionDate : null;
            $attendanceSessionCode = $attendanceSessionCode !== '' ? $attendanceSessionCode : null;
            $sessionDate = $attendanceSessionDate === null
                ? null
                : DateTimeImmutable::createFromFormat('!Y-m-d', $attendanceSessionDate);
            if (($attendanceSessionCode !== null && strlen($attendanceSessionCode) > 100)
                || $transmutationEnabled === null
                || (($attendanceSessionDate === null) !== ($attendanceSessionCode === null))
                || ($attendanceSessionDate !== null && (!$sessionDate || $sessionDate->format('Y-m-d') !== $attendanceSessionDate))
            ) {
                $pdo->rollBack();
                safe_error_response('Attendance linkage is invalid.', 422);
                return;
            }
            if ($attendanceSessionDate !== null && $attendanceSessionCode !== null) {
                $sessionStmt = $pdo->prepare(
                    "SELECT 1
                       FROM attendance_sessions s
                      WHERE s.cs_id = ? AND s.session_date = ? AND s.session_code = ?
                        AND s.status <> 'revoked'
                     UNION ALL
                     SELECT 1
                       FROM attendance_records ar
                       JOIN enrollments e ON e.enrollment_id = ar.enrollment_id
                      WHERE e.cs_id = ? AND ar.session_date = ? AND ar.session_code = ?
                        AND NOT EXISTS (
                            SELECT 1
                              FROM attendance_sessions rs
                             WHERE rs.cs_id = e.cs_id
                               AND rs.session_date = ar.session_date
                               AND rs.session_code = ar.session_code
                               AND rs.status = 'revoked'
                        )
                      LIMIT 1"
                );
                $sessionStmt->execute([
                    $csId, $attendanceSessionDate, $attendanceSessionCode,
                    $csId, $attendanceSessionDate, $attendanceSessionCode,
                ]);
                if (!$sessionStmt->fetchColumn()) {
                    $pdo->rollBack();
                    safe_error_response('Attendance session is not available for the assessment class.', 422);
                    return;
                }
            }
            if ($assessmentId > 0) {
                $stmt = $pdo->prepare(
                    "UPDATE assessments AS a
                     SET cs_id = ?, title = ?, type = ?, grading_category_id = ?, grading_period = ?,
                         max_score = ?, weight = ?, due_date = ?, instructions = ?,
                         status = ?, transmutation_enabled = ?,
                         attendance_session_date = ?, attendance_session_code = ?
                     FROM class_sections AS cs
                     WHERE a.assessment_id = ? AND cs.cs_id = a.cs_id AND cs.instructor_user_id = ?"
                );
                $stmt->execute([
                    $csId, $title, $type, $gradingCategoryId, $period, $maxScore, $weight,
                    $item['dueDate'] ?? null, $item['instructions'] ?? null,
                    $item['status'] ?? 'Active', $transmutationEnabled ? 'true' : 'false',
                    $attendanceSessionDate, $attendanceSessionCode,
                    $assessmentId, $authCtx['user_id'],
                ]);
                if ($stmt->rowCount() === 0) {
                    $exists = $pdo->prepare(
                        "SELECT 1
                           FROM assessments a
                           JOIN class_sections cs ON cs.cs_id = a.cs_id
                          WHERE a.assessment_id = ?
                            AND cs.instructor_user_id = ?"
                    );
                    $exists->execute([$assessmentId, $authCtx['user_id']]);
                    if (!$exists->fetchColumn()) {
                        $pdo->rollBack();
                        safe_error_response('Assessment not found.', 404);
                        return;
                    }
                }
            } else {
                $stmt = $pdo->prepare(
                    "INSERT INTO assessments
                     (cs_id, title, type, grading_category_id, grading_period, max_score, weight, due_date, instructions, status,
                      transmutation_enabled, transmutation_minimum_percentage, transmutation_maximum_percentage,
                      attendance_session_date, attendance_session_code)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING assessment_id"
                );
                $stmt->execute([
                    $csId, $title, $type, $gradingCategoryId, $period, $maxScore, $weight,
                    $item['dueDate'] ?? null, $item['instructions'] ?? null,
                    $item['status'] ?? 'Active', $transmutationEnabled ? 'true' : 'false',
                    $minimumPercentage, $maximumPercentage, $attendanceSessionDate, $attendanceSessionCode,
                ]);
                $assessmentId = (int) $stmt->fetchColumn();
            }
            $persisted[] = ['id' => (string) $assessmentId, 'classId' => (string) $csId, 'title' => $title];
            if ($existing === null) {
                audit_record_action(
                    $pdo, $config, $authCtx, 'grading', 'assessment_created',
                    'assessment', (string) $assessmentId,
                    "Created assessment \"{$title}\" ({$period}, max {$maxScore}).",
                    ['scope_cs_id' => $csId, 'after' => ['title' => $title, 'type' => $type, 'gradingPeriod' => $period, 'maxScore' => number_format($maxScore, 2, '.', ''), 'gradingCategoryId' => $gradingCategoryId]]
                );
            } else {
                // Only fields that actually changed are recorded; no change, no row.
                $text = static fn(mixed $v): ?string => $v === null || $v === '' ? null : (string) $v;
                $fields = [
                    'title' => [$existing['title'], $title],
                    'type' => [$existing['type'], $type],
                    'gradingPeriod' => [$existing['grading_period'], $period],
                    'maxScore' => [faculty_grade_text($existing['max_score']), faculty_grade_text($maxScore)],
                    'weight' => [faculty_grade_text($existing['weight']), faculty_grade_text($weight)],
                    'gradingCategoryId' => [$text($existing['grading_category_id']), $text($gradingCategoryId)],
                    'dueDate' => [$text($existing['due_date']), $text($item['dueDate'] ?? null)],
                    'instructions' => [$text($existing['instructions']), $text($item['instructions'] ?? null)],
                    'status' => [$existing['status'], $item['status'] ?? 'Active'],
                    'transmutationEnabled' => [
                        filter_var($existing['transmutation_enabled'], FILTER_VALIDATE_BOOLEAN) ? 'true' : 'false',
                        $transmutationEnabled ? 'true' : 'false',
                    ],
                    'attendanceSessionDate' => [$text($existing['attendance_session_date']), $attendanceSessionDate],
                    'attendanceSessionCode' => [$text($existing['attendance_session_code']), $attendanceSessionCode],
                ];
                $beforeState = [];
                $afterState = [];
                foreach ($fields as $field => [$was, $now]) {
                    if ($was !== $now) {
                        $beforeState[$field] = $was;
                        $afterState[$field] = $now;
                    }
                }
                if ($afterState !== []) {
                    audit_record_action(
                        $pdo, $config, $authCtx, 'grading', 'assessment_updated',
                        'assessment', (string) $assessmentId,
                        'Changed ' . implode(', ', array_keys($afterState)) . " of {$title} ({$period}) in " . faculty_audit_class_label($pdo, $csId) . '.',
                        ['scope_cs_id' => $csId, 'before' => $beforeState, 'after' => $afterState]
                    );
                }
            }
        }
        $pdo->commit();

        json_response(['status' => 'ok', 'message' => 'Assessments persisted successfully.', 'assessments' => $persisted], 200);
    } catch (\Throwable $e) {
        if (isset($pdo) && $pdo->inTransaction()) { $pdo->rollBack(); }
        error_log('Faculty assessments save error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_scores_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        if (!isset($_GET['assessmentId'])) {
            // No assessment given: every score of the signed-in Faculty's assessments, in one response.
            $all = $pdo->prepare(
                "SELECT sc.score_id, sc.assessment_id, sc.student_id, sc.score, sc.remarks, sc.submitted_at
                 FROM assessment_scores sc
                 JOIN assessments a ON a.assessment_id = sc.assessment_id
                 JOIN class_sections cs ON cs.cs_id = a.cs_id
                 WHERE cs.instructor_user_id = ?
                 ORDER BY sc.assessment_id, sc.student_id"
            );
            $all->execute([$authCtx['user_id']]);
            json_response([
                'status' => 'ok',
                'scores' => array_map(static fn(array $row): array => [
                    'id' => (string) $row['score_id'],
                    'assessmentId' => (string) $row['assessment_id'],
                    'studentId' => (string) $row['student_id'],
                    'score' => (float) $row['score'],
                    'remarks' => $row['remarks'],
                    'submittedAt' => $row['submitted_at'],
                ], $all->fetchAll(PDO::FETCH_ASSOC)),
            ], 200);
            return;
        }

        $assessmentId = (int) ($_GET['assessmentId'] ?? 0);
        $owner = $pdo->prepare(
            "SELECT cs.instructor_user_id FROM assessments a JOIN class_sections cs ON cs.cs_id = a.cs_id
             WHERE a.assessment_id = ?"
        );
        $owner->execute([$assessmentId]);
        $instructorUserId = $owner->fetchColumn();
        if ($instructorUserId === false && $assessmentId > 0) {
            // A deleted assessment has no scores. Pages that listed it just
            // before the deletion may still ask; this is not an error.
            json_response(['status' => 'ok', 'assessmentId' => (string) $assessmentId, 'scores' => [], 'deleted' => true], 200);
            return;
        }
        if ((int) $instructorUserId !== (int) $authCtx['user_id']) {
            safe_error_response('Assessment not found.', 404);
            return;
        }
        $stmt = $pdo->prepare(
            "SELECT sc.score_id, sc.student_id, sc.score, sc.remarks, sc.submitted_at
             FROM assessment_scores sc WHERE sc.assessment_id = ? ORDER BY sc.student_id"
        );
        $stmt->execute([$assessmentId]);
        $scores = array_map(static fn(array $row): array => [
            'id' => (string) $row['score_id'],
            'studentId' => (string) $row['student_id'],
            'score' => (float) $row['score'],
            'remarks' => $row['remarks'],
            'submittedAt' => $row['submitted_at'],
        ], $stmt->fetchAll(PDO::FETCH_ASSOC));

        json_response([
            'status' => 'ok',
            'assessmentId' => (string) $assessmentId,
            'scores' => $scores,
        ], 200);
    } catch (\Throwable $e) {
        error_log('Faculty scores get error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_assessment_delete(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Assessment identifier is required.', 422);
            return;
        }
        $assessmentId = (int) ($body['data']['assessmentId'] ?? 0);
        if ($assessmentId <= 0) {
            safe_error_response('Assessment identifier is required.', 422);
            return;
        }
        $owner = $pdo->prepare(
            "SELECT a.assessment_id, a.cs_id
             FROM assessments a
             JOIN class_sections cs ON cs.cs_id = a.cs_id
             WHERE a.assessment_id = ? AND cs.instructor_user_id = ?
             FOR UPDATE OF a"
        );
        $pdo->beginTransaction();
        $owner->execute([$assessmentId, $authCtx['user_id']]);
        $ownedAssessment = $owner->fetch(PDO::FETCH_ASSOC);
        if (!$ownedAssessment) {
            $pdo->rollBack();
            safe_error_response('Assessment not found in an assigned class.', 404);
            return;
        }
        if (academic_class_section_is_past($pdo, (int) $ownedAssessment['cs_id'])) {
            $pdo->rollBack();
            safe_error_response(academic_view_only_message($pdo, (int) $ownedAssessment['cs_id']), 409);
            return;
        }
        $details = $pdo->prepare(
            "SELECT a.title, a.type, a.grading_period, a.max_score, cs.cs_name
               FROM assessments a JOIN class_sections cs ON cs.cs_id = a.cs_id WHERE a.assessment_id = ?"
        );
        $details->execute([$assessmentId]);
        $deletedAssessment = $details->fetch(PDO::FETCH_ASSOC);
        $storedScores = $pdo->prepare("SELECT student_id, score, remarks FROM assessment_scores WHERE assessment_id = ? ORDER BY student_id");
        $storedScores->execute([$assessmentId]);
        $deletedScores = faculty_audit_label_changes($pdo, array_map(static fn(array $row): array => [
            'studentId' => (string) $row['student_id'],
            'score' => faculty_grade_text($row['score']),
            'remarks' => $row['remarks'],
        ], $storedScores->fetchAll(PDO::FETCH_ASSOC)));
        $scores = $pdo->prepare("DELETE FROM assessment_scores WHERE assessment_id = ?");
        $scores->execute([$assessmentId]);
        $assessment = $pdo->prepare("DELETE FROM assessments WHERE assessment_id = ?");
        $assessment->execute([$assessmentId]);
        if ($assessment->rowCount() !== 1) {
            throw new RuntimeException('Assessment deletion did not affect exactly one row.');
        }
        audit_record_action(
            $pdo, $config, $authCtx, 'grading', 'assessment_deleted', 'assessment', (string) $assessmentId,
            "Deleted {$deletedAssessment['title']} ({$deletedAssessment['grading_period']}) in {$deletedAssessment['cs_name']} with {$scores->rowCount()} scores.",
            ['scope_cs_id' => (int) $ownedAssessment['cs_id'], 'before' => [
                'assessmentId' => $assessmentId,
                'title' => $deletedAssessment['title'],
                'type' => $deletedAssessment['type'],
                'gradingPeriod' => $deletedAssessment['grading_period'],
                'maxScore' => faculty_grade_text($deletedAssessment['max_score']),
                'scoreCount' => $scores->rowCount(),
                'scores' => $deletedScores,
            ]]
        );
        faculty_recompute_after_change($pdo, $config, $authCtx, [(int) $ownedAssessment['cs_id']]);
        $pdo->commit();
        json_response([
            'status' => 'ok',
            'message' => 'Assessment and its scores were deleted.',
            'assessmentId' => (string) $assessmentId,
            'deletedScoreCount' => $scores->rowCount(),
        ], 200);
    } catch (\Throwable $e) {
        if (isset($pdo) && $pdo->inTransaction()) { $pdo->rollBack(); }
        error_log('Faculty assessment delete error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

/** Readable audit description of one score save (contract R7). */
function faculty_scores_audit_description(array $cells, int $gradeMoves, string $classLabel, array $touchedTitles = []): string
{
    $scores = count(array_filter($cells, static fn(array $c): bool => $c['field'] === 'score'));
    $remarks = count($cells) - $scores;
    $parts = array_filter([
        $scores > 0 ? "{$scores} " . ($scores === 1 ? 'score' : 'scores') : null,
        $remarks > 0 ? "{$remarks} " . ($remarks === 1 ? 'remark' : 'remarks') : null,
    ]);
    $titles = $cells !== [] ? array_column($cells, 'assessment', 'assessmentId') : $touchedTitles;
    $where = count($titles) === 1 ? (string) reset($titles) : count($titles) . ' assessments';
    $text = ($parts === [] ? 'No score changed' : 'Changed ' . implode(' and ', $parts)) . " in {$where} · {$classLabel}";
    return $text . ($gradeMoves > 0 ? "; {$gradeMoves} " . ($gradeMoves === 1 ? 'grade' : 'grades') . ' moved.' : '.');
}

function handle_faculty_scores_save(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }
        $data = $body['data'];
        // One assessment ({assessmentId, scores}) or several ({batches: [...]});
        // every batch is saved in one transaction, so a matrix save is all or nothing.
        $batches = array_key_exists('batches', $data)
            ? $data['batches']
            : [['assessmentId' => $data['assessmentId'] ?? 0, 'scores' => $data['scores'] ?? []]];
        if (!is_array($batches) || $batches === []) {
            safe_error_response('At least one score is required.', 422);
            return;
        }
        $assessment = $pdo->prepare(
            "SELECT a.max_score, a.cs_id, a.title
             FROM assessments a JOIN class_sections cs ON cs.cs_id = a.cs_id
             WHERE a.assessment_id = ? AND cs.instructor_user_id = ?
             FOR UPDATE OF a"
        );
        $enrolled = $pdo->prepare(
            "SELECT 1 FROM enrollments WHERE cs_id = ? AND student_id = ? AND status = 'Active'"
        );
        $upsert = $pdo->prepare(
            "INSERT INTO assessment_scores (assessment_id, student_id, score, submitted_at, remarks)
             VALUES (?, ?, ?, CURRENT_TIMESTAMP(6), ?)
             ON CONFLICT (assessment_id, student_id) DO UPDATE
             SET score = EXCLUDED.score,
                 submitted_at = EXCLUDED.submitted_at,
                 remarks = EXCLUDED.remarks"
        );
        $previousScore = $pdo->prepare('SELECT score, remarks FROM assessment_scores WHERE assessment_id = ? AND student_id = ?');
        $clear = $pdo->prepare('DELETE FROM assessment_scores WHERE assessment_id = ? AND student_id = ?');

        // Ends overdue attendance sessions first, as the Recompute button does,
        // so the automatic recompute below sees the same linked attendance.
        attendance_sessions_end_overdue($pdo, $config, attendance_session_request_context());
        $pdo->beginTransaction();
        $saved = 0;
        $cleared = 0;
        $cellChanges = [];
        $classIds = [];
        $touchedTitles = [];
        foreach ($batches as $batch) {
            if ($batch instanceof \stdClass) {
                $batch = get_object_vars($batch);
            }
            $assessmentId = is_array($batch) ? (int) ($batch['assessmentId'] ?? 0) : 0;
            $scores = is_array($batch) ? ($batch['scores'] ?? []) : [];
            $assessment->execute([$assessmentId, $authCtx['user_id']]);
            $row = $assessment->fetch(PDO::FETCH_ASSOC);
            if (!$row) {
                $pdo->rollBack();
                safe_error_response('Assessment not found.', 404);
                return;
            }
            if (academic_class_section_is_past($pdo, (int) $row['cs_id'])) {
                $pdo->rollBack();
                safe_error_response(academic_view_only_message($pdo, (int) $row['cs_id']), 409);
                return;
            }
            if (!is_array($scores) || $scores === []) {
                $pdo->rollBack();
                safe_error_response('At least one score is required.', 422);
                return;
            }
            $classIds[(int) $row['cs_id']] = true;
            $touchedTitles[(string) $assessmentId] = (string) $row['title'];
            $cell = static fn(int $studentId, string $field, ?string $before, ?string $after): array => [
                'studentId' => (string) $studentId, 'assessmentId' => (string) $assessmentId,
                'assessment' => (string) $row['title'], 'field' => $field, 'before' => $before, 'after' => $after,
            ];
            foreach ($scores as $scoreRow) {
                if ($scoreRow instanceof \stdClass) {
                    $scoreRow = get_object_vars($scoreRow);
                }
                if (!is_array($scoreRow) || !array_key_exists('score', $scoreRow)) {
                    $pdo->rollBack();
                    safe_error_response('Every score must be a valid score entry.', 422);
                    return;
                }
                $studentId = (int) ($scoreRow['studentId'] ?? 0);
                if ($studentId <= 0) {
                    $pdo->rollBack();
                    safe_error_response('Every score must belong to the class and be between zero and the assessment maximum.', 422);
                    return;
                }
                $enrolled->execute([$row['cs_id'], $studentId]);
                if (!$enrolled->fetchColumn()) {
                    $pdo->rollBack();
                    safe_error_response('A scored student is not enrolled in the assessment class.', 422);
                    return;
                }
                // A null score clears the cell; the removed value stays in the audit event.
                if ($scoreRow['score'] === null) {
                    $previousScore->execute([$assessmentId, $studentId]);
                    $previous = $previousScore->fetch(PDO::FETCH_ASSOC);
                    if ($previous !== false) {
                        $clear->execute([$assessmentId, $studentId]);
                        $cleared++;
                        $cellChanges[] = $cell($studentId, 'score', faculty_grade_text($previous['score']), null);
                    }
                    continue;
                }
                $score = is_numeric($scoreRow['score']) ? (float) $scoreRow['score'] : -1.0;
                if ($score < 0 || $score > (float) $row['max_score']) {
                    $pdo->rollBack();
                    safe_error_response('Every score must belong to the class and be between zero and the assessment maximum.', 422);
                    return;
                }
                // Compare with the stored value first: unchanged cells are not audited.
                $previousScore->execute([$assessmentId, $studentId]);
                $previous = $previousScore->fetch(PDO::FETCH_ASSOC);
                $remarks = $scoreRow['remarks'] ?? null;
                $upsert->execute([$assessmentId, $studentId, $score, $remarks]);
                $saved++;
                if ($previous === false || faculty_grade_text($previous['score']) !== faculty_grade_text($score)) {
                    $cellChanges[] = $cell($studentId, 'score', $previous === false ? null : faculty_grade_text($previous['score']), faculty_grade_text($score));
                }
                $oldRemarks = $previous === false || $previous['remarks'] === '' ? null : $previous['remarks'];
                $newRemarks = $remarks === '' ? null : ($remarks === null ? null : (string) $remarks);
                if ($oldRemarks !== $newRemarks) {
                    $cellChanges[] = $cell($studentId, 'remarks', $oldRemarks, $newRemarks);
                }
            }
        }

        // The save itself recomputes the affected classes' grades. A SAVEPOINT keeps a
        // failed recompute from losing the scores: they still save, with their audit row.
        $results = [];
        $gradeChanges = [];
        $recomputeFailed = false;
        try {
            $pdo->exec('SAVEPOINT grade_recompute');
            $currentSchoolYear = academic_current_school_year($pdo);
            $retentionThreshold = remedial_attempts_course_grade_threshold($pdo);
            foreach (array_keys($classIds) as $classId) {
                $computed = faculty_recompute_class_grades($pdo, (int) $authCtx['user_id'], $classId, $currentSchoolYear, $retentionThreshold);
                array_push($results, ...$computed['results']);
                array_push($gradeChanges, ...$computed['gradeChanges']);
            }
            $pdo->exec('RELEASE SAVEPOINT grade_recompute');
        } catch (\Throwable $recomputeError) {
            $pdo->exec('ROLLBACK TO SAVEPOINT grade_recompute');
            error_log('Faculty score save recompute error: ' . sanitize_for_log($recomputeError));
            $results = [];
            $gradeChanges = [];
            $recomputeFailed = true;
        }

        // One row per request; none when neither a score/remark nor a grade changed.
        if ($cellChanges !== [] || $gradeChanges !== []) {
            $assessmentIds = $cellChanges !== []
                ? array_values(array_unique(array_column($cellChanges, 'assessmentId')))
                : array_map('strval', array_keys($touchedTitles));
            $classId = count($classIds) === 1 ? (int) array_key_first($classIds) : null;
            $classLabel = $classId !== null ? faculty_audit_class_label($pdo, $classId) : count($classIds) . ' classes';
            [$targetType, $targetId] = count($assessmentIds) === 1
                ? ['assessment', $assessmentIds[0]]
                : ($classId !== null ? ['class_section', (string) $classId] : ['faculty_classes', (string) $authCtx['user_id']]);
            audit_record_action(
                $pdo, $config, $authCtx, 'grading', 'assessment_scores_saved', $targetType, $targetId,
                faculty_scores_audit_description($cellChanges, count($gradeChanges), $classLabel, $touchedTitles),
                [
                    'scope_cs_id' => $classId,
                    'after' => [
                        'changes' => faculty_audit_label_changes($pdo, $cellChanges),
                        'gradeChanges' => faculty_audit_label_changes($pdo, $gradeChanges),
                    ],
                ]
            );
        }
        $pdo->commit();
        json_response([
            'status' => 'ok',
            'message' => 'Student scores persisted successfully.',
            'savedCount' => $saved,
            'clearedCount' => $cleared,
            'results' => $results,
            'recomputeFailed' => $recomputeFailed,
        ], 200);
    } catch (\Throwable $e) {
        if (isset($pdo) && $pdo->inTransaction()) { $pdo->rollBack(); }
        error_log('Faculty scores save error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

/**
 * Official grade sheet import (official-imports G2, G13): create, link, max change, removal and
 * scores in ONE transaction. Every changed record gets its own audit row; all share one batch id.
 */
function handle_faculty_grade_sheet_import(): void
{
    $pdo = null;
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $body = request_body();
        $plan = $body['has_body'] && is_array($body['data']) ? $body['data'] : null;
        if ($plan === null) {
            safe_error_response('Request body required.', 400);
            return;
        }
        $fail = static function (string $message, int $status = 422): never {
            throw new FacultyGradingConfigurationException($message, $status, 'GRADE_SHEET_IMPORT_INVALID');
        };
        $asArray = static fn(mixed $v): array => $v instanceof \stdClass ? get_object_vars($v) : (is_array($v) ? $v : []);
        $facultyId = (int) $authCtx['user_id'];
        $csId = faculty_owned_class_id($pdo, $facultyId, $plan['classId'] ?? '');
        if ($csId <= 0) {
            $fail('Class is not assigned to this faculty member.', 403);
        }
        $items = is_array($plan['items'] ?? null) ? $plan['items'] : [];
        $removeIds = is_array($plan['removeAssessmentIds'] ?? null) ? $plan['removeAssessmentIds'] : [];
        $scoreRows = is_array($plan['scores'] ?? null) ? $plan['scores'] : [];
        if ($items === [] && $removeIds === []) {
            $fail('The import has nothing to save.');
        }

        attendance_sessions_end_overdue($pdo, $config, attendance_session_request_context());
        $pdo->beginTransaction();
        $pdo->prepare('SELECT cs_id FROM class_sections WHERE cs_id = ? FOR UPDATE')->execute([$csId]);
        if (academic_class_section_is_past($pdo, $csId)) {
            $fail(academic_view_only_message($pdo, $csId), 409);
        }
        $gradingConfig = faculty_grading_find_config($pdo, faculty_grading_offering_for_class($pdo, $facultyId, $csId), true);
        if ($gradingConfig === null) {
            $fail('Save Grade Weights for this class before importing a grade sheet.');
        }
        $defaults = faculty_transmutation_defaults($pdo);
        $classLabel = faculty_audit_class_label($pdo, $csId);
        $batchId = uuid_v4_string();
        $audit = static function (string $code, string $targetType, string $targetId, string $description, array $state) use ($pdo, $config, $authCtx, $csId, $batchId): void {
            audit_record_action($pdo, $config, $authCtx, 'grading', $code, $targetType, $targetId, $description,
                ['scope_cs_id' => $csId, 'operation_uuid' => $batchId] + $state);
        };

        // The category of an assessment must belong to the saved configuration, period and component.
        $categoryStmt = $pdo->prepare(
            "SELECT gc.name, gcp.component, gcp.source_kind
               FROM grading_categories gc
               JOIN grading_category_period_memberships gcp ON gcp.category_id = gc.category_id AND gcp.grading_period = ?
              WHERE gc.config_id = ? AND gc.category_id = ?"
        );
        $assessmentStmt = $pdo->prepare(
            "SELECT a.assessment_id, a.title, a.type, a.grading_period, a.max_score, gcp.component
               FROM assessments a
               LEFT JOIN grading_category_period_memberships gcp
                 ON gcp.category_id = a.grading_category_id AND gcp.grading_period = a.grading_period
              WHERE a.assessment_id = ? AND a.cs_id = ?
              FOR UPDATE OF a"
        );
        $highestStmt = $pdo->prepare('SELECT MAX(score) FROM assessment_scores WHERE assessment_id = ?');

        // 1. Validate everything before writing.
        $byKey = [];
        $linkedIds = [];
        foreach ($items as $raw) {
            $item = $asArray($raw);
            $key = (string) ($item['key'] ?? '');
            $period = (string) ($item['period'] ?? '');
            $component = (string) ($item['component'] ?? '');
            $action = (string) ($item['action'] ?? '');
            $title = trim((string) ($item['title'] ?? ''));
            $maxScore = $item['maxScore'] ?? null;
            if ($key === '' || isset($byKey[$key]) || !in_array($period, ['Midterm', 'Final'], true)
                || !in_array($component, ['Lecture', 'Laboratory'], true) || !in_array($action, ['create', 'link'], true)) {
                $fail('A grade sheet item is invalid.');
            }
            if ($component === 'Laboratory' && ($gradingConfig['component_mode'] ?? '') === 'lecture') {
                $fail('This class has no Laboratory, so Laboratory items cannot be imported.');
            }
            $item['transmutationEnabled'] = filter_var($item['transmutationEnabled'] ?? false, FILTER_VALIDATE_BOOLEAN);
            if ($action === 'create') {
                if ($title === '' || !is_numeric($maxScore) || !is_finite((float) $maxScore) || (float) $maxScore <= 0) {
                    $fail('Assessment title, valid period, and positive maximum score are required.');
                }
                if (mb_strlen($title, 'UTF-8') > 255) {
                    $message = 'Assessment title must be no more than 255 characters. Shorten it and try again.';
                    throw new FacultyGradingConfigurationException($message, 422, 'GRADE_SHEET_IMPORT_INVALID', ['errors' => ['title' => $message]]);
                }
                $categoryId = faculty_grading_category_id($item['categoryId'] ?? null);
                $categoryRow = null;
                if ($categoryId !== null) {
                    $categoryStmt->execute([$period, (int) $gradingConfig['config_id'], $categoryId]);
                    $categoryRow = $categoryStmt->fetch(PDO::FETCH_ASSOC) ?: null;
                }
                if ($categoryRow === null || (string) $categoryRow['component'] !== $component) {
                    $fail('Grading category does not belong to this course configuration, period and component.');
                }
                if ((string) ($categoryRow['source_kind'] ?? 'assessment') === 'attendance') {
                    $fail('The authoritative Attendance category cannot be used for an assessment.');
                }
                $item['categoryId'] = $categoryId;
                $item['categoryName'] = (string) $categoryRow['name'];
                $item['title'] = $title;
                $item['effMax'] = (float) $maxScore;
            } else {
                $assessmentId = ctype_digit((string) ($item['assessmentId'] ?? '')) ? (int) $item['assessmentId'] : 0;
                $assessmentStmt->execute([$assessmentId, $csId]);
                $saved = $assessmentId > 0 ? $assessmentStmt->fetch(PDO::FETCH_ASSOC) : false;
                if (!$saved) {
                    $fail('Assessment not found.', 404);
                }
                if ($saved['grading_period'] !== $period || (string) $saved['component'] !== $component) {
                    $fail('A linked assessment does not match the sheet item period and component.');
                }
                if (isset($linkedIds[$assessmentId])) {
                    $fail('Two sheet items cannot use the same assessment.');
                }
                $linkedIds[$assessmentId] = true;
                $item['assessmentId'] = $assessmentId;
                $item['saved'] = $saved;
                $item['title'] = (string) $saved['title'];
                $item['effMax'] = (float) $saved['max_score'];
                if (isset($item['newMaxScore'])) {
                    $newMax = $item['newMaxScore'];
                    if (!is_numeric($newMax) || !is_finite((float) $newMax) || (float) $newMax <= 0) {
                        $fail('Assessment title, valid period, and positive maximum score are required.');
                    }
                    $item['newMaxScore'] = (float) $newMax;
                    $item['effMax'] = (float) $newMax;
                    if ((float) $newMax < (float) $saved['max_score']) {
                        $highestStmt->execute([$assessmentId]);
                        $highest = $highestStmt->fetchColumn();
                        if ($highest !== false && $highest !== null && (float) $highest > (float) $newMax) {
                            $fail('Maximum score cannot be lower than a score already saved for this assessment (highest saved score: ' . rtrim(rtrim(number_format((float) $highest, 2, '.', ''), '0'), '.') . ').');
                        }
                    }
                }
            }
            $byKey[$key] = $item;
        }
        $removals = [];
        foreach ($removeIds as $removeId) {
            $removeId = ctype_digit((string) $removeId) ? (int) $removeId : 0;
            if ($removeId <= 0 || isset($linkedIds[$removeId])) {
                $fail('A removed assessment is invalid or also used by a sheet item.');
            }
            $assessmentStmt->execute([$removeId, $csId]);
            $saved = $assessmentStmt->fetch(PDO::FETCH_ASSOC);
            if (!$saved) {
                $fail('Assessment not found in an assigned class.', 404);
            }
            $removals[$removeId] = $saved;
        }
        $enrolled = $pdo->prepare("SELECT 1 FROM enrollments WHERE cs_id = ? AND student_id = ? AND status = 'Active'");
        $enrolledCache = [];
        $seen = [];
        $scoresByKey = [];
        foreach ($scoreRows as $raw) {
            $row = $asArray($raw);
            $key = (string) ($row['itemKey'] ?? '');
            $studentId = (int) ($row['studentId'] ?? 0);
            $score = $row['score'] ?? null;
            if (!isset($byKey[$key]) || $studentId <= 0 || !is_numeric($score) || !is_finite((float) $score)
                || (float) $score < 0 || (float) $score > $byKey[$key]['effMax']) {
                $fail('Every score must belong to the class and be between zero and the assessment maximum.');
            }
            if (isset($seen[$key . ':' . $studentId])) {
                $fail('A student has two scores for the same sheet item.');
            }
            $seen[$key . ':' . $studentId] = true;
            if (!isset($enrolledCache[$studentId])) {
                $enrolled->execute([$csId, $studentId]);
                $enrolledCache[$studentId] = (bool) $enrolled->fetchColumn();
            }
            if (!$enrolledCache[$studentId]) {
                $fail('A scored student is not enrolled in the assessment class.');
            }
            $scoresByKey[$key][$studentId] = (float) $score;
        }

        // 2. Write.
        $created = $linked = $maxChanged = 0;
        $insert = $pdo->prepare(
            "INSERT INTO assessments
             (cs_id, title, type, grading_category_id, grading_period, max_score, weight, due_date, instructions, status,
              transmutation_enabled, transmutation_minimum_percentage, transmutation_maximum_percentage)
             VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 'Active', ?, ?, ?) RETURNING assessment_id"
        );
        $updateMax = $pdo->prepare('UPDATE assessments SET max_score = ? WHERE assessment_id = ? AND cs_id = ?');
        foreach ($byKey as &$item) {
            if ($item['action'] === 'create') {
                $insert->execute([
                    $csId, $item['title'], $item['categoryName'], $item['categoryId'], $item['period'], $item['effMax'],
                    $item['transmutationEnabled'] ? 'true' : 'false', $defaults['minimumPercentage'], $defaults['maximumPercentage'],
                ]);
                $item['assessmentId'] = (int) $insert->fetchColumn();
                $created++;
                $audit('assessment_created', 'assessment', (string) $item['assessmentId'],
                    "Created assessment \"{$item['title']}\" ({$item['period']}, max {$item['effMax']}).",
                    ['after' => ['title' => $item['title'], 'type' => $item['categoryName'], 'gradingPeriod' => $item['period'],
                        'maxScore' => number_format($item['effMax'], 2, '.', ''), 'gradingCategoryId' => $item['categoryId']]]);
                continue;
            }
            $linked++;
            if (isset($item['newMaxScore']) && faculty_grade_text($item['newMaxScore']) !== faculty_grade_text($item['saved']['max_score'])) {
                $updateMax->execute([$item['newMaxScore'], $item['assessmentId'], $csId]);
                $maxChanged++;
                $audit('assessment_updated', 'assessment', (string) $item['assessmentId'],
                    "Changed maxScore of {$item['title']} ({$item['period']}) in {$classLabel}.",
                    ['before' => ['maxScore' => faculty_grade_text($item['saved']['max_score'])], 'after' => ['maxScore' => faculty_grade_text($item['newMaxScore'])]]);
            }
        }
        unset($item);

        $removed = 0;
        $stored = $pdo->prepare('SELECT student_id, score, remarks FROM assessment_scores WHERE assessment_id = ? ORDER BY student_id');
        $deleteScores = $pdo->prepare('DELETE FROM assessment_scores WHERE assessment_id = ?');
        $deleteAssessment = $pdo->prepare('DELETE FROM assessments WHERE assessment_id = ? AND cs_id = ?');
        foreach ($removals as $removeId => $saved) {
            $stored->execute([$removeId]);
            $deletedScores = faculty_audit_label_changes($pdo, array_map(static fn(array $r): array => [
                'studentId' => (string) $r['student_id'], 'score' => faculty_grade_text($r['score']), 'remarks' => $r['remarks'],
            ], $stored->fetchAll(PDO::FETCH_ASSOC)));
            $deleteScores->execute([$removeId]);
            $deleteAssessment->execute([$removeId, $csId]);
            if ($deleteAssessment->rowCount() !== 1) {
                throw new RuntimeException('Assessment deletion did not affect exactly one row.');
            }
            $removed++;
            $audit('assessment_deleted', 'assessment', (string) $removeId,
                "Deleted {$saved['title']} ({$saved['grading_period']}) in {$classLabel} with " . count($deletedScores) . ' scores.',
                ['before' => [
                    'assessmentId' => $removeId, 'title' => $saved['title'], 'type' => $saved['type'],
                    'gradingPeriod' => $saved['grading_period'], 'maxScore' => faculty_grade_text($saved['max_score']),
                    'scoreCount' => count($deletedScores), 'scores' => $deletedScores,
                ]]);
        }

        // Scores: remarks are left alone; a score equal to the saved one is not rewritten (G8).
        $previousScore = $pdo->prepare('SELECT score FROM assessment_scores WHERE assessment_id = ? AND student_id = ?');
        $upsert = $pdo->prepare(
            "INSERT INTO assessment_scores (assessment_id, student_id, score, submitted_at)
             VALUES (?, ?, ?, CURRENT_TIMESTAMP(6))
             ON CONFLICT (assessment_id, student_id) DO UPDATE SET score = EXCLUDED.score, submitted_at = EXCLUDED.submitted_at"
        );
        $scoresSaved = $scoresSkipped = 0;
        $changesByItem = [];
        foreach ($scoresByKey as $key => $students) {
            $item = $byKey[$key];
            foreach ($students as $studentId => $score) {
                $previousScore->execute([$item['assessmentId'], $studentId]);
                $previous = $previousScore->fetchColumn();
                if ($previous !== false && faculty_grade_text($previous) === faculty_grade_text($score)) {
                    $scoresSkipped++;
                    continue;
                }
                $upsert->execute([$item['assessmentId'], $studentId, $score]);
                $scoresSaved++;
                $changesByItem[$key][] = [
                    'studentId' => (string) $studentId, 'assessmentId' => (string) $item['assessmentId'],
                    'assessment' => $item['title'], 'field' => 'score',
                    'before' => $previous === false ? null : faculty_grade_text($previous), 'after' => faculty_grade_text($score),
                ];
            }
        }

        // Grades are recomputed once; a failed recompute keeps the scores (as score entry does).
        $gradeChanges = [];
        $recomputeFailed = false;
        if ($created + $maxChanged + $removed + $scoresSaved > 0) {
            try {
                $pdo->exec('SAVEPOINT grade_recompute');
                $computed = faculty_recompute_class_grades($pdo, $facultyId, $csId, academic_current_school_year($pdo), remedial_attempts_course_grade_threshold($pdo));
                $gradeChanges = $computed['gradeChanges'];
                $pdo->exec('RELEASE SAVEPOINT grade_recompute');
            } catch (\Throwable $recomputeError) {
                $pdo->exec('ROLLBACK TO SAVEPOINT grade_recompute');
                error_log('Grade sheet import recompute error: ' . sanitize_for_log($recomputeError));
                $recomputeFailed = true;
            }
        }

        foreach ($changesByItem as $key => $cells) {
            $audit('assessment_scores_saved', 'assessment', (string) $byKey[$key]['assessmentId'],
                faculty_scores_audit_description($cells, 0, $classLabel),
                ['after' => ['changes' => faculty_audit_label_changes($pdo, $cells)]]);
        }
        if ($gradeChanges !== []) {
            $audit('grades_recomputed', 'class_section', (string) $csId,
                sprintf('Recomputed grades in %s: %d grade(s) changed.', $classLabel, count($gradeChanges)),
                ['after' => ['gradeChanges' => faculty_audit_label_changes($pdo, $gradeChanges)]]);
        }
        $pdo->commit();
        json_response([
            'status' => 'ok',
            'created' => $created, 'linked' => $linked, 'removed' => $removed, 'maxChanged' => $maxChanged,
            'scoresSaved' => $scoresSaved, 'scoresSkipped' => $scoresSkipped, 'recomputeFailed' => $recomputeFailed,
        ], 200);
    } catch (FacultyGradingConfigurationException $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        safe_error_response($e->getMessage(), $e->statusCode);
    } catch (\Throwable $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        error_log('Faculty grade sheet import error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

/**
 * Persist a computed course grade. Retention is always the computed state
 * (no manual override; any old override columns are cleared).
 */
function faculty_save_computed_grade(PDO $pdo, float $percentage, float $gwa, string $retention, array $breakdown, int $enrollmentId, bool $release = false, bool $applyDraft = false): bool
{
    // GRD-004: while the class has an open grade change, the result is a draft; published grades do not move.
    if (!$applyDraft) {
        $draft = $pdo->prepare(
            "UPDATE grade_change_batches b
                SET draft_results = COALESCE(b.draft_results, '{}'::jsonb) || jsonb_build_object(CAST(CAST(:enrollment_id AS INTEGER) AS TEXT), CAST(:result AS JSONB))
              FROM enrollments e
             WHERE e.enrollment_id = :enrollment_id2 AND b.cs_id = e.cs_id AND b.status IN ('draft', 'pending')"
        );
        $draft->execute([
            ':enrollment_id' => $enrollmentId,
            ':enrollment_id2' => $enrollmentId,
            ':result' => json_encode(['percentage' => $percentage, 'gwa' => $gwa, 'retention' => $retention, 'components' => $breakdown], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
        ]);
        if ($draft->rowCount() > 0) {
            return true;
        }
    }
    $stmt = $pdo->prepare(
        "UPDATE enrollments
         SET final_percentage = :percentage, final_gwa = :gwa,
             retention_state = :retention,
             " . ($release ? '' : 'retention_override_state = NULL, retention_override_gwa = NULL, retention_override_at = NULL,') . "
             grade_components_json = :components
         WHERE enrollment_id = :enrollment_id"
    );
    $stmt->execute([
        ':percentage' => $percentage,
        ':gwa' => $gwa,
        ':retention' => $retention,
        ':components' => json_encode($breakdown, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
        ':enrollment_id' => $enrollmentId,
    ]);
    // GRD-004 Q5: Auto-save never emits retention notifications; Submit grades and Dean Approve handle them.
    return false;
}

/**
 * Tell the Student when a computed grade moves the enrollment into remedial
 * or clears it (Owner decision): once per change, deduplicated, committed
 * with the grade. Recomputations that keep the same state send nothing.
 */
function faculty_notify_grade_retention_change(PDO $pdo, array $before, string $after, float $gwa, int $enrollmentId): void
{
    // A 5.0 follows the in-person irregular reenrollment path, not a DentiSys remedial notice.
    if ($gwa >= 5.0) {
        return;
    }
    $previous = strtolower((string) ($before['retention_state'] ?? ''));
    $current = strtolower($after);
    $recipient = (int) ($before['recipient_user_id'] ?? 0);
    if ($previous === $current || $recipient <= 0 || ($current !== 'remedial' && $previous !== 'remedial')) {
        return;
    }
    $course = (string) $before['course_code'];
    $section = (string) $before['cs_name'];
    $grade = preg_replace('/0$/', '', number_format($gwa, 2, '.', ''));
    if ($current === 'remedial') {
        $title = "Remedial required in {$course}";
        $body = "Your computed grade in {$course} ({$section}) is {$grade}, which requires a remedial exam. Your Faculty will schedule it; see Retention for details.";
    } else {
        $title = "Remedial no longer required in {$course}";
        $body = "Your recomputed grade in {$course} ({$section}) is {$grade}. A remedial exam is no longer required for this course.";
    }
    notification_create_idempotent(
        $pdo,
        $recipient,
        'remedial_assignment',
        $title,
        $body,
        'enrollment',
        (string) $enrollmentId,
        sprintf('grade-retention:%d:%s:%s:%s', $enrollmentId, $previous, $current, $grade)
    );
}

/** A grade value as audit state holds it: two decimals, or null when there is none. */
function faculty_grade_text(mixed $value): ?string
{
    return $value === null ? null : number_format((float) $value, 2, '.', '');
}

/**
 * Period/final grades that differ from what was stored for one enrollment
 * (audit contract 5.4). Period values are null for single-schema classes.
 *
 * @return list<array{studentId: string, period: string, before: ?string, after: ?string}>
 */
function faculty_grade_moves(array $group, mixed $midterm, mixed $final, mixed $course): array
{
    $stored = $group['persistedBreakdown']['periods'] ?? [];
    $pairs = [
        'Midterm' => [$stored['midterm']['percentage'] ?? null, $midterm],
        'Final' => [$stored['final']['percentage'] ?? null, $final],
        'Course grade' => [$group['persistedPercentage'], $course],
    ];
    $moves = [];
    foreach ($pairs as $period => [$before, $after]) {
        if ($period !== 'Course grade' && $midterm === null && $final === null) {
            continue;
        }
        $beforeText = faculty_grade_text($before);
        $afterText = faculty_grade_text($after);
        if ($beforeText !== $afterText) {
            $moves[] = ['studentId' => (string) $group['studentId'], 'period' => $period, 'before' => $beforeText, 'after' => $afterText];
        }
    }
    return $moves;
}

/** Student number and name for audit rows, keyed by student id. */
function faculty_audit_student_labels(PDO $pdo, array $studentIds): array
{
    $ids = array_values(array_unique(array_map('intval', $studentIds)));
    if ($ids === []) {
        return [];
    }
    $stmt = $pdo->prepare(
        "SELECT s.student_id, s.student_number,
                COALESCE(pi.name_prefix, s.name_prefix) AS name_prefix,
                COALESCE(pi.first_name, s.first_name) AS first_name,
                COALESCE(pi.middle_name, s.middle_name) AS middle_name,
                COALESCE(pi.last_name, s.last_name) AS last_name,
                COALESCE(pi.name_suffix, s.name_suffix) AS name_suffix
           FROM students s LEFT JOIN person_identities pi ON pi.person_id = s.person_id
          WHERE s.student_id = ANY (CAST(? AS INTEGER[]))"
    );
    $stmt->execute(['{' . implode(',', $ids) . '}']);
    $labels = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $labels[(int) $row['student_id']] = [
            'studentNumber' => (string) $row['student_number'],
            'studentName' => account_identity_display_name($row),
        ];
    }
    return $labels;
}

/** Adds studentNumber and studentName to audit change entries that carry a studentId. */
function faculty_audit_label_changes(PDO $pdo, array $changes): array
{
    $labels = faculty_audit_student_labels($pdo, array_column($changes, 'studentId'));
    return array_map(static function (array $change) use ($labels): array {
        $label = $labels[(int) $change['studentId']] ?? ['studentNumber' => '', 'studentName' => ''];
        return ['studentNumber' => $label['studentNumber'], 'studentName' => $label['studentName']] + $change;
    }, $changes);
}

function faculty_audit_class_label(PDO $pdo, int $csId): string
{
    $stmt = $pdo->prepare('SELECT cs_name FROM class_sections WHERE cs_id = ?');
    $stmt->execute([$csId]);
    return (string) ($stmt->fetchColumn() ?: "class #{$csId}");
}

/**
 * Recompute and save the grades of one faculty member's classes (one class
 * when $csId > 0). Runs inside the caller's transaction. Returns the compute
 * results and the period/final grades that moved.
 *
 * @return array{results: array, gradeChanges: array}
 */
function faculty_recompute_class_grades(PDO $pdo, int $facultyId, int $csId, string $currentSchoolYear, float $retentionThreshold, bool $release = false): array
{
    $lockEnrollmentsSql =
        "SELECT e.enrollment_id
           FROM enrollments e
           JOIN class_sections cs ON cs.cs_id = e.cs_id
          WHERE cs.instructor_user_id = ? AND cs.school_year >= ?";
    $lockEnrollmentParams = [$facultyId, $currentSchoolYear];
    if ($csId > 0) {
        $lockEnrollmentsSql .= ' AND e.cs_id = ?';
        $lockEnrollmentParams[] = $csId;
    }
    $lockEnrollmentsSql .= ' FOR UPDATE';
    $lockEnrollments = $pdo->prepare($lockEnrollmentsSql);
    $lockEnrollments->execute($lockEnrollmentParams);
    $lockConfigsSql =
        "SELECT gc.config_id
           FROM grading_configs gc
           JOIN class_sections cs
             ON cs.instructor_user_id = gc.faculty_user_id
            AND cs.course_id = gc.course_id
            AND UPPER(cs.semester) = gc.semester
            AND UPPER(cs.school_year) = gc.school_year
          WHERE gc.faculty_user_id = ? AND cs.school_year >= ?";
    $lockConfigParams = [$facultyId, $currentSchoolYear];
    if ($csId > 0) {
        $lockConfigsSql .= ' AND cs.cs_id = ?';
        $lockConfigParams[] = $csId;
    }
    $lockConfigsSql .= ' FOR UPDATE';
    $lockConfigs = $pdo->prepare($lockConfigsSql);
    $lockConfigs->execute($lockConfigParams);

    $sql = "SELECT e.enrollment_id, e.student_id, e.cs_id,
                   COALESCE(egb.final_percentage, e.final_percentage) AS final_percentage,
                   COALESCE(egb.final_gwa, e.final_gwa) AS final_gwa,
                   e.grade_components_json,
                   a.assessment_id, a.title, a.grading_period, a.grading_category_id,
                   a.weight, a.max_score, a.transmutation_enabled,
                   a.transmutation_minimum_percentage, a.transmutation_maximum_percentage,
                   a.attendance_session_date, a.attendance_session_code,
                   gc.config_id, gc.schema_mode, gc.term_midterm_weight, gc.term_final_weight,
                   gc.component_mode, gc.component_lecture_weight, gc.component_laboratory_weight,
                   gc.midterm_start_date, gc.midterm_end_date,
                   gc.final_start_date, gc.final_end_date,
                   gcat.name AS grading_category_name,
                   gcat.weight AS grading_category_weight,
                   gcp.name AS period_category_name,
                   gcp.weight AS period_category_weight,
                   gcp.grading_period AS period_category_period,
                   gcp.source_kind AS period_category_source_kind,
                   gcp.component AS period_category_component,
                   sc.score_id, sc.score,
                   " . faculty_linked_attendance_sql('e.enrollment_id') . " AS linked_attendance_status,
                   att.attendance_percentage
            FROM enrollments e
            JOIN class_sections cs ON cs.cs_id = e.cs_id
            LEFT JOIN enrollment_grade_breakdowns egb ON egb.enrollment_id = e.enrollment_id
            LEFT JOIN assessments a ON a.cs_id = e.cs_id AND a.status <> 'Archived'
            LEFT JOIN grading_configs gc
                   ON gc.faculty_user_id = cs.instructor_user_id
                  AND gc.course_id = cs.course_id
                  AND gc.semester = UPPER(cs.semester)
                  AND gc.school_year = UPPER(cs.school_year)
            LEFT JOIN grading_categories gcat
                   ON gcat.config_id = gc.config_id
                  AND gcat.category_id = a.grading_category_id
            LEFT JOIN grading_category_period_memberships gcp
                   ON gcp.category_id = a.grading_category_id
                  AND gcp.grading_period = a.grading_period
            LEFT JOIN assessment_scores sc ON sc.assessment_id = a.assessment_id AND sc.student_id = e.student_id
            LEFT JOIN (
                SELECT enrollment_id,
                       AVG(CASE
                           WHEN status IN ('present', 'late', 'excused') THEN 100
                           WHEN status = 'absent' THEN 0
                           ELSE NULL
                       END) AS attendance_percentage
                FROM attendance_records r
                WHERE NOT EXISTS (SELECT 1 FROM attendance_sessions rs WHERE rs.session_id = r.attendance_session_id AND rs.status = 'revoked')
                GROUP BY enrollment_id
            ) att ON att.enrollment_id = e.enrollment_id
            WHERE cs.instructor_user_id = :faculty_id
              AND cs.school_year >= :school_year";
    $params = [':faculty_id' => $facultyId, ':school_year' => $currentSchoolYear];
    if ($csId > 0) {
        $sql .= " AND e.cs_id = :cs_id";
        $params[':cs_id'] = $csId;
    }
    $sql .= " ORDER BY e.enrollment_id, a.assessment_id";
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

    $results = [];
    $gradeChanges = [];
    $grouped = [];
    foreach ($rows as $row) {
        $enrollmentId = (string) $row['enrollment_id'];
            if (!isset($grouped[$enrollmentId])) {
                $grouped[$enrollmentId] = [
                    'enrollmentId' => $enrollmentId,
                    'studentId' => (string) $row['student_id'],
                    'csId' => (int) $row['cs_id'],
                    'configId' => $row['config_id'] !== null ? (int) $row['config_id'] : null,
                    'schemaMode' => $row['schema_mode'] !== null ? (string) $row['schema_mode'] : 'overall',
                    'componentMode' => $row['component_mode'] !== null ? (string) $row['component_mode'] : 'combined',
                    'componentWeights' => [
                        'lecture' => $row['component_lecture_weight'] !== null ? (float) $row['component_lecture_weight'] : null,
                        'laboratory' => $row['component_laboratory_weight'] !== null ? (float) $row['component_laboratory_weight'] : null,
                    ],
                    'termRatio' => [
                        'midterm' => $row['term_midterm_weight'] !== null ? (float) $row['term_midterm_weight'] : null,
                        'final' => $row['term_final_weight'] !== null ? (float) $row['term_final_weight'] : null,
                    ],
                    'attendanceDateRanges' => [
                        'midterm' => ['startDate' => $row['midterm_start_date'], 'endDate' => $row['midterm_end_date']],
                        'final' => ['startDate' => $row['final_start_date'], 'endDate' => $row['final_end_date']],
                    ],
                    'persistedPercentage' => $row['final_percentage'] !== null ? (float) $row['final_percentage'] : null,
                    'persistedGwa' => $row['final_gwa'] !== null ? (float) $row['final_gwa'] : null,
                    'persistedBreakdown' => $row['grade_components_json'] !== null
                        ? json_decode((string) $row['grade_components_json'], true)
                        : null,
                    'attendancePercentage' => $row['attendance_percentage'] !== null
                        ? (float) $row['attendance_percentage'] : null,
                    'assessments' => [],
                ];
            }
            if ($row['config_id'] !== null
                && ($row['assessment_id'] !== null)
                && ($row['grading_category_id'] === null
                    || $row['grading_category_weight'] === null
                    || ($row['schema_mode'] === 'periods' && $row['period_category_weight'] === null))
            ) {
                throw new FacultyGradingConfigurationException(
                    sprintf(
                        'Assessment #%s does not have a valid category in the authoritative grading configuration.',
                        $row['assessment_id']
                    ),
                    422,
                    'GRADING_ASSESSMENT_CATEGORY_INVALID'
                );
            }
            if ($row['assessment_id'] !== null) {
                $row['_has_score'] = $row['score_id'] !== null;
                $grouped[$enrollmentId]['assessments'][] = $row;
            }
    }
    // The legacy JSON remains the response-compatible write surface;
    // migration 020's trigger refreshes the normalized scalar/category
    // projection atomically.
    // Returns true when the result went to a grade-change draft; a draft writes no per-change grade audit rows.
    $saveComputedGrade = static function (float $percentage, float $gwa, string $retention, array $breakdown, int|string $enrollmentId) use ($pdo, $release): bool {
        return faculty_save_computed_grade($pdo, $percentage, $gwa, $retention, $breakdown, (int) $enrollmentId, $release);
    };
    foreach ($grouped as $group) {
        if ($group['configId'] !== null && $group['schemaMode'] === 'periods') {
            $midterm = faculty_compute_period_result($pdo, $group, 'Midterm');
            $final = faculty_compute_period_result($pdo, $group, 'Final');
            $periodBreakdown = [
                'calculationMode' => 'authoritative_periods',
                'termRatio' => $group['termRatio'],
                'periods' => [
                    'midterm' => $midterm['breakdown'],
                    'final' => $final['breakdown'],
                ],
                'retentionThreshold' => $retentionThreshold,
            ];
            $midtermWeight = (float) ($group['termRatio']['midterm'] ?? 0);
            $finalWeight = (float) ($group['termRatio']['final'] ?? 0);
            $midtermRequired = $midtermWeight > 0.0;
            $finalRequired = $finalWeight > 0.0;
            if (($midtermRequired && $midterm['status'] !== 'computed')
                || ($finalRequired && $final['status'] !== 'computed')) {
                $results[] = [
                    'status' => 'incomplete_period',
                    'enrollmentId' => $group['enrollmentId'],
                    'studentId' => $group['studentId'],
                    'periods' => [
                        'midterm' => $midterm['breakdown'],
                        'final' => $final['breakdown'],
                    ],
                    'breakdown' => $periodBreakdown,
                    'previouslyPersisted' => $group['persistedPercentage'] !== null,
                    'previousPercentage' => $group['persistedPercentage'],
                    'previousGwa' => $group['persistedGwa'],
                ];
                continue;
            }
            $midtermPercentage = $midterm['percentage'] !== null ? (float) $midterm['percentage'] : 0.0;
            $finalPercentage = $final['percentage'] !== null ? (float) $final['percentage'] : 0.0;
            $percentage = faculty_course_grade_percentage(
                $group['componentMode'], $midtermPercentage, $finalPercentage, $midtermWeight, $finalWeight
            );
            $gwa = faculty_percentage_to_gwa($percentage);
            $exactGwa = faculty_percentage_to_gwa_exact($percentage);
            $retention = faculty_course_grade_retention_state($exactGwa, $retentionThreshold);
            if ($retention === null) {
                throw new RuntimeException('Computed course grade did not produce a finite authoritative GWA.');
            }
            $periodBreakdown['percentage'] = $percentage;
            $periodBreakdown['gwa'] = $gwa;
            $periodBreakdown['retentionState'] = $retention;
            if (!$saveComputedGrade($percentage, $gwa, $retention, $periodBreakdown, $group['enrollmentId'])) {
                array_push($gradeChanges, ...faculty_grade_moves($group, $midterm['percentage'], $final['percentage'], $percentage));
            }
            $results[] = [
                'status' => 'computed',
                'enrollmentId' => $group['enrollmentId'],
                'studentId' => $group['studentId'],
                'percentage' => $percentage,
                'gwa' => $gwa,
                'retentionState' => $retention,
                'periods' => [
                    'midterm' => $midterm['breakdown'],
                    'final' => $final['breakdown'],
                ],
                'breakdown' => $periodBreakdown,
            ];
            continue;
        }
        if ($group['configId'] !== null) {
            $categoryTotals = [];
            $missingAssessments = [];
            foreach ($group['assessments'] as $assessment) {
                if (!($assessment['_has_score'] ?? false)) {
                    continue;
                }
                $enabled = filter_var($assessment['transmutation_enabled'], FILTER_VALIDATE_BOOLEAN);
                $effectivePercentage = faculty_effective_assessment_percentage(
                    (float) $assessment['score'],
                    (float) $assessment['max_score'],
                    $enabled,
                    (float) $assessment['transmutation_minimum_percentage'],
                    (float) $assessment['transmutation_maximum_percentage'],
                    $assessment['linked_attendance_status'] !== null
                        ? (string) $assessment['linked_attendance_status'] : null
                );
                if ($effectivePercentage === null) {
                    $missingAssessments[] = [
                        'assessmentId' => (string) $assessment['assessment_id'],
                        'attendanceSessionDate' => $assessment['attendance_session_date'],
                        'attendanceSessionCode' => $assessment['attendance_session_code'],
                    ];
                    continue;
                }
                $categoryId = (string) $assessment['grading_category_id'];
                if (!isset($categoryTotals[$categoryId])) {
                    $categoryTotals[$categoryId] = [
                        'categoryId' => (int) $assessment['grading_category_id'],
                        'name' => $assessment['grading_category_name'],
                        'weight' => (float) $assessment['grading_category_weight'],
                        'earnedPoints' => 0.0, // sum of effective percents
                        'possiblePoints' => 0.0, // item count x 100 -> plain average
                    ];
                }
                $categoryTotals[$categoryId]['earnedPoints'] += $effectivePercentage;
                $categoryTotals[$categoryId]['possiblePoints'] += 100.0;
            }
            if ($missingAssessments !== []) {
                $results[] = [
                    'status' => 'incomplete_attendance',
                    'enrollmentId' => $group['enrollmentId'],
                    'studentId' => $group['studentId'],
                    'missingAssessments' => $missingAssessments,
                ];
                continue;
            }
            if ($categoryTotals === []) {
                continue;
            }
            $percentage = 0.0;
            $categoryBreakdown = [];
            foreach ($categoryTotals as $category) {
                if ($category['possiblePoints'] <= 0) {
                    continue;
                }
                $ratio = $category['earnedPoints'] / $category['possiblePoints'];
                $contribution = $ratio * $category['weight'];
                $percentage += $contribution;
                $categoryBreakdown[] = [
                    'categoryId' => $category['categoryId'],
                    'name' => $category['name'],
                    'earnedPoints' => round($ratio * 100, 4),
                    'possiblePoints' => 100.0,
                    'ratio' => round($ratio, 6),
                    'weight' => round($category['weight'], 4),
                    'contribution' => round($contribution, 4),
                ];
            }
            $percentage = faculty_round_percent($percentage);
            $gwa = faculty_percentage_to_gwa($percentage);
            $exactGwa = faculty_percentage_to_gwa_exact($percentage);
            $retention = faculty_course_grade_retention_state($exactGwa, $retentionThreshold);
            if ($retention === null) {
                throw new RuntimeException('Computed course grade did not produce a finite authoritative GWA.');
            }
            $breakdown = [
                'calculationMode' => 'authoritative_categories',
                'categories' => $categoryBreakdown,
                'retentionThreshold' => $retentionThreshold,
            ];
            if (!$saveComputedGrade($percentage, $gwa, $retention, $breakdown, $group['enrollmentId'])) {
                array_push($gradeChanges, ...faculty_grade_moves($group, null, null, $percentage));
            }
            $results[] = [
                'status' => 'computed',
                'enrollmentId' => $group['enrollmentId'],
                'studentId' => $group['studentId'],
                'percentage' => $percentage,
                'gwa' => $gwa,
                'retentionState' => $retention,
                'breakdown' => $breakdown,
            ];
            continue;
        }

        // Every class needs saved grade weights; there is no fallback
        // computation. Existing persisted grades are left unchanged.
        $results[] = [
            'status' => 'weights_required',
            'enrollmentId' => $group['enrollmentId'],
            'studentId' => $group['studentId'],
            'message' => 'Grade weights have not been set up for this course. Set them up in the Grade Weights editor, then recompute.',
        ];
    }
    return ['results' => $results, 'gradeChanges' => $gradeChanges];
}

/**
 * Keep stored grades in step after a change that moves them (assessment delete,
 * grade-weight save, revived enrollment). Runs in the caller's transaction; a
 * SAVEPOINT means a setup that cannot be computed yet never blocks the change.
 */
function faculty_recompute_after_change(PDO $pdo, array $config, array $authCtx, array $csIds): void
{
    if ($csIds === []) {
        return;
    }
    try {
        $pdo->exec('SAVEPOINT grade_recompute_after_change');
        $currentSchoolYear = academic_current_school_year($pdo);
        $retentionThreshold = remedial_attempts_course_grade_threshold($pdo);
        foreach (array_unique(array_map('intval', $csIds)) as $csId) {
            $computed = faculty_recompute_class_grades($pdo, (int) $authCtx['user_id'], $csId, $currentSchoolYear, $retentionThreshold);
            if ($computed['gradeChanges'] === []) {
                continue;
            }
            $results = $computed['results'];
            $computedCount = count(array_filter($results, static fn(array $result): bool => ($result['status'] ?? '') === 'computed'));
            $gradeChanges = faculty_audit_label_changes($pdo, $computed['gradeChanges']);
            audit_record_action(
                $pdo, $config, $authCtx, 'grading', 'grades_recomputed', 'class_section', (string) $csId,
                sprintf('Recomputed grades in %s: %d grade(s) changed.', faculty_audit_class_label($pdo, $csId), count($gradeChanges)),
                ['scope_cs_id' => $csId, 'after' => [
                    'computed' => $computedCount, 'total' => count($results), 'gradeChanges' => $gradeChanges,
                ]]
            );
        }
        $pdo->exec('RELEASE SAVEPOINT grade_recompute_after_change');
    } catch (\Throwable $e) {
        $pdo->exec('ROLLBACK TO SAVEPOINT grade_recompute_after_change');
        error_log('Faculty recompute after change skipped: ' . sanitize_for_log($e));
    }
}

function handle_faculty_grades_compute(): void
{
    $pdo = null;
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        attendance_sessions_end_overdue($pdo, $config, attendance_session_request_context());
        $body = request_body();
        $data = $body['has_body'] ? $body['data'] : [];
        $classRef = $data['classId'] ?? '';
        // Preview: the same computation, rolled back instead of saved (no grade,
        // notification or audit changes). Used by the grading matrix.
        $preview = ($data['preview'] ?? false) === true;
        $csId = $classRef !== '' ? faculty_owned_class_id($pdo, (int) $authCtx['user_id'], $classRef) : 0;
        if ($classRef !== '' && $csId <= 0) {
            safe_error_response('Class is not assigned to this faculty member.', 403);
            return;
        }
        if ($preview && $csId <= 0) {
            safe_error_response('A class is required for a grade preview.', 422);
            return;
        }
        if ($csId > 0 && academic_class_section_is_past($pdo, $csId)) {
            safe_error_response(academic_view_only_message($pdo, $csId), 409);
            return;
        }
        // Without a classId, past school-year classes are never recomputed.
        $currentSchoolYear = academic_current_school_year($pdo);

        $retentionThreshold = remedial_attempts_course_grade_threshold($pdo);

        $pdo->beginTransaction();
        $computed = faculty_recompute_class_grades($pdo, (int) $authCtx['user_id'], $csId, $currentSchoolYear, $retentionThreshold);
        $results = $computed['results'];
        if ($preview) {
            $pdo->rollBack();
            json_response(['status' => 'ok', 'message' => 'Grade preview computed; nothing was saved.', 'preview' => true, 'results' => $results], 200);
            return;
        }
        $computedCount = count(array_filter($results, static fn(array $result): bool => ($result['status'] ?? '') === 'computed'));
        // No row when no grade changed (audit contract 5.4).
        if ($computed['gradeChanges'] !== []) {
            $gradeChanges = faculty_audit_label_changes($pdo, $computed['gradeChanges']);
            $where = $csId > 0 ? faculty_audit_class_label($pdo, $csId) : 'all classes';
            audit_record_action(
                $pdo, $config, $authCtx, 'grading', 'grades_recomputed',
                $csId > 0 ? 'class_section' : 'faculty_classes', $csId > 0 ? (string) $csId : (string) $authCtx['user_id'],
                sprintf('Recomputed grades in %s: %d grade(s) changed.', $where, count($gradeChanges)),
                ['scope_cs_id' => $csId > 0 ? $csId : null, 'after' => [
                    'computed' => $computedCount, 'total' => count($results), 'gradeChanges' => $gradeChanges,
                ]]
            );
        }
        $pdo->commit();
        json_response([
            'status' => 'ok',
            'message' => 'Grades computed and persisted successfully.',
            'results' => $results,
        ], 200);
    } catch (FacultyGradingConfigurationException $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) {
            $pdo->rollBack();
        }
        faculty_grading_configuration_error($e);
    } catch (\Throwable $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        error_log('Faculty grades compute error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function faculty_attendance_error_response(string $message, int $statusCode, string $code): void
{
    emit_response(build_error_response($message, $statusCode, $code));
}

function faculty_attendance_query_value(array $query, string $field): ?string
{
    if (!array_key_exists($field, $query) || !is_scalar($query[$field])) {
        return null;
    }

    $value = trim((string) $query[$field]);
    return $value === '' ? null : $value;
}

function faculty_attendance_positive_int(mixed $value): ?int
{
    if (is_int($value) && $value > 0) {
        return $value;
    }
    if (is_string($value) && ctype_digit($value) && (int) $value > 0) {
        return (int) $value;
    }
    if (is_float($value) && is_finite($value) && $value > 0 && floor($value) === $value) {
        return (int) $value;
    }
    return null;
}

function faculty_attendance_validate_date(string $value, array $config, string $field = 'date', bool $allowFuture = false): string
{
    $date = DateTimeImmutable::createFromFormat('!Y-m-d', $value, new DateTimeZone('UTC'));
    $errors = DateTimeImmutable::getLastErrors();
    if (!$date
        || ($errors !== false && ($errors['warning_count'] > 0 || $errors['error_count'] > 0))
        || $date->format('Y-m-d') !== $value
    ) {
        throw new ValidationException([[
            'field' => $field,
            'message' => 'Worksheet date must be a valid YYYY-MM-DD date.',
        ]]);
    }

    $today = app_local_date($config, new DateTimeImmutable('now', new DateTimeZone('UTC')));
    if (!$allowFuture && $value > $today) {
        throw new ValidationException([[
            'field' => $field,
            'message' => 'Worksheet date cannot be in the future.',
        ]]);
    }

    return $value;
}

function faculty_attendance_session_payload(?array $session): ?array
{
    if ($session === null) {
        return null;
    }

    return [
        'sessionId' => (string) $session['session_id'],
        'classId' => (string) $session['cs_id'],
        'sessionDate' => $session['session_date'],
        'sessionCode' => $session['session_code'],
        'room' => $session['room'],
        'status' => $session['status'],
        'startedAt' => attendance_session_timestamp($session['started_at']),
        'endedAt' => attendance_session_timestamp($session['ended_at']),
        'createdByRole' => $session['created_by_role'] ?? null,
        'autoSession' => ($session['auto_slot'] ?? null) !== null,
        'geofenceLatitude' => $session['geofence_latitude'] !== null ? (float) $session['geofence_latitude'] : null,
        'geofenceLongitude' => $session['geofence_longitude'] !== null ? (float) $session['geofence_longitude'] : null,
        'geofenceEnabled' => (bool) $session['geofence_enabled'],
        'geofenceRadiusMeters' => $session['geofence_radius_meters'] !== null ? (float) $session['geofence_radius_meters'] : null,
        'biometricRequired' => (bool) $session['biometric_required'],
        'openingTime' => $session['opening_time'] !== null ? substr((string) $session['opening_time'], 0, 5) : null,
        'presentCutoff' => $session['present_cutoff_time'] !== null ? substr((string) $session['present_cutoff_time'], 0, 5) : null,
        'lateCutoff' => $session['late_cutoff_time'] !== null ? substr((string) $session['late_cutoff_time'], 0, 5) : null,
        'classEndTime' => isset($session['class_end_time']) ? substr((string) $session['class_end_time'], 0, 5) : null,
        'timingConfigured' => $session['opening_time'] !== null && $session['present_cutoff_time'] !== null && $session['late_cutoff_time'] !== null,
        ...attendance_session_next_day_flags($session),
        'revokedAt' => attendance_session_timestamp($session['revoked_at'] ?? null),
        'revocationReason' => $session['revocation_reason'] ?? null,
    ];
}

function faculty_attendance_record_payload(array $row): array
{
    return [
        'id' => $row['record_id'] !== null ? (string) $row['record_id'] : null,
        'enrollmentId' => (string) $row['enrollment_id'],
        'studentId' => (string) $row['student_id'],
        'studentNumber' => $row['student_number'],
        'studentName' => trim(implode(' ', array_filter([
            $row['first_name'] ?? null,
            $row['middle_name'] ?? null,
            $row['last_name'] ?? null,
        ], static fn(mixed $part): bool => $part !== null && trim((string) $part) !== ''))),
        'firstName' => $row['first_name'] ?? null,
        'middleName' => $row['middle_name'] ?? null,
        'lastName' => $row['last_name'] ?? null,
        'suffix' => $row['name_suffix'] ?? null,
        'yearLevel' => isset($row['year_level']) ? (int) $row['year_level'] : 1,
        'date' => $row['session_date'],
        'sessionCode' => $row['session_code'],
        'attendanceSessionId' => $row['attendance_session_id'] !== null ? (string) $row['attendance_session_id'] : null,
        'status' => $row['status'],
        'verificationMethod' => $row['verification_method'],
        'timeRecorded' => attendance_session_timestamp($row['time_recorded']),
        'overrideReason' => $row['override_reason'],
        'overrideAt' => attendance_session_timestamp($row['override_at']),
    ];
}

function handle_faculty_attendance_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        attendance_sessions_end_overdue($pdo, $config, attendance_session_request_context());
        $query = is_array($_GET ?? null) ? $_GET : [];
        $hasWorksheetQuery = array_key_exists('csId', $query)
            || array_key_exists('date', $query)
            || array_key_exists('sessionId', $query);

        if (!$hasWorksheetQuery) {
            $stmt = $pdo->prepare(
                "SELECT r.record_id, r.attendance_session_id, r.session_date, r.session_code, r.status, r.verification_method,
                        r.override_reason, r.override_at, s.student_id, s.student_number,
                        cs.cs_id, cs.cs_name, c.course_code
                 FROM attendance_records r
                 JOIN enrollments e ON e.enrollment_id = r.enrollment_id
                 JOIN students s ON s.student_id = e.student_id
                 JOIN class_sections cs ON cs.cs_id = e.cs_id
                 JOIN courses c ON c.course_id = cs.course_id
                 WHERE cs.instructor_user_id = ?
                   AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
                   AND NOT EXISTS (SELECT 1 FROM attendance_sessions rs WHERE rs.session_id = r.attendance_session_id AND rs.status = 'revoked')
                 ORDER BY r.session_date DESC, r.record_id DESC"
            );
            $stmt->execute([$authCtx['user_id']]);
            $records = array_map(static fn(array $row): array => [
                'id' => (string) $row['record_id'],
                'attendanceSessionId' => $row['attendance_session_id'] !== null ? (string) $row['attendance_session_id'] : null,
                'studentId' => (string) $row['student_id'],
                'studentNumber' => $row['student_number'],
                'date' => $row['session_date'],
                'sessionCode' => $row['session_code'],
                'subjectCode' => $row['course_code'],
                'classId' => (string) $row['cs_id'],
                'className' => $row['cs_name'],
                'status' => $row['status'],
                'verificationMethod' => $row['verification_method'],
                'overrideReason' => $row['override_reason'],
                'overrideAt' => attendance_session_timestamp($row['override_at']),
            ], $stmt->fetchAll(PDO::FETCH_ASSOC));
            json_response([
                'status' => 'ok',
                'records' => $records,
            ], 200);
            return;
        }

        $csId = faculty_attendance_positive_int(faculty_attendance_query_value($query, 'csId'));
        $dateValue = faculty_attendance_query_value($query, 'date');
        if ($csId === null || $dateValue === null) {
            faculty_attendance_error_response('csId and date are required for a worksheet read.', 422, 'VALIDATION_ERROR');
            return;
        }
        $worksheetDate = faculty_attendance_validate_date($dateValue, $config, 'date', true);
        $sessionId = faculty_attendance_positive_int(faculty_attendance_query_value($query, 'sessionId'));
        if (array_key_exists('sessionId', $query) && $sessionId === null) {
            faculty_attendance_error_response('sessionId must be a positive integer when supplied.', 422, 'VALIDATION_ERROR');
            return;
        }

        $classStmt = $pdo->prepare(
            "SELECT cs.cs_id, cs.cs_name, cs.course_id, cs.block, cs.semester, cs.school_year, cs.status,
                    c.course_code, c.name AS course_name, c.units
             FROM class_sections cs
             JOIN courses c ON c.course_id = cs.course_id
             WHERE cs.cs_id = ? AND cs.instructor_user_id = ? AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')"
        );
        $classStmt->execute([$csId, $authCtx['user_id']]);
        $class = $classStmt->fetch(PDO::FETCH_ASSOC);
        if (!is_array($class)) {
            faculty_attendance_error_response('Class section is not assigned to this Faculty member.', 403, 'FACULTY_SECTION_ACCESS_DENIED');
            return;
        }

        $sessionStmt = $pdo->prepare(
            "SELECT session_id, cs_id, session_date, session_code, room, status, started_at, ended_at,
                    geofence_enabled, geofence_latitude, geofence_longitude, geofence_radius_meters, biometric_required, created_by_role, auto_slot,
                    opening_time, present_cutoff_time, late_cutoff_time, class_end_time, revoked_at,
                    revocation_reason
             FROM attendance_sessions
             WHERE cs_id = ? AND session_date = ?
             ORDER BY started_at ASC, session_id ASC"
        );
        $sessionStmt->execute([$csId, $worksheetDate]);
        $matchingSessions = $sessionStmt->fetchAll(PDO::FETCH_ASSOC);
        $selectedSession = null;
        if ($sessionId !== null) {
            foreach ($matchingSessions as $matchingSession) {
                if ((int) $matchingSession['session_id'] === $sessionId) {
                    $selectedSession = $matchingSession;
                    break;
                }
            }
            if ($selectedSession === null) {
                faculty_attendance_error_response('Attendance session was not found for this class and date.', 404, 'ATTENDANCE_SESSION_NOT_FOUND');
                return;
            }
        } elseif (count($matchingSessions) === 1) {
            // A single session is unambiguous and remains compatible with the
            // previous response shape. Multiple sessions are never collapsed.
            $selectedSession = $matchingSessions[0];
        }

        if ($selectedSession !== null) {
            $rosterStmt = $pdo->prepare(
                "SELECT e.enrollment_id, s.student_id, s.student_number, s.first_name, s.middle_name, s.last_name,
                        COALESCE(pi.name_suffix, s.name_suffix) AS name_suffix, s.year_level,
                        r.record_id, r.session_date, r.session_code, r.attendance_session_id, r.status,
                        r.verification_method, r.time_recorded, r.override_reason, r.override_at
                 FROM enrollments e
                 JOIN students s ON s.student_id = e.student_id
                 LEFT JOIN person_identities pi ON pi.person_id = s.person_id
                 LEFT JOIN LATERAL (
                     SELECT r.record_id, r.session_date, r.session_code, r.attendance_session_id, r.status,
                            r.verification_method, r.time_recorded, r.override_reason, r.override_at
                     FROM attendance_records r
                     WHERE r.enrollment_id = e.enrollment_id
                       AND r.session_date = ?
                       AND (r.attendance_session_id = ? OR r.attendance_session_id IS NULL)
                     ORDER BY CASE WHEN r.attendance_session_id = ? THEN 0 ELSE 1 END, r.record_id DESC
                     LIMIT 1
                 ) r ON TRUE
                 WHERE e.cs_id = ? AND LOWER(e.status) = 'active'
                 ORDER BY s.last_name, s.first_name, e.enrollment_id"
            );
            $rosterStmt->execute([$worksheetDate, (int) $selectedSession['session_id'], (int) $selectedSession['session_id'], $csId]);
        } else {
            $rosterStmt = $pdo->prepare(
                "SELECT e.enrollment_id, s.student_id, s.student_number, s.first_name, s.middle_name, s.last_name,
                        COALESCE(pi.name_suffix, s.name_suffix) AS name_suffix, s.year_level,
                        r.record_id, r.session_date, r.session_code, r.attendance_session_id, r.status,
                        r.verification_method, r.time_recorded, r.override_reason, r.override_at
                 FROM enrollments e
                 JOIN students s ON s.student_id = e.student_id
                 LEFT JOIN person_identities pi ON pi.person_id = s.person_id
                 LEFT JOIN LATERAL (
                     SELECT r.record_id, r.session_date, r.session_code, r.attendance_session_id, r.status,
                            r.verification_method, r.time_recorded, r.override_reason, r.override_at
                     FROM attendance_records r
                     WHERE r.enrollment_id = e.enrollment_id AND r.session_date = ?
                     ORDER BY r.record_id DESC
                     LIMIT 1
                 ) r ON TRUE
                 WHERE e.cs_id = ? AND LOWER(e.status) = 'active'
                 ORDER BY s.last_name, s.first_name, e.enrollment_id"
            );
            $rosterStmt->execute([$worksheetDate, $csId]);
        }

        $roster = array_map(
            static function (array $row) use ($worksheetDate): array {
                if ($row['session_date'] === null) {
                    $row['session_date'] = $worksheetDate;
                }
                return faculty_attendance_record_payload($row);
            },
            $rosterStmt->fetchAll(PDO::FETCH_ASSOC)
        );
        $pendingStmt = $pdo->prepare("SELECT * FROM attendance_sessions WHERE cs_id = ? ORDER BY session_date, opening_time, session_id");
        $pendingStmt->execute([$csId]);
        $managedSessions = array_map('faculty_attendance_session_payload', $pendingStmt->fetchAll(PDO::FETCH_ASSOC));
        $pendingSessions = array_values(array_filter($managedSessions, static fn(array $session): bool => in_array($session['status'], ['scheduled', 'active'], true)));
        json_response([
            'status' => 'ok',
            'worksheet' => [
                'classSection' => [
                    'id' => (string) $class['cs_id'],
                    'name' => $class['cs_name'],
                    'block' => $class['block'],
                    'semester' => $class['semester'],
                    'schoolYear' => $class['school_year'],
                    'status' => $class['status'],
                ],
                'course' => [
                    'id' => (int) $class['course_id'],
                    'code' => $class['course_code'],
                    'name' => $class['course_name'],
                    'units' => (float) $class['units'],
                ],
                'date' => $worksheetDate,
                'attendanceSession' => $selectedSession !== null
                    ? faculty_attendance_session_payload($selectedSession)
                    : null,
                'pendingSessions' => $pendingSessions,
                'managedSessions' => $managedSessions,
                'attendanceSessions' => array_map(
                    static fn(array $matchingSession): array => faculty_attendance_session_payload($matchingSession),
                    $matchingSessions
                ),
                'roster' => $roster,
            ],
        ], 200);
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (\Throwable $e) {
        error_log('Faculty attendance get error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

/** X31: whole-term attendance of one of the Faculty's own classes. */
function handle_faculty_attendance_sheet_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $csId = faculty_attendance_positive_int(faculty_attendance_query_value(is_array($_GET ?? null) ? $_GET : [], 'csId'));
        if ($csId === null) {
            faculty_attendance_error_response('csId is required.', 422, 'VALIDATION_ERROR');
            return;
        }
        $sheet = attendance_sheet_payload($pdo, $csId, (int) $authCtx['user_id']);
        if ($sheet === null) {
            faculty_attendance_error_response('Class section is not assigned to this Faculty member.', 403, 'FACULTY_SECTION_ACCESS_DENIED');
            return;
        }
        json_response(['status' => 'ok', 'sheet' => $sheet], 200);
    } catch (\Throwable $e) {
        error_log('Faculty attendance sheet error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

/** Non-revoked attendance sessions for one of the Faculty's own classes (live linkage selector). */
function handle_faculty_attendance_sessions_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $csId = faculty_attendance_positive_int(faculty_attendance_query_value(is_array($_GET ?? null) ? $_GET : [], 'csId'));
        if ($csId === null) {
            faculty_attendance_error_response('csId is required.', 422, 'VALIDATION_ERROR');
            return;
        }
        $classStmt = $pdo->prepare(
            "SELECT cs_id
               FROM class_sections
              WHERE cs_id = ?
                AND instructor_user_id = ?
                AND (archive_reason IS NULL OR archive_reason = 'finished')"
        );
        $classStmt->execute([$csId, $authCtx['user_id']]);
        if (!$classStmt->fetchColumn()) {
            faculty_attendance_error_response('Class section is not assigned to this Faculty member.', 403, 'FACULTY_SECTION_ACCESS_DENIED');
            return;
        }
        attendance_sessions_end_overdue($pdo, $config, attendance_session_request_context());
        $stmt = $pdo->prepare(
            "SELECT session_id, cs_id, session_date, session_code, status, opening_time, class_end_time
               FROM attendance_sessions
              WHERE cs_id = ? AND status <> 'revoked'
              ORDER BY session_date DESC, started_at DESC, session_id DESC"
        );
        $stmt->execute([$csId]);
        $sessions = array_map(
            static fn(array $row): array => [
                'sessionId' => (string) $row['session_id'],
                'classId' => (string) $row['cs_id'],
                'date' => (string) $row['session_date'],
                'sessionCode' => (string) $row['session_code'],
                'status' => (string) $row['status'],
                'openingTime' => $row['opening_time'] !== null ? (string) $row['opening_time'] : null,
                'classEndTime' => $row['class_end_time'] !== null ? (string) $row['class_end_time'] : null,
            ],
            $stmt->fetchAll(PDO::FETCH_ASSOC)
        );
        json_response(['status' => 'ok', 'sessions' => $sessions], 200);
    } catch (\Throwable $e) {
        error_log('Faculty attendance sessions error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_attendance_session_create(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];

    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        attendance_sessions_end_overdue($pdo, $config, attendance_session_request_context());
        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }
        $data = $body['data'];
        $requestedCsId = faculty_attendance_positive_int($data['csId'] ?? ($data['classSectionId'] ?? null));
        $subjectCode = strtoupper(trim((string) ($data['subjectCode'] ?? '')));
        $today = app_local_date($config, attendance_session_now_utc());
        $sessionDate = trim((string) ($data['sessionDate'] ?? ($data['date'] ?? $today)));
        $sessionDate = attendance_session_creation_date($sessionDate, $config);
        $classStmt = $pdo->prepare(
            "SELECT cs.cs_id, cs.secretary_user_id
               FROM class_sections cs
               JOIN courses c ON c.course_id = cs.course_id
              WHERE cs.instructor_user_id = ?
                AND (cs.cs_id = ? OR (? <> '' AND UPPER(c.course_code) = ?))
                AND LOWER(cs.status) = 'active'
              ORDER BY cs.cs_id LIMIT 1"
        );
        $classStmt->execute([$authCtx['user_id'], $requestedCsId ?? 0, $subjectCode, $subjectCode]);
        $class = $classStmt->fetch(PDO::FETCH_ASSOC);
        if (!is_array($class)) {
            safe_error_response('Class section is not assigned to this faculty member.', 403);
            return;
        }
        $csId = (int) $class['cs_id'];
        if (academic_class_section_is_past($pdo, $csId)) {
            safe_error_response(academic_view_only_message($pdo, $csId), 409);
            return;
        }
        if (grade_change_open_batch($pdo, $csId) !== null) { // GRD-004 Q12
            safe_error_response('Sessions cannot be started during a grade change.', 409);
            return;
        }
        [$openingTime, $presentCutoff, $lateCutoff] = attendance_session_timing_from_request($data);
        $classEndTime = attendance_session_class_end_time_from_request($data, $openingTime, $lateCutoff, $sessionDate, $config);
        $room = array_key_exists('room', $data) && trim((string) $data['room']) !== ''
            ? validate_required_string($data, 'room', 1, 255)
            : null;
        attendance_session_require_room($pdo, $room);
        $biometricRequired = attendance_session_request_bool($data, 'biometricRequired', false);
        attendance_session_require_timing_for_biometric(
            $biometricRequired,
            $openingTime,
            $presentCutoff,
            $lateCutoff
        );
        $geofenceEnabled = attendance_session_request_bool($data, 'geofenceEnabled', false);
        $latitude = attendance_session_request_float($data, 'geofenceLatitude', -90, 90);
        $longitude = attendance_session_request_float($data, 'geofenceLongitude', -180, 180);
        $radius = attendance_session_request_float($data, 'geofenceRadiusMeters', ATTENDANCE_GEOFENCE_RADIUS_MIN_METERS, ATTENDANCE_GEOFENCE_RADIUS_MAX_METERS);
        if (($latitude === null) !== ($longitude === null)) {
            throw new ValidationException([['field' => 'geofenceLatitude', 'message' => 'Geofence latitude and longitude must be provided together.']]);
        }
        if ($geofenceEnabled && $latitude === null) {
            throw new ValidationException([['field' => 'geofenceLatitude', 'message' => 'A geofenced session requires the session location (latitude and longitude).']]);
        }
        if ($geofenceEnabled && $radius === null) {
            $radius = 100.0;
        }
        $sessionCode = trim((string) ($data['sessionCode'] ?? ''));
        if ($sessionCode === '') {
            $sessionCode = attendance_session_code($csId, $sessionDate);
        }
        if (strlen($sessionCode) > 100) {
            throw new ValidationException([['field' => 'sessionCode', 'message' => 'Session code must not exceed 100 characters.']]);
        }
        $now = attendance_session_now_utc();
        $nowSql = $now->format('Y-m-d H:i:s.u');

        $pdo->beginTransaction();
        try {
            $lock = $pdo->prepare("SELECT cs_id, secretary_user_id, meetings_recorded, lec_room, lab_room FROM class_sections WHERE cs_id = ? AND instructor_user_id = ? AND LOWER(status) = 'active' FOR UPDATE");
            $lock->execute([$csId, $authCtx['user_id']]);
            $lockedClass = $lock->fetch(PDO::FETCH_ASSOC);
            if (!is_array($lockedClass)) {
                $pdo->rollBack();
                safe_error_response('Class section is not assigned to this Faculty member.', 403);
                return;
            }
            attendance_session_validate_selected_meeting_day($pdo, $lockedClass, $sessionDate, $data['meetingDay'] ?? null);
            $conflict = attendance_session_booking_conflict($pdo, $csId, $sessionDate, $openingTime, $classEndTime);
            if ($conflict !== null) {
                $pdo->rollBack();
                safe_error_response($conflict, 409);
                return;
            }
            $overlaps = attendance_session_overlap_gate($pdo, $data, $csId, $sessionDate, $openingTime, $classEndTime, $room, false);
            $creationStatus = attendance_session_creation_status($sessionDate, $openingTime, $config);
            $secretaryUserId = $lockedClass['secretary_user_id'] !== null
                ? (int) $lockedClass['secretary_user_id']
                : (int) $authCtx['user_id'];
            $insert = $pdo->prepare(
                "INSERT INTO attendance_sessions (
                    cs_id, secretary_user_id, owner_user_id, session_date, session_code, room,
                    started_at, status, geofence_enabled, geofence_latitude, geofence_longitude,
                    geofence_radius_meters, biometric_required, opening_time, present_cutoff_time,
                    late_cutoff_time, class_end_time, created_at, updated_at, created_by_role
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'faculty')
                 RETURNING session_id"
            );
            $insert->execute([
                $csId, $secretaryUserId, $authCtx['user_id'], $sessionDate, $sessionCode, $room,
                $nowSql, $creationStatus, $geofenceEnabled ? 1 : 0, $latitude, $longitude, $radius, $biometricRequired ? 1 : 0,
                $openingTime, $presentCutoff, $lateCutoff, $classEndTime, $nowSql, $nowSql,
            ]);
            $sessionId = (int) $insert->fetchColumn();
            attendance_session_record_audit(
                $pdo, $config, $authCtx, $context, 'attendance_session_started', $sessionId, $csId,
                'Created attendance session for ' . audit_class_label($pdo, $csId) . " on {$sessionDate}.", null, null,
                ['session_id' => $sessionId, 'cs_id' => $csId, 'session_date' => $sessionDate, 'status' => $creationStatus, 'opening_time' => $openingTime, 'present_cutoff_time' => $presentCutoff, 'late_cutoff_time' => $lateCutoff, 'class_end_time' => $classEndTime]
            );
            attendance_session_save_class_grace($pdo, $config, $authCtx, $context, $sessionId, $csId, $openingTime, $presentCutoff, $lateCutoff);
            attendance_session_overlap_confirmed($pdo, $config, $authCtx, $context, $sessionId, $csId, $sessionDate, $openingTime, $classEndTime, $room, $overlaps);
            $pdo->commit();
        } catch (PDOException $e) {
            if ($pdo->inTransaction()) { $pdo->rollBack(); }
            if (($e->errorInfo[0] ?? (string) $e->getCode()) === '23505') {
                safe_error_response('An active attendance session or duplicate session code already exists for this class section.', 409);
                return;
            }
            throw $e;
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) { $pdo->rollBack(); }
            throw $e;
        }

        $session = attendance_session_fetch_for_manager($pdo, (int) $authCtx['user_id'], 'faculty', $sessionId);
        json_response(['status' => 'ok', 'session' => attendance_session_map($session ?? [], true)], 201);
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (AttendanceSessionException $e) {
        attendance_session_exception_response($e);
    } catch (\Throwable $e) {
        error_log('Faculty attendance session create error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_attendance_session_update(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $context = attendance_session_request_context();
        attendance_sessions_end_overdue($pdo, $config, $context);
        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }
        $session = attendance_session_update($pdo, $config, $authCtx, $context, $body['data'], 'faculty');
        json_response(['status' => 'ok', 'session' => attendance_session_map($session, true)], 200);
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (AttendanceSessionException $e) {
        attendance_session_exception_response($e);
    } catch (Throwable $e) {
        error_log('Faculty attendance session update error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_attendance_session_revoke(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];

    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }
        $sessionId = faculty_attendance_positive_int($body['data']['sessionId'] ?? null);
        $reason = array_key_exists('reason', $body['data']) ? trim((string) $body['data']['reason']) : null;
        if ($sessionId === null) {
            throw new ValidationException([['field' => 'sessionId', 'message' => 'A valid attendance session ID is required.']]);
        }
        if ($reason !== null && strlen($reason) > 500) {
            throw new ValidationException([['field' => 'reason', 'message' => 'Reason must not exceed 500 characters.']]);
        }
        $now = attendance_session_now_utc();
        $nowSql = $now->format('Y-m-d H:i:s.u');
        $pdo->beginTransaction();
        try {
            $session = attendance_session_fetch_for_manager($pdo, (int) $authCtx['user_id'], 'faculty', $sessionId, true);
            if ($session === null) {
                $pdo->rollBack();
                safe_error_response('Attendance session was not found in an assigned class.', 404);
                return;
            }
            if (academic_class_section_is_past($pdo, (int) $session['cs_id'])) {
                $pdo->rollBack();
                safe_error_response(academic_view_only_message($pdo, (int) $session['cs_id']), 409);
                return;
            }
            if (!in_array(strtolower((string) $session['status']), ['active', 'scheduled'], true)) {
                $pdo->rollBack();
                safe_error_response('Attendance session is not active.', 409);
                return;
            }
            $update = $pdo->prepare(
                "UPDATE attendance_sessions
                    SET status = 'revoked', revoked_at = ?, revoked_by_user_id = ?,
                        revocation_reason = ?, updated_at = ?
                  WHERE session_id = ? AND status IN ('active', 'scheduled')"
            );
            $update->execute([$nowSql, $authCtx['user_id'], $reason, $nowSql, $sessionId]);
            attendance_requests_auto_close($pdo, $config, $authCtx, 'Session revoked', $sessionId);
            attendance_session_record_audit(
                $pdo, $config, $authCtx, $context, 'attendance_session_revoked', $sessionId, (int) $session['cs_id'],
                'Revoked attendance session for ' . audit_class_label($pdo, (int) $session['cs_id']) . " on {$session['session_date']}.", $reason,
                ['session_id' => $sessionId, 'status' => $session['status']],
                ['session_id' => $sessionId, 'status' => 'revoked', 'revoked_at' => $nowSql]
            );
            $pdo->commit();
            $session['status'] = 'revoked';
            $session['revoked_at'] = $nowSql;
            $session['revoked_by_user_id'] = $authCtx['user_id'];
            $session['revocation_reason'] = $reason;
            $session['updated_at'] = $nowSql;
            json_response(['status' => 'ok', 'session' => attendance_session_map($session, true)], 200);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) { $pdo->rollBack(); }
            throw $e;
        }
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (Throwable $e) {
        error_log('Faculty attendance session revoke error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_attendance_session_end(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];

    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }
        $sessionId = faculty_attendance_positive_int($body['data']['sessionId'] ?? null);
        if ($sessionId === null) {
            throw new ValidationException([['field' => 'sessionId', 'message' => 'A valid attendance session ID is required.']]);
        }

        $now = attendance_session_now_utc();
        $nowSql = $now->format('Y-m-d H:i:s.u');
        $pdo->beginTransaction();
        try {
            $session = attendance_session_fetch_for_manager($pdo, (int) $authCtx['user_id'], 'faculty', $sessionId, true);
            if ($session === null) {
                $pdo->rollBack();
                safe_error_response('Attendance session was not found in an assigned class.', 404);
                return;
            }
            if (academic_class_section_is_past($pdo, (int) $session['cs_id'])) {
                $pdo->rollBack();
                safe_error_response(academic_view_only_message($pdo, (int) $session['cs_id']), 409);
                return;
            }
            if (strtolower((string) $session['status']) !== 'active') {
                $pdo->rollBack();
                safe_error_response('Attendance session has already concluded.', 409);
                return;
            }
            $update = $pdo->prepare(
                "UPDATE attendance_sessions
                    SET status = 'ended', ended_at = ?, updated_at = ?
                  WHERE session_id = ? AND status = 'active'"
            );
            $update->execute([$nowSql, $nowSql, $sessionId]);
            if ($update->rowCount() !== 1) {
                $pdo->rollBack();
                safe_error_response('Attendance session could not be ended.', 409);
                return;
            }
            $resolvedAbsentCount = attendance_session_resolve_absences($pdo, $sessionId, $now);
            attendance_session_record_audit(
                $pdo, $config, $authCtx, $context, 'attendance_session_ended', $sessionId, (int) $session['cs_id'],
                'Ended attendance session for ' . audit_class_label($pdo, (int) $session['cs_id']) . " on {$session['session_date']}.", null,
                ['session_id' => $sessionId, 'status' => 'active'],
                ['session_id' => $sessionId, 'status' => 'ended', 'ended_at' => $nowSql, 'resolved_absent_count' => $resolvedAbsentCount]
            );
            $pdo->commit();
            $session['status'] = 'ended';
            $session['ended_at'] = $nowSql;
            $session['updated_at'] = $nowSql;
            json_response(['status' => 'ok', 'session' => attendance_session_map($session, true)], 200);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) { $pdo->rollBack(); }
            throw $e;
        }
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (Throwable $e) {
        error_log('Faculty attendance session end error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_excused_requests_list(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        json_response([
            'status' => 'ok',
            'requests' => attendance_excused_requests_rows($pdo, 'cs.instructor_user_id = ?', [(int) $authCtx['user_id']]),
        ], 200);
    } catch (\Throwable $e) {
        error_log('Faculty excused request list error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

/**
 * ATT-006: the section's Faculty approve or reject Secretary attendance requests. Approve takes one
 * `requestId` or a `requestIds` list and applies each request's requested status (a new record, or
 * a correction of the existing one, like a Faculty correction); reject takes one id and an optional
 * note and leaves attendance unchanged.
 */
function handle_faculty_excused_request_decide(): void
{
    $context = attendance_session_request_context();
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $body = request_body();
        $data = $body['has_body'] && is_array($body['data']) ? $body['data'] : [];
        $rawIds = is_array($data['requestIds'] ?? null) ? $data['requestIds'] : [$data['requestId'] ?? null];
        $requestIds = [];
        foreach ($rawIds as $rawId) {
            $id = faculty_attendance_positive_int($rawId);
            if ($id === null) {
                throw new ValidationException([['field' => 'requestId', 'message' => 'A valid attendance request is required.']]);
            }
            $requestIds[$id] = $id;
        }
        $requestIds = array_values($requestIds);
        if ($requestIds === []) {
            throw new ValidationException([['field' => 'requestId', 'message' => 'A valid attendance request is required.']]);
        }
        $decision = validate_enum($data, 'decision', ['approve', 'reject']);
        if ($decision === 'reject' && count($requestIds) > 1) {
            throw new ValidationException([['field' => 'requestIds', 'message' => 'Reject one request at a time.']]);
        }
        $note = validate_optional_string($data, 'note', 1, 500);
        $nowSql = attendance_session_now_utc()->format('Y-m-d H:i:s.u');

        $pdo->beginTransaction();
        try {
            foreach ($requestIds as $requestId) {
                $stmt = $pdo->prepare(
                    "SELECT xr.*, e.cs_id, e.student_id, s.student_number
                       FROM attendance_excused_requests xr
                       JOIN enrollments e ON e.enrollment_id = xr.enrollment_id
                       JOIN students s ON s.student_id = e.student_id
                       JOIN class_sections cs ON cs.cs_id = e.cs_id
                      WHERE xr.request_id = ? AND cs.instructor_user_id = ?
                      FOR UPDATE OF xr"
                );
                $stmt->execute([$requestId, $authCtx['user_id']]);
                $request = $stmt->fetch(PDO::FETCH_ASSOC);
                if ($request === false) {
                    $pdo->rollBack();
                    safe_error_response('Request was not found in an assigned class.', 404);
                    return;
                }
                if ($request['status'] !== 'pending') {
                    $pdo->rollBack();
                    safe_error_response('This request has already been decided.', 409);
                    return;
                }
                if (academic_class_section_is_past($pdo, (int) $request['cs_id']) && !academic_class_section_in_grace($pdo, (int) $request['cs_id'])) { // GRD-004 rule 13: Faculty may decide during the grace
                    $pdo->rollBack();
                    safe_error_response(academic_view_only_message($pdo, (int) $request['cs_id']), 409);
                    return;
                }
                $recordId = null;
                $previousStatus = null;
                if ($decision === 'approve') {
                    if ($request['attendance_session_id'] !== null) {
                        $sessionState = $pdo->prepare('SELECT status FROM attendance_sessions WHERE session_id = ? FOR UPDATE');
                        $sessionState->execute([(int) $request['attendance_session_id']]);
                        $sessionStatus = $sessionState->fetchColumn();
                        if (in_array($sessionStatus, ['scheduled', 'revoked'], true)) {
                            $pdo->rollBack();
                            safe_error_response(
                                $sessionStatus === 'revoked'
                                    ? 'This session was revoked. Its attendance is view-only.'
                                    : 'The session must be open or ended before a request can be approved.',
                                409
                            );
                            return;
                        }
                    }
                    $recordStmt = $pdo->prepare(
                        "SELECT r.record_id, r.status, r.verification_method FROM attendance_records r
                          LEFT JOIN attendance_sessions rs ON rs.session_id = r.attendance_session_id
                          WHERE r.enrollment_id = ? AND r.session_date = ? AND (rs.session_id IS NULL OR rs.status <> 'revoked')
                            AND (r.attendance_session_id = ? OR r.attendance_session_id IS NULL)
                          ORDER BY CASE WHEN r.record_id = ? THEN 0 ELSE 1 END, r.record_id DESC
                          LIMIT 1 FOR UPDATE OF r"
                    );
                    $recordStmt->execute([(int) $request['enrollment_id'], $request['session_date'], $request['attendance_session_id'], (int) ($request['record_id'] ?? 0)]);
                    $record = $recordStmt->fetch(PDO::FETCH_ASSOC);
                    $newStatus = (string) $request['requested_status'];
                    $approvalReason = mb_substr('Secretary request approved' . ($request['reason'] !== '' ? ': ' . $request['reason'] : ''), 0, 500);
                    $previousMethod = null;
                    if ($record !== false) {
                        $recordId = (int) $record['record_id'];
                        $previousStatus = (string) $record['status'];
                        $previousMethod = $record['verification_method'];
                        if ($previousStatus !== $newStatus) {
                            attendance_record_correction_insert($pdo, $recordId, $previousStatus, $newStatus, $approvalReason, (int) $authCtx['user_id'], 'faculty');
                            $pdo->prepare(
                                "UPDATE attendance_records
                                    SET status = ?, verification_method = 'secretary_approved', secretary_user_id = ?, time_recorded = ?,
                                        override_reason = ?, override_by_user_id = ?, override_at = ?
                                  WHERE record_id = ?"
                            )->execute([$newStatus, (int) $request['requested_by_user_id'], $request['requested_at'], $approvalReason, $authCtx['user_id'], $nowSql, $recordId]);
                        }
                    } else {
                        $insert = $pdo->prepare(
                            "INSERT INTO attendance_records
                                (enrollment_id, attendance_session_id, session_date, session_code, status, verification_method,
                                 time_recorded, secretary_user_id, override_reason, override_by_user_id, override_at)
                             VALUES (?, ?, ?, ?, ?, 'secretary_approved', ?, ?, ?, ?, ?) RETURNING record_id"
                        );
                        $insert->execute([
                            (int) $request['enrollment_id'],
                            $request['attendance_session_id'] !== null ? (int) $request['attendance_session_id'] : null,
                            $request['session_date'], $request['session_code'], $newStatus, $request['requested_at'],
                            (int) $request['requested_by_user_id'], $approvalReason, $authCtx['user_id'], $nowSql,
                        ]);
                        $recordId = (int) $insert->fetchColumn();
                    }
                    audit_record_action(
                        $pdo, $config, $authCtx, 'faculty_attendance', 'faculty_attendance_change', 'attendance_record', (string) $recordId,
                        sprintf(
                            'Faculty attendance %s for %s on %s: %s (approved Secretary request).',
                            $record !== false ? 'corrected' : 'recorded',
                            audit_student_label($pdo, (int) $request['student_id']), $request['session_date'], $newStatus
                        ),
                        ['scope_cs_id' => (int) $request['cs_id'], 'reason' => $approvalReason, 'context' => $context,
                         'before' => $record !== false ? ['recordId' => $recordId, 'status' => $previousStatus, 'verificationMethod' => $previousMethod] : null,
                         'after' => ['recordId' => $recordId, 'status' => $newStatus, 'verificationMethod' => 'secretary_approved']]
                    );
                }
                $pdo->prepare(
                    "UPDATE attendance_excused_requests
                        SET status = ?, decided_by_user_id = ?, decided_at = ?, decision_note = ?, record_id = COALESCE(?, record_id)
                      WHERE request_id = ? AND status = 'pending'"
                )->execute([$decision === 'approve' ? 'approved' : 'rejected', $authCtx['user_id'], $nowSql, $note, $recordId, $requestId]);
                attendance_request_event(
                    $pdo, $config, $authCtx, $requestId, $decision === 'approve' ? 'approved' : 'rejected', $note,
                    $decision === 'approve' ? $previousStatus : null, $context
                );
            }
            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) { $pdo->rollBack(); }
            throw $e;
        }
        $rows = [];
        foreach ($requestIds as $requestId) {
            $rows[] = attendance_excused_requests_rows($pdo, 'xr.request_id = ?', [$requestId], 1)[0] ?? null;
        }
        json_response([
            'status' => 'ok',
            'message' => $decision === 'approve' ? 'Request approved; attendance updated.' : 'Request rejected; attendance unchanged.',
            'request' => $rows[0],
            'requests' => $rows,
        ], 200);
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (\Throwable $e) {
        error_log('Faculty attendance request decision error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_attendance_override(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];

    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        attendance_sessions_end_overdue($pdo, $config, attendance_session_request_context());

        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }

        $data = $body['data'];
        if (!is_array($data)) {
            faculty_attendance_error_response('Request body must be a JSON object.', 422, 'VALIDATION_ERROR');
            return;
        }

        $recordId = faculty_attendance_positive_int($data['recordId'] ?? null) ?? 0;
        $csId = faculty_attendance_positive_int($data['csId'] ?? null);
        $enrollmentId = faculty_attendance_positive_int($data['enrollmentId'] ?? null);
        $studentId = faculty_attendance_positive_int($data['studentId'] ?? null);
        $status = $data['status'] ?? null;
        $reason = null;
        if (array_key_exists('reason', $data)) {
            if (!is_string($data['reason'])) {
                faculty_attendance_error_response('Reason must be a string when supplied.', 422, 'VALIDATION_ERROR');
                return;
            }
            $reason = trim($data['reason']);
            if (strlen($reason) > 500) {
                faculty_attendance_error_response('Reason must not exceed 500 characters.', 422, 'VALIDATION_ERROR');
                return;
            }
        }
        if (!is_string($status) || !in_array($status, ['present', 'absent', 'late', 'excused'], true)) {
            faculty_attendance_error_response('Status must be one of: present, absent, late, excused.', 422, 'VALIDATION_ERROR');
            return;
        }

        $rawDate = null;
        if (array_key_exists('sessionDate', $data)) {
            $rawDate = $data['sessionDate'];
        } elseif (array_key_exists('date', $data)) {
            $rawDate = $data['date'];
        }
        if ($rawDate !== null && !is_string($rawDate)) {
            faculty_attendance_error_response('sessionDate must be a YYYY-MM-DD string.', 422, 'VALIDATION_ERROR');
            return;
        }
        $requestedDate = $rawDate !== null ? faculty_attendance_validate_date(trim($rawDate), $config, 'sessionDate') : null;
        $requestedSessionId = null;
        $sessionIdProvided = array_key_exists('sessionId', $data) || array_key_exists('attendanceSessionId', $data);
        $sessionValue = array_key_exists('sessionId', $data)
            ? $data['sessionId']
            : ($data['attendanceSessionId'] ?? null);
        if ($sessionIdProvided) {
            $requestedSessionId = faculty_attendance_positive_int($sessionValue);
            if ($requestedSessionId === null) {
                faculty_attendance_error_response('sessionId must be a positive integer when supplied.', 422, 'VALIDATION_ERROR');
                return;
            }
            if (array_key_exists('sessionId', $data) && array_key_exists('attendanceSessionId', $data)
                && faculty_attendance_positive_int($data['attendanceSessionId']) !== $requestedSessionId
            ) {
                faculty_attendance_error_response('sessionId and attendanceSessionId must identify the same session.', 422, 'VALIDATION_ERROR');
                return;
            }
        }

        $pdo->beginTransaction();
        $target = null;
        $created = false;

        if ($recordId > 0) {
            $recordStmt = $pdo->prepare(
                "SELECT r.record_id, r.enrollment_id, r.session_date, r.session_code, r.attendance_session_id,
                        r.status, r.verification_method, r.time_recorded, r.override_reason, r.override_at,
                        e.student_id, e.cs_id, s.student_number, s.first_name, s.middle_name, s.last_name,
                        cs.cs_name, cs.instructor_user_id, c.course_code
                 FROM attendance_records r
                 JOIN enrollments e ON e.enrollment_id = r.enrollment_id
                 JOIN students s ON s.student_id = e.student_id
                 JOIN class_sections cs ON cs.cs_id = e.cs_id
                 JOIN courses c ON c.course_id = cs.course_id
                 WHERE r.record_id = ?
                 FOR UPDATE"
            );
            $recordStmt->execute([$recordId]);
            $target = $recordStmt->fetch(PDO::FETCH_ASSOC) ?: null;
            if ($target === null) {
                $pdo->rollBack();
                faculty_attendance_error_response('Attendance record was not found.', 404, 'ATTENDANCE_RECORD_NOT_FOUND');
                return;
            }
            if ((int) $target['instructor_user_id'] !== (int) $authCtx['user_id']) {
                $pdo->rollBack();
                faculty_attendance_error_response('Attendance record is not in a class assigned to this Faculty member.', 403, 'FACULTY_SECTION_ACCESS_DENIED');
                return;
            }
            if ($csId !== null && $csId !== (int) $target['cs_id']) {
                $pdo->rollBack();
                faculty_attendance_error_response('Attendance record does not belong to the selected class section.', 422, 'ATTENDANCE_RECORD_MISMATCH');
                return;
            }
            if ($enrollmentId !== null && $enrollmentId !== (int) $target['enrollment_id']) {
                $pdo->rollBack();
                faculty_attendance_error_response('Attendance record does not belong to the selected enrollment.', 422, 'ATTENDANCE_RECORD_MISMATCH');
                return;
            }
            if ($studentId !== null && $studentId !== (int) $target['student_id']) {
                $pdo->rollBack();
                faculty_attendance_error_response('Attendance record does not belong to the selected Student.', 422, 'ATTENDANCE_RECORD_MISMATCH');
                return;
            }
            if ($requestedDate !== null && $requestedDate !== (string) $target['session_date']) {
                $pdo->rollBack();
                faculty_attendance_error_response('Attendance record does not belong to the selected worksheet date.', 422, 'ATTENDANCE_RECORD_MISMATCH');
                return;
            }
            $requestedDate = faculty_attendance_validate_date((string) $target['session_date'], $config, 'sessionDate');
            $csId = (int) $target['cs_id'];
            $enrollmentId = (int) $target['enrollment_id'];
            $studentId = (int) $target['student_id'];
        } else {
            if ($csId === null || $requestedDate === null || ($enrollmentId === null && $studentId === null)) {
                $pdo->rollBack();
                faculty_attendance_error_response('csId, sessionDate, and enrollmentId or studentId are required when creating attendance.', 422, 'VALIDATION_ERROR');
                return;
            }

            $classOwnerStmt = $pdo->prepare(
                'SELECT 1 FROM class_sections WHERE cs_id = ? AND instructor_user_id = ?'
            );
            $classOwnerStmt->execute([$csId, $authCtx['user_id']]);
            if (!$classOwnerStmt->fetchColumn()) {
                $pdo->rollBack();
                faculty_attendance_error_response('Class section is not assigned to this Faculty member.', 403, 'FACULTY_SECTION_ACCESS_DENIED');
                return;
            }

            $enrollmentSql =
                "SELECT e.enrollment_id, e.student_id, e.cs_id, s.student_number, s.first_name, s.middle_name, s.last_name,
                        cs.cs_name, cs.instructor_user_id, c.course_code
                 FROM enrollments e
                 JOIN students s ON s.student_id = e.student_id
                 JOIN class_sections cs ON cs.cs_id = e.cs_id
                 JOIN courses c ON c.course_id = cs.course_id
                 WHERE e.cs_id = ? AND cs.instructor_user_id = ?";
            $enrollmentParams = [$csId, $authCtx['user_id']];
            if ($enrollmentId !== null) {
                $enrollmentSql .= ' AND e.enrollment_id = ?';
                $enrollmentParams[] = $enrollmentId;
            } else {
                $enrollmentSql .= ' AND e.student_id = ?';
                $enrollmentParams[] = $studentId;
            }
            $enrollmentSql .= " AND LOWER(e.status) = 'active' FOR UPDATE";
            $enrollmentStmt = $pdo->prepare($enrollmentSql);
            $enrollmentStmt->execute($enrollmentParams);
            $enrollment = $enrollmentStmt->fetch(PDO::FETCH_ASSOC) ?: null;
            if ($enrollment === null) {
                $pdo->rollBack();
                faculty_attendance_error_response('Student enrollment was not found in the selected class section.', 404, 'ENROLLMENT_NOT_FOUND');
                return;
            }
            if ($studentId !== null && $studentId !== (int) $enrollment['student_id']) {
                $pdo->rollBack();
                faculty_attendance_error_response('The selected Student does not match the enrollment.', 422, 'ENROLLMENT_MISMATCH');
                return;
            }
            $target = array_merge($enrollment, [
                'record_id' => null,
                'session_date' => $requestedDate,
                'session_code' => null,
                'attendance_session_id' => null,
                'status' => null,
                'verification_method' => null,
                'time_recorded' => null,
                'override_reason' => null,
                'override_at' => null,
            ]);

            $existingSql =
                "SELECT r.record_id, r.session_date, r.session_code, r.attendance_session_id, r.status,
                        r.verification_method, r.time_recorded, r.override_reason, r.override_at
                 FROM attendance_records r
                 WHERE r.enrollment_id = ? AND r.session_date = ?";
            $existingParams = [(int) $enrollment['enrollment_id'], $requestedDate];
            if ($requestedSessionId !== null) {
                $existingSql .= ' AND (r.attendance_session_id = ? OR r.attendance_session_id IS NULL)';
                $existingParams[] = $requestedSessionId;
                $existingSql .= ' ORDER BY CASE WHEN r.attendance_session_id = ? THEN 0 ELSE 1 END, r.record_id DESC';
                $existingParams[] = $requestedSessionId;
            } else {
                $existingSql .= ' ORDER BY r.record_id DESC';
            }
            $existingSql .= ' LIMIT 1 FOR UPDATE';
            $existingStmt = $pdo->prepare($existingSql);
            $existingStmt->execute($existingParams);
            $existing = $existingStmt->fetch(PDO::FETCH_ASSOC) ?: null;
            if ($existing !== null) {
                $target = array_merge($target, $existing);
                $recordId = (int) $existing['record_id'];
            }
        }

        if (academic_class_section_is_past($pdo, (int) $csId)) {
            $pdo->rollBack();
            faculty_attendance_error_response(academic_view_only_message($pdo, (int) $csId), 409, 'SCHOOL_YEAR_READ_ONLY');
            return;
        }

        // A new manual mark made while the class has a live session for that
        // date belongs to that session, so a later check-in or End does not
        // add a second record.
        if ($recordId <= 0 && $requestedSessionId === null) {
            $pendingOnly = $pdo->prepare("SELECT EXISTS (SELECT 1 FROM attendance_sessions WHERE cs_id = ? AND session_date = ? AND status = 'scheduled')
                AND NOT EXISTS (SELECT 1 FROM attendance_sessions WHERE cs_id = ? AND session_date = ? AND status = 'active')");
            $pendingOnly->execute([$csId, $requestedDate, $csId, $requestedDate]);
            if (attendance_session_bool($pendingOnly->fetchColumn())) {
                $pdo->rollBack();
                faculty_attendance_error_response('Attendance has not opened for the scheduled session. Choose a session when it opens.', 409, 'attendance_not_open');
                return;
            }
        }
        if ($target['record_id'] === null && $requestedSessionId === null) {
            $liveSessionStmt = $pdo->prepare(
                "SELECT session_id FROM attendance_sessions
                  WHERE cs_id = ? AND session_date = ? AND status = 'active'
                  ORDER BY session_id DESC LIMIT 1"
            );
            $liveSessionStmt->execute([(int) $csId, $requestedDate]);
            $liveSessionId = $liveSessionStmt->fetchColumn();
            if ($liveSessionId !== false) {
                $requestedSessionId = (int) $liveSessionId;
            }
        }

        if ($requestedSessionId !== null) {
            $sessionStmt = $pdo->prepare(
                "SELECT session_id, cs_id, session_date, session_code, status, opening_time
                 FROM attendance_sessions
                 WHERE session_id = ? AND cs_id = ? AND session_date = ?"
            );
            $sessionStmt->execute([$requestedSessionId, $csId, $requestedDate]);
            $requestedSession = $sessionStmt->fetch(PDO::FETCH_ASSOC) ?: null;
            if ($requestedSession === null) {
                $pdo->rollBack();
                faculty_attendance_error_response('Attendance session does not belong to the selected class and date.', 422, 'ATTENDANCE_SESSION_MISMATCH');
                return;
            }
            if ($requestedSession['status'] === 'scheduled') {
                $pdo->rollBack();
                faculty_attendance_error_response('Attendance has not opened for this scheduled session.', 409, 'attendance_not_open');
                return;
            }
            if ($target['record_id'] !== null
                && $target['attendance_session_id'] !== null
                && (int) $target['attendance_session_id'] !== $requestedSessionId
            ) {
                $pdo->rollBack();
                faculty_attendance_error_response('Existing attendance session linkage cannot be reassigned.', 409, 'ATTENDANCE_SESSION_MISMATCH');
                return;
            }
        }

        $linkedSessionId = $target['attendance_session_id'] ?? $requestedSessionId;
        if ($linkedSessionId !== null) {
            $revokedStmt = $pdo->prepare("SELECT 1 FROM attendance_sessions WHERE session_id = ? AND status = 'revoked'");
            $revokedStmt->execute([(int) $linkedSessionId]);
            if ($revokedStmt->fetchColumn() !== false) {
                $pdo->rollBack();
                faculty_attendance_error_response('This session was revoked. Its attendance is view-only.', 409, 'SESSION_REVOKED');
                return;
            }
        }

        $beforeState = $target['record_id'] !== null ? [
            'recordId' => (int) $target['record_id'],
            'enrollmentId' => (int) $target['enrollment_id'],
            'studentId' => (int) $target['student_id'],
            'studentNumber' => $target['student_number'],
            'csId' => (int) $target['cs_id'],
            'className' => $target['cs_name'],
            'courseCode' => $target['course_code'],
            'sessionDate' => $target['session_date'],
            'attendanceSessionId' => $target['attendance_session_id'] !== null ? (int) $target['attendance_session_id'] : null,
            'sessionCode' => $target['session_code'],
            'status' => $target['status'],
        ] : null;
        $hasPersistedStatus = $target['record_id'] !== null && $target['status'] !== null;
        if ($hasPersistedStatus && (string) $target['status'] === $status) {
            $recordIdValue = (string) $target['record_id'];
            $sessionIdValue = $target['attendance_session_id'] !== null
                ? (string) $target['attendance_session_id']
                : null;
            $pdo->rollBack();
            json_response([
                'status' => 'ok',
                'message' => 'Attendance record is unchanged.',
                'operation' => 'unchanged',
                'changed' => false,
                'recordId' => $recordIdValue,
                'attendanceSessionId' => $sessionIdValue,
            ], 200);
            return;
        }
        if ($hasPersistedStatus && ($reason === null || $reason === '')) {
            $pdo->rollBack();
            faculty_attendance_error_response('A non-empty reason is required when changing an existing attendance status.', 422, 'VALIDATION_ERROR');
            return;
        }
        $nowSql = (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d H:i:s.u');

        if ($target['record_id'] === null) {
            $sessionCode = null;
            if ($requestedSessionId !== null) {
                $sessionCode = $requestedSession['session_code'];
            }
            $insert = $pdo->prepare(
                "INSERT INTO attendance_records
                    (enrollment_id, attendance_session_id, session_date, session_code, status,
                     verification_method, time_recorded, override_reason, override_by_user_id, override_at)
                 VALUES (?, ?, ?, ?, ?, 'manual_faculty', ?, ?, ?, ?)
                 RETURNING record_id"
            );
            $insert->execute([
                (int) $target['enrollment_id'],
                $requestedSessionId,
                $requestedDate,
                $sessionCode,
                $status,
                $nowSql,
                $reason,
                (int) $authCtx['user_id'],
                $nowSql,
            ]);
            $target['record_id'] = (int) $insert->fetchColumn();
            $target['session_date'] = $requestedDate;
            $target['session_code'] = $sessionCode;
            $target['attendance_session_id'] = $requestedSessionId;
            $target['status'] = $status;
            $target['verification_method'] = 'manual_faculty';
            $target['time_recorded'] = $nowSql;
            $target['override_reason'] = $reason;
            $target['override_at'] = $nowSql;
            $created = true;
        } else {
            // A correction keeps the original verification_method (for example
            // 'biometric'); the change itself is kept in the correction history.
            $update = $pdo->prepare(
                "UPDATE attendance_records
                 SET status = ?, override_reason = ?, override_by_user_id = ?, override_at = ?
                 WHERE record_id = ?"
            );
            $update->execute([$status, $reason, (int) $authCtx['user_id'], $nowSql, (int) $target['record_id']]);
            if ($hasPersistedStatus) {
                attendance_record_correction_insert(
                    $pdo,
                    (int) $target['record_id'],
                    (string) $target['status'],
                    $status,
                    $reason,
                    (int) $authCtx['user_id'],
                    'faculty'
                );
            }
            $target['status'] = $status;
            $target['override_reason'] = $reason;
            $target['override_at'] = $nowSql;
        }

        $afterState = [
            'recordId' => (int) $target['record_id'],
            'enrollmentId' => (int) $target['enrollment_id'],
            'studentId' => (int) $target['student_id'],
            'studentNumber' => $target['student_number'],
            'csId' => (int) $target['cs_id'],
            'className' => $target['cs_name'],
            'courseCode' => $target['course_code'],
            'sessionDate' => $target['session_date'],
            'attendanceSessionId' => $target['attendance_session_id'] !== null ? (int) $target['attendance_session_id'] : null,
            'sessionCode' => $target['session_code'],
            'status' => $target['status'],
        ];
        attendance_requests_auto_close(
            $pdo, $config, $authCtx, 'Faculty recorded attendance directly',
            $target['attendance_session_id'] !== null ? (int) $target['attendance_session_id'] : null,
            (int) $target['enrollment_id'], (string) $target['session_date']
        );
        $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
        $auditCtx = audit_begin_operation($pdo);
        audit_finish_operation($pdo, $auditCtx, [
            'module_code' => 'faculty_attendance',
            'action_code' => 'faculty_attendance_change',
            'event_status' => 'Success',
            'actor_user_id' => $authCtx['user_id'],
            'actor_username' => $authCtx['login_email'],
            'actor_role' => $authCtx['role'],
            'actor_display_name' => $authCtx['display_name'],
            'session_id' => $authCtx['session_id'],
            'scope_cs_id' => (int) $target['cs_id'],
            'target_type' => 'attendance_record',
            'target_id' => (string) $target['record_id'],
            'description' => sprintf(
                'Faculty attendance %s for %s in %s on %s: %s.',
                $created ? 'recorded' : 'corrected',
                audit_student_label($pdo, (int) $target['student_id']),
                $target['class_name'] ?? $target['cs_name'],
                $target['session_date'],
                $status
            ),
            'reason' => $reason,
            'http_method' => $context['http_method'],
            'endpoint' => $context['endpoint'],
            'request_id' => $context['request_id'],
            'ip_address' => $context['ip_address'],
            'user_agent' => $context['user_agent'],
        ], $macKey, $beforeState, $afterState);
        $pdo->commit();

        json_response([
            'status' => 'ok',
            'message' => $created ? 'Attendance record created and audited.' : 'Attendance record updated and audited.',
            'operation' => $created ? 'created' : 'updated',
            'recordId' => (string) $target['record_id'],
            'attendanceSessionId' => $target['attendance_session_id'] !== null ? (string) $target['attendance_session_id'] : null,
        ], 200);
    } catch (\Throwable $e) {
        if (isset($pdo) && $pdo->inTransaction()) {
            $pdo->rollBack();
        }
        error_log('Faculty attendance override error: ' . sanitize_for_log($e));
        if ($e instanceof ValidationException) {
            validation_error_response($e->getErrors());
            return;
        }
        safe_error_response('Internal server error.', 500);
    }
}

/**
 * Reuse class grading inputs only within the caller's current retention read.
 */
function faculty_retention_read_config(PDO $pdo, int $classId, array &$readCache): ?array
{
    if (array_key_exists($classId, $readCache['configs'] ?? [])) {
        return $readCache['configs'][$classId];
    }
    $config = $pdo->prepare(
        "SELECT gc.config_id, gc.term_midterm_weight, gc.term_final_weight,
                gc.component_mode, gc.component_lecture_weight, gc.component_laboratory_weight,
                gc.midterm_start_date, gc.midterm_end_date, gc.final_start_date, gc.final_end_date
           FROM grading_configs gc JOIN class_sections cs
             ON gc.faculty_user_id = cs.instructor_user_id AND gc.course_id = cs.course_id
            AND gc.semester = UPPER(cs.semester) AND gc.school_year = UPPER(cs.school_year)
          WHERE cs.cs_id = ? AND gc.schema_mode = 'periods'"
    );
    $config->execute([$classId]);
    $grading = $config->fetch(PDO::FETCH_ASSOC);
    if (!$grading) {
        return $readCache['configs'][$classId] = null;
    }
    $memberships = $pdo->prepare(
        'SELECT gcp.category_id, gcp.name, gcp.weight, gcp.sort_order, gcp.source_kind, gcp.grading_period, gcp.component
           FROM grading_category_period_memberships gcp
           JOIN grading_categories gc ON gc.category_id = gcp.category_id
          WHERE gc.config_id = ?
          ORDER BY gcp.sort_order, gcp.category_period_id'
    );
    $memberships->execute([(int) $grading['config_id']]);
    $grading['periodMemberships'] = [];
    foreach ($memberships->fetchAll(PDO::FETCH_ASSOC) as $membership) {
        $grading['periodMemberships'][$membership['grading_period']][] = $membership;
    }
    return $readCache['configs'][$classId] = $grading;
}

/** Batch read inputs for the enrollment list already authorized by the retention handler. */
function faculty_retention_preload(PDO $pdo, array $enrollments, array &$readCache): void
{
    if ($enrollments === []) return;
    $ids = array_map(static fn(array $row): int => (int) $row['enrollment_id'], $enrollments);
    $placeholders = implode(',', array_fill(0, count($ids), '?'));
    foreach ($ids as $id) {
        $readCache['assessments'][$id] = ['Midterm' => [], 'Final' => []];
        $readCache['attendanceRows'][$id] = [];
    }
    $assessments = $pdo->prepare(
        "SELECT a.*, sc.score_id, sc.score, e.enrollment_id AS projection_enrollment_id,
                " . faculty_linked_attendance_sql('e.enrollment_id') . " AS linked_attendance_status
           FROM enrollments e
           JOIN assessments a ON a.cs_id = e.cs_id
           LEFT JOIN assessment_scores sc ON sc.assessment_id = a.assessment_id AND sc.student_id = e.student_id
          WHERE e.enrollment_id IN ($placeholders)
            AND a.grading_period IN ('Midterm', 'Final') AND a.status <> 'Archived'"
    );
    $assessments->execute($ids);
    foreach ($assessments->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $id = (int) $row['projection_enrollment_id'];
        unset($row['projection_enrollment_id']);
        $row['_has_score'] = $row['score_id'] !== null;
        $readCache['assessments'][$id][$row['grading_period']][] = $row;
    }
    // Include both recorded attendance and unresolved expected sessions. Period
    // date filtering and the existing completeness/points calculation stay in
    // faculty_period_attendance_summary, shared with standalone callers.
    $attendance = $pdo->prepare(
        "SELECT r.enrollment_id AS projection_enrollment_id, 0 AS projection_source,
                r.record_id AS projection_sort_id, COALESCE(r.attendance_session_id, 0) AS session_id,
                r.session_date, r.session_code, r.status AS attendance_status,
                COALESCE(s.status, 'recorded') AS session_status
           FROM attendance_records r
           JOIN enrollments e ON e.enrollment_id = r.enrollment_id
           LEFT JOIN attendance_sessions s ON s.session_id = r.attendance_session_id
          WHERE e.enrollment_id IN ($placeholders)
            AND (s.session_id IS NULL OR s.status <> 'revoked')
          UNION ALL
         SELECT e.enrollment_id, 1, s.session_id, s.session_id,
                s.session_date, s.session_code, NULL, s.status
           FROM enrollments e
           JOIN attendance_sessions s ON s.cs_id = e.cs_id
          WHERE e.enrollment_id IN ($placeholders) AND s.status <> 'revoked'
            AND NOT EXISTS (
                SELECT 1 FROM attendance_records r WHERE r.enrollment_id = e.enrollment_id
                  AND (r.attendance_session_id = s.session_id
                       OR (r.attendance_session_id IS NULL AND r.session_date = s.session_date
                           AND COALESCE(r.session_code, '') = COALESCE(s.session_code, '')))
            )
          ORDER BY projection_enrollment_id, projection_source, session_date, projection_sort_id"
    );
    $attendance->execute(array_merge($ids, $ids));
    foreach ($attendance->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $id = (int) $row['projection_enrollment_id'];
        unset($row['projection_enrollment_id'], $row['projection_source'], $row['projection_sort_id']);
        $readCache['attendanceRows'][$id][] = $row;
    }
}

function faculty_watchlist_midterm(PDO $pdo, array $enrollment, ?array &$readCache = null, bool $published = false): array
{
    // GRD-004: Students read the grade-change snapshot of a class with an open batch ($published); Faculty read the live draft.
    $records = $published ? grade_change_published_sql($pdo, 'attendance_records') : 'attendance_records';
    // Recompute the existing period calculation read-only so a newly added or
    // cleared score cannot leave the watchlist open from a stale saved result.
    $readCache ??= [];
    $grading = faculty_retention_read_config($pdo, (int) $enrollment['cs_id'], $readCache);
    if ($grading === null) return ['complete' => false, 'percentage' => null];
    $memberships = $grading['periodMemberships']['Midterm'] ?? [];
    if ($memberships === []) return ['complete' => false, 'percentage' => null];
    $enrollmentId = (int) $enrollment['enrollment_id'];
    if (isset($readCache['assessments'][$enrollmentId]['Midterm'])) {
        $rows = $readCache['assessments'][$enrollmentId]['Midterm'];
    } else {
        $assessments = $pdo->prepare(
            "SELECT a.*, sc.score_id, sc.score,
                    " . faculty_linked_attendance_sql('CAST(:enrollment_id AS INTEGER)', $records) . " AS linked_attendance_status
               FROM " . ($published ? grade_change_published_sql($pdo, 'assessments') : 'assessments') . " a
               LEFT JOIN " . ($published ? grade_change_published_sql($pdo, 'assessment_scores') : 'assessment_scores') . " sc ON sc.assessment_id = a.assessment_id AND sc.student_id = :student_id
              WHERE a.cs_id = :cs_id AND a.grading_period = 'Midterm' AND a.status <> 'Archived'"
        );
        $assessments->execute([
            ':student_id' => $enrollment['student_id'],
            ':enrollment_id' => $enrollment['enrollment_id'],
            ':cs_id' => $enrollment['cs_id'],
        ]);
        $rows = $assessments->fetchAll(PDO::FETCH_ASSOC);
        foreach ($rows as &$assessment) $assessment['_has_score'] = $assessment['score_id'] !== null;
        unset($assessment);
        $readCache['assessments'][$enrollmentId]['Midterm'] = $rows;
    }
    $attendance = null;
    if (count(array_filter($memberships, static fn(array $membership): bool => $membership['source_kind'] === 'attendance')) === 1) {
        $attendance = $readCache['attendance'][$enrollmentId]['Midterm'] = faculty_period_attendance_summary(
            $pdo, (int) $enrollment['cs_id'], $enrollmentId,
            $grading['midterm_start_date'], $grading['midterm_end_date'],
            $readCache['attendanceRows'][$enrollmentId] ?? null, $records
        );
    }
    $result = faculty_compute_period_result($pdo, [
        'configId' => $grading['config_id'], 'csId' => $enrollment['cs_id'],
        'enrollmentId' => $enrollment['enrollment_id'], 'assessments' => $rows,
        'componentMode' => $grading['component_mode'] ?? 'combined',
        'componentWeights' => [
            'lecture' => (float) ($grading['component_lecture_weight'] ?? 0),
            'laboratory' => (float) ($grading['component_laboratory_weight'] ?? 0),
        ],
        'attendanceDateRanges' => ['midterm' => ['startDate' => $grading['midterm_start_date'], 'endDate' => $grading['midterm_end_date']]],
    ], 'Midterm', $memberships, $attendance);
    $summary = [
        'complete' => $result['status'] === 'computed', 'percentage' => $result['percentage'],
        'rawPercentage' => $result['breakdown']['rawPercentage'] ?? null,
        'gradedCount' => count(array_filter($rows, static fn(array $assessment): bool => $assessment['_has_score'])),
        'totalCount' => count($rows),
    ];
    if (($grading['component_mode'] ?? 'combined') !== 'combined') {
        $summary['components'] = $result['breakdown']['components'] ?? [];
    }
    return $summary;
}

/**
 * Midterm At Risk (spec 2026-10-17): every Midterm assessment graded, no final
 * course grade, no remedial record, and a Midterm grade of 2.5 or worse.
 * $midterm is faculty_watchlist_midterm(); $progression the remedial progression.
 */
function faculty_midterm_at_risk(array $midterm, ?float $finalGwa, array $progression): bool
{
    return (!array_key_exists('published', $midterm) || $midterm['published'] === true)
        && $midterm['complete'] === true
        && $midterm['percentage'] !== null
        && $finalGwa === null
        && ($progression['stage'] ?? 'none') === 'none'
        && faculty_percentage_to_gwa_exact((float) $midterm['percentage'], 'Midterm') >= RETENTION_GWA_TRIGGER;
}

/**
 * Enrollment ids that are Midterm At Risk. $rows need enrollment_id, student_id,
 * cs_id, grades_submitted_at, midterm_published_at, midterm_published_snapshot
 * and remedial_state_json; snapshot reads avoid live queries unless backfilled.
 *
 * @return array<int, true>
 */
function faculty_midterm_at_risk_ids(PDO $pdo, array $rows): array
{
    $rows = array_values(array_filter(
        $rows,
        static fn(array $row): bool => ($row['grades_submitted_at'] ?? null) === null
            && ($row['midterm_published_at'] ?? null) !== null
    ));
    if ($rows === []) {
        return [];
    }
    $legacy = [];
    $needsLivePreload = [];
    foreach ($rows as $row) {
        $id = (int) $row['enrollment_id'];
        $legacy[$id] = remedial_state_json_is_legacy($row['remedial_state_json']);
        if (($row['midterm_published_snapshot'] ?? null) === null) {
            $needsLivePreload[] = $row;
        }
    }
    $progressions = remedial_attempts_load($pdo, array_keys($legacy), $legacy);
    $readCache = [];
    if ($needsLivePreload !== []) {
        faculty_retention_preload($pdo, $needsLivePreload, $readCache);
    }
    $ids = [];
    foreach ($rows as $row) {
        $id = (int) $row['enrollment_id'];
        $entry = grade_release_midterm_entry_from_snapshot($row, $id, $pdo, $readCache);
        if (faculty_midterm_at_risk($entry, null, $progressions[$id] ?? [])) {
            $ids[$id] = true;
        }
    }
    return $ids;
}

function faculty_remedial_email_class_label(string $courseCode, string $className): string
{
    $courseCode = trim($courseCode);
    $className = trim($className);
    if ($courseCode === '' || strncasecmp($className, $courseCode, strlen($courseCode)) === 0) {
        return $className !== '' ? $className : ($courseCode !== '' ? $courseCode : 'your course');
    }
    return $className === '' ? $courseCode : $courseCode . ' · ' . $className;
}

function faculty_remedial_email_subject(string $courseCode, string $className, int $attemptNumber, string $scheduledDate): string
{
    $dateLabel = (new DateTimeImmutable($scheduledDate, new DateTimeZone('Asia/Manila')))->format('F j, Y');
    return 'Remedial Exam Schedule: ' . faculty_remedial_email_class_label($courseCode, $className)
        . ' | Attempt ' . $attemptNumber . ' | ' . $dateLabel;
}

function handle_faculty_retention_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $stmt = $pdo->prepare(
            "SELECT e.enrollment_id, e.student_id, s.bu_email,
                    COALESCE(egb.final_percentage, e.final_percentage) AS final_percentage,
                    COALESCE(egb.final_gwa, e.final_gwa) AS final_gwa,
                    COALESCE(egb.retention_state, e.retention_state) AS retention_state,
                    e.remedial_state_json, s.student_number,
                    COALESCE(pi.first_name, s.first_name) AS first_name,
                    COALESCE(pi.middle_name, s.middle_name) AS middle_name,
                    COALESCE(pi.last_name, s.last_name) AS last_name,
                    COALESCE(pi.name_suffix, s.name_suffix) AS name_suffix,
                    cs.cs_id, cs.cs_name, c.course_code,
                    wu.unlocked_at, cs.school_year, cs.grades_submitted_at,
                    cs.midterm_published_at, cs.midterm_published_snapshot,
                    EXISTS (SELECT 1 FROM grade_change_batches gcb WHERE gcb.cs_id = cs.cs_id AND gcb.status IN ('draft', 'pending')) AS has_open_grade_change,
                    e.grade_components_json
             FROM enrollments e
             JOIN students s ON s.student_id = e.student_id
             JOIN class_sections cs ON cs.cs_id = e.cs_id
             JOIN courses c ON c.course_id = cs.course_id
             LEFT JOIN person_identities pi ON pi.person_id = s.person_id
             LEFT JOIN enrollment_grade_breakdowns egb ON egb.enrollment_id = e.enrollment_id
             LEFT JOIN class_watchlist_unlocks wu ON wu.cs_id = cs.cs_id
             WHERE cs.instructor_user_id = ?
               AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
               AND LOWER(e.status) = 'active'
             ORDER BY CASE COALESCE(egb.retention_state, e.retention_state)
                          WHEN 'remedial' THEN 1 WHEN 'active' THEN 2 ELSE 3 END,
                      COALESCE(pi.last_name, s.last_name),
                      COALESCE(pi.first_name, s.first_name)"
        );
        $stmt->execute([$authCtx['user_id']]);
        $dbRows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        $sentAdvisories = $pdo->prepare(
            "SELECT lower(recipient_email) AS recipient_email, subject
               FROM email_outbox
              WHERE sender_user_id = ? AND email_type = 'Midterm Advisory' AND status = 'Sent'"
        );
        $sentAdvisories->execute([$authCtx['user_id']]);
        $sentAdvisoryKeys = [];
        foreach ($sentAdvisories->fetchAll(PDO::FETCH_ASSOC) as $sentAdvisory) {
            $sentAdvisoryKeys[mb_strtolower(trim((string) $sentAdvisory['recipient_email'])) . "\0" . mb_strtolower(trim((string) $sentAdvisory['subject']))] = true;
        }
        $remedialEmailHistory = $pdo->prepare(
            "SELECT lower(recipient_email) AS recipient_email, subject, status
               FROM email_outbox
              WHERE sender_user_id = ? AND email_type = 'Remedial Notice'
              ORDER BY created_at DESC, email_id DESC"
        );
        $remedialEmailHistory->execute([$authCtx['user_id']]);
        $remedialEmailStatusByKey = [];
        foreach ($remedialEmailHistory->fetchAll(PDO::FETCH_ASSOC) as $emailRecord) {
            $key = mb_strtolower(trim((string) $emailRecord['recipient_email'])) . "\0" . mb_strtolower(trim((string) $emailRecord['subject']));
            $remedialEmailStatusByKey[$key] ??= (string) $emailRecord['status'];
        }
        $enrollmentIds = array_map(static fn(array $row): int => (int) $row['enrollment_id'], $dbRows);
        $legacyByEnrollment = [];
        foreach ($dbRows as $row) {
            $legacyByEnrollment[(int) $row['enrollment_id']] = remedial_state_json_is_legacy($row['remedial_state_json']);
        }
        $progressions = remedial_attempts_load($pdo, $enrollmentIds, $legacyByEnrollment);
        $currentSchoolYear = academic_current_school_year($pdo);
        $retentionThreshold = remedial_attempts_course_grade_threshold($pdo);

        // Preload live Midterm inputs only for backfilled published classes whose snapshot JSON is still null.
        $readCache = [];
        $needsLivePreload = array_values(array_filter(
            $dbRows,
            static fn(array $row): bool => $row['grades_submitted_at'] === null
                && $row['midterm_published_at'] !== null
                && $row['midterm_published_snapshot'] === null
        ));
        if ($needsLivePreload !== []) {
            faculty_retention_preload($pdo, $needsLivePreload, $readCache);
        }
        $retention = array_map(static function (array $row) use ($pdo, $progressions, $legacyByEnrollment, $currentSchoolYear, $retentionThreshold, $sentAdvisoryKeys, $remedialEmailStatusByKey, &$readCache): array {
            $enrollmentId = (int) $row['enrollment_id'];
            $gradesSubmitted = $row['grades_submitted_at'] !== null;
            $hasOpenGradeChange = filter_var($row['has_open_grade_change'] ?? false, FILTER_VALIDATE_BOOLEAN);
            $midterm = grade_release_midterm_entry_from_snapshot($row, $enrollmentId, $pdo, $readCache);
            $gwa = $gradesSubmitted && $row['final_gwa'] !== null ? (float) $row['final_gwa'] : null;
            $percentage = $gradesSubmitted && $row['final_percentage'] !== null ? (float) $row['final_percentage'] : null;
            $storedState = $gradesSubmitted ? (string) $row['retention_state'] : 'active';
            $effectiveState = $gradesSubmitted
                ? retention_effective_state($storedState, $progressions[$enrollmentId] ?? [], $gwa)
                : 'active';
            $isCurrentYear = strtoupper(trim((string) $row['school_year'])) === strtoupper(trim((string) $currentSchoolYear));
            // Same gates the remedial save endpoint enforces, so the page only
            // offers students the server will accept.
            $stage = (string) (($progressions[$enrollmentId] ?? [])['stage'] ?? 'none');
            $remedialEligible = $gradesSubmitted
                && !$hasOpenGradeChange
                && faculty_remedial_grade_is_eligible($gwa, $retentionThreshold)
                && $isCurrentYear
                && !($legacyByEnrollment[$enrollmentId] ?? false)
                && in_array($stage, ['none', 'attempt_1_pending', 'attempt_2_available', 'attempt_2_pending'], true);
            $scheduledPendingAttempt = null;
            foreach (($progressions[$enrollmentId]['attempts'] ?? []) as $attempt) {
                if (($attempt['outcome'] ?? '') === 'pending' && !empty($attempt['scheduledDate'])) {
                    $scheduledPendingAttempt = $attempt;
                    break;
                }
            }
            $remedialNoticeStatus = null;
            if ($scheduledPendingAttempt !== null) {
                $subject = faculty_remedial_email_subject(
                    (string) $row['course_code'], (string) $row['cs_name'],
                    (int) $scheduledPendingAttempt['attemptNumber'], (string) $scheduledPendingAttempt['scheduledDate']
                );
                $statusKey = mb_strtolower(trim((string) $row['bu_email'])) . "\0" . mb_strtolower($subject);
                $remedialNoticeStatus = $remedialEmailStatusByKey[$statusKey] ?? null;
            }
            $midtermPercentage = ($midterm['complete'] ?? false) && $midterm['percentage'] !== null
                ? (float) $midterm['percentage']
                : null;
            $retentionRow = [
                'enrollmentId' => (string) $enrollmentId,
                'studentId' => (string) $row['student_id'],
                'studentNumber' => $row['student_number'],
                'studentName' => trim($row['first_name'] . ' ' . ($row['middle_name'] ? $row['middle_name'] . ' ' : '') . $row['last_name']),
                'firstName' => $row['first_name'] ?? null,
                'middleName' => $row['middle_name'] ?? null,
                'lastName' => $row['last_name'] ?? null,
                'suffix' => $row['name_suffix'] ?? null,
                'email' => (string) $row['bu_email'],
                'classId' => (string) $row['cs_id'],
                'className' => $row['cs_name'],
                'subjectCode' => $row['course_code'],
                'percentage' => $percentage,
                'gwa' => $gwa,
                'state' => $effectiveState,
                'storedState' => $storedState,
                'gradesSubmitted' => $gradesSubmitted,
                'hasOpenGradeChange' => $hasOpenGradeChange,
                'midtermPublished' => (bool) ($midterm['published'] ?? false),
                'remedial' => remedial_state_json_legacy_payload($row['remedial_state_json']),
                'remedialProgression' => $progressions[$enrollmentId] ?? remedial_attempts_empty_progression(),
                'remedialNoticeStatus' => $remedialNoticeStatus,
                'watchlistUnlocked' => $row['unlocked_at'] !== null,
                'unlockedAt' => $row['unlocked_at'],
                'schoolYear' => $row['school_year'],
                'midtermComplete' => (bool) ($midterm['complete'] ?? false),
                'midtermPercentage' => $midtermPercentage,
                'midtermRawPercentage' => $midtermPercentage !== null ? ($midterm['rawPercentage'] ?? null) : null,
                'midtermGwa' => $midtermPercentage !== null
                    ? ($midterm['gwa'] !== null ? (float) $midterm['gwa'] : faculty_percentage_to_gwa_exact($midtermPercentage, 'Midterm'))
                    : null,
                'midtermAdvisorySent' => isset($sentAdvisoryKeys[
                    mb_strtolower(trim((string) $row['bu_email'])) . "\0" . mb_strtolower('Midterm Academic Advisory: ' . (string) $row['cs_name'])
                ]) || isset($sentAdvisoryKeys[
                    mb_strtolower(trim((string) $row['bu_email'])) . "\0" . mb_strtolower(
                        'Midterm Academic Advisory: ' . (string) $row['course_code'] . ' · ' . (string) $row['cs_name']
                    )
                ]),
                'midtermAtRisk' => $isCurrentYear && faculty_midterm_at_risk($midterm, $gwa, $progressions[$enrollmentId] ?? []),
                'remedialEligible' => $remedialEligible,
                // GRD-004 rule 11: attempts are kept when an approved grade change means no remedial is needed any more.
                'gradeChangedAfterRemedial' => $gradesSubmitted && ($progressions[$enrollmentId]['attempts'] ?? []) !== [] && $gwa !== null && !faculty_remedial_grade_is_eligible($gwa, $retentionThreshold),
            ];
            if (!empty($midterm['components'])) {
                $retentionRow['midtermComponents'] = $midterm['components'];
            }
            return $retentionRow;
        }, $dbRows);
        $gateSummaryStmt = $pdo->prepare(
            "SELECT COUNT(*) FILTER (WHERE cs.grades_submitted_at IS NULL) AS unsubmitted_final_count,
                    COUNT(*) FILTER (WHERE cs.grades_submitted_at IS NULL AND cs.midterm_published_at IS NULL AND gc.schema_mode = 'periods') AS unpublished_midterm_count
               FROM class_sections cs
               LEFT JOIN grading_configs gc
                      ON gc.faculty_user_id = cs.instructor_user_id
                     AND gc.course_id = cs.course_id
                     AND gc.semester = UPPER(cs.semester)
                     AND gc.school_year = UPPER(cs.school_year)
              WHERE cs.instructor_user_id = ?
                AND cs.archive_reason IS NULL
                AND UPPER(cs.school_year) = UPPER(?)"
        );
        $gateSummaryStmt->execute([(int) $authCtx['user_id'], (string) $currentSchoolYear]);
        $gateSummary = $gateSummaryStmt->fetch(PDO::FETCH_ASSOC) ?: [];
        json_response([
            'status' => 'ok',
            'currentSchoolYear' => $currentSchoolYear,
            'retentionThreshold' => $retentionThreshold,
            'unpublishedMidtermClassCount' => (int) ($gateSummary['unpublished_midterm_count'] ?? 0),
            'unsubmittedFinalClassCount' => (int) ($gateSummary['unsubmitted_final_count'] ?? 0),
            'retention' => $retention,
        ], 200);
    } catch (\Throwable $e) {
        error_log('Faculty retention get error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

/**
 * Preserve the pre-progression route payload for existing clients. A legacy
 * object has no trustworthy attempt number, so it remains in the compatibility
 * JSON and is classified as legacy_unclassified by the read projection. This
 * branch never inserts into enrollment_remedial_attempts.
 */
function faculty_retention_save_legacy_remedial(PDO $pdo, array $authCtx, array $data, array $remedial): void
{
    $enrollmentId = (int) ($data['enrollmentId'] ?? 0);
    $studentId = (int) ($data['studentId'] ?? 0);
    $classId = (int) ($data['classId'] ?? 0);
    if (($enrollmentId <= 0 && ($studentId <= 0 || $classId <= 0))) {
        safe_error_response('Enrollment or student/class identifiers and remedial details are required.', 422);
        return;
    }

    $json = json_encode($remedial, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($json === false) {
        safe_error_response('Remedial details could not be encoded.', 422);
        return;
    }
    $remedialStatus = (string) ($remedial['status'] ?? 'pending');
    $state = in_array($remedialStatus, ['passed', 'removed'], true) ? 'active' : 'remedial';
    $where = $enrollmentId > 0
        ? 'e.enrollment_id = ?'
        : 'e.student_id = ? AND e.cs_id = ?';
    $params = $enrollmentId > 0
        ? [$json, $state, $enrollmentId, $authCtx['user_id']]
        : [$json, $state, $studentId, $classId, $authCtx['user_id']];

    $pdo->beginTransaction();
    $eligibilityWhere = $enrollmentId > 0 ? 'e.enrollment_id = ?' : 'e.student_id = ? AND e.cs_id = ?';
    $eligibilityParams = $enrollmentId > 0
        ? [$enrollmentId, $authCtx['user_id']]
        : [$studentId, $classId, $authCtx['user_id']];
    $eligibilityStmt = $pdo->prepare(
        "SELECT COALESCE(egb.final_gwa, e.final_gwa) AS final_gwa,
                cs.cs_id, cs.grades_submitted_at
           FROM enrollments e
           JOIN class_sections cs ON cs.cs_id = e.cs_id
           LEFT JOIN enrollment_grade_breakdowns egb ON egb.enrollment_id = e.enrollment_id
          WHERE {$eligibilityWhere} AND cs.instructor_user_id = ?
            AND LOWER(e.status) = 'active'
          FOR UPDATE OF e"
    );
    $eligibilityStmt->execute($eligibilityParams);
    $eligibility = $eligibilityStmt->fetch(PDO::FETCH_ASSOC);
    if (!is_array($eligibility)) {
        $pdo->rollBack();
        safe_error_response('Enrollment not found in an assigned class.', 404);
        return;
    }
    if ($eligibility['grades_submitted_at'] === null) {
        $pdo->rollBack();
        safe_error_response('Submit the class grades before recording a remedial result.', 409);
        return;
    }
    if (grade_release_has_open_batch($pdo, (int) $eligibility['cs_id'])) {
        $pdo->rollBack();
        safe_error_response('Finish or discard the open grade change before recording a remedial result.', 409);
        return;
    }
    if (!faculty_remedial_grade_is_eligible(
        $eligibility['final_gwa'] !== null ? (float) $eligibility['final_gwa'] : null
    )) {
        $pdo->rollBack();
        safe_error_response('Remedial records require a completed final grade from 2.5 through 4.9.', 409);
        return;
    }
    $stmt = $pdo->prepare(
        "UPDATE enrollments AS e
            SET remedial_state_json = ?, retention_state = ?
          FROM class_sections AS cs
         WHERE {$where} AND cs.cs_id = e.cs_id AND cs.instructor_user_id = ?
           AND LOWER(e.status) = 'active'"
    );
    $stmt->execute($params);
    if ($stmt->rowCount() === 0) {
        $pdo->rollBack();
        safe_error_response('Enrollment not found in an assigned class.', 404);
        return;
    }

    $recipientWhere = $enrollmentId > 0 ? 'e.enrollment_id = ?' : 'e.student_id = ? AND e.cs_id = ?';
    $recipient = $pdo->prepare(
        "SELECT e.enrollment_id, s.student_account_user_id, c.course_code
           FROM enrollments e
           JOIN students s ON s.student_id = e.student_id
           JOIN class_sections cs ON cs.cs_id = e.cs_id
           JOIN courses c ON c.course_id = cs.course_id
          WHERE {$recipientWhere} AND cs.instructor_user_id = ?"
    );
    $recipientParams = $enrollmentId > 0
        ? [$enrollmentId, $authCtx['user_id']]
        : [$studentId, $classId, $authCtx['user_id']];
    $recipient->execute($recipientParams);
    $target = $recipient->fetch(PDO::FETCH_ASSOC);
    $notification = null;
    if (is_array($target) && $target['student_account_user_id'] !== null) {
        $notification = notification_create_idempotent(
            $pdo,
            (int) $target['student_account_user_id'],
            'remedial_assignment',
            'Remedial update for ' . (string) $target['course_code'],
            $state === 'remedial'
                ? 'A Faculty member recorded a remedial action for your course enrollment.'
                : 'Your course remedial state was updated to ' . $state . '.',
            'enrollment',
            (string) $target['enrollment_id'],
            'remedial:' . (string) $target['enrollment_id'] . ':' . $remedialStatus
        );
    }
    $pdo->commit();
    json_response([
        'status' => 'ok',
        'message' => 'Remedial record persisted successfully.',
        'enrollmentId' => is_array($target)
            ? (string) $target['enrollment_id']
            : ($enrollmentId > 0 ? (string) $enrollmentId : null),
        'notification' => $notification !== null ? ['created' => $notification['created']] : null,
    ], 200);
}

/**
 * Record the cost recovery program result after both remedial attempts
 * failed. Passing (final grade better than the retention trigger) clears the
 * Student for the course; failing is final. The course grade is unchanged.
 */
function faculty_parse_cost_recovery_grade(mixed $rawGrade): float
{
    if (is_bool($rawGrade) || !is_numeric($rawGrade) || !is_finite((float) $rawGrade)
        || (float) $rawGrade < 1.0 || (float) $rawGrade > 5.0
        || abs(((float) $rawGrade * 10) - round((float) $rawGrade * 10)) > 1e-8) {
        throw remedial_attempts_error('Enter the cost recovery final grade from 1.0 to 5.0 using one decimal place.', 'COST_RECOVERY_GRADE_INVALID');
    }
    return round((float) $rawGrade * 10) / 10;
}

function faculty_cost_recovery_outcome(float $grade): string
{
    return $grade <= 2.4 ? 'passed' : 'failed';
}

function handle_faculty_retention_cost_recovery_save(): void
{
    $pdo = null;
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $body = request_body();
        $data = is_array($body['data'] ?? null) ? $body['data'] : [];
        $rawEnrollment = $data['enrollmentId'] ?? null;
        $enrollmentId = is_int($rawEnrollment) ? $rawEnrollment
            : ((is_string($rawEnrollment) && ctype_digit(trim($rawEnrollment))) ? (int) trim($rawEnrollment) : 0);
        $rawGrade = $data['finalGrade'] ?? null;
        if ($enrollmentId <= 0) {
            throw remedial_attempts_error('A valid enrollmentId is required.', 'REMEDIAL_ENROLLMENT_REQUIRED');
        }
        $finalGrade = faculty_parse_cost_recovery_grade($rawGrade);

        $pdo->beginTransaction();
        $targetStmt = $pdo->prepare(
            "SELECT e.enrollment_id, e.status AS enrollment_status, e.remedial_state_json,
                    cs.cs_id, cs.instructor_user_id, cs.status AS class_status, cs.school_year, cs.archive_reason,
                    cs.grades_submitted_at,
                    s.student_account_user_id, c.course_code
               FROM enrollments e
               JOIN class_sections cs ON cs.cs_id = e.cs_id
               JOIN students s ON s.student_id = e.student_id
               JOIN courses c ON c.course_id = cs.course_id
              WHERE e.enrollment_id = ?
              FOR UPDATE OF e"
        );
        $targetStmt->execute([$enrollmentId]);
        $target = $targetStmt->fetch(PDO::FETCH_ASSOC);
        if (!is_array($target) || (int) $target['instructor_user_id'] !== (int) $authCtx['user_id']) {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'Enrollment not found in an assigned class.', 'REMEDIAL_ENROLLMENT_NOT_FOUND', 404
            ));
            return;
        }
        // Cost recovery often happens in a later school year, so (unlike
        // remedial attempts) a past-year enrollment may record its result.
        if (strtolower((string) $target['enrollment_status']) !== 'active'
            || in_array($target['archive_reason'], ['cancelled', 'mistake'], true)) {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'Inactive enrollments cannot record cost recovery.',
                'REMEDIAL_ENROLLMENT_READ_ONLY',
                409
            ));
            return;
        }
        if ($target['grades_submitted_at'] === null) {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'Submit the class grades before recording a remedial result.',
                'REMEDIAL_GRADES_NOT_SUBMITTED',
                409
            ));
            return;
        }
        if (grade_release_has_open_batch($pdo, (int) $target['cs_id'])) {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'Finish or discard the open grade change before recording a remedial result.',
                'REMEDIAL_GRADE_CHANGE_OPEN',
                409
            ));
            return;
        }
        $progression = remedial_attempts_progression_from_rows(
            remedial_attempts_lock_rows($pdo, $enrollmentId),
            remedial_state_json_is_legacy($target['remedial_state_json'])
        );
        $existingStmt = $pdo->prepare('SELECT 1 FROM enrollment_cost_recovery WHERE enrollment_id = ?');
        $existingStmt->execute([$enrollmentId]);
        if ($existingStmt->fetchColumn() !== false) {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'A cost recovery result has already been recorded and cannot be changed.',
                'COST_RECOVERY_DUPLICATE',
                409
            ));
            return;
        }
        if ($progression['stage'] !== 'cost_recovery_required') {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'Cost recovery is only recorded after both remedial attempts have failed.',
                'COST_RECOVERY_NOT_REQUIRED',
                409
            ));
            return;
        }

        // Cost recovery passes through 2.4; 2.5 and above fail.
        $outcome = faculty_cost_recovery_outcome($finalGrade);
        $insert = $pdo->prepare(
            'INSERT INTO enrollment_cost_recovery (enrollment_id, final_grade, outcome, actor_user_id)
             VALUES (?, ?, ?, ?)'
        );
        $insert->execute([$enrollmentId, number_format($finalGrade, 2, '.', ''), $outcome, (int) $authCtx['user_id']]);

        $audit = audit_begin_operation($pdo);
        audit_finish_operation($pdo, $audit, [
            'module_code' => 'faculty_retention', 'action_code' => 'cost_recovery_recorded',
            'event_status' => 'Success', 'actor_user_id' => $authCtx['user_id'],
            'actor_username' => $authCtx['login_email'], 'actor_role' => $authCtx['role'],
            'actor_display_name' => $authCtx['display_name'], 'session_id' => $authCtx['session_id'],
            'scope_cs_id' => (int) $target['cs_id'], 'target_type' => 'enrollment', 'target_id' => (string) $enrollmentId,
            'description' => 'Recorded the cost recovery program result.',
            'http_method' => request_method(), 'endpoint' => request_path(), 'request_id' => request_id(),
            'ip_address' => request_ip(), 'user_agent' => request_user_agent(),
        ], config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY'),
            ['stage' => 'cost_recovery_required'],
            ['stage' => $outcome === 'passed' ? 'cost_recovery_passed' : 'cost_recovery_failed', 'finalGrade' => number_format($finalGrade, 2, '.', '')]);

        if ($target['student_account_user_id'] !== null) {
            notification_create_idempotent(
                $pdo,
                (int) $target['student_account_user_id'],
                'retention_status',
                'Cost recovery result for ' . (string) $target['course_code'],
                $outcome === 'passed'
                    ? 'You passed the cost recovery program and are cleared for this course.'
                    : 'The cost recovery program was not passed for this course.',
                'enrollment',
                (string) $enrollmentId,
                'cost-recovery:' . $enrollmentId
            );
        }
        $pdo->commit();

        $progressions = remedial_attempts_load($pdo, [$enrollmentId], [
            $enrollmentId => remedial_state_json_is_legacy($target['remedial_state_json']),
        ]);
        json_response([
            'status' => 'ok',
            'enrollmentId' => (string) $enrollmentId,
            'outcome' => $outcome,
            'remedialProgression' => $progressions[$enrollmentId] ?? remedial_attempts_empty_progression(),
        ], 200);
    } catch (RemedialAttemptException $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        remedial_attempts_error_response($e);
    } catch (\Throwable $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        error_log('Faculty cost recovery save error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_retention_remedial_save(): void
{
    $pdo = null;
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }
        $requestData = $body['data'];
        $legacyValue = $requestData['remedial'] ?? null;
        $legacyRemedial = is_array($legacyValue)
            ? $legacyValue
            : ($legacyValue instanceof \stdClass ? get_object_vars($legacyValue) : null);
        $hasTopLevelAttempt = array_key_exists('attemptNumber', $requestData);
        $hasNestedAttempt = is_array($legacyRemedial) && array_key_exists('attemptNumber', $legacyRemedial);
        if (!$hasTopLevelAttempt && is_array($legacyRemedial) && !$hasNestedAttempt) {
            faculty_retention_save_legacy_remedial($pdo, $authCtx, $requestData, $legacyRemedial);
            return;
        }
        // The route keeps compatibility with the accepted UI while it moves
        // from the legacy object shape: the canonical fields may arrive in a
        // nested `remedial` object, but only attemptNumber/percentage/date are
        // read and client status/outcome is never trusted.
        if (!array_key_exists('attemptNumber', $requestData)
            && is_array($legacyRemedial)
        ) {
            $requestData = array_merge(
                $legacyRemedial,
                ['enrollmentId' => $requestData['enrollmentId'] ?? ($legacyRemedial['enrollmentId'] ?? null)]
            );
        }
        $request = remedial_attempts_parse_request($requestData);
        $enrollmentId = (int) $request['enrollmentId'];
        $attemptNumber = (int) $request['attemptNumber'];
        // A newly scheduled exam date must be today or later (Asia/Manila).
        if (!$request['hasPercentage'] && $request['scheduledDate'] !== null
            && $request['scheduledDate'] < app_local_date($config, new DateTimeImmutable('now', new DateTimeZone('UTC')))
        ) {
            throw remedial_attempts_error('The exam date must be today or later.', 'REMEDIAL_SCHEDULED_DATE_PAST');
        }
        if ($attemptNumber < 1 || $attemptNumber > 2) {
            throw remedial_attempts_error(
                'Only remedial attempts 1 and 2 are supported.',
                'REMEDIAL_ATTEMPT_UNSUPPORTED'
            );
        }
        // Recheck the parser's finite/range contract at the write boundary;
        // outcomes remain server-derived at the approved 75 percent threshold.
        if ($request['hasPercentage'] && (!is_finite((float) $request['percentage'])
            || (float) $request['percentage'] < 0 || (float) $request['percentage'] > 100)) {
            throw remedial_attempts_error(
                'percentage must be a finite number from 0 to 100.',
                'REMEDIAL_SCORE_RANGE'
            );
        }

        $pdo->beginTransaction();
        // Lock the parent enrollment before reading or writing attempts. Every
        // canonical progression mutation for an enrollment uses this lock, so
        // two Faculty submissions cannot pass the same stage concurrently.
        $targetStmt = $pdo->prepare(
            "SELECT e.enrollment_id, e.student_id, e.cs_id, e.status AS enrollment_status,
                    e.remedial_state_json,
                    COALESCE(egb.final_gwa, e.final_gwa) AS final_gwa,
                    cs.instructor_user_id, cs.status AS class_status, cs.school_year, cs.archive_reason,
                    cs.grades_submitted_at,
                    s.status AS student_status, s.student_account_user_id, s.bu_email,
                    TRIM(CONCAT(COALESCE(pi.first_name, s.first_name), ' ', COALESCE(pi.middle_name, s.middle_name, ''), ' ', COALESCE(pi.last_name, s.last_name))) AS student_name,
                    cs.cs_name, c.course_code
               FROM enrollments e
               JOIN class_sections cs ON cs.cs_id = e.cs_id
               JOIN students s ON s.student_id = e.student_id
               JOIN courses c ON c.course_id = cs.course_id
               LEFT JOIN person_identities pi ON pi.person_id = s.person_id
               LEFT JOIN enrollment_grade_breakdowns egb ON egb.enrollment_id = e.enrollment_id
              WHERE e.enrollment_id = ?
              FOR UPDATE OF e"
        );
        $targetStmt->execute([$enrollmentId]);
        $target = $targetStmt->fetch(PDO::FETCH_ASSOC);
        if (!is_array($target)) {
            $pdo->rollBack();
            safe_error_response('Enrollment was not found.', 404);
            return;
        }
        if ((int) $target['instructor_user_id'] !== (int) $authCtx['user_id']) {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'The enrollment is not in a class assigned to this Faculty member.',
                'REMEDIAL_NOT_ASSIGNED_FACULTY',
                403
            ));
            return;
        }
        if (strtolower((string) $target['enrollment_status']) !== 'active'
            || strtolower((string) $target['class_status']) !== 'active'
            || in_array(strtolower((string) $target['student_status']), ['archived', 'disabled'], true)
            || in_array($target['archive_reason'], ['cancelled', 'mistake'], true) // CLS-003: Finished stays recordable
        ) {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'Remedial progression is unavailable for this archived or inactive enrollment.',
                'REMEDIAL_ENROLLMENT_READ_ONLY',
                409
            ));
            return;
        }
        if (!academic_school_year_is_current($pdo, (string) $target['school_year'])) {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'Historical class sections are view-only and cannot record remedial progression.',
                'REMEDIAL_ENROLLMENT_READ_ONLY',
                409
            ));
            return;
        }
        if ($target['grades_submitted_at'] === null) {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'Submit the class grades before recording a remedial result.',
                'REMEDIAL_GRADES_NOT_SUBMITTED',
                409
            ));
            return;
        }
        if (grade_release_has_open_batch($pdo, (int) $target['cs_id'])) {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'Finish or discard the open grade change before recording a remedial result.',
                'REMEDIAL_GRADE_CHANGE_OPEN',
                409
            ));
            return;
        }

        $attemptRows = remedial_attempts_lock_rows($pdo, $enrollmentId);
        // A legacy current-state JSON payload has no trustworthy attempt order.
        // Classify it before grade-readiness checks so reconciliation remains
        // the actionable error even when the historical grade is incomplete.
        $progression = remedial_attempts_progression_from_rows(
            $attemptRows,
            remedial_state_json_is_legacy($target['remedial_state_json'])
        );
        if ($progression['legacyUnclassified']) {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'This enrollment has an unclassified legacy remedial record and requires reconciliation before a new attempt can be recorded.',
                'REMEDIAL_LEGACY_UNCLASSIFIED',
                409
            ));
            return;
        }

        if ($target['final_gwa'] === null) {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'Remedial progression is unresolved until the final course grade is recorded.',
                'REMEDIAL_GRADE_UNRESOLVED',
                409
            ));
            return;
        }
        $threshold = remedial_attempts_course_grade_threshold($pdo);
        if (!faculty_remedial_grade_is_eligible((float) $target['final_gwa'], $threshold)) {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'Remedial progression is only available for a completed final grade from 2.5 through 4.9. A 5.0 requires in-person irregular reenrollment.',
                'REMEDIAL_NOT_REQUIRED',
                409
            ));
            return;
        }

        $stage = (string) $progression['stage'];
        $existing = null;
        foreach ($attemptRows as $attemptRow) {
            if ((int) $attemptRow['attempt_number'] === $attemptNumber) {
                $existing = $attemptRow;
                break;
            }
        }
        if ($existing !== null && (string) $existing['outcome'] !== 'pending') {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                'This remedial attempt has already been recorded and cannot be changed.',
                'REMEDIAL_ATTEMPT_DUPLICATE',
                409
            ));
            return;
        }

        $expectedAttempt = match ($stage) {
            'none', 'attempt_1_pending' => 1,
            'attempt_2_available', 'attempt_2_pending' => 2,
            default => null,
        };
        if ($expectedAttempt === null) {
            $code = $stage === 'cost_recovery_required'
                ? 'REMEDIAL_COST_RECOVERY_REQUIRED'
                : 'REMEDIAL_PROGRESSION_COMPLETE';
            $message = $stage === 'cost_recovery_required'
                ? 'Cost recovery required; no further remedial attempt may be recorded.'
                : 'Remedial progression is already complete; no further attempt may be recorded.';
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error($message, $code, 409));
            return;
        }
        if ($attemptNumber !== $expectedAttempt) {
            $pdo->rollBack();
            remedial_attempts_error_response(remedial_attempts_error(
                $expectedAttempt === 2
                    ? 'The first remedial attempt must fail before the second attempt is available.'
                    : 'The first remedial attempt must be recorded before any later stage.',
                'REMEDIAL_ATTEMPT_STAGE',
                409
            ));
            return;
        }

        $hasScheduledDate = array_key_exists('scheduledDate', $requestData);
        $outcome = $request['hasPercentage']
            ? faculty_remedial_attempt_outcome((float) $request['percentage'])
            : 'pending';
        if ($existing === null) {
            $insert = $pdo->prepare(
                'INSERT INTO enrollment_remedial_attempts
                    (enrollment_id, attempt_number, scheduled_date, percentage, outcome, actor_user_id, notes, completed_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, CASE WHEN ?::text = \'pending\' THEN NULL ELSE CURRENT_TIMESTAMP(6) END)'
            );
            $insert->execute([
                $enrollmentId,
                $attemptNumber,
                $request['scheduledDate'],
                $request['percentage'],
                $outcome,
                (int) $authCtx['user_id'],
                $request['notes'],
                $outcome,
            ]);
        } else {
            $scheduledDate = $hasScheduledDate
                ? $request['scheduledDate']
                : $existing['scheduled_date'];
            $attemptNotes = $request['hasNotes'] ? $request['notes'] : ($existing['notes'] ?? null);
            $update = $pdo->prepare(
                'UPDATE enrollment_remedial_attempts
                    SET scheduled_date = ?, percentage = ?, outcome = ?,
                        actor_user_id = ?, notes = ?, updated_at = CURRENT_TIMESTAMP(6),
                        completed_at = CASE WHEN ?::text = \'pending\' THEN NULL
                                            WHEN outcome = \'pending\' THEN CURRENT_TIMESTAMP(6)
                                            ELSE completed_at END
                  WHERE remedial_attempt_id = ?'
            );
            $update->execute([
                $scheduledDate,
                $request['percentage'],
                $outcome,
                (int) $authCtx['user_id'],
                $attemptNotes,
                $outcome,
                (int) $existing['remedial_attempt_id'],
            ]);
        }

        $updatedRows = remedial_attempts_lock_rows($pdo, $enrollmentId);
        $updatedProgression = remedial_attempts_progression_from_rows($updatedRows);
        $notification = null;
        if ($target['student_account_user_id'] !== null) {
            $notificationStage = (string) $updatedProgression['stage'];
            $notificationBody = match ($notificationStage) {
                'attempt_1_pending' => 'A Faculty member scheduled your first remedial exam.',
                'attempt_2_available' => 'Your first remedial exam was not passed. A second attempt is available.',
                'attempt_2_pending' => 'A Faculty member scheduled your second remedial exam.',
                'passed' => 'Your remedial progression is passed. Your original course grade remains unchanged.',
                'cost_recovery_required' => 'Your second remedial exam was not passed. Cost recovery required.',
                default => 'Your remedial progression was updated.',
            };
            $notification = notification_create_idempotent(
                $pdo,
                (int) $target['student_account_user_id'],
                'remedial_assignment',
                'Remedial update for ' . (string) $target['course_code'],
                $notificationBody,
                'enrollment',
                (string) $enrollmentId,
                'attempt-progress:' . $enrollmentId . ':' . $attemptNumber . ':' . $outcome
            );
        }
        audit_record_action(
            $pdo, $config, $authCtx, 'retention', 'retention_remedial_save', 'enrollment', (string) $enrollmentId,
            "Attempt {$attemptNumber} for " . audit_student_label($pdo, (int) $target['student_id']) . ' in ' . audit_class_label($pdo, (int) $target['cs_id']) . " recorded as {$outcome}.",
            ['scope_cs_id' => (int) $target['cs_id'], 'after' => ['attemptNumber' => $attemptNumber, 'outcome' => $outcome, 'notes' => $request['notes']]]
        );
        $pdo->commit();
        json_response([
            'status' => 'ok',
            'message' => $outcome === 'pending'
                ? 'Remedial attempt scheduled successfully.'
                : ($outcome === 'passed' ? 'Remedial attempt recorded as passed.' : 'Remedial attempt recorded as failed.'),
            'enrollmentId' => (string) $enrollmentId,
            'progression' => $updatedProgression,
            'notification' => $notification !== null ? ['created' => $notification['created']] : null,
        ], 200);
    } catch (RemedialAttemptException $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        remedial_attempts_error_response($e);
    } catch (\Throwable $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        error_log('Faculty retention remedial save error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_profile_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $stmt = $pdo->prepare(
            "SELECT ua.user_id, ua.login_email, ua.display_name,
                    COALESCE(pi.name_prefix, ua.name_prefix) AS canonical_name_prefix,
                    COALESCE(pi.first_name, ua.first_name) AS canonical_first_name,
                    COALESCE(pi.middle_name, ua.middle_name) AS canonical_middle_name,
                    COALESCE(pi.last_name, ua.last_name) AS canonical_last_name,
                    COALESCE(pi.name_suffix, ua.name_suffix) AS canonical_name_suffix,
                    ua.title, ua.theme
               FROM user_accounts ua
               LEFT JOIN person_identities pi ON pi.person_id = ua.person_id
              WHERE ua.user_id = ?"
        );
        $stmt->execute([$authCtx['user_id']]);
        $user = $stmt->fetch(PDO::FETCH_ASSOC);

        json_response([
            'status' => 'ok',
            'profile' => [
                ...account_identity_profile_parts($user ?: []),
                'id' => (string) ($user['user_id'] ?? $authCtx['user_id']),
                'name' => $user['display_name'] ?? 'Faculty Member',
                'email' => $user['login_email'] ?? '',
                'title' => $user['title'] ?? 'Dental Faculty',
                'department' => 'Department of Operative & Clinical Dentistry',
                'theme' => $user['theme'] ?? 'light',
            ],
        ], 200);
    } catch (\Throwable $e) {
        error_log('Faculty profile get error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_profile_update(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }

        $result = account_identity_change_own_name($pdo, $config, $authCtx, $body['data'], true);
        json_response(['status' => 'ok', 'message' => 'Faculty profile updated successfully.', ...$result], 200);
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (AccountIdentityStepUpException $e) {
        emit_response(build_error_response($e->getMessage(), 403, $e->apiCode));
    } catch (RateLimitException $e) {
        emit_response(build_error_response('Too many requests.', 429, 'RATE_LIMITED'));
    } catch (DomainException $e) {
        safe_error_response($e->getMessage(), 409);
    } catch (\PDOException $e) {
        error_log('Profile update database error: ' . sanitize_for_log($e));
        $sqlState = (string) $e->getCode();
        if ($sqlState === '23505') {
            safe_error_response('That email address is already used by another account.', 409);
        } elseif ($sqlState === '23514' || $sqlState === 'P0001') {
            safe_error_response('Your profile could not be saved because your linked Student record does not match this account. Contact the Superadmin.', 409);
        } else {
            safe_error_response('Internal server error.', 500);
        }
    } catch (\Throwable $e) {
        error_log('Faculty profile update error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_settings_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $stmt = $pdo->prepare("SELECT theme FROM user_accounts WHERE user_id = ?");
        $stmt->execute([$authCtx['user_id']]);
        $theme = $stmt->fetchColumn();
        $transmutationDefaults = faculty_transmutation_defaults($pdo);
        json_response([
            'status' => 'ok',
            'settings' => [
                'theme' => in_array($theme, ['light', 'dark'], true) ? $theme : 'light',
                'transmutationDefaults' => $transmutationDefaults,
            ],
        ], 200);
    } catch (\Throwable $e) {
        error_log('Faculty settings get error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_settings_update(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }
        $theme = (string) ($body['data']['theme'] ?? '');
        if (!in_array($theme, ['light', 'dark'], true)) {
            safe_error_response('Theme must be light or dark.', 422);
            return;
        }
        $stmt = $pdo->prepare("UPDATE user_accounts SET theme = ? WHERE user_id = ?");
        $stmt->execute([$theme, $authCtx['user_id']]);
        json_response(['status' => 'ok', 'message' => 'Faculty preferences saved successfully.'], 200);
    } catch (\Throwable $e) {
        error_log('Faculty settings update error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_email_send(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];

    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }

        $data = $body['data'];
        $type = validate_required_string($data, 'emailType', 2, 100);
        $subject = validate_optional_string($data, 'subject', 1, 255) ?? "DentiSYS Notification: {$type}";
        $messageText = validate_optional_string($data, 'message', 1, 10000)
            ?? "This is an official DentiSYS {$type} notice.";
        $allowedTypes = ['Privacy Consent', 'At-Risk Notification', 'Midterm Advisory', 'Remedial Notice', 'Other'];
        $emailType = in_array($type, $allowedTypes, true) ? $type : 'Other';
        $noticeType = in_array($emailType, ['Midterm Advisory', 'Remedial Notice'], true);
        $noticeDetailsByEnrollment = [];
        if ($noticeType) {
            $enrollmentIds = $data['enrollmentIds'] ?? [];
            if (!is_array($enrollmentIds) || $enrollmentIds === []) {
                safe_error_response('Select at least one eligible enrollment.', 400);
                return;
            }
            $enrollmentIds = array_values(array_unique(array_filter(
                array_map(static fn(mixed $id): int => (int) $id, $enrollmentIds),
                static fn(int $id): bool => $id > 0
            )));
            if ($enrollmentIds === []) {
                safe_error_response('Select at least one valid enrollment.', 422);
                return;
            }
            $placeholders = implode(',', array_fill(0, count($enrollmentIds), '?'));
            $recipientStmt = $pdo->prepare(
                "SELECT e.enrollment_id, e.student_id, e.remedial_state_json, e.grade_components_json,
                        COALESCE(egb.final_gwa, e.final_gwa) AS effective_final_gwa,
                        s.bu_email,
                        TRIM(CONCAT(COALESCE(pi.first_name, s.first_name), ' ', COALESCE(pi.middle_name, s.middle_name, ''), ' ', COALESCE(pi.last_name, s.last_name))) AS student_name,
                        cs.cs_id, cs.cs_name, cs.school_year, cs.archive_reason,
                        cs.grades_submitted_at, cs.midterm_published_at, cs.midterm_published_snapshot,
                        c.course_code
                   FROM enrollments e
                   JOIN students s ON s.student_id = e.student_id
                   JOIN class_sections cs ON cs.cs_id = e.cs_id
                   JOIN courses c ON c.course_id = cs.course_id
                   LEFT JOIN person_identities pi ON pi.person_id = s.person_id
                   LEFT JOIN enrollment_grade_breakdowns egb ON egb.enrollment_id = e.enrollment_id
                  WHERE cs.instructor_user_id = ?
                    AND LOWER(e.status) = 'active'
                    AND e.enrollment_id IN ({$placeholders})"
            );
            $recipientStmt->execute(array_merge([(int) $authCtx['user_id']], $enrollmentIds));
            $validatedRecipients = $recipientStmt->fetchAll(PDO::FETCH_ASSOC);
            $foundIds = array_map(static fn(array $row): int => (int) $row['enrollment_id'], $validatedRecipients);
            if (count(array_diff($enrollmentIds, $foundIds)) > 0) {
                safe_error_response('One or more selected enrollments are no longer active in your assigned classes.', 403);
                return;
            }

            $currentSchoolYear = academic_current_school_year($pdo);
            $legacyByEnrollment = [];
            foreach ($validatedRecipients as $row) {
                $legacyByEnrollment[(int) $row['enrollment_id']] = remedial_state_json_is_legacy($row['remedial_state_json']);
            }
            $progressions = remedial_attempts_load($pdo, $enrollmentIds, $legacyByEnrollment);
            $readCache = [];
            if ($emailType === 'Midterm Advisory') {
                $needsLivePreload = array_values(array_filter(
                    $validatedRecipients,
                    static fn(array $row): bool => $row['grades_submitted_at'] === null
                        && $row['midterm_published_at'] !== null
                        && $row['midterm_published_snapshot'] === null
                ));
                if ($needsLivePreload !== []) {
                    faculty_retention_preload($pdo, $needsLivePreload, $readCache);
                }
            }
            foreach ($validatedRecipients as $recipient) {
                $enrollmentId = (int) $recipient['enrollment_id'];
                $progression = $progressions[$enrollmentId] ?? remedial_attempts_empty_progression();
                $isCurrent = strtoupper(trim((string) $recipient['school_year'])) === strtoupper(trim((string) $currentSchoolYear));
                if (!$isCurrent || $recipient['archive_reason'] !== null) {
                    safe_error_response('A selected enrollment is no longer eligible for this notice.', 409);
                    return;
                }
                if ($emailType === 'Midterm Advisory') {
                    if ($recipient['grades_submitted_at'] !== null) {
                        safe_error_response('A selected enrollment is no longer eligible for this notice.', 409);
                        return;
                    }
                    if ($recipient['midterm_published_at'] === null) {
                        safe_error_response('Publish the Midterm advisory before sending Midterm advisory emails.', 409);
                        return;
                    }
                    $midterm = grade_release_midterm_entry_from_snapshot($recipient, $enrollmentId, $pdo, $readCache);
                    if (!faculty_midterm_at_risk($midterm, null, $progression)) {
                        safe_error_response('A selected Student is no longer on the current Midterm Watchlist. Refresh the list before sending.', 409);
                        return;
                    }
                    $noticeDetailsByEnrollment[$enrollmentId] = [
                        'subject' => 'Midterm Academic Advisory: ' . (string) $recipient['cs_name'],
                        'message' => 'Your completed Midterm results in ' . (string) $recipient['cs_name']
                            . ' meet the criteria for a Midterm Advisory. This is an informational notice, not a final course grade or a remedial assignment. Contact '
                            . (string) ($authCtx['display_name'] ?? 'your Faculty instructor') . ' to discuss your progress and available support.',
                    ];
                } else {
                    if ($recipient['grades_submitted_at'] === null || grade_release_has_open_batch($pdo, (int) $recipient['cs_id'])) {
                        safe_error_response('Submit the class grades before sending remedial notices.', 409);
                        return;
                    }
                    $threshold = remedial_attempts_course_grade_threshold($pdo);
                    $finalGwa = $recipient['effective_final_gwa'] !== null ? (float) $recipient['effective_final_gwa'] : null;
                    $pending = null;
                    foreach ($progression['attempts'] ?? [] as $attempt) {
                        if (($attempt['outcome'] ?? '') === 'pending' && !empty($attempt['scheduledDate'])) {
                            $pending = $attempt;
                            break;
                        }
                    }
                    if ($finalGwa === null || $finalGwa < $threshold || $pending === null || ($legacyByEnrollment[$enrollmentId] ?? false)) {
                        safe_error_response('A selected enrollment has no currently scheduled pending remedial attempt. Refresh the list before sending.', 409);
                        return;
                    }
                    $scheduledDate = new DateTimeImmutable((string) $pending['scheduledDate'], new DateTimeZone('Asia/Manila'));
                    $newNoticeSubject = faculty_remedial_email_subject(
                        (string) $recipient['course_code'], (string) $recipient['cs_name'],
                        (int) $pending['attemptNumber'], (string) $pending['scheduledDate']
                    );
                    $newNoticeClassLabel = faculty_remedial_email_class_label((string) $recipient['course_code'], (string) $recipient['cs_name']);
                    $noticeDetailsByEnrollment[$enrollmentId] = [
                        'subject' => $newNoticeSubject,
                        'message' => 'A remedial exam for ' . $newNoticeClassLabel
                            . ' has been scheduled or updated. Attempt ' . (int) $pending['attemptNumber'] . ' is scheduled for ' . $scheduledDate->format('F j, Y')
                            . '. Contact ' . (string) ($authCtx['display_name'] ?? 'your Faculty instructor') . ' if you have questions about this schedule.',
                        'attempt' => (int) $pending['attemptNumber'],
                        'scheduledDate' => (string) $pending['scheduledDate'],
                    ];
                }
            }
        } else {
            $studentIds = $data['studentIds'] ?? [];
            if (!is_array($studentIds) || count($studentIds) === 0) {
                safe_error_response('At least one studentId is required.', 400);
                return;
            }
            $studentIds = array_values(array_unique(array_filter(
                array_map(static fn(mixed $id): int => (int) $id, $studentIds),
                static fn(int $id): bool => $id > 0
            )));
            if (count($studentIds) === 0) {
                safe_error_response('At least one valid studentId is required.', 422);
                return;
            }
            $placeholders = implode(',', array_fill(0, count($studentIds), '?'));
            $recipientStmt = $pdo->prepare(
                "SELECT DISTINCT s.student_id, s.bu_email,
                        TRIM(CONCAT(s.first_name, ' ', COALESCE(s.middle_name, ''), ' ', s.last_name)) AS student_name
                   FROM students s
                   JOIN enrollments e ON e.student_id = s.student_id
                   JOIN class_sections cs ON cs.cs_id = e.cs_id
                 WHERE cs.instructor_user_id = ?
                   AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
                   AND LOWER(e.status) = 'active'
                   AND s.student_id IN ({$placeholders})"
            );
            $recipientStmt->execute(array_merge([(int) $authCtx['user_id']], $studentIds));
            $validatedRecipients = $recipientStmt->fetchAll(PDO::FETCH_ASSOC);
            $ownedIds = array_map(static fn(array $row): int => (int) $row['student_id'], $validatedRecipients);
            if (count(array_diff($studentIds, $ownedIds)) > 0) {
                safe_error_response('One or more students are not enrolled in your classes.', 403);
                return;
            }
        }
        $facultySignature = (string) ($authCtx['display_name'] ?? '');
        $insert = $pdo->prepare(
            "INSERT INTO email_outbox
             (sender_user_id, recipient_email, recipient_name, subject, email_type, message_body, status, operation_uuid, action_uuid)
             VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, ?) RETURNING email_id"
        );
        $finish = $pdo->prepare(
            "UPDATE email_outbox
             SET status = ?, sent_at = ?, failure_reason = ?
             WHERE email_id = ?"
        );
        $actionUuid = email_action_uuid($data);
        $results = [];
        foreach ($validatedRecipients as $recipient) {
            $recipientName = trim((string) $recipient['student_name']);
            $recipientEmail = mb_strtolower(trim((string) ($recipient['bu_email'] ?? '')));
            $recipientSubject = $subject;
            $recipientMessage = $messageText;
            $noticeDetails = null;
            if ($noticeType) {
                $noticeDetails = $noticeDetailsByEnrollment[(int) $recipient['enrollment_id']];
                $recipientSubject = $noticeDetails['subject'];
                $recipientMessage = $noticeDetails['message'];
            }
            $deliveryStatus = 'Failed';
            $deliveryReason = null;
            if ($recipientEmail === '' || !filter_var($recipientEmail, FILTER_VALIDATE_EMAIL)) {
                $deliveryReason = 'Student has no valid email address.';
                $results[] = [
                    'id' => null,
                    'studentId' => (string) $recipient['student_id'],
                    'recipient' => null,
                    'status' => 'Failed',
                    'failureReason' => $deliveryReason,
                ];
            } elseif (strtolower((string) substr(strrchr($recipientEmail, '@') ?: '', 1)) !== 'bicol-u.edu.ph') {
                $deliveryReason = 'Only official @bicol-u.edu.ph addresses can receive DentiSYS email.';
                $results[] = [
                    'id' => null,
                    'studentId' => (string) $recipient['student_id'],
                    'recipient' => $recipientEmail,
                    'status' => 'Failed',
                    'failureReason' => $deliveryReason,
                ];
            } else {
                $operationUuid = uuid_v4_string();
                $messageBody = email_faculty_message_html($recipientName, $facultySignature, $recipientMessage);
                $insert->execute([
                    $authCtx['user_id'], $recipientEmail, $recipientName,
                    $recipientSubject, $emailType, $messageBody, $operationUuid, $actionUuid,
                ]);
                $emailId = (int) $insert->fetchColumn();
                if ($emailId <= 0) {
                    throw new RuntimeException('Email outbox insert did not return a valid identifier.');
                }
                $sent = send_email($recipientEmail, $recipientSubject, $messageBody, $config);
                if ($sent && !email_reaches_recipient($recipientEmail, $config)) {
                    // EML-001: CUSTOM mode delivered it to Mailpit only.
                    $deliveryStatus = 'Suppressed';
                    $deliveryReason = 'Custom e-mail mode: the recipient is not on the allowlist; delivered to Mailpit only.';
                    $finish->execute(['Suppressed', null, $deliveryReason, $emailId]);
                    $results[] = ['id' => (string) $emailId, 'recipient' => $recipientEmail, 'status' => 'Suppressed'];
                } else {
                    $deliveryStatus = $sent ? 'Sent' : 'Failed';
                    $sentAt = $sent ? (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d H:i:s.u') : null;
                    $deliveryReason = $sent ? null : 'SMTP delivery failed or is not configured.';
                    $finish->execute([$deliveryStatus, $sentAt, $deliveryReason, $emailId]);
                    $results[] = [
                        'id' => (string) $emailId,
                        'recipient' => $recipientEmail,
                        'status' => $deliveryStatus,
                    ];
                }
            }
            if ($noticeType) {
                $enrollmentId = (int) $recipient['enrollment_id'];
                $csName = (string) $recipient['cs_name'];
                $verb = match ($deliveryStatus) {
                    'Sent' => 'Sent',
                    'Suppressed' => 'Suppressed',
                    default => 'Failed to send',
                };
                $deliveryLabel = match ($deliveryStatus) {
                    'Sent' => 'Sent',
                    'Suppressed' => 'Suppressed (test mode)',
                    default => 'Failed',
                };
                $actionCode = $emailType === 'Midterm Advisory'
                    ? 'midterm_advisory_email_sent'
                    : 'remedial_notice_email_sent';
                $description = $emailType === 'Midterm Advisory'
                    ? "{$verb} Midterm Advisory email to {$recipientName} for {$csName}."
                    : "{$verb} Remedial notice email (Attempt {$noticeDetails['attempt']}) to {$recipientName} for {$csName}.";
                $afterState = [
                    'recipientEmail' => $recipientEmail !== '' ? $recipientEmail : null,
                    'subject' => $recipientSubject,
                    'delivery' => $deliveryLabel,
                ];
                if ($emailType === 'Remedial Notice') {
                    $afterState['attempt'] = $noticeDetails['attempt'];
                    $afterState['scheduledDate'] = $noticeDetails['scheduledDate'];
                }
                $pdo->beginTransaction();
                try {
                    audit_record_action(
                        $pdo,
                        $config,
                        $authCtx,
                        'faculty_retention',
                        $actionCode,
                        'enrollment',
                        (string) $enrollmentId,
                        $description,
                        [
                            'scope_cs_id' => (int) $recipient['cs_id'],
                            'operation_uuid' => $actionUuid,
                            'event_status' => $deliveryStatus === 'Sent'
                                ? 'Success'
                                : ($deliveryStatus === 'Suppressed' ? 'Warning' : 'Failed'),
                            'reason' => $deliveryStatus === 'Sent' ? null : $deliveryReason,
                            'after' => $afterState,
                        ]
                    );
                    $pdo->commit();
                } catch (\Throwable $auditErr) {
                    if ($pdo->inTransaction()) {
                        $pdo->rollBack();
                    }
                    throw $auditErr;
                }
            }
        }

        $sentCount = count(array_filter($results, static fn(array $row): bool => $row['status'] === 'Sent'));
        $suppressedCount = count(array_filter($results, static fn(array $row): bool => $row['status'] === 'Suppressed'));
        $failedCount = count($results) - $sentCount - $suppressedCount;
        json_response([
            'status' => $failedCount === 0 ? 'ok' : 'partial',
            'message' => $failedCount === 0 && $suppressedCount === 0
                ? 'Notification email(s) sent successfully.'
                : "{$sentCount} email(s) sent; {$suppressedCount} suppressed (test mode); {$failedCount} failed.",
            'sentCount' => $sentCount,
            'suppressedCount' => $suppressedCount,
            'failedCount' => $failedCount,
            'deliveries' => $results,
        ], $failedCount === 0 ? 200 : 207);
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (\Throwable $e) {
        error_log('Faculty email send error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_email_logs(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        json_response([
            'status' => 'ok',
            'actions' => array_map(static function (array $a): array {
                $a['sentAt'] = audit_manila_iso((string) $a['sentAt']);
                return $a;
            }, email_history_actions($pdo, (int) $authCtx['user_id'])),
        ], 200);
    } catch (\Throwable $e) {
        error_log('Faculty email logs error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_reports_summary(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $stmt = $pdo->prepare(
            "SELECT s.student_id, s.student_number,
                    COALESCE(pi.first_name, s.first_name) AS first_name,
                    COALESCE(pi.middle_name, s.middle_name) AS middle_name,
                    COALESCE(pi.last_name, s.last_name) AS last_name,
                    COALESCE(pi.name_suffix, s.name_suffix) AS name_suffix,
                    s.bu_email, s.year_level, s.status, b.consent_status, b.face_enrolled,
                    CASE WHEN cs.grades_submitted_at IS NOT NULL THEN COALESCE(egb.final_gwa, e.final_gwa) ELSE NULL END AS final_gwa,
                    CASE WHEN cs.grades_submitted_at IS NOT NULL THEN COALESCE(egb.final_percentage, e.final_percentage) ELSE NULL END AS final_percentage,
                    CASE WHEN cs.grades_submitted_at IS NOT NULL THEN " . retention_effective_state_sql('e', 'COALESCE(egb.retention_state, e.retention_state)', 'COALESCE(egb.final_gwa, e.final_gwa)') . " ELSE 'active' END AS retention_state,
                    e.remedial_state_json,
                    CASE WHEN cs.grades_submitted_at IS NOT NULL THEN e.grade_components_json ELSE NULL END AS grade_components_json, e.clinic_hours_completed, cs.cs_id, cs.cs_name,
                    cs.school_year, cs.grades_submitted_at,
                    c.course_code, c.name AS course_name, c.units, c.is_clinical
             FROM students s
             JOIN enrollments e ON e.student_id = s.student_id
             JOIN class_sections cs ON cs.cs_id = e.cs_id
             JOIN courses c ON c.course_id = cs.course_id
             LEFT JOIN person_identities pi ON pi.person_id = s.person_id
             LEFT JOIN enrollment_grade_breakdowns egb ON egb.enrollment_id = e.enrollment_id
             LEFT JOIN biometric_profiles b ON s.student_id = b.student_id
             WHERE cs.instructor_user_id = ?
               AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
               AND LOWER(e.status) = 'active'
             ORDER BY s.student_number ASC, cs.cs_id ASC"
        );
        $stmt->execute([$authCtx['user_id']]);
        $students = $stmt ? $stmt->fetchAll(PDO::FETCH_ASSOC) : [];

        $grouped = [];
        // Standing across this Faculty member's courses: the most serious
        // retention state, and a unit-weighted GWA (overall and per school year).
        $stateRank = ['remedial' => 3, 'irregular_reenrollment' => 2, 'cleared' => 1, 'active' => 0];
        $gwaTotals = [];
        foreach ($students as $s) {
            $id = (string) $s['student_id'];
            if (!isset($grouped[$id])) {
                $gwaTotals[$id] = ['all' => ['weighted' => 0.0, 'units' => 0.0], 'years' => []];
                $grouped[$id] = [
                    'id' => $id,
                    'studentId' => $s['student_number'],
                    'name' => trim($s['first_name'] . ' ' . ($s['middle_name'] ? $s['middle_name'] . ' ' : '') . $s['last_name']),
                    'firstName' => $s['first_name'],
                    'middleName' => $s['middle_name'] ?? '',
                    'lastName' => $s['last_name'],
                    'suffix' => $s['name_suffix'],
                    'email' => $s['bu_email'] ?? '',
                    'yearLevel' => $s['year_level'] !== null ? (int) $s['year_level'] : null,
                    'status' => $s['retention_state'],
                    'overallGWA' => null,
                    'gwaBySchoolYear' => [],
                    'faceEnrolled' => (bool) ($s['face_enrolled'] ?? false),
                    'consentStatus' => $s['consent_status'] ?? 'pending',
                    'classId' => (string) $s['cs_id'],
                    'className' => $s['cs_name'],
                    'schoolYear' => $s['school_year'],
                    'clinicHoursCompleted' => (int) $s['clinic_hours_completed'],
                    'enrolledSubjects' => [],
                    'remedialExams' => [],
                ];
            }
            $components = $s['grade_components_json']
                ? json_decode($s['grade_components_json'], true)
                : null;
            $state = strtolower((string) ($s['retention_state'] ?? 'active'));
            if (($stateRank[$state] ?? 0) > ($stateRank[strtolower((string) $grouped[$id]['status'])] ?? 0)) {
                $grouped[$id]['status'] = $state;
            }
            $grouped[$id]['enrolledSubjects'][] = [
                'classId' => (string) $s['cs_id'],
                'schoolYear' => $s['school_year'],
                'code' => $s['course_code'],
                'name' => $s['course_name'],
                'units' => (float) $s['units'],
                'grade' => $s['final_gwa'] !== null ? (float) $s['final_gwa'] : null,
                'isClinical' => (bool) $s['is_clinical'],
                'hasRemedial' => $s['retention_state'] === 'remedial',
                'components' => $components,
            ];
            if ($s['final_gwa'] !== null) {
                $units = (float) ($s['units'] ?? 0) > 0 ? (float) $s['units'] : 1.0;
                $year = (string) $s['school_year'];
                $gwaTotals[$id]['all']['weighted'] += (float) $s['final_gwa'] * $units;
                $gwaTotals[$id]['all']['units'] += $units;
                $gwaTotals[$id]['years'][$year] ??= ['weighted' => 0.0, 'units' => 0.0];
                $gwaTotals[$id]['years'][$year]['weighted'] += (float) $s['final_gwa'] * $units;
                $gwaTotals[$id]['years'][$year]['units'] += $units;
                $grouped[$id]['overallGWA'] = round($gwaTotals[$id]['all']['weighted'] / $gwaTotals[$id]['all']['units'], 2);
                $grouped[$id]['gwaBySchoolYear'][$year] = round(
                    $gwaTotals[$id]['years'][$year]['weighted'] / $gwaTotals[$id]['years'][$year]['units'],
                    2
                );
            }
            $legacyRemedial = $s['grades_submitted_at'] !== null ? remedial_state_json_legacy_payload($s['remedial_state_json']) : null;
            if ($legacyRemedial !== null) {
                $grouped[$id]['remedialExams'][] = $legacyRemedial;
            }
        }
        $mappedStudents = array_values($grouped);
        $graded = array_values(array_filter(array_column($mappedStudents, 'overallGWA'), static fn($value) => $value !== null));
        $atRisk = count(array_filter($mappedStudents, static fn(array $student): bool => $student['status'] === 'remedial'));

        $currentSchoolYear = academic_current_school_year($pdo);
        json_response([
            'status' => 'ok',
            'currentSchoolYear' => $currentSchoolYear,
            'reports' => [
                'currentSchoolYear' => $currentSchoolYear,
                'students' => $mappedStudents,
                'summary' => [
                    'totalStudents' => count($mappedStudents),
                    'averageGWA' => $graded ? round(array_sum($graded) / count($graded), 2) : null,
                    'atRiskCount' => $atRisk,
                    'retentionPassRate' => count($mappedStudents) > 0
                        ? round(((count($mappedStudents) - $atRisk) / count($mappedStudents)) * 100, 2)
                        : null,
                ],
            ],
        ], 200);
    } catch (\Throwable $e) {
        error_log('Faculty reports summary error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_classes_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $currentSchoolYear = academic_current_school_year($pdo);

        $stmt = $pdo->prepare("
            SELECT
                cs.cs_id,
                cs.cs_name,
                cs.course_id,
                cs.instructor_user_id,
                cs.secretary_user_id,
                cs.semester,
                cs.school_year,
                cs.year_level,
                cs.lab_room,
                cs.lec_room,
                cs.block,
                cs.status,
                cs.created_at,
                cs.archive_reason,
                cs.archived_at,
                cs.grades_submitted_at,
                cs.midterm_published_at,
                cs.midterm_published_snapshot,
                cs.term_end_date,
                (SELECT b.status FROM grade_change_batches b WHERE b.cs_id = cs.cs_id AND b.status IN ('draft', 'pending') LIMIT 1) AS grade_change_status,
                cs.meetings_recorded,
                cs.present_grace_minutes,
                cs.late_grace_minutes,
                cs.session_biometric_required,
                cs.session_geofence_enabled,
                cs.session_geofence_radius,
                cs.term_start_date,
                cs.term_end_date,
                cs.join_code,
                cs.join_code_enabled,
                cs.join_auto_approve,
                c.course_code,
                COALESCE(cs.course_title, c.name) AS course_name,
                c.name AS catalog_course_name,
                cs.course_title,
                c.units,
                c.lecture_units,
                c.lab_units,
                c.created_by_user_id AS course_created_by,
                u.display_name AS instructor_name,
                sec.display_name AS secretary_name,
                (SELECT COUNT(*) FROM attendance_sessions sx WHERE sx.cs_id = cs.cs_id AND sx.status = 'scheduled') AS scheduled_session_count,
                (SELECT COUNT(*) FROM enrollments e WHERE e.cs_id = cs.cs_id) AS enrolled_count,
                EXISTS (SELECT 1 FROM attendance_sessions lv
                         WHERE lv.cs_id = cs.cs_id
                           AND lv.status NOT IN ('revoked', 'ended')
                           AND lv.revoked_at IS NULL
                           AND (lv.status = 'active'
                                OR ((NOW() AT TIME ZONE 'Asia/Manila') BETWEEN (lv.session_date + COALESCE(lv.opening_time, TIME '00:00'))
                                        AND (lv.session_date + COALESCE(lv.class_end_time, TIME '23:59')
                                             + CASE WHEN lv.class_end_time < lv.opening_time THEN INTERVAL '1 day' ELSE INTERVAL '0 day' END)))) AS live_session,
                (EXISTS (SELECT 1 FROM assessment_scores sc JOIN assessments a ON a.assessment_id = sc.assessment_id WHERE a.cs_id = cs.cs_id)
                 OR EXISTS (SELECT 1 FROM enrollments eg WHERE eg.cs_id = cs.cs_id AND (eg.final_gwa IS NOT NULL OR eg.final_percentage IS NOT NULL))) AS has_grades
            FROM class_sections cs
            LEFT JOIN courses c ON cs.course_id = c.course_id
            LEFT JOIN user_accounts u ON cs.instructor_user_id = u.user_id
            LEFT JOIN user_accounts sec ON sec.user_id = cs.secretary_user_id
            WHERE cs.instructor_user_id = :faculty_id
            ORDER BY cs.created_at DESC
        ");
        $stmt->execute([':faculty_id' => $authCtx['user_id']]);
        $classes = $stmt->fetchAll(PDO::FETCH_ASSOC);

        $pdo->beginTransaction(); // the join code is created on first load (CLS-004), which needs a savepoint
        $terms = academic_terms_read($pdo);
        $now = attendance_session_now_utc();
        $mapped = array_map(function ($cls) use ($currentSchoolYear, $authCtx, $pdo, $config, $terms, $now) {
            $meetings = class_meetings_read($pdo, $cls);
            $join = class_join_settings($pdo, $config, $cls, false); // Faculty only: never in Secretary or Student payloads
            $submitted = $cls['grades_submitted_at'] !== null;
            $archived = $cls['archive_reason'] !== null;
            $midtermPublished = !$submitted && !$archived && $cls['midterm_published_at'] !== null;
            $midtermPublishedAt = $midtermPublished
                ? (new DateTimeImmutable((string) $cls['midterm_published_at']))->setTimezone(new DateTimeZone('Asia/Manila'))->format('c')
                : null;
            $midtermAdvisoryDirty = false;
            $midtermAtRiskCount = 0;
            if (!$submitted && !$archived) {
                $midtermPreview = grade_release_compute_midterm_preview($pdo, (int) $cls['cs_id'], $cls);
                $midtermAdvisoryDirty = (bool) ($midtermPreview['dirty'] ?? false);
                if ($midtermPublished) {
                    if ($cls['midterm_published_snapshot'] !== null) {
                        $snapshot = grade_release_parse_midterm_snapshot($cls['midterm_published_snapshot']);
                        foreach ($snapshot['entries'] as $entry) {
                            if (!empty($entry['isAtRisk'])) {
                                $midtermAtRiskCount++;
                            }
                        }
                    } else {
                        $midtermAtRiskCount = count($midtermPreview['atRisk'] ?? []);
                    }
                } else {
                    $midtermAtRiskCount = count($midtermPreview['atRisk'] ?? []);
                }
            }
            return [
                'id' => (string) $cls['cs_id'],
                'csId' => (int) $cls['cs_id'],
                'csName' => $cls['cs_name'],
                'courseId' => (int) $cls['course_id'],
                'courseCode' => $cls['course_code'] ?? 'DENT',
                'courseName' => $cls['course_name'] ?? $cls['cs_name'],
                'catalogCourseName' => $cls['catalog_course_name'] ?? null,
                'courseTitle' => $cls['course_title'],
                'units' => (float) ($cls['units'] ?? 3.0),
                'lectureUnits' => $cls['lecture_units'] !== null ? (float) $cls['lecture_units'] : null,
                'labUnits' => $cls['lab_units'] !== null ? (float) $cls['lab_units'] : null,
                'hasGrades' => filter_var($cls['has_grades'], FILTER_VALIDATE_BOOLEAN),
                // Units of a shared course may be changed by the Faculty member
                // who created it, or set once when never recorded.
                'courseUnitsEditable' => ($cls['lecture_units'] === null && $cls['lab_units'] === null)
                    || (int) ($cls['course_created_by'] ?? 0) === (int) $authCtx['user_id'],
                'schoolYear' => $cls['school_year'],
                'isCurrentSchoolYear' => strcasecmp((string) $cls['school_year'], $currentSchoolYear) === 0,
                'isHistorical' => $cls['grades_submitted_at'] !== null && strcasecmp((string) $cls['school_year'], $currentSchoolYear) !== 0,
                'gradesSubmitted' => $cls['grades_submitted_at'] !== null,
                'midtermPublished' => $midtermPublished,
                'midtermPublishedAt' => $midtermPublishedAt,
                'midtermAdvisoryDirty' => $midtermAdvisoryDirty,
                'midtermAtRiskCount' => $midtermAtRiskCount,
                // GRD-004 class card chip: not_submitted | late | submitted | submitted_late, and the open grade change (draft | pending | null).
                'gradeDeadlineStatus' => grade_submission_deadline_status(grade_submission_deadline(grade_submission_term($terms, $cls), $cls), $cls['grades_submitted_at'], $now),
                'gradeChangeStatus' => $cls['grade_change_status'],
                'archiveReason' => $cls['archive_reason'],
                'archivedAt' => $cls['archived_at'],
                'isArchived' => $cls['archive_reason'] !== null || ($cls['grades_submitted_at'] !== null && strcasecmp((string) $cls['school_year'], $currentSchoolYear) !== 0),
                'scheduledSessionCount' => $cls['archive_reason'] !== null || $cls['grades_submitted_at'] !== null ? 0 : (int) $cls['scheduled_session_count'],
                'liveSession' => $cls['archive_reason'] === null && filter_var($cls['live_session'], FILTER_VALIDATE_BOOLEAN),
                'secretaryName' => $cls['secretary_name'],
                'semester' => $cls['semester'],
                'yearLevel' => (int) ($cls['year_level'] ?? 1),
                'block' => $cls['block'] ?? 'A',
                // The current class-section schema stores rooms, not schedules.
                // Keep this compatibility key without conflating either room with a schedule.
                'schedule' => null,
                'meetings' => $meetings,
                'presentGraceMinutes' => (int) $cls['present_grace_minutes'],
                'lateGraceMinutes' => (int) $cls['late_grace_minutes'],
                'sessionBiometricRequired' => filter_var($cls['session_biometric_required'], FILTER_VALIDATE_BOOLEAN),
                'sessionGeofenceEnabled' => filter_var($cls['session_geofence_enabled'], FILTER_VALIDATE_BOOLEAN),
                'sessionGeofenceRadius' => (int) $cls['session_geofence_radius'],
                'labRoom' => filter_var($cls['meetings_recorded'], FILTER_VALIDATE_BOOLEAN) ? class_meetings_display($meetings, 'Laboratory', $cls['lab_room'] ?? '') : ($cls['lab_room'] ?? ''),
                'lecRoom' => filter_var($cls['meetings_recorded'], FILTER_VALIDATE_BOOLEAN) ? class_meetings_display($meetings, 'Lecture', $cls['lec_room'] ?? '') : ($cls['lec_room'] ?? ''),
                'enrolledCount' => (int) ($cls['enrolled_count'] ?? 0),
                'instructorName' => $cls['instructor_name'] ?? 'Faculty',
                'status' => $cls['status'] ?? 'Active',
                'joinCode' => $join['open'] ? $join['code'] : null,
                'joinCodeEnabled' => $join['open'] && $join['enabled'],
            ];
        }, $classes);
        $pdo->commit();

        json_response([
            'status' => 'ok',
            'currentSchoolYear' => $currentSchoolYear,
            'classes' => $mapped,
            'academicTerms' => array_values(array_filter(academic_terms_list($pdo), static fn(array $term): bool => $term['id'] !== null && $term['schoolYear'] === $currentSchoolYear && $term['endDate'] >= (new DateTimeImmutable('now', new DateTimeZone('Asia/Manila')))->format('Y-m-d'))),
        ], 200);
    } catch (\Throwable $e) {
        error_log('Faculty classes get error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_courses_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $stmt = $pdo->query("SELECT course_id, course_code, name, units, lecture_units, lab_units, year_level, semester, is_clinical FROM courses WHERE status = 'active' ORDER BY course_code ASC");
        $courses = $stmt ? $stmt->fetchAll(PDO::FETCH_ASSOC) : [];

        $mapped = array_map(function ($c) {
            return [
                'id' => (int) $c['course_id'],
                'courseCode' => $c['course_code'],
                'name' => $c['name'],
                'units' => (float) $c['units'],
                'lectureUnits' => $c['lecture_units'] !== null ? (float) $c['lecture_units'] : null,
                'labUnits' => $c['lab_units'] !== null ? (float) $c['lab_units'] : null,
                'yearLevel' => (int) ($c['year_level'] ?? 1),
                'semester' => $c['semester'] ?? '1ST',
                'isClinical' => (bool) ($c['is_clinical'] ?? false),
            ];
        }, $courses);

        json_response([
            'status' => 'ok',
            'courses' => $mapped,
        ], 200);
    } catch (\Throwable $e) {
        error_log('Faculty courses get error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function faculty_check_schedule_conflict(PDO $pdo, string $schoolYear, string $semester, int $instructorId, ?string $lecRoom, ?string $labRoom, int $excludeCsId = 0, ?array $meetings = null): ?string
{
    $proposed = $meetings ?? array_merge(class_meetings_legacy($lecRoom, 'Lecture'), class_meetings_legacy($labRoom, 'Laboratory'));
    return class_meetings_conflict($pdo, $schoolYear, $semester, $instructorId, $proposed, $excludeCsId);
}

function faculty_parse_component_units(array $data): array
{
    $parse = static function (string $field) use ($data): ?float {
        if (!array_key_exists($field, $data) || $data[$field] === null || $data[$field] === '') {
            return null;
        }
        $raw = $data[$field];
        if (is_bool($raw) || !is_numeric($raw) || !is_finite((float) $raw)) {
            throw new ValidationException([$field => 'Units must be a number.']);
        }
        $value = round((float) $raw, 1);
        if ($value < 0 || $value > 20) {
            throw new ValidationException([$field => 'Units must be between 0 and 20.']);
        }
        return $value > 0 ? $value : null;
    };
    return [$parse('lectureUnits'), $parse('labUnits')];
}

/**
 * Find a catalog course by code, or create it when the code is new.
 * The shared catalog name is never renamed here; a Faculty member's own title
 * is stored per class section instead.
 */
function faculty_resolve_catalog_course(
    PDO $pdo,
    string $courseCode,
    string $courseName,
    ?float $lectureUnits,
    ?float $labUnits,
    int $yearLevel,
    string $semester,
    int $userId
): array {
    $find = $pdo->prepare('SELECT course_id, name, lecture_units, lab_units, status FROM courses WHERE LOWER(course_code) = LOWER(?)');
    $find->execute([$courseCode]);
    $existing = $find->fetch(PDO::FETCH_ASSOC);
    if (is_array($existing) && $existing['status'] === 'retired') { // ADM-001 SA16: a retired code cannot be typed again
        throw new AttendanceSessionException('This course was retired. Ask the Superadmin to restore it.', 409, 'course_retired');
    }
    if (is_array($existing)) {
        // Record the lecture/lab split once for older courses that never had it.
        if ($existing['lecture_units'] === null && $existing['lab_units'] === null
            && ($lectureUnits !== null || $labUnits !== null)) {
            $pdo->prepare('UPDATE courses SET lecture_units = ?, lab_units = ? WHERE course_id = ?')
                ->execute([$lectureUnits ?? 0, $labUnits ?? 0, (int) $existing['course_id']]);
        }
        return ['courseId' => (int) $existing['course_id'], 'catalogName' => (string) $existing['name'], 'created' => false];
    }
    if ($lectureUnits === null && $labUnits === null) {
        throw new ValidationException(['lectureUnits' => 'A new course needs lecture units, laboratory units, or both.']);
    }
    $total = ($lectureUnits ?? 0) + ($labUnits ?? 0);
    if ($total > 99.9) {
        throw new ValidationException(['lectureUnits' => 'Total units are too large.']);
    }
    $title = $courseName !== '' ? $courseName : $courseCode;
    $insert = $pdo->prepare("
        INSERT INTO courses (course_code, name, units, lecture_units, lab_units, year_level, semester, grading_config, created_by_user_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, '[]'::jsonb, ?)
        RETURNING course_id
    ");
    $insert->execute([
        $courseCode, $title, $total, $lectureUnits ?? 0, $labUnits ?? 0,
        $yearLevel, normalize_course_semester($semester), $userId,
    ]);
    return ['courseId' => (int) $insert->fetchColumn(), 'catalogName' => $title, 'created' => true];
}

/** Per-class display title: NULL when it matches the shared catalog name. */
function faculty_class_course_title(string $requestedTitle, string $catalogName): ?string
{
    $title = trim($requestedTitle);
    if ($title === '' || $title === trim($catalogName)) {
        return null;
    }
    if (mb_strlen($title) > 255) {
        throw new ValidationException(['courseName' => 'Course title must be at most 255 characters.']);
    }
    return $title;
}

/** Any recorded score or computed course grade in the class section. */
function faculty_class_has_grades(PDO $pdo, int $csId): bool
{
    $stmt = $pdo->prepare(
        "SELECT EXISTS (
                SELECT 1 FROM assessment_scores sc
                  JOIN assessments a ON a.assessment_id = sc.assessment_id
                 WHERE a.cs_id = ?
            ) OR EXISTS (
                SELECT 1 FROM enrollments e
                 WHERE e.cs_id = ? AND (e.final_gwa IS NOT NULL OR e.final_percentage IS NOT NULL)
            )"
    );
    $stmt->execute([$csId, $csId]);
    return (bool) $stmt->fetchColumn();
}

/**
 * Canonical semester code stored on a class section ('1ST', '2ND', 'SUMMER'),
 * the same form the seeded classes and grading configurations use, so one
 * course offering never splits into two because of spelling.
 */
function faculty_class_semester_label(string $semester): string
{
    return match (normalize_course_semester($semester)) {
        '1ST' => '1ST',
        '2ND' => '2ND',
        'Summer' => 'SUMMER',
        default => throw new ValidationException(['semester' => 'Semester must be 1st Semester, 2nd Semester, or Summer.']),
    };
}

function normalize_course_semester(?string $sem): ?string
{
    return academic_term_semester($sem);
}

function handle_faculty_class_create(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];

    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }

        $data = $body['data'];
        $csName = normalize_spaces(validate_required_string($data, 'csName', 2, 255));
        $courseId = (int) ($data['courseId'] ?? 0);
        $courseCode = isset($data['courseCode']) ? normalize_spaces((string) $data['courseCode'], true) : '';
        $courseName = isset($data['courseName']) ? normalize_spaces((string) $data['courseName']) : '';
        $pdo->beginTransaction();
        academic_terms_lock($pdo);
        $term = academic_term_for_class_create($pdo, $data);
        if ($term['end_date'] < (new DateTimeImmutable('now', new DateTimeZone('Asia/Manila')))->format('Y-m-d')) {
            throw new ValidationException(['academicTermId' => 'This term has ended. Pick a current or upcoming term.']);
        }
        $schoolYear = $term['school_year'];
        $semester = faculty_class_semester_label($term['semester']);
        $rawYearLevel = $data['yearLevel'] ?? 1;
        $yearLevel = is_numeric($rawYearLevel) ? (int) $rawYearLevel : 0;
        if ($yearLevel < 1 || $yearLevel > 6) {
            throw new ValidationException(['yearLevel' => 'Year level must be an integer between 1 and 6.']);
        }
        $block = normalize_spaces(validate_optional_string($data, 'block', 1, 50), true) ?: 'A';
        $labRoom = normalize_spaces(validate_optional_string($data, 'labRoom', 1, 100));
        $lecRoom = normalize_spaces(validate_optional_string($data, 'lecRoom', 1, 100));
        $meetings = array_key_exists('meetings', $data) ? class_meetings_validate($data['meetings']) : null;
        [$lectureUnits, $labUnits] = faculty_parse_component_units($data);
        if (mb_strlen($courseCode) > 50) {
            throw new ValidationException(['courseCode' => 'Course code must be at most 50 characters.']);
        }

        $courseTitle = null;
        if ($courseCode !== '') {
            $course = faculty_resolve_catalog_course(
                $pdo, $courseCode, $courseName, $lectureUnits, $labUnits, $yearLevel, $semester, (int) $authCtx['user_id']
            );
            $courseId = $course['courseId'];
            $courseTitle = faculty_class_course_title($courseName, $course['catalogName']);
        } elseif ($courseId > 0) {
            $catalogStmt = $pdo->prepare('SELECT name, status FROM courses WHERE course_id = ?');
            $catalogStmt->execute([$courseId]);
            $catalog = $catalogStmt->fetch(PDO::FETCH_ASSOC);
            if ($catalog === false) {
                $courseId = 0;
            } elseif ($catalog['status'] === 'retired') {
                throw new AttendanceSessionException('This course was retired. Ask the Superadmin to restore it.', 409, 'course_retired');
            } else {
                $courseTitle = faculty_class_course_title($courseName, (string) $catalog['name']);
            }
        }

        if ($courseId <= 0) {
            $pdo->rollBack();
            safe_error_response('Valid courseId or courseCode is required.', 400);
            return;
        }

        class_rooms_require_active($pdo, $lecRoom, $labRoom, $meetings ?? []);
        $conflictErr = faculty_check_schedule_conflict($pdo, $schoolYear, $semester, (int) $authCtx['user_id'], $lecRoom, $labRoom, 0, $meetings);
        if ($conflictErr !== null) {
            $pdo->rollBack();
            safe_error_response($conflictErr, 422);
            return;
        }
        $overlaps = class_meetings_overlap_gate($pdo, $data, $term['start_date'], $term['end_date'], (int) $authCtx['user_id'],
            $meetings ?? array_merge(class_meetings_legacy($lecRoom, 'Lecture'), class_meetings_legacy($labRoom, 'Laboratory')), 0);

        $termCode = "{$schoolYear}-{$semester}";

        try {
            $stmt = $pdo->prepare("
                INSERT INTO class_sections (
                    cs_name, course_id, course_title, instructor_user_id, semester, school_year, year_level, lab_room, lec_room, block, status, term_code, term_start_date, term_end_date, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, NULL, NULL, CURRENT_TIMESTAMP(6)) RETURNING cs_id
            ");
            $stmt->execute([
                $csName, $courseId, $courseTitle, $authCtx['user_id'], $semester, $schoolYear, $yearLevel, $labRoom, $lecRoom, $block, $termCode
            ]);
            $newCsId = (int) $stmt->fetchColumn();
            if ($meetings !== null) class_meetings_save($pdo, $newCsId, $meetings);

            $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
            $auditCtx = audit_begin_operation($pdo);
            audit_finish_operation($pdo, $auditCtx, [
                'module_code' => 'class_management',
                'action_code' => 'class_create',
                'event_status' => 'Success',
                'actor_user_id' => $authCtx['user_id'],
                'actor_username' => $authCtx['login_email'],
                'actor_role' => $authCtx['role'],
                'actor_display_name' => $authCtx['display_name'],
                'session_id' => $authCtx['session_id'],
                'scope_cs_id' => $newCsId,
                'target_type' => 'class_section',
                'target_id' => (string) $newCsId,
                'description' => "Created class section '{$csName}' for term {$termCode}.",
                'reason' => null,
                'http_method' => $context['http_method'],
                'endpoint' => $context['endpoint'],
                'request_id' => $context['request_id'],
                'ip_address' => $context['ip_address'],
                'user_agent' => $context['user_agent'],
            ], $macKey, null, ['csId' => $newCsId, 'meetings' => $meetings ?? array_merge(class_meetings_legacy($lecRoom, 'Lecture'), class_meetings_legacy($labRoom, 'Laboratory'))]);
            class_meetings_overlap_confirmed($pdo, $config, $authCtx, $context, $newCsId, $csName, $overlaps);

            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) { $pdo->rollBack(); }
            throw $e;
        }

        json_response([
            'status' => 'ok',
            'message' => 'Class section created successfully.',
            'csId' => $newCsId,
        ], 201);
    } catch (ValidationException $e) {
        if (isset($pdo) && $pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        validation_error_response($e->getErrors());
    } catch (AttendanceSessionException $e) {
        if (isset($pdo) && $pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        attendance_session_exception_response($e);
    } catch (\Throwable $e) {
        if (isset($pdo) && $pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        error_log('Faculty class create error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_class_update(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];

    $pdo = null;
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }

        $data = $body['data'];
        $rawCsId = $data['csId'] ?? null;
        if (is_int($rawCsId)) {
            $csId = $rawCsId;
        } elseif (is_string($rawCsId) && ctype_digit(trim($rawCsId))) {
            $csId = (int) trim($rawCsId);
        } else {
            safe_error_response('Valid csId is required.', 400);
            return;
        }
        if ($csId <= 0) {
            safe_error_response('Valid csId is required.', 400);
            return;
        }

        $errors = [];
        $protectedFields = [
            'courseId' => 'Course catalog identity is controlled and cannot be edited here.',
            'termCode' => 'Protected term identity is controlled and cannot be edited here.',
            'termStartDate' => 'Protected term identity is controlled and cannot be edited here.',
            'termEndDate' => 'Protected term identity is controlled and cannot be edited here.',
            'instructorUserId' => 'Class-section ownership is controlled and cannot be edited here.',
            'secretaryUserId' => 'Class-section assignment is controlled and cannot be edited here.',
            'status' => 'Class-section status is controlled and cannot be edited here.',
            'schedule' => 'Schedule is not a persisted class-section field; edit lecRoom or labRoom separately.',
        ];
        foreach ($protectedFields as $field => $message) {
            if (array_key_exists($field, $data)) {
                $errors[$field] = $message;
            }
        }

        $allowedFields = ['csId', 'csName', 'block', 'yearLevel', 'lecRoom', 'labRoom', 'courseCode', 'courseName', 'semester', 'schoolYear', 'lectureUnits', 'labUnits', 'meetings', 'confirmOverlap', 'confirmAutoSessions'];
        foreach (array_keys($data) as $field) {
            if (!in_array($field, $allowedFields, true) && !array_key_exists($field, $protectedFields)) {
                $errors[$field] = 'This field is not editable through the class-section contract.';
            }
        }
        if ($errors !== []) {
            throw new ValidationException($errors);
        }

        $meetings = array_key_exists('meetings', $data) ? class_meetings_validate($data['meetings']) : null;
        $updates = [];
        $params = [];
        if (array_key_exists('csName', $data)) {
            $updates[] = 'cs_name = ?';
            $params[] = normalize_spaces(validate_required_string($data, 'csName', 2, 255));
        }
        if (array_key_exists('block', $data)) {
            $updates[] = 'block = ?';
            $params[] = normalize_spaces(validate_required_string($data, 'block', 1, 50), true);
        }
        // Course, semester and school year may change only for a current
        // school-year class that has no scores or grades yet (checked below).
        $termFieldsRequested = [];
        if (array_key_exists('semester', $data)) {
            $termFieldsRequested['semester'] = faculty_class_semester_label(validate_required_string($data, 'semester', 1, 30));
        }
        if (array_key_exists('schoolYear', $data)) {
            $sYear = validate_required_string($data, 'schoolYear', 4, 30);
            academic_require_current_school_year($pdo, $sYear);
            $termFieldsRequested['schoolYear'] = $sYear;
        }
        [$editLectureUnits, $editLabUnits] = faculty_parse_component_units($data);
        if (array_key_exists('yearLevel', $data)) {
            $rawYearLevel = $data['yearLevel'];
            if (is_int($rawYearLevel)) {
                $yearLevel = $rawYearLevel;
            } elseif (is_string($rawYearLevel) && ctype_digit(trim($rawYearLevel))) {
                $yearLevel = (int) trim($rawYearLevel);
            } else {
                throw new ValidationException(['yearLevel' => 'Year level must be an integer between 1 and 6.']);
            }
            if ($yearLevel < 1 || $yearLevel > 6) {
                throw new ValidationException(['yearLevel' => 'Year level must be an integer between 1 and 6.']);
            }
            $updates[] = 'year_level = ?';
            $params[] = $yearLevel;
        }
        if (array_key_exists('lecRoom', $data)) {
            $updates[] = 'lec_room = ?';
            $params[] = normalize_spaces(validate_optional_string($data, 'lecRoom', 1, 100));
        }
        if (array_key_exists('labRoom', $data)) {
            $updates[] = 'lab_room = ?';
            $params[] = normalize_spaces(validate_optional_string($data, 'labRoom', 1, 100));
        }
        $hasCourseUpdates = array_key_exists('courseCode', $data) || array_key_exists('courseName', $data);
        $hasUnitUpdates = array_key_exists('lectureUnits', $data) || array_key_exists('labUnits', $data);
        if ($updates === [] && !$hasCourseUpdates && $termFieldsRequested === [] && !$hasUnitUpdates && $meetings === null) {
            throw new ValidationException(['fields' => 'At least one editable class-section field is required.']);
        }

        $pdo->beginTransaction();
        try {
            $select = $pdo->prepare("
                SELECT cs_id, cs_name, course_id, course_title, instructor_user_id, semester, school_year,
                       year_level, lab_room, lec_room, block, status, term_code,
                       term_start_date, term_end_date, meetings_recorded
                FROM class_sections
                WHERE cs_id = ? AND instructor_user_id = ?
                FOR UPDATE
            ");
            $select->execute([$csId, $authCtx['user_id']]);
            $before = $select->fetch(PDO::FETCH_ASSOC);
            if (!$before) {
                $pdo->rollBack();
                safe_error_response('Class section not found or not assigned to this faculty member.', 403);
                return;
            }
            if (academic_class_section_is_closed($pdo, $csId)) {
                $pdo->rollBack();
                safe_error_response(academic_view_only_message($pdo, $csId, 'Historical class sections are view-only and cannot be edited.'), 409);
                return;
            }

            $currentCourseStmt = $pdo->prepare('SELECT course_code, name FROM courses WHERE course_id = ?');
            $currentCourseStmt->execute([(int) $before['course_id']]);
            $currentCourse = $currentCourseStmt->fetch(PDO::FETCH_ASSOC) ?: ['course_code' => '', 'name' => ''];
            $newCode = isset($data['courseCode']) ? normalize_spaces((string) $data['courseCode'], true) : '';
            $codeChanges = $newCode !== '' && strcasecmp($newCode, (string) $currentCourse['course_code']) !== 0;
            $semesterChanges = isset($termFieldsRequested['semester'])
                && strcasecmp($termFieldsRequested['semester'], (string) $before['semester']) !== 0;
            $yearChanges = isset($termFieldsRequested['schoolYear'])
                && strcasecmp($termFieldsRequested['schoolYear'], (string) $before['school_year']) !== 0;
            if (($codeChanges || $semesterChanges || $yearChanges) && faculty_class_has_grades($pdo, $csId)) {
                $pdo->rollBack();
                safe_error_response('Course, semester, and school year cannot be changed after scores or grades have been recorded for this class.', 409);
                return;
            }
            if ($semesterChanges || $yearChanges) {
                $pdo->rollBack();
                safe_error_response('Semester and school year cannot be changed when editing a class.', 409);
                return;
            }

            $unitsRequested = array_key_exists('lectureUnits', $data) || array_key_exists('labUnits', $data);
            if ($unitsRequested && !$codeChanges) {
                $unitsCourseStmt = $pdo->prepare('SELECT course_id, lecture_units, lab_units, created_by_user_id FROM courses WHERE course_id = ? FOR UPDATE');
                $unitsCourseStmt->execute([(int) $before['course_id']]);
                $unitsCourse = $unitsCourseStmt->fetch(PDO::FETCH_ASSOC);
                $splitRecorded = is_array($unitsCourse) && ($unitsCourse['lecture_units'] !== null || $unitsCourse['lab_units'] !== null);
                if ($splitRecorded && (int) ($unitsCourse['created_by_user_id'] ?? 0) !== (int) $authCtx['user_id']) {
                    $pdo->rollBack();
                    safe_error_response('Only the Faculty member who created this course can change its lecture and laboratory units.', 409);
                    return;
                }
                if (faculty_class_has_grades($pdo, $csId)) {
                    $pdo->rollBack();
                    safe_error_response('Lecture and laboratory units cannot change after scores or grades have been recorded for this class.', 409);
                    return;
                }
                if ($editLectureUnits === null && $editLabUnits === null) {
                    throw new ValidationException(['lectureUnits' => 'Choose lecture units, laboratory units, or both.']);
                }
                if ((float) ($unitsCourse['lab_units'] ?? 0) > 0 && (float) ($editLabUnits ?? 0) == 0) {
                    $labOffering = $pdo->prepare(
                        "SELECT cs.cs_name, ua.display_name
                           FROM assessments a
                           JOIN class_sections cs ON cs.cs_id = a.cs_id
                           JOIN user_accounts ua ON ua.user_id = cs.instructor_user_id
                           JOIN grading_category_period_memberships gcp
                             ON gcp.category_id = a.grading_category_id AND gcp.grading_period = a.grading_period
                          WHERE gcp.component = 'Laboratory'
                            AND cs.course_id = ?
                            AND UPPER(cs.school_year) = UPPER(?)
                          ORDER BY cs.cs_id, a.assessment_id
                          LIMIT 1"
                    );
                    $labOffering->execute([(int) $before['course_id'], academic_current_school_year($pdo)]);
                    $labRow = $labOffering->fetch(PDO::FETCH_ASSOC);
                    if ($labRow) {
                        $pdo->rollBack();
                        emit_response(build_json_response([
                            'status' => 'error',
                            'code' => 'COURSE_LABORATORY_ASSESSMENTS_EXIST',
                            'message' => sprintf(
                                '%s (%s) has Laboratory assessments. Delete them in Grade Computation before removing Laboratory units.',
                                $labRow['cs_name'],
                                $labRow['display_name']
                            ),
                            'requestId' => function_exists('request_id') ? request_id() : null,
                        ], 409));
                        return;
                    }
                }
                $pdo->prepare('UPDATE courses SET lecture_units = ?, lab_units = ?, units = ? WHERE course_id = ?')->execute([
                    $editLectureUnits ?? 0,
                    $editLabUnits ?? 0,
                    ($editLectureUnits ?? 0) + ($editLabUnits ?? 0),
                    (int) $before['course_id'],
                ]);
            }

            if ($hasCourseUpdates) {
                $catalogName = (string) $currentCourse['name'];
                if ($codeChanges) {
                    $course = faculty_resolve_catalog_course(
                        $pdo,
                        $newCode,
                        isset($data['courseName']) ? normalize_spaces((string) $data['courseName']) : '',
                        $editLectureUnits,
                        $editLabUnits,
                        (int) ($data['yearLevel'] ?? $before['year_level'] ?? 1),
                        (string) ($termFieldsRequested['semester'] ?? $before['semester']),
                        (int) $authCtx['user_id']
                    );
                    $catalogName = $course['catalogName'];
                    $updates[] = 'course_id = ?';
                    $params[] = $course['courseId'];
                }
                if (array_key_exists('courseName', $data) || $codeChanges) {
                    // The title belongs to this class only; the shared catalog
                    // course is never renamed for other Faculty.
                    $updates[] = 'course_title = ?';
                    $params[] = faculty_class_course_title(normalize_spaces((string) ($data['courseName'] ?? '')), $catalogName);
                }
            }

            $checkLec = array_key_exists('lecRoom', $data) ? $data['lecRoom'] : ($before['lec_room'] ?? null);
            $checkLab = array_key_exists('labRoom', $data) ? $data['labRoom'] : ($before['lab_room'] ?? null);
            $before['meetings'] = class_meetings_read($pdo, $before);
            // Older clients can still edit a room without resending meeting times.
            if ($meetings === null && (array_key_exists('lecRoom', $data) || array_key_exists('labRoom', $data))) {
                if (filter_var($before['meetings_recorded'], FILTER_VALIDATE_BOOLEAN)) {
                    $meetings = $before['meetings'];
                    foreach (['lecRoom' => 'Lecture', 'labRoom' => 'Laboratory'] as $field => $component) {
                        if (!array_key_exists($field, $data)) continue;
                        $room = trim((string) ($data[$field] ?? ''));
                        $parsed = class_meetings_legacy($room, $component);
                        if ($parsed !== [] || $room === '') {
                            $meetings = array_merge(array_values(array_filter($meetings, static fn(array $row): bool => $row['component'] !== $component)), $parsed);
                        } else {
                            foreach ($meetings as &$row) {
                                if ($row['component'] === $component) $row['room'] = $room;
                            }
                            unset($row);
                        }
                    }
                    $meetings = class_meetings_validate($meetings);
                } else {
                    $meetings = array_merge(class_meetings_legacy($checkLec, 'Lecture'), class_meetings_legacy($checkLab, 'Laboratory'));
                }
            }
            class_rooms_require_active($pdo, $checkLec, $checkLab, $meetings ?? $before['meetings']);
            $conflictErr = faculty_check_schedule_conflict($pdo, (string) $before['school_year'], (string) $before['semester'], (int) $authCtx['user_id'], $checkLec, $checkLab, $csId, $meetings ?? $before['meetings']);
            if ($conflictErr !== null) {
                $pdo->rollBack();
                safe_error_response($conflictErr, 422);
                return;
            }
            $overlaps = [];
            $autoDiff = null;
            if ($meetings !== null) { // only a schedule save asks; a rename or unit edit does not
                $termDates = academic_resolve_class_term_dates($before, academic_terms_read($pdo));
                $overlaps = class_meetings_overlap_gate($pdo, $data, $termDates['startDate'], $termDates['endDate'], (int) $authCtx['user_id'], $meetings, $csId);
                $autoDiff = auto_sessions_schedule_gate($pdo, $config, $data, auto_sessions_class_row($pdo, $csId), $meetings); // ATT-008
            }

            if ($updates !== []) {
                $update = $pdo->prepare(
                    'UPDATE class_sections SET ' . implode(', ', $updates) . ' WHERE cs_id = ? AND instructor_user_id = ?'
                );
                $update->execute(array_merge($params, [$csId, $authCtx['user_id']]));
            }

            if ($meetings !== null) class_meetings_save($pdo, $csId, $meetings);
            if ($autoDiff !== null) { // ATT-008: upcoming auto-sessions follow the new schedule, added meetings get theirs at once
                $autoContext = $context + ['operation_uuid' => uuid_v4_string()];
                auto_sessions_apply_diff($pdo, $config, $authCtx, $autoContext, $autoDiff);
                auto_sessions_top_up($pdo, $config, $csId, $autoContext);
            }
            $select->execute([$csId, $authCtx['user_id']]);
            $after = $select->fetch(PDO::FETCH_ASSOC);
            if (!$after) {
                throw new RuntimeException('Updated class section could not be reloaded.');
            }

            $after['meetings'] = class_meetings_read($pdo, $after);
            // R3/R4: no row when nothing changed; otherwise only the changed fields.
            // meetings_recorded only flips when a legacy class is first saved with meetings, not a user change.
            $cmpBefore = $before;
            $cmpAfter = $after;
            unset($cmpBefore['meetings_recorded'], $cmpAfter['meetings_recorded']);
            $changed = audit_changed_fields($cmpBefore, $cmpAfter);
            if ($changed !== null) {
                $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
                $auditCtx = audit_begin_operation($pdo);
                audit_finish_operation($pdo, $auditCtx, [
                    'module_code' => 'class_management',
                    'action_code' => 'class_update',
                    'event_status' => 'Success',
                    'actor_user_id' => $authCtx['user_id'],
                    'actor_username' => $authCtx['login_email'],
                    'actor_role' => $authCtx['role'],
                    'actor_display_name' => $authCtx['display_name'],
                    'session_id' => $authCtx['session_id'],
                    'scope_cs_id' => $csId,
                    'target_type' => 'class_section',
                    'target_id' => (string) $csId,
                    'description' => "Updated class section '{$after['cs_name']}'.",
                    'reason' => null,
                    'http_method' => $context['http_method'],
                    'endpoint' => $context['endpoint'],
                    'request_id' => $context['request_id'],
                    'ip_address' => $context['ip_address'],
                    'user_agent' => $context['user_agent'],
                ], $macKey, $changed[0], $changed[1]);
            }
            class_meetings_overlap_confirmed($pdo, $config, $authCtx, $context, $csId, (string) $after['cs_name'], $overlaps);

            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }

        json_response([
            'status' => 'ok',
            'message' => 'Class section updated successfully.',
            'csId' => $csId,
        ], 200);
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (AttendanceSessionException $e) {
        attendance_session_exception_response($e);
    } catch (Throwable $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) {
            $pdo->rollBack();
        }
        error_log('Faculty class update error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_class_available_students(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $csId = (int) ($_GET['csId'] ?? 0);
        if ($csId <= 0) {
            safe_error_response('Parameter csId is required.', 400);
            return;
        }
        if (faculty_owned_class_id($pdo, (int) $authCtx['user_id'], (string) $csId) <= 0) {
            safe_error_response('Class is not assigned to this faculty member.', 403);
            return;
        }

        $stmt = $pdo->prepare("
            SELECT s.student_id, s.student_number, s.name_prefix, s.first_name, s.middle_name, s.last_name, s.name_suffix, s.bu_email, s.year_level, s.status
            FROM students s
            WHERE LOWER(s.status) = 'active'
              AND NOT EXISTS (
                SELECT 1 FROM enrollments e
                 WHERE e.cs_id = ? AND e.student_id = s.student_id AND LOWER(e.status) = 'active'
            )
            ORDER BY s.last_name ASC, s.first_name ASC
        ");
        $stmt->execute([$csId]);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

        $mapped = array_map(function ($s) {
            $fullName = account_identity_normalized_composed_name([
                'prefix' => $s['name_prefix'], 'firstName' => $s['first_name'], 'middleName' => $s['middle_name'],
                'lastName' => $s['last_name'], 'suffix' => $s['name_suffix'],
            ]);
            return [
                'id' => (string) $s['student_id'],
                'studentId' => $s['student_number'],
                'name' => $fullName,
                'prefix' => $s['name_prefix'],
                'firstName' => $s['first_name'],
                'middleName' => $s['middle_name'],
                'lastName' => $s['last_name'],
                'suffix' => $s['name_suffix'],
                'email' => $s['bu_email'] ?? '',
                'yearLevel' => $s['year_level'] !== null ? (int) $s['year_level'] : null,
                'status' => strtolower($s['status'] ?? 'active'),
            ];
        }, $rows);

        json_response([
            'status' => 'ok',
            'students' => $mapped,
        ], 200);
    } catch (\Throwable $e) {
        error_log('Faculty available students error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_class_enroll_students(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];

    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }

        $data = $body['data'];
        $csId = (int) ($data['csId'] ?? 0);
        $studentIds = $data['studentIds'] ?? [];

        if ($csId <= 0 || !is_array($studentIds) || count($studentIds) === 0) {
            safe_error_response('csId and at least one studentId are required.', 400);
            return;
        }
        if (faculty_owned_class_id($pdo, (int) $authCtx['user_id'], (string) $csId) <= 0) {
            safe_error_response('Class is not assigned to this faculty member.', 403);
            return;
        }
        $classYearStmt = $pdo->prepare('SELECT school_year FROM class_sections WHERE cs_id = ?');
        $classYearStmt->execute([$csId]);
        $classSchoolYear = $classYearStmt->fetchColumn();
        if (!is_string($classSchoolYear) || academic_class_section_is_closed($pdo, $csId)) {
            safe_error_response(academic_view_only_message($pdo, $csId, 'Historical class sections are view-only and cannot add Students.'), 409);
            return;
        }

        $pdo->beginTransaction();
        try {
            $existingStmt = $pdo->prepare(
                'SELECT enrollment_id, status
                   FROM enrollments
                  WHERE student_id = ? AND cs_id = ?
                  FOR UPDATE'
            );
            $insertStmt = $pdo->prepare(
                "INSERT INTO enrollments (student_id, cs_id, status, date_enrolled, retention_state, created_at)
                 VALUES (?, ?, 'Active', CURRENT_DATE, 'active', CURRENT_TIMESTAMP(6))
                 ON CONFLICT (student_id, cs_id) DO NOTHING
                 RETURNING enrollment_id"
            );
            $reviveStmt = $pdo->prepare(
                "UPDATE enrollments
                    SET status = 'Active', date_enrolled = COALESCE(date_enrolled, CURRENT_DATE), updated_at = CURRENT_TIMESTAMP(6)
                  WHERE enrollment_id = ? AND LOWER(status) <> 'active'"
            );

            $enrolledCount = 0;
            $revived = false;
            $studentExists = $pdo->prepare("SELECT bu_email FROM students WHERE student_id = ? AND LOWER(status) = 'active'");
            $classDetailsStmt = $pdo->prepare('
                SELECT cs.cs_id, cs.cs_name, c.course_code, c.name AS course_name
                  FROM class_sections cs
                  LEFT JOIN courses c ON c.course_id = cs.course_id
                 WHERE cs.cs_id = ?
            ');
            $classDetailsStmt->execute([$csId]);
            $classDetails = $classDetailsStmt->fetch(PDO::FETCH_ASSOC) ?: [];
            $className = $classDetails['course_name'] ?? $classDetails['course_code'] ?? $classDetails['cs_name'] ?? "Class #{$csId}";
            $facultyName = (string) ($authCtx['display_name'] ?? 'Faculty');

            $studentUserStmt = $pdo->prepare('
                SELECT DISTINCT u.user_id
                  FROM user_accounts u
                 WHERE EXISTS (
                 SELECT 1 FROM students s WHERE s.student_id = ?
                   AND ((s.student_account_user_id = u.user_id AND u.role IN (\'student\', \'secretary\'))
                     OR (s.user_id = u.user_id AND u.role = \'secretary\'))
             ) AND LOWER(u.status) = \'active\'
            ');

            foreach ($studentIds as $sId) {
                $stId = (int) $sId;
                if ($stId > 0) {
                    $studentExists->execute([$stId]);
                    $studentEmail = $studentExists->fetchColumn();
                    if ($studentEmail === false) {
                        $pdo->rollBack();
                        safe_error_response('One or more selected Students are not active.', 422);
                        return;
                    }
                    $existingStmt->execute([$stId, $csId]);
                    $existing = $existingStmt->fetch(PDO::FETCH_ASSOC);
                    $alreadyActive = is_array($existing) && strtolower((string) $existing['status']) === 'active';
                    $emailDomain = strtolower((string) substr(strrchr(trim((string) $studentEmail), '@') ?: '', 1));
                    if ($emailDomain !== 'bicol-u.edu.ph' && !$alreadyActive) {
                        $pdo->rollBack();
                        safe_error_response('This Student cannot be added to the class because their email is not an official @bicol-u.edu.ph address. Correct the Student email in the roster, then try again.', 422);
                        return;
                    }
                    $didEnroll = false;
                    if (is_array($existing)) {
                        $reviveStmt->execute([(int) $existing['enrollment_id']]);
                        if ($reviveStmt->rowCount() > 0) {
                            $enrolledCount++;
                            $didEnroll = true;
                            $revived = true;
                        }
                    } else {
                        $insertStmt->execute([$stId, $csId]);
                        if ($insertStmt->fetchColumn() !== false) {
                            $enrolledCount++;
                            $didEnroll = true;
                        }
                    }

                    if ($didEnroll) {
                        $studentUserStmt->execute([$stId]);
                        $recipientUserIds = $studentUserStmt->fetchAll(PDO::FETCH_COLUMN);
                        foreach ($recipientUserIds as $rUid) {
                            $targetUid = (int) $rUid;
                            if ($targetUid > 0) {
                                notification_create_idempotent(
                                    $pdo,
                                    $targetUid,
                                    'class_enrollment',
                                    'Enrolled in ' . $className,
                                    "{$facultyName} has added you to {$className} ({$classDetails['cs_name']}).",
                                    'class_section',
                                    (string) $csId,
                                    "class_enrollment:{$csId}:{$targetUid}"
                                );
                            }
                        }
                    }
                }
            }

            // A revived enrollment keeps its scores; its stored grade is recomputed from them.
            if ($revived) {
                faculty_recompute_after_change($pdo, $config, $authCtx, [$csId]);
            }

            $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
            $auditCtx = audit_begin_operation($pdo);
            audit_finish_operation($pdo, $auditCtx, [
                'module_code' => 'class_management',
                'action_code' => 'student_enroll',
                'event_status' => 'Success',
                'actor_user_id' => $authCtx['user_id'],
                'actor_username' => $authCtx['login_email'],
                'actor_role' => $authCtx['role'],
                'actor_display_name' => $authCtx['display_name'],
                'session_id' => $authCtx['session_id'],
                'scope_cs_id' => $csId,
                'target_type' => 'class_section',
                'target_id' => (string) $csId,
                'description' => "Enrolled {$enrolledCount} student(s) into " . audit_class_label($pdo, $csId) . '.',
                'reason' => null,
                'http_method' => $context['http_method'],
                'endpoint' => $context['endpoint'],
                'request_id' => $context['request_id'],
                'ip_address' => $context['ip_address'],
                'user_agent' => $context['user_agent'],
            ], $macKey);

            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) { $pdo->rollBack(); }
            throw $e;
        }

        json_response([
            'status' => 'ok',
            'message' => "Successfully enrolled {$enrolledCount} student(s).",
            'enrolledCount' => $enrolledCount,
        ], 200);
    } catch (\Throwable $e) {
        error_log('Faculty class enroll error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_class_unenroll_student(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];

    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }

        $data = $body['data'];
        $csId = (int) ($data['csId'] ?? 0);
        $studentId = (int) ($data['studentId'] ?? 0);

        if ($csId <= 0 || $studentId <= 0) {
            safe_error_response('csId and studentId are required.', 400);
            return;
        }
        if (faculty_owned_class_id($pdo, (int) $authCtx['user_id'], (string) $csId) <= 0) {
            safe_error_response('Class is not assigned to this faculty member.', 403);
            return;
        }
        $classYearStmt = $pdo->prepare('SELECT school_year FROM class_sections WHERE cs_id = ?');
        $classYearStmt->execute([$csId]);
        $classSchoolYear = $classYearStmt->fetchColumn();
        if (!is_string($classSchoolYear) || academic_class_section_is_closed($pdo, $csId)) {
            safe_error_response(academic_view_only_message($pdo, $csId, 'Historical class sections are view-only and cannot remove Students.'), 409);
            return;
        }

        $pdo->beginTransaction();
        try {
            $archiveStmt = $pdo->prepare(
                "UPDATE enrollments
                    SET status = 'Archived', updated_at = CURRENT_TIMESTAMP(6)
                  WHERE cs_id = ? AND student_id = ? AND LOWER(status) = 'active'"
            );
            $archiveStmt->execute([$csId, $studentId]);
            if ($archiveStmt->rowCount() === 0) {
                $pdo->rollBack();
                safe_error_response('Student is not enrolled in this class.', 404);
                return;
            }

            // REG-006: leaving the section ends this Student's Class Secretary appointment for it only.
            $secretaryStmt = $pdo->prepare(
                "SELECT cs.cs_name, s.student_number, COALESCE(s.student_account_user_id, s.user_id) AS secretary_user_id
                   FROM students s
                   JOIN class_sections cs ON cs.secretary_user_id = COALESCE(s.student_account_user_id, s.user_id)
                  WHERE s.student_id = ? AND cs.cs_id = ?
                  FOR UPDATE OF cs"
            );
            $secretaryStmt->execute([$studentId, $csId]);
            $secretaryRow = $secretaryStmt->fetch(PDO::FETCH_ASSOC);
            if ($secretaryRow !== false) {
                $accountUserId = (int) $secretaryRow['secretary_user_id'];
                $pdo->prepare('UPDATE class_sections SET secretary_user_id = NULL WHERE cs_id = ?')->execute([$csId]);
                if (!secretary_has_current_appointment($pdo, $accountUserId)) {
                    secretary_end_appointment_role($pdo, $config, $authCtx, "Removed the Class Secretary appointment of student {$secretaryRow['student_number']} for {$secretaryRow['cs_name']}.", $accountUserId);
                }
                notification_create_idempotent(
                    $pdo, $accountUserId, 'secretary_appointment', 'Class Secretary appointment removed',
                    "Your Class Secretary appointment for {$secretaryRow['cs_name']} was removed. Your Student access is unchanged.",
                    'class_section', (string) $csId,
                    'secretary-removed:' . $csId . ':' . $accountUserId . ':' . attendance_session_now_utc()->format('YmdHisu')
                );
            }

            $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
            $auditCtx = audit_begin_operation($pdo);
            audit_finish_operation($pdo, $auditCtx, [
                'module_code' => 'class_management',
                'action_code' => 'student_unenroll',
                'event_status' => 'Success',
                'actor_user_id' => $authCtx['user_id'],
                'actor_username' => $authCtx['login_email'],
                'actor_role' => $authCtx['role'],
                'actor_display_name' => $authCtx['display_name'],
                'session_id' => $authCtx['session_id'],
                'scope_cs_id' => $csId,
                'target_type' => 'class_section',
                'target_id' => (string) $csId,
                'description' => 'Removed ' . audit_student_label($pdo, $studentId) . ' from ' . audit_class_label($pdo, $csId) . '; historical grades and attendance were preserved.',
                'reason' => null,
                'http_method' => $context['http_method'],
                'endpoint' => $context['endpoint'],
                'request_id' => $context['request_id'],
                'ip_address' => $context['ip_address'],
                'user_agent' => $context['user_agent'],
            ], $macKey);

            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) { $pdo->rollBack(); }
            throw $e;
        }

        json_response([
            'status' => 'ok',
            'message' => 'Student removed from the active class roster; historical grades and attendance were preserved.',
            'enrollmentStatus' => 'Archived',
        ], 200);
    } catch (\Throwable $e) {
        error_log('Faculty class unenroll error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

/** CLS-003: Active enrollments of a class that still need a remedial or cost recovery result. */
function faculty_class_has_pending_remedial(PDO $pdo, int $csId): bool
{
    $stmt = $pdo->prepare(
        "SELECT e.enrollment_id, e.remedial_state_json, COALESCE(egb.final_gwa, e.final_gwa) AS final_gwa,
                COALESCE(egb.retention_state, e.retention_state) AS retention_state
           FROM enrollments e
           LEFT JOIN enrollment_grade_breakdowns egb ON egb.enrollment_id = e.enrollment_id
          WHERE e.cs_id = ? AND LOWER(e.status) = 'active'"
    );
    $stmt->execute([$csId]);
    $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
    $legacy = [];
    foreach ($rows as $row) {
        $legacy[(int) $row['enrollment_id']] = remedial_state_json_is_legacy($row['remedial_state_json']);
    }
    $progressions = remedial_attempts_load($pdo, array_keys($legacy), $legacy);
    foreach ($rows as $row) {
        $progression = $progressions[(int) $row['enrollment_id']] ?? remedial_attempts_empty_progression();
        $stage = (string) ($progression['stage'] ?? 'none');
        if (in_array($stage, ['attempt_1_pending', 'attempt_2_available', 'attempt_2_pending', 'cost_recovery_required'], true)) {
            return true;
        }
        if ($stage !== 'cost_recovery_failed' && retention_effective_state(
            (string) $row['retention_state'],
            $progression,
            $row['final_gwa'] !== null ? (float) $row['final_gwa'] : null
        ) === 'remedial') {
            return true;
        }
    }
    return false;
}

/** CLS-003: user ids of the Active-enrolled Students (and Student-linked Secretaries) of a class. */
function faculty_class_student_user_ids(PDO $pdo, int $csId): array
{
    $stmt = $pdo->prepare(
        "SELECT DISTINCT u.user_id
           FROM enrollments e
           JOIN students s ON s.student_id = e.student_id
           JOIN user_accounts u ON ((s.student_account_user_id = u.user_id AND u.role IN ('student', 'secretary'))
                                 OR (s.user_id = u.user_id AND u.role = 'secretary'))
          WHERE e.cs_id = ? AND LOWER(e.status) = 'active' AND LOWER(u.status) = 'active'"
    );
    $stmt->execute([$csId]);
    return array_map('intval', $stmt->fetchAll(PDO::FETCH_COLUMN));
}

function faculty_class_archive_audit(PDO $pdo, array $config, array $authCtx, array $context, string $action, int $csId, string $description, ?array $before, ?array $after): void
{
    $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
    $auditCtx = audit_begin_operation($pdo);
    audit_finish_operation($pdo, $auditCtx, [
        'module_code' => 'class_management',
        'action_code' => $action,
        'event_status' => 'Success',
        'actor_user_id' => $authCtx['user_id'],
        'actor_username' => $authCtx['login_email'],
        'actor_role' => $authCtx['role'],
        'actor_display_name' => $authCtx['display_name'],
        'session_id' => $authCtx['session_id'],
        'scope_cs_id' => $csId,
        'target_type' => 'class_section',
        'target_id' => (string) $csId,
        'description' => $description,
        'reason' => null,
        'http_method' => $context['http_method'],
        'endpoint' => $context['endpoint'],
        'request_id' => $context['request_id'],
        'ip_address' => $context['ip_address'],
        'user_agent' => $context['user_agent'],
    ], $macKey, $before, $after);
}

/**
 * CLS-003 archive (action 'archive') and restore (action 'restore') share the
 * request checks; only the owning Faculty member may use them on a current-year class.
 */
function faculty_class_archive_change(string $action): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];
    $labels = ['finished' => 'Finished', 'cancelled' => 'Cancelled', 'mistake' => 'Created by mistake'];

    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);

        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }
        $data = $body['data'];
        $csId = (int) ($data['csId'] ?? 0);
        $reason = $action === 'archive' ? (is_string($data['reason'] ?? null) ? trim($data['reason']) : '') : null;
        if ($csId <= 0 || ($action === 'archive' && $reason === '')) {
            safe_error_response($action === 'archive' ? 'csId and reason are required.' : 'csId is required.', 400);
            return;
        }
        if ($action === 'archive' && !isset($labels[$reason])) {
            safe_error_response('Choose Finished, Cancelled, or Created by mistake.', 400);
            return;
        }
        if (faculty_owned_class_id($pdo, (int) $authCtx['user_id'], (string) $csId) <= 0) {
            safe_error_response('Class is not assigned to this faculty member.', 403);
            return;
        }

        $pdo->beginTransaction();
        try {
            $classStmt = $pdo->prepare(
                "SELECT cs.cs_name, cs.school_year, cs.archive_reason, cs.grades_submitted_at, c.course_code
                   FROM class_sections cs LEFT JOIN courses c ON c.course_id = cs.course_id
                  WHERE cs.cs_id = ? FOR UPDATE OF cs"
            );
            $classStmt->execute([$csId]);
            $class = $classStmt->fetch(PDO::FETCH_ASSOC);
            $label = ($class['course_code'] ?? 'Class') . ' (' . $class['cs_name'] . ')';
            if (!academic_school_year_is_current($pdo, (string) $class['school_year'])) {
                $pdo->rollBack();
                safe_error_response('Past school-year classes are archived automatically.', 409);
                return;
            }
            $now = attendance_session_now_utc();
            $nowSql = $now->format('Y-m-d H:i:s.u');

            if ($action === 'archive') {
                if ($class['archive_reason'] !== null) {
                    $pdo->rollBack();
                    safe_error_response('This class is already archived.', 409);
                    return;
                }
                $openStmt = $pdo->prepare("SELECT 1 FROM attendance_sessions WHERE cs_id = ? AND status = 'active' LIMIT 1");
                $openStmt->execute([$csId]);
                if ($openStmt->fetchColumn() !== false) {
                    $pdo->rollBack();
                    safe_error_response('End the open attendance session before archiving.', 409);
                    return;
                }
                if ($reason !== 'finished' && faculty_class_has_pending_remedial($pdo, $csId)) {
                    $pdo->rollBack();
                    safe_error_response('A class with a pending remedial can only be archived as Finished.', 409);
                    return;
                }
                $openBatch = $pdo->prepare("SELECT 1 FROM grade_change_batches WHERE cs_id = ? AND status IN ('draft', 'pending')");
                $openBatch->execute([$csId]);
                if ($openBatch->fetchColumn() !== false) { // GRD-004 rule 8
                    $pdo->rollBack();
                    safe_error_response('Send or discard the grade change first.', 409);
                    return;
                }
                if ($reason === 'finished' && $class['grades_submitted_at'] === null) {
                    $pdo->rollBack();
                    safe_error_response('Submit the grades first.', 409);
                    return;
                }
                $pdo->prepare('UPDATE class_sections SET archive_reason = ?, archived_at = ? WHERE cs_id = ?')
                    ->execute([$reason, $nowSql, $csId]);

                // Scheduled sessions are revoked the way the session revoke endpoint does it.
                $scheduledStmt = $pdo->prepare("SELECT session_id, session_date FROM attendance_sessions WHERE cs_id = ? AND status = 'scheduled' FOR UPDATE");
                $scheduledStmt->execute([$csId]);
                $revoke = $pdo->prepare(
                    "UPDATE attendance_sessions
                        SET status = 'revoked', revoked_at = ?, revoked_by_user_id = ?, revocation_reason = ?, updated_at = ?
                      WHERE session_id = ? AND status = 'scheduled'"
                );
                foreach ($scheduledStmt->fetchAll(PDO::FETCH_ASSOC) as $session) {
                    $revoke->execute([$nowSql, $authCtx['user_id'], 'Class archived', $nowSql, $session['session_id']]);
                    attendance_session_record_audit(
                        $pdo, $config, $authCtx, $context, 'attendance_session_revoked', (int) $session['session_id'], $csId,
                        "Revoked attendance session for {$class['cs_name']} on {$session['session_date']} because the class was archived.", 'Class archived',
                        ['session_id' => (int) $session['session_id'], 'status' => 'scheduled'],
                        ['session_id' => (int) $session['session_id'], 'status' => 'revoked', 'revoked_at' => $nowSql]
                    );
                }

                // REG-006: an archived class ends its Class Secretary appointment.
                $secretaryStmt = $pdo->prepare(
                    "SELECT s.student_number, cs.secretary_user_id
                       FROM class_sections cs
                       LEFT JOIN students s ON COALESCE(s.student_account_user_id, s.user_id) = cs.secretary_user_id
                      WHERE cs.cs_id = ? AND cs.secretary_user_id IS NOT NULL"
                );
                $secretaryStmt->execute([$csId]);
                $secretaryRow = $secretaryStmt->fetch(PDO::FETCH_ASSOC);
                if ($secretaryRow !== false) {
                    $accountUserId = (int) $secretaryRow['secretary_user_id'];
                    $pdo->prepare('UPDATE class_sections SET secretary_user_id = NULL WHERE cs_id = ?')->execute([$csId]);
                    if (!secretary_has_current_appointment($pdo, $accountUserId)) {
                        secretary_end_appointment_role($pdo, $config, $authCtx, "Removed the Class Secretary appointment of student {$secretaryRow['student_number']} for {$class['cs_name']} because the class was archived.", $accountUserId);
                    }
                    notification_create_idempotent(
                        $pdo, $accountUserId, 'secretary_appointment', 'Class Secretary appointment removed',
                        "Your Class Secretary appointment for {$class['cs_name']} was removed because the class was archived. Your Student access is unchanged.",
                        'class_section', (string) $csId,
                        'secretary-removed:' . $csId . ':' . $accountUserId . ':' . $now->format('YmdHisu')
                    );
                }
            } else {
                if ($class['archive_reason'] === null) {
                    $pdo->rollBack();
                    safe_error_response('This class is not archived.', 409);
                    return;
                }
                $pdo->prepare('UPDATE class_sections SET archive_reason = NULL, archived_at = NULL WHERE cs_id = ?')->execute([$csId]);
            }

            if ($action === 'archive' ? $reason === 'cancelled' : $class['archive_reason'] === 'cancelled') {
                $cancelled = $action === 'archive';
                foreach (faculty_class_student_user_ids($pdo, $csId) as $userId) {
                    notification_create_idempotent(
                        $pdo, $userId, 'class_enrollment',
                        $cancelled ? 'Class cancelled' : 'Class restored',
                        $cancelled ? "{$label} was cancelled. It no longer appears in your classes." : "{$label} is back in your classes.",
                        'class_section', (string) $csId,
                        ($cancelled ? 'class-cancelled:' : 'class-restored:') . $csId . ':' . $userId . ':' . $now->format('YmdHisu')
                    );
                }
            }

            faculty_class_archive_audit(
                $pdo, $config, $authCtx, $context, $action === 'archive' ? 'class_archive' : 'class_restore', $csId,
                $action === 'archive'
                    ? "Archived {$label} as {$labels[$reason]}."
                    : "Restored {$label} (was archived as " . $labels[(string) $class['archive_reason']] . ').',
                ['archive_reason' => $class['archive_reason']],
                ['archive_reason' => $reason]
            );
            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) { $pdo->rollBack(); }
            throw $e;
        }

        json_response($action === 'archive'
            ? ['status' => 'ok', 'message' => "{$label} archived as {$labels[$reason]}.", 'archiveReason' => $reason, 'archivedAt' => $nowSql]
            : ['status' => 'ok', 'message' => "{$label} restored."], 200);
    } catch (\Throwable $e) {
        error_log('Faculty class ' . $action . ' error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_faculty_class_archive(): void
{
    faculty_class_archive_change('archive');
}

function handle_faculty_class_restore(): void
{
    faculty_class_archive_change('restore');
}
