<?php

declare(strict_types=1);

require_once dirname(__DIR__) . '/app/remedial_attempts.php';
require_once dirname(__DIR__) . '/app/grade_release_gates.php';
require_once __DIR__ . '/FacultyController.php';

function student_academic_verify_auth(PDO $pdo, array $config): array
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
        if (($authCtx['role'] ?? null) === 'secretary') {
            // BIO-010: a Class Secretary keeps their own Student self-service.
            try {
                $identity = student_biometric_identity($pdo, $config, $authCtx);
            } catch (StudentBiometricException $e) {
                throw new AuthException('Student authentication required.');
            }
            $authCtx['student_id'] = (int) $identity['student_id'];
            return $authCtx;
        }
        if (($authCtx['role'] ?? null) !== 'student') {
            throw new AuthException('Student authentication required.');
        }
        // This is deliberately re-evaluated from the token subject so a
        // request cannot select another Student through a query parameter.
        $identity = require_student_identity($pdo, $config, $authCtx);
        $authCtx['student'] = $identity['student'];
        $authCtx['student_id'] = $identity['student_id'];
        return $authCtx;
    } catch (AuthException | RuntimeException $e) {
        auth_error_response($e->getMessage(), 401);
        exit;
    }
}

function student_academic_profile(PDO $pdo, int $studentId): ?array
{
    $stmt = $pdo->prepare(
        'SELECT s.student_id, s.student_number,
                COALESCE(pi.name_prefix, s.name_prefix) AS name_prefix,
                COALESCE(pi.first_name, s.first_name) AS first_name,
                COALESCE(pi.middle_name, s.middle_name) AS middle_name,
                COALESCE(pi.last_name, s.last_name) AS last_name,
                COALESCE(pi.name_suffix, s.name_suffix) AS name_suffix,
                s.bu_email, s.contact, s.sex, s.year_level, s.status, s.admission_date,
                s.birthdate, ua.user_id AS account_user_id, ua.login_email,
                ua.role AS account_role, ua.status AS account_status
           FROM students s
           LEFT JOIN person_identities pi ON pi.person_id = s.person_id
           LEFT JOIN user_accounts ua ON ua.user_id = s.student_account_user_id
          WHERE s.student_id = ?
          LIMIT 1'
    );
    $stmt->execute([$studentId]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!is_array($row)) {
        return null;
    }

    return [
        'id' => (string) $row['student_id'],
        'studentNumber' => (string) $row['student_number'],
        'prefix' => $row['name_prefix'],
        'suffix' => $row['name_suffix'],
        'firstName' => (string) $row['first_name'],
        'middleName' => $row['middle_name'] !== null ? (string) $row['middle_name'] : null,
        'lastName' => (string) $row['last_name'],
        'name' => account_identity_composed_name([
            'prefix' => $row['name_prefix'], 'firstName' => $row['first_name'], 'middleName' => $row['middle_name'],
            'lastName' => $row['last_name'], 'suffix' => $row['name_suffix'],
        ]),
        'email' => $row['bu_email'] !== null ? (string) $row['bu_email'] : null,
        'contact' => $row['contact'] !== null ? (string) $row['contact'] : null,
        'sex' => $row['sex'] !== null ? (string) $row['sex'] : null,
        'yearLevel' => $row['year_level'] !== null ? (int) $row['year_level'] : null,
        'status' => (string) $row['status'],
        'admissionDate' => $row['admission_date'],
        'birthdate' => $row['birthdate'],
        'account' => [
            'userId' => $row['account_user_id'] !== null ? (string) $row['account_user_id'] : null,
            'email' => $row['login_email'] !== null ? (string) $row['login_email'] : null,
            'role' => $row['account_role'],
            'status' => $row['account_status'],
        ],
    ];
}

