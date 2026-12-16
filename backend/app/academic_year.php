<?php

declare(strict_types=1);

/**
 * Read the server-authoritative school year used by class eligibility rules.
 * The browser clock and request payload are never used as a substitute.
 */
function academic_current_school_year(PDO $pdo): string
{
    $stmt = $pdo->query(
        "SELECT setting_value
           FROM system_settings
          WHERE setting_key = 'academic.current_school_year'
          LIMIT 1"
    );
    $raw = $stmt->fetchColumn();
    $value = json_decode((string) $raw, true);
    if (is_array($value)) {
        $value = $value['schoolYear'] ?? $value['school_year'] ?? null;
    }
    $schoolYear = is_string($value) ? trim($value) : '';
    if ($schoolYear === '') {
        throw new RuntimeException('Authoritative current school year is not configured.');
    }

    return $schoolYear;
}

function academic_school_year_is_current(PDO $pdo, string $schoolYear): bool
{
    return strcasecmp(trim($schoolYear), academic_current_school_year($pdo)) === 0;
}

/**
 * School years use the fixed "YYYY-YYYY" format, so string order is year order.
 */
function academic_school_year_is_past(PDO $pdo, string $schoolYear): bool
{
    return strcmp(trim($schoolYear), academic_current_school_year($pdo)) < 0;
}

/** CLS-003: an archived class section (any reason) is view-only like a past-year one. */
function academic_class_section_is_archived(PDO $pdo, int $csId): bool
{
    $stmt = $pdo->prepare('SELECT 1 FROM class_sections WHERE cs_id = ? AND archive_reason IS NOT NULL');
    $stmt->execute([$csId]);

    return $stmt->fetchColumn() !== false;
}

/** GRD-004: the class's grades are submitted (withdrawn classes are not). */
function academic_class_section_is_submitted(PDO $pdo, int $csId): bool
{
    $stmt = $pdo->prepare('SELECT 1 FROM class_sections WHERE cs_id = ? AND grades_submitted_at IS NOT NULL');
    $stmt->execute([$csId]);

    return $stmt->fetchColumn() !== false;
}

/** GRD-004 rule 13: within the 24-hour withdraw period of a submitted, non-archived class. */
function academic_class_section_in_grace(PDO $pdo, int $csId): bool
{
    $stmt = $pdo->prepare('SELECT 1 FROM class_sections WHERE cs_id = ? AND archive_reason IS NULL AND grades_submitted_at IS NOT NULL AND grades_grace_until > now()');
    $stmt->execute([$csId]);

    return $stmt->fetchColumn() !== false;
}

/** Roster, class edit, invitations and joins: closed once archived or submitted, a grade-change draft included. */
function academic_class_section_is_closed(PDO $pdo, int $csId): bool
{
    return academic_class_section_is_archived($pdo, $csId) || academic_class_section_is_submitted($pdo, $csId);
}

/** Refusal text: submitted, "Archived" for a current-year archived class, otherwise the past-year text. */
function academic_view_only_message(PDO $pdo, int $csId, string $pastMessage = 'Past school-year classes are view-only.'): string
{
    $stmt = $pdo->prepare('SELECT school_year, archive_reason, grades_submitted_at FROM class_sections WHERE cs_id = ?');
    $stmt->execute([$csId]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);

    if ($row && $row['archive_reason'] === null && $row['grades_submitted_at'] !== null) {
        return 'Grades for this class are submitted.';
    }

    return $row && $row['archive_reason'] !== null && !academic_school_year_is_past($pdo, (string) $row['school_year'])
        ? 'Archived classes are view-only.'
        : $pastMessage;
}

/**
 * Archived (CLS-003) and submitted (GRD-004) class sections are view-only; mutations must check this.
 * A submitted class with a grade change in draft is editable. Past school year alone does not lock.
 */
function academic_class_section_is_past(PDO $pdo, int $csId): bool
{
    if (academic_class_section_is_archived($pdo, $csId)) {
        return true;
    }
    $stmt = $pdo->prepare(
        "SELECT 1 FROM class_sections cs
          WHERE cs.cs_id = ? AND cs.grades_submitted_at IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM grade_change_batches b WHERE b.cs_id = cs.cs_id AND b.status = 'draft')"
    );
    $stmt->execute([$csId]);

    return $stmt->fetchColumn() !== false;
}

/** GRD-004: the class's open (draft or pending) grade change batch row, or null. */
function grade_change_open_batch(PDO $pdo, int $csId, bool $lock = false): ?array
{
    $stmt = $pdo->prepare("SELECT * FROM grade_change_batches WHERE cs_id = ? AND status IN ('draft', 'pending')" . ($lock ? ' FOR UPDATE' : ''));
    $stmt->execute([$csId]);

    return $stmt->fetch(PDO::FETCH_ASSOC) ?: null;
}

/** GRD-004: true when any class has an open batch; reads skip the draft/snapshot SQL when nothing is open. */
function grade_change_any_open(PDO $pdo): bool
{
    return $pdo->query("SELECT 1 FROM grade_change_batches WHERE status IN ('draft', 'pending') LIMIT 1")->fetchColumn() !== false;
}

/**
 * GRD-004 Faculty overlay: $fallback (a published-grade SQL expression over enrollment alias $e) replaced by the
 * draft result of the class's open batch when the enrollment has one. $field: percentage|gwa|retention|components.
 */
function grade_change_draft_sql(PDO $pdo, string $e, string $field, string $fallback): string
{
    if (!grade_change_any_open($pdo)) {
        return $fallback;
    }
    $json = "b.draft_results -> CAST({$e}.enrollment_id AS TEXT)";
    $value = $field === 'components' ? "{$json} -> 'components'" : "CAST({$json} ->> '{$field}' AS " . ($field === 'retention' ? 'TEXT' : 'NUMERIC') . ')';
    return "COALESCE((SELECT {$value} FROM grade_change_batches b WHERE b.cs_id = {$e}.cs_id AND b.status IN ('draft', 'pending')), {$fallback})";
}

/**
 * GRD-004 snapshot read: what Students, the Class Secretary and the Dean see. A table expression for
 * attendance_records, assessments or assessment_scores that returns the batch snapshot rows for a class with an open
 * batch and the live rows otherwise. Plain table name when no batch is open.
 */
function grade_change_published_sql(PDO $pdo, string $table): string
{
    if (!grade_change_any_open($pdo)) {
        return $table;
    }
    [$key, $classOf] = match ($table) {
        'attendance_records' => ['attendance', '(SELECT en.cs_id FROM enrollments en WHERE en.enrollment_id = t.enrollment_id)'],
        'assessments' => ['assessments', 't.cs_id'],
        'assessment_scores' => ['scores', '(SELECT a.cs_id FROM assessments a WHERE a.assessment_id = t.assessment_id)'],
    };
    return "(SELECT t.* FROM {$table} t WHERE NOT EXISTS (SELECT 1 FROM grade_change_batches b WHERE b.status IN ('draft', 'pending') AND b.cs_id = {$classOf})
              UNION ALL
              SELECT s.* FROM grade_change_batches b CROSS JOIN LATERAL jsonb_populate_recordset(NULL::{$table}, b.snapshot -> '{$key}') s
               WHERE b.status IN ('draft', 'pending'))";
}

function academic_require_current_school_year(PDO $pdo, string $schoolYear, string $field = 'schoolYear'): void
{
    if (!academic_school_year_is_current($pdo, $schoolYear)) {
        throw new ValidationException([
            [
                'field' => $field,
                'message' => 'Classes may be created only for the current school year.',
            ],
        ]);
    }
}

/**
 * Resolve a dashboard school-year filter from the query string.
 * Missing value => null (all school years; keeps older callers unchanged).
 * "current" => the server-authoritative current school year.
 * "all" => null. "YYYY-YYYY" => that school year.
 */