function student_academic_class_rows(PDO $pdo, int $studentId): array
{
    $stmt = $pdo->prepare(
        'SELECT e.enrollment_id, e.cs_id, e.student_id, e.status AS enrollment_status, e.date_enrolled,
                COALESCE(egb.final_percentage, e.final_percentage) AS final_percentage,
                COALESCE(egb.final_gwa, e.final_gwa) AS final_gwa,
                e.grade_components_json,
                COALESCE(egb.retention_state, e.retention_state) AS retention_state,
                e.remedial_state_json, e.clinic_hours_completed,
                cs.cs_name, cs.semester, cs.school_year, cs.year_level AS class_year_level,
                cs.lec_room, cs.lab_room, cs.block, cs.meetings_recorded, cs.archive_reason, cs.grades_submitted_at,
                cs.midterm_published_at, cs.midterm_published_snapshot,
                u.display_name AS instructor_name,
                c.course_id, c.course_code, COALESCE(cs.course_title, c.name) AS course_name, c.units, c.is_clinical,
                gc.component_mode AS grading_component_mode
           FROM enrollments e
           LEFT JOIN enrollment_grade_breakdowns egb ON egb.enrollment_id = e.enrollment_id
           JOIN class_sections cs ON cs.cs_id = e.cs_id
           JOIN courses c ON c.course_id = cs.course_id
           LEFT JOIN user_accounts u ON u.user_id = cs.instructor_user_id
           LEFT JOIN grading_configs gc
                  ON gc.faculty_user_id = cs.instructor_user_id
                 AND gc.course_id = cs.course_id
                 AND gc.semester = UPPER(cs.semester)
                 AND gc.school_year = UPPER(cs.school_year)
          WHERE e.student_id = ?
            AND LOWER(e.status) = \'active\'
            AND LOWER(cs.status) = \'active\'
            AND (cs.archive_reason IS NULL OR cs.archive_reason = \'finished\')
          ORDER BY cs.school_year DESC, cs.semester, c.course_code, e.enrollment_id'
    );
    $stmt->execute([$studentId]);
    $dbRows = $stmt->fetchAll(PDO::FETCH_ASSOC);
    $enrollmentIds = array_map(static fn(array $row): int => (int) $row['enrollment_id'], $dbRows);
    $legacyByEnrollment = [];
    foreach ($dbRows as $row) {
        $legacyByEnrollment[(int) $row['enrollment_id']] = remedial_state_json_is_legacy($row['remedial_state_json']);
    }
    // remedial_attempts_load performs one bounded read from
    // enrollment_remedial_attempts ordered by attempt_number and derives the
    // server-owned stage; this is intentionally not an N+1 lookup.
    $progressions = remedial_attempts_load($pdo, $enrollmentIds, $legacyByEnrollment);

    $rows = [];
    $readCache = [];
    foreach ($dbRows as $row) {
        $enrollmentId = (int) $row['enrollment_id'];
        $meetings = class_meetings_read($pdo, $row);
        $gradesSubmitted = $row['grades_submitted_at'] !== null;
        $submittedGwa = $gradesSubmitted && $row['final_gwa'] !== null ? (float) $row['final_gwa'] : null;
        $submittedPercentage = $gradesSubmitted && $row['final_percentage'] !== null ? (float) $row['final_percentage'] : null;
        $midterm = $gradesSubmitted
            ? faculty_watchlist_midterm($pdo, $row + ['enrollment_id' => $enrollmentId], $readCache, true)
            : grade_release_midterm_entry_from_snapshot($row, $enrollmentId, $pdo, $readCache);
        $midtermEvaluation = [
            'published' => $gradesSubmitted ? false : (bool) ($midterm['published'] ?? false),
            'complete' => (bool) ($midterm['complete'] ?? false),
            'percentage' => ($midterm['percentage'] ?? null) !== null ? round((float) $midterm['percentage'], 2) : null,
            'rawPercentage' => ($midterm['percentage'] ?? null) !== null ? ($midterm['rawPercentage'] ?? null) : null,
            'grade' => !empty($midterm['complete']) && ($midterm['percentage'] ?? null) !== null
                ? (($midterm['gwa'] ?? null) !== null ? (float) $midterm['gwa'] : faculty_percentage_to_gwa((float) $midterm['percentage'], 'Midterm'))
                : null,
            'gradedCount' => (int) ($midterm['gradedCount'] ?? 0),
            'totalCount' => (int) ($midterm['totalCount'] ?? 0),
            'isAtRisk' => !$gradesSubmitted
                && academic_school_year_is_current($pdo, (string) $row['school_year'])
                && faculty_midterm_at_risk(
                    $midterm,
                    $submittedGwa,
                    $progressions[$enrollmentId] ?? []
                ),
        ];
        if (!empty($midterm['components'])) {
            $midtermEvaluation['components'] = $midterm['components'];
        }
        $classRow = [
            'enrollmentId' => (string) $enrollmentId,
            'classId' => (string) $row['cs_id'],
            'className' => (string) $row['cs_name'],
            'courseId' => (string) $row['course_id'],
            'courseCode' => (string) $row['course_code'],
            'courseName' => (string) $row['course_name'],
            'instructorName' => $row['instructor_name'] !== null ? (string) $row['instructor_name'] : null,
            'lecRoom' => $row['lec_room'] !== null ? class_meetings_display($meetings, 'Lecture', (string) $row['lec_room']) : null,
            'labRoom' => $row['lab_room'] !== null ? class_meetings_display($meetings, 'Laboratory', (string) $row['lab_room']) : null,
            'block' => $row['block'] !== null ? (string) $row['block'] : null,
            'meetings' => $meetings,
            'meetingsRecorded' => filter_var($row['meetings_recorded'], FILTER_VALIDATE_BOOLEAN),
            'units' => (float) $row['units'],
            'isClinical' => (bool) $row['is_clinical'],
            'semester' => (string) $row['semester'],
            'schoolYear' => (string) $row['school_year'],
            'yearLevel' => $row['class_year_level'] !== null ? (int) $row['class_year_level'] : null,
            'dateEnrolled' => $row['date_enrolled'],
            'grade' => $submittedGwa,
            'percentage' => $submittedPercentage,
            'gradeComponents' => $gradesSubmitted && $row['grade_components_json'] !== null
                ? json_decode((string) $row['grade_components_json'], true)
                : null,
            'midtermEvaluation' => $midtermEvaluation,
            // GRD-004 Q1: Final grades, Retention Status, and remedial progression are hidden externally until Submit grades.
            // A passed remedial attempt or cost recovery clears the Student for
            // the course; the recorded grade itself is unchanged.
            'retentionState' => $gradesSubmitted
                ? retention_effective_state(
                    (string) $row['retention_state'],
                    $progressions[$enrollmentId] ?? [],
                    $submittedGwa
                )
                : 'active',
            'remedial' => $gradesSubmitted ? remedial_state_json_legacy_payload($row['remedial_state_json']) : null,
            'remedialProgression' => $gradesSubmitted
                ? ($progressions[$enrollmentId] ?? remedial_attempts_empty_progression())
                : remedial_attempts_empty_progression(),
            'clinicHoursCompleted' => (int) $row['clinic_hours_completed'],
            'isCurrent' => academic_school_year_is_current($pdo, (string) $row['school_year']),
            'isPast' => $gradesSubmitted && academic_school_year_is_past($pdo, (string) $row['school_year']),
            'archiveReason' => $row['archive_reason'] === 'finished' ? 'finished' : null,
        ];
        if (in_array($row['grading_component_mode'] ?? 'combined', ['lecture_laboratory', 'lecture'], true)) {
            $classRow['gradingComponentMode'] = $row['grading_component_mode'];
        }
        $rows[] = $classRow;
    }
    return $rows;
}

function handle_student_profile_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = student_academic_verify_auth($pdo, $config);
        $profile = student_academic_profile($pdo, (int) $authCtx['student_id']);
        if ($profile === null) {
            safe_error_response('Student profile not found.', 404);
            return;
        }
        json_response(['status' => 'ok', 'profile' => $profile], 200);
    } catch (Throwable $e) {
        error_log('Student profile read error: ' . get_class($e));
        safe_error_response('Unable to read Student profile.', 500);
    }
}

function handle_student_profile_update(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = student_academic_verify_auth($pdo, $config);
        if (($authCtx['role'] ?? null) !== 'student') {
            safe_error_response('Student profile name changes are only available to Student accounts.', 403);
            return;
        }

        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }

        $result = account_identity_change_own_name($pdo, $config, $authCtx, $body['data']);
        json_response(['status' => 'ok', 'message' => 'Student profile updated successfully.', ...$result], 200);
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (AccountIdentityStepUpException $e) {
        emit_response(build_error_response($e->getMessage(), 403, $e->apiCode));
    } catch (RateLimitException $e) {
        emit_response(build_error_response('Too many requests.', 429, 'RATE_LIMITED'));
    } catch (DomainException $e) {
        safe_error_response($e->getMessage(), 409);
    } catch (PDOException $e) {
        error_log('Student profile update database error: ' . get_class($e));
        $sqlState = (string) $e->getCode();
        if ($sqlState === '23514' || $sqlState === 'P0001') {
            safe_error_response('Your profile could not be saved because your linked Student record does not match this account. Contact the Superadmin.', 409);
        } else {
            safe_error_response('Unable to save Student profile.', 500);
        }
    } catch (Throwable $e) {
        error_log('Student profile update error: ' . get_class($e));
        safe_error_response('Unable to save Student profile.', 500);
    }
}

function handle_student_classes_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = student_academic_verify_auth($pdo, $config);
        json_response([
            'status' => 'ok',
            'currentSchoolYear' => academic_current_school_year($pdo),
            'classes' => student_academic_class_rows($pdo, (int) $authCtx['student_id']),
        ], 200);
    } catch (Throwable $e) {
        error_log('Student classes read error: ' . get_class($e));
        safe_error_response('Unable to read Student classes.', 500);
    }
}