function academic_resolve_school_year_filter(PDO $pdo, mixed $raw): ?string
{
    $value = is_string($raw) ? trim($raw) : '';
    if ($value === '' || strtolower($value) === 'all') {
        return null;
    }
    if (strtolower($value) === 'current') {
        return academic_current_school_year($pdo);
    }
    if (preg_match('/^\d{4}-\d{4}$/', $value) !== 1) {
        throw new ValidationException([[
            'field' => 'schoolYear',
            'message' => 'School year must be "current", "all", or look like 2026-2027.',
        ]]);
    }
    return $value;
}

/** Sorted (newest first) unique school years for a filter dropdown, always including the current one. */
function academic_school_year_options(array $years, string $currentSchoolYear): array
{
    $clean = [];
    foreach ($years as $year) {
        $year = trim((string) $year);
        if ($year !== '' && !in_array($year, $clean, true)) {
            $clean[] = $year;
        }
    }
    if (!in_array($currentSchoolYear, $clean, true)) {
        $clean[] = $currentSchoolYear;
    }
    rsort($clean, SORT_STRING);
    return $clean;
}

/** Canonical Dean/catalog semester; class sections retain their uppercase code. */
function academic_term_semester(?string $value): ?string
{
    $value = strtoupper(trim($value ?? ''));
    if (str_contains($value, '1ST') || str_contains($value, 'FIRST')) return '1ST';
    if (str_contains($value, '2ND') || str_contains($value, 'SECOND')) return '2ND';
    return str_contains($value, 'SUMMER') ? 'Summer' : null;
}

/** Serialize term edits, class creation and enrollment finalization in PostgreSQL. */
function academic_terms_lock(PDO $pdo): void
{
    $pdo->query('SELECT pg_advisory_xact_lock(20261010, 2)');
}

function academic_terms_read(PDO $pdo): array
{
    return $pdo->query('SELECT * FROM academic_terms ORDER BY school_year DESC, start_date, id')->fetchAll(PDO::FETCH_ASSOC);
}

/** The single resolution rule: Dean dates replace both dates, never just one. */
function academic_resolve_class_term_dates(array $class, array $terms): array
{
    $semester = academic_term_semester($class['semester'] ?? null);
    foreach ($terms as $term) {
        if ($term['school_year'] === $class['school_year'] && $term['semester'] === $semester) {
            return ['termId' => (int) $term['id'], 'startDate' => $term['start_date'], 'endDate' => $term['end_date']];
        }
    }
    return ['termId' => null, 'startDate' => $class['term_start_date'] ?? null, 'endDate' => $class['term_end_date'] ?? null];
}

function academic_student_term_dates(PDO $pdo, int $studentId, ?array $terms = null): array
{
    $stmt = $pdo->prepare("SELECT cs.cs_id, cs.school_year, cs.semester, cs.term_start_date, cs.term_end_date
        FROM enrollments e JOIN class_sections cs ON cs.cs_id = e.cs_id
        WHERE e.student_id = ? AND LOWER(e.status) = 'active' AND LOWER(cs.status) = 'active'
        AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
        ORDER BY cs.school_year DESC, cs.semester, cs.cs_id");
    $stmt->execute([$studentId]);
    $terms ??= academic_terms_read($pdo);
    return array_map(static fn(array $class): array => $class + academic_resolve_class_term_dates($class, $terms), $stmt->fetchAll(PDO::FETCH_ASSOC));
}

function academic_latest_term_end(array $classes): ?array
{
    $latest = null;
    foreach ($classes as $class) {
        if ($class['endDate'] !== null && ($latest === null || $class['endDate'] > $latest['endDate'])) $latest = $class;
    }
    return $latest;
}

function academic_term_validate(array $data, array $terms, ?int $id = null): array
{
    $errors = [];
    $year = is_string($data['schoolYear'] ?? null) ? trim($data['schoolYear']) : '';
    $semester = $data['semester'] ?? null;
    if (!preg_match('/^([0-9]{4})-([0-9]{4})$/', $year, $parts) || (int) $parts[2] !== (int) $parts[1] + 1) {
        $errors[] = ['field' => 'schoolYear', 'message' => 'Use consecutive years, for example 2026-2027.'];
    }
    if (!in_array($semester, ['1ST', '2ND', 'Summer'], true)) $errors[] = ['field' => 'semester', 'message' => 'Choose 1ST, 2ND, or Summer.'];
    $dates = [];
    foreach (['startDate', 'endDate'] as $field) {
        $value = is_string($data[$field] ?? null) ? $data[$field] : '';
        $date = DateTimeImmutable::createFromFormat('!Y-m-d', $value, new DateTimeZone('Asia/Manila'));
        if (!$date || $date->format('Y-m-d') !== $value) $errors[] = ['field' => $field, 'message' => 'Enter a valid calendar date.'];
        $dates[$field] = $value;
    }
    if ($errors === [] && $dates['endDate'] <= $dates['startDate']) $errors[] = ['field' => 'endDate', 'message' => 'End date must be after start date.'];
    $deadline = $data['gradeDeadline'] ?? null;
    $hasDeadline = array_key_exists('gradeDeadline', $data);
    if ($hasDeadline && $deadline !== null && $deadline !== '') {
        $date = is_string($deadline) ? DateTimeImmutable::createFromFormat('!Y-m-d', $deadline, new DateTimeZone('Asia/Manila')) : false;
        if (!$date || $date->format('Y-m-d') !== $deadline) $errors[] = ['field' => 'gradeDeadline', 'message' => 'Enter a valid calendar date.'];
        elseif ($errors === [] && $deadline < $dates['endDate']) $errors[] = ['field' => 'gradeDeadline', 'message' => 'The deadline must be on or after the term end (' . $dates['endDate'] . ').'];
    } else {
        $deadline = null;
    }
    if ($errors === []) {
        foreach ($terms as $term) {
            if ((int) $term['id'] === $id || $term['school_year'] !== $year) continue;
            if ($term['semester'] === $semester) $errors[] = ['field' => 'semester', 'message' => 'This school year and semester already has dates.'];
            if ($dates['startDate'] <= $term['end_date'] && $dates['endDate'] >= $term['start_date']) {
                $errors[] = ['field' => 'startDate', 'message' => 'Dates overlap another term in this school year.'];
            }
        }
    }
    if ($errors !== []) throw new ValidationException($errors);
    return ['school_year' => $year, 'semester' => $semester, 'start_date' => $dates['startDate'], 'end_date' => $dates['endDate']]
        + ($hasDeadline ? ['grade_deadline' => $deadline] : []);
}

function academic_term_shift_year(string $date): string
{
    [$year, $month, $day] = array_map('intval', explode('-', $date));
    $year++;
    if (!checkdate($month, $day, $year)) $day = 28; // Owner: Feb 29 becomes Feb 28.
    return sprintf('%04d-%02d-%02d', $year, $month, $day);
}

function academic_term_class_count(PDO $pdo, array $term): int
{
    $stmt = $pdo->prepare('SELECT semester FROM class_sections WHERE school_year = ?');
    $stmt->execute([$term['school_year']]);
    return count(array_filter($stmt->fetchAll(PDO::FETCH_COLUMN), static fn(string $semester): bool => academic_term_semester($semester) === $term['semester']));
}

function academic_terms_list(PDO $pdo): array
{
    $terms = academic_terms_read($pdo);
    $rows = [];
    foreach ($terms as $term) {
        $key = $term['school_year'] . ':' . $term['semester'];
        $rows[$key] = ['id' => (int) $term['id'], 'schoolYear' => $term['school_year'], 'semester' => $term['semester'],
            'startDate' => $term['start_date'], 'endDate' => $term['end_date'], 'gradeDeadline' => $term['grade_deadline'] ?? null, 'classCount' => 0];
    }
    foreach ($pdo->query('SELECT school_year, semester FROM class_sections')->fetchAll(PDO::FETCH_ASSOC) as $class) {
        $semester = academic_term_semester($class['semester']);
        if ($semester === null) continue;
        $key = $class['school_year'] . ':' . $semester;
        $rows[$key] ??= ['id' => null, 'schoolYear' => $class['school_year'], 'semester' => $semester,
            'startDate' => null, 'endDate' => null, 'gradeDeadline' => null, 'classCount' => 0];
        $rows[$key]['classCount']++;
    }
    $rows = array_values($rows);
    $order = ['1ST' => 0, '2ND' => 1, 'Summer' => 2];
    usort($rows, static fn(array $a, array $b): int => strcmp($b['schoolYear'], $a['schoolYear']) ?: $order[$a['semester']] <=> $order[$b['semester']]);
    return $rows;
}

/** Find unexpired enrollments for Students with an active class in this term.
 * Keep the original source association after class membership changes too.
 * No class rows or biometric material are rewritten.
 */
function academic_term_affected_profiles(PDO $pdo, array $term, array $terms, string $today): array
{
    $stmt = $pdo->prepare("SELECT * FROM biometric_profiles WHERE enrollment_status IN ('active', 'enrolling')
        AND reference_expires_on >= ? ORDER BY profile_id FOR UPDATE");
    $stmt->execute([$today]);
    $profiles = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $profile) {
        $matches = isset($term['id']) && (int) ($profile['reference_term_id'] ?? 0) === (int) $term['id'];
        $classes = academic_student_term_dates($pdo, (int) $profile['student_id'], $terms);
        foreach ($classes as $class) {
            if ($class['school_year'] === $term['school_year'] && academic_term_semester($class['semester']) === $term['semester']) $matches = true;
        }
        if ($matches) $profiles[] = $profile;
    }
    return $profiles;
}

/** Call inside a transaction after taking academic_terms_lock. */
function academic_term_save(PDO $pdo, array $config, array $actor, array $data, bool $preview = false): array
{
    $terms = academic_terms_read($pdo);
    $id = isset($data['id']) ? (int) $data['id'] : null;
    $old = null;
    foreach ($terms as $term) if ((int) $term['id'] === $id) $old = $term;
    if ($id !== null && $old === null) throw new ValidationException([['field' => 'id', 'message' => 'Academic term no longer exists. Reload Settings.']]);
    if ($old !== null && (($data['schoolYear'] ?? '') !== $old['school_year'] || ($data['semester'] ?? '') !== $old['semester'])) {
        throw new ValidationException([['field' => 'semester', 'message' => 'A term identity cannot be changed. Edit its dates instead.']]);
    }
    $term = academic_term_validate($data, $terms, $id);
    // GRD-004: a saved deadline the request leaves alone must still be on or after the (new) end date.
    $keptDeadline = array_key_exists('grade_deadline', $term) ? null : ($old['grade_deadline'] ?? null);
    if ($keptDeadline !== null && $keptDeadline < $term['end_date']) {
        throw new ValidationException([['field' => 'gradeDeadline', 'message' => 'The deadline must be on or after the term end (' . $term['end_date'] . ').']]);
    }
    $today = app_local_date($config, attendance_session_now_utc());
    $profiles = ($old === null || $old['start_date'] !== $term['start_date'] || $old['end_date'] !== $term['end_date'])
        ? academic_term_affected_profiles($pdo, $old ?? $term, $terms, $today) : [];
    $prospectiveTerms = array_values(array_filter($terms, static fn(array $row): bool => (int) $row['id'] !== $id));
    $prospectiveTerms[] = $term + ['id' => $id ?? 0];
    $expiring = 0;
    foreach ($profiles as $profile) {
        $latest = academic_latest_term_end(academic_student_term_dates($pdo, (int) $profile['student_id'], $prospectiveTerms));
        if (($latest['endDate'] ?? $term['end_date']) < $today) $expiring++;
    }
    $confirmationRequired = ($old !== null || $profiles !== []) && ($old === null || $old['end_date'] !== $term['end_date']) && $term['end_date'] < $today;
    if ($preview) return ['confirmationRequired' => $confirmationRequired, 'expiringEnrollments' => $expiring];
    if ($confirmationRequired && ($data['confirmedExpiringEnrollments'] ?? null) !== $expiring) {
        return ['confirmationRequired' => true, 'expiringEnrollments' => $expiring];
    }
    if ($old === null) {
        $stmt = $pdo->prepare('INSERT INTO academic_terms (school_year, semester, start_date, end_date, created_by_user_id, updated_by_user_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING id');
        $stmt->execute([$term['school_year'], $term['semester'], $term['start_date'], $term['end_date'], $actor['user_id'], $actor['user_id']]);
        $id = (int) $stmt->fetchColumn();
    } else {
        // One statement, so the deadline CHECK sees the new end date and the new deadline together.
        $stmt = $pdo->prepare('UPDATE academic_terms SET start_date = ?, end_date = ?, grade_deadline = ?, updated_by_user_id = ?, updated_at = CURRENT_TIMESTAMP(6) WHERE id = ?');
        $stmt->execute([$term['start_date'], $term['end_date'], array_key_exists('grade_deadline', $term) ? $term['grade_deadline'] : $keptDeadline, $actor['user_id'], $id]);
    }
    if (array_key_exists('grade_deadline', $term) && $term['grade_deadline'] !== ($old['grade_deadline'] ?? null)) {
        if ($old === null) $pdo->prepare('UPDATE academic_terms SET grade_deadline = ? WHERE id = ?')->execute([$term['grade_deadline'], $id]);
        audit_record_action($pdo, $config, $actor, 'grading', 'grade_deadline_changed', 'academic_term', (string) $id,
            'Set the grade submission deadline for ' . $term['semester'] . ' ' . $term['school_year'] . '.',
            ['before' => ['grade_deadline' => $old['grade_deadline'] ?? null], 'after' => ['grade_deadline' => $term['grade_deadline']]]);
    }
    $newTerms = academic_terms_read($pdo);
    foreach ($profiles as $profile) {
        $latest = academic_latest_term_end(academic_student_term_dates($pdo, (int) $profile['student_id'], $newTerms));
        $update = $pdo->prepare('UPDATE biometric_profiles SET reference_expires_on = ?, reference_term_id = ?, reference_cs_id = ?, updated_at = CURRENT_TIMESTAMP(6) WHERE profile_id = ?');
        $update->execute([$latest['endDate'] ?? $term['end_date'], $latest !== null ? $latest['termId'] : $id, $latest['cs_id'] ?? $profile['reference_cs_id'], $profile['profile_id']]);
    }
    $description = 'Set dates for ' . $term['semester'] . ' ' . $term['school_year'] . '.';
    if ($old === null) {
        audit_record_action($pdo, $config, $actor, 'settings', 'academic_term_created', 'academic_term', (string) $id,
            $description, ['after' => $term + ['id' => $id, 'updatedEnrollments' => count($profiles)]]);
    } else {
        // R3/R4: no row when the dates did not change; otherwise only the changed dates.
        $changed = audit_changed_fields(
            ['start_date' => $old['start_date'], 'end_date' => $old['end_date']],
            ['start_date' => $term['start_date'], 'end_date' => $term['end_date']]
        );
        if ($changed !== null) {
            audit_record_action($pdo, $config, $actor, 'settings', 'academic_term_updated', 'academic_term', (string) $id,
                $description, ['before' => $changed[0], 'after' => $changed[1] + ['updatedEnrollments' => count($profiles)]]);
        }
    }
    return ['id' => $id, 'updatedEnrollments' => count($profiles), 'confirmationRequired' => false];
}

function academic_term_delete(PDO $pdo, array $config, array $actor, int $id): void
{
    $stmt = $pdo->prepare('SELECT * FROM academic_terms WHERE id = ?');
    $stmt->execute([$id]);
    $term = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!$term) throw new ValidationException([['field' => 'id', 'message' => 'Academic term no longer exists.']]);
    if (academic_term_class_count($pdo, $term) > 0) throw new ValidationException([['field' => 'id', 'message' => 'A term used by a class cannot be deleted.']]);
    $pdo->prepare('DELETE FROM academic_terms WHERE id = ?')->execute([$id]);
    audit_record_action($pdo, $config, $actor, 'settings', 'academic_term_deleted', 'academic_term', (string) $id,
        'Deleted unused term ' . $term['semester'] . ' ' . $term['school_year'] . '.', ['before' => $term]);
}