function handle_student_retention_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = student_academic_verify_auth($pdo, $config);
        $classes = student_academic_class_rows($pdo, (int) $authCtx['student_id']);
        $currentClasses = array_values(array_filter($classes, static fn(array $row): bool => $row['isCurrent']));
        $atRisk = array_values(array_filter(
            $currentClasses,
            static fn(array $row): bool => $row['retentionState'] === 'remedial'
        ));
        $midtermAtRisk = array_values(array_filter($currentClasses, static fn(array $row): bool => $row['midtermEvaluation']['isAtRisk']));
        json_response([
            'status' => 'ok',
            'retention' => [
                'records' => $classes,
                'currentSchoolYear' => academic_current_school_year($pdo),
                'atRiskCount' => count($atRisk),
                'midtermAtRiskCount' => count($midtermAtRisk),
                'hasMidtermWarning' => count($midtermAtRisk) > 0,
                'hasPendingGrades' => count(array_filter($currentClasses, static fn(array $row): bool => $row['grade'] === null)) > 0,
            ],
        ], 200);
    } catch (Throwable $e) {
        error_log('Student retention read error: ' . get_class($e));
        safe_error_response('Unable to read Student retention data.', 500);
    }
}

function handle_student_dashboard_get(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = student_academic_verify_auth($pdo, $config);
        attendance_sessions_end_overdue($pdo, $config, attendance_session_request_context());
        $profile = student_academic_profile($pdo, (int) $authCtx['student_id']);
        $classes = student_academic_class_rows($pdo, (int) $authCtx['student_id']);
        $currentSchoolYear = academic_current_school_year($pdo);
        $schoolYear = academic_resolve_school_year_filter($pdo, $_GET['schoolYear'] ?? null);
        $availableSchoolYears = academic_school_year_options(array_column($classes, 'schoolYear'), $currentSchoolYear);
        if ($schoolYear !== null) {
            $classes = array_values(array_filter(
                $classes,
                static fn(array $row): bool => strcasecmp(trim((string) $row['schoolYear']), $schoolYear) === 0
            ));
        }
        if ($profile === null) {
            safe_error_response('Student profile not found.', 404);
            return;
        }
        $graded = array_values(array_filter($classes, static fn(array $row): bool => $row['grade'] !== null));
        $gwa = $graded === [] ? null : array_sum(array_column($graded, 'grade')) / count($graded);
        $attendance = $pdo->prepare(
            'SELECT COUNT(*) FILTER (WHERE r.status IN (\'present\', \'late\', \'excused\')) AS attended,
                    COUNT(*) AS total
               FROM ' . grade_change_published_sql($pdo, 'attendance_records') . ' r
               JOIN enrollments e ON e.enrollment_id = r.enrollment_id
               JOIN class_sections cs ON cs.cs_id = e.cs_id
              WHERE e.student_id = ? AND LOWER(e.status) = \'active\'
                AND (cs.archive_reason IS NULL OR cs.archive_reason = \'finished\')
                AND NOT EXISTS (SELECT 1 FROM attendance_sessions rs WHERE rs.session_id = r.attendance_session_id AND rs.status = \'revoked\')
                AND (CAST(? AS TEXT) IS NULL OR UPPER(cs.school_year) = UPPER(CAST(? AS TEXT)))'
        );
        $attendance->execute([(int) $authCtx['student_id'], $schoolYear, $schoolYear]);
        $attendanceRow = $attendance->fetch(PDO::FETCH_ASSOC) ?: ['attended' => 0, 'total' => 0];
        $totalAttendance = (int) $attendanceRow['total'];
        $attendanceRate = $totalAttendance > 0
            ? round(((int) $attendanceRow['attended'] / $totalAttendance) * 100, 2)
            : null;
        $clinicalHours = array_sum(array_map(static fn(array $row): int => $row['clinicHoursCompleted'], $classes));
        json_response([
            'status' => 'ok',
            'currentSchoolYear' => $currentSchoolYear,
            'schoolYearFilter' => $schoolYear ?? 'all',
            'availableSchoolYears' => $availableSchoolYears,
            'student' => $profile,
            'summary' => [
                'classCount' => count($classes),
                'gwa' => $gwa !== null ? round($gwa, 2) : null,
                'attendanceRate' => $attendanceRate,
                'clinicalHoursCompleted' => $clinicalHours,
                'retentionAlerts' => count(array_filter(
                    $classes,
                    static fn(array $row): bool => $row['retentionState'] === 'remedial'
                )),
            ],
            'classes' => $classes,
        ], 200);
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (Throwable $e) {
        error_log('Student dashboard read error: ' . get_class($e));
        safe_error_response('Unable to read Student dashboard.', 500);
    }
}