function academic_terms_copy_year(PDO $pdo, array $config, array $actor): array
{
    $terms = academic_terms_read($pdo);
    if ($terms === []) throw new ValidationException([['field' => 'schoolYear', 'message' => 'Add a school year before copying its terms.']]);
    $sourceYear = $terms[0]['school_year'];
    [$first, $second] = array_map('intval', explode('-', $sourceYear));
    $nextYear = ($first + 1) . '-' . ($second + 1);
    $created = 0;
    foreach ($terms as $term) {
        if ($term['school_year'] !== $sourceYear) continue;
        $exists = array_filter($terms, static fn(array $row): bool => $row['school_year'] === $nextYear && $row['semester'] === $term['semester']);
        if ($exists !== []) continue;
        $saved = academic_term_save($pdo, $config, $actor, ['schoolYear' => $nextYear, 'semester' => $term['semester'],
            'startDate' => academic_term_shift_year($term['start_date']), 'endDate' => academic_term_shift_year($term['end_date'])]);
        if ($saved['confirmationRequired']) {
            throw new ValidationException([['field' => 'endDate', 'message' => 'Copied dates would expire enrollments. Set this term individually to review and confirm its dates.']]);
        }
        $created++;
    }
    audit_record_action($pdo, $config, $actor, 'settings', 'academic_terms_copied', 'academic_term', null,
        'Copied terms from ' . $sourceYear . ' to ' . $nextYear . '.', ['after' => ['schoolYear' => $nextYear, 'created' => $created]]);
    return ['schoolYear' => $nextYear, 'created' => $created];
}

function academic_next_term_reminder(array $terms, string $today): ?array
{
    foreach ($terms as $term) {
        if ($term['start_date'] > $today || $term['end_date'] < $today || $term['end_date'] > (new DateTimeImmutable($today))->modify('+14 days')->format('Y-m-d')) continue;
        $year = $term['school_year'];
        $semester = match ($term['semester']) { '1ST' => '2ND', '2ND' => 'Summer', default => '1ST' };
        if ($term['semester'] === 'Summer') {
            [$first, $second] = array_map('intval', explode('-', $year));
            $year = ($first + 1) . '-' . ($second + 1);
        }
        foreach ($terms as $next) if ($next['school_year'] === $year && $next['semester'] === $semester) continue 2;
        return ['semester' => $semester, 'schoolYear' => $year, 'endDate' => $term['end_date']];
    }
    return null;
}

function academic_term_for_class_create(PDO $pdo, array $data): array
{
    $terms = academic_terms_read($pdo);
    foreach ($terms as $term) {
        $matches = isset($data['academicTermId'])
            ? (int) $data['academicTermId'] === (int) $term['id']
            : ($data['schoolYear'] ?? '') === $term['school_year'] && academic_term_semester($data['semester'] ?? null) === $term['semester'];
        if ($matches) {
            academic_require_current_school_year($pdo, $term['school_year']);
            return $term;
        }
    }
    throw new ValidationException([['field' => 'academicTermId', 'message' => 'Choose a defined term for the current school year. Ask the Associate Dean to set its dates.']]);
}
