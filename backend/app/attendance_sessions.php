<?php

declare(strict_types=1);

require_once __DIR__ . '/notifications.php';
require_once __DIR__ . '/room_rules.php';
require_once __DIR__ . '/class_meetings.php';
require_once __DIR__ . '/auto_sessions.php';

const ATTENDANCE_GEOFENCE_RADIUS_MIN_METERS = 50;
const ATTENDANCE_GEOFENCE_RADIUS_MAX_METERS = 2000;

class AttendanceSessionException extends RuntimeException
{
    public readonly int $statusCode;
    public readonly string $errorCode;

    public function __construct(string $message, int $statusCode, string $errorCode)
    {
        $this->statusCode = $statusCode;
        $this->errorCode = $errorCode;
        parent::__construct($message, $statusCode);
    }
}

function attendance_session_now_utc(): DateTimeImmutable
{
    return new DateTimeImmutable('now', new DateTimeZone('UTC'));
}

function attendance_session_creation_date(mixed $value, array $config, ?DateTimeImmutable $now = null): string
{
    $today = app_local_date($config, $now ?? attendance_session_now_utc());
    $raw = is_string($value) ? trim($value) : '';
    $date = DateTimeImmutable::createFromFormat('!Y-m-d', $raw);
    $errors = DateTimeImmutable::getLastErrors();
    if (!$date || ($errors !== false && ($errors['warning_count'] || $errors['error_count'])) || $date->format('Y-m-d') !== $raw) {
        throw new ValidationException(['sessionDate' => 'Choose a valid session date using the date picker, then try again.']);
    }
    if ($raw < $today) throw new ValidationException(['sessionDate' => 'Choose today or a future date for this session, then try again.']);
    return $raw;
}

function attendance_session_validate_selected_meeting_day(PDO $pdo, array $class, string $sessionDate, mixed $meetingDay): void
{
    if ($meetingDay === null || $meetingDay === '') {
        return;
    }

    $validDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    if (!is_string($meetingDay) || !in_array($meetingDay, $validDays, true)) {
        throw new ValidationException([['field' => 'meetingDay', 'message' => 'Choose a valid class meeting.']]);
    }

    $date = DateTimeImmutable::createFromFormat('!Y-m-d', $sessionDate, new DateTimeZone('UTC'));
    if (!$date || $date->format('D') !== $meetingDay) {
        throw new ValidationException([['field' => 'sessionDate', 'message' => "Choose a {$meetingDay} date for the selected class meeting."]]);
    }

    $meetings = class_meetings_read($pdo, $class);
    $classHasMeeting = false;
    foreach ($meetings as $meeting) {
        if (($meeting['day'] ?? null) === $meetingDay) {
            $classHasMeeting = true;
            break;
        }
    }
    if (!$classHasMeeting) {
        throw new ValidationException([['field' => 'meetingDay', 'message' => 'The selected meeting is no longer part of this class schedule. Choose another meeting.']]);
    }
}

function attendance_session_creation_status(string $date, ?string $opening, array $config): string
{
    $now = attendance_session_now_utc()->setTimezone(new DateTimeZone($config['app']['operational_timezone']));
    if ($date > $now->format('Y-m-d') && $opening === null) {
        throw new ValidationException(['openingTime' => 'A scheduled session needs an opening time, Present cutoff, and Late cutoff. Enter all three times, then try again.']);
    }
    return $date . ' ' . ($opening ?? '00:00:00') > $now->format('Y-m-d H:i:s') ? 'scheduled' : 'active';
}

/** ATT-001 (2026-11-05): seconds since midnight of an HH:MM[:SS] clock time. */
function attendance_session_seconds(string $time): int
{
    $p = explode(':', $time);
    return ((int) $p[0]) * 3600 + ((int) ($p[1] ?? 0)) * 60 + (int) ($p[2] ?? 0);
}

/** Seconds after the opening time; a time earlier than opening is on the next day. */
function attendance_session_offset(string $time, string $opening): int
{
    return (attendance_session_seconds($time) - attendance_session_seconds($opening) + 86400) % 86400;
}

/** The real moment of a session clock time: the session date, or the next day when earlier than opening. */
function attendance_session_clock_moment(string $date, string $time, ?string $opening, DateTimeZone $timezone): DateTimeImmutable
{
    $moment = new DateTimeImmutable($date . ' ' . $time, $timezone);
    return $opening !== null && attendance_session_seconds($time) < attendance_session_seconds($opening)
        ? $moment->modify('+1 day') : $moment;
}

/** Payload flags so the UI can show "(next day)". */
function attendance_session_next_day_flags(array $row): array
{
    $opening = $row['opening_time'] ?? null;
    $flag = static fn(string $key): bool => $opening !== null && ($row[$key] ?? null) !== null
        && attendance_session_seconds((string) $row[$key]) < attendance_session_seconds((string) $opening);
    return [
        'presentCutoffNextDay' => $flag('present_cutoff_time'),
        'lateCutoffNextDay' => $flag('late_cutoff_time'),
        'classEndNextDay' => $flag('class_end_time'),
    ];
}

/** SQL timestamp (Asia/Manila wall clock) of the real class end of the sessions table alias $a. */
function attendance_session_end_sql(string $a): string
{
    return "({$a}.session_date + {$a}.class_end_time + CASE WHEN {$a}.class_end_time < {$a}.opening_time THEN INTERVAL '1 day' ELSE INTERVAL '0 day' END)";
}

/** Called while holding the class-section row lock when creating or editing. Compares real time ranges across midnight. */
function attendance_session_booking_conflict(PDO $pdo, int $csId, string $date, ?string $opening, string $end, ?int $excludeSessionId = null): ?string
{
    $exclude = $excludeSessionId !== null ? ' AND s.session_id <> ?' : '';
    $tz = new DateTimeZone('UTC'); // wall-clock arithmetic only
    $opening ??= '00:00:00';
    $newStart = new DateTimeImmutable($date . ' ' . $opening, $tz);
    $newEnd = attendance_session_clock_moment($date, $end, $opening, $tz);
    $endSql = attendance_session_end_sql('s');
    $stmt = $pdo->prepare("SELECT s.session_date, s.opening_time, s.class_end_time, s.created_by_role,
        u.display_name AS creator_name FROM attendance_sessions s
        LEFT JOIN user_accounts u ON u.user_id = s.owner_user_id
        WHERE s.cs_id = ? AND s.session_date BETWEEN CAST(? AS date) - 1 AND CAST(? AS date) + 1
          AND s.status IN ('active', 'scheduled')
          AND (s.session_date + COALESCE(s.opening_time, TIME '00:00')) < CAST(? AS timestamp)
          AND CAST(? AS timestamp) < COALESCE({$endSql}, s.session_date + TIME '23:59:59')
        {$exclude} ORDER BY s.session_date, s.opening_time, s.session_id LIMIT 1");
    $params = [$csId, $date, $date, $newEnd->format('Y-m-d H:i:s'), $newStart->format('Y-m-d H:i:s')];
    if ($excludeSessionId !== null) {
        $params[] = $excludeSessionId;
    }
    $stmt->execute($params);
    $existing = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!$existing) return null;
    $role = ($existing['created_by_role'] ?? '') === 'faculty' ? 'Faculty' : 'Secretary';
    $name = trim((string) ($existing['creator_name'] ?? ''));
    $from = isset($existing['opening_time']) ? substr($existing['opening_time'], 0, 5) : '00:00';
    $to = isset($existing['class_end_time']) ? substr($existing['class_end_time'], 0, 5) : '23:59';
    return "A schedule already exists on {$existing['session_date']} from {$from} to {$to} (Asia/Manila), created by {$role}" . ($name !== '' ? " {$name}" : '') . '.';
}

/** ATT-001 (2026-11-06): a session needs a room that the Dean has not retired. */
function attendance_session_require_room(PDO $pdo, ?string $room): void
{
    if ($room === null || trim($room) === '') {
        throw new ValidationException(['room' => 'Choose a room or type the place where the session happens.']);
    }
    $retired = room_retired_by_name($pdo, $room);
    if ($retired !== null) throw new ValidationException(['room' => "{$retired} was retired. Pick another room."]);
}

/** 409 that asks the user to confirm a booking overlap; $errorCode is SESSION_OVERLAP or CLASS_SESSION_OVERLAP. */
class BookingOverlapException extends AttendanceSessionException
{
    public function __construct(public readonly array $overlaps, string $errorCode = 'SESSION_OVERLAP')
    {
        parent::__construct('This booking overlaps with other bookings.', 409, $errorCode);
    }
}

/** 409 asking the Faculty to confirm that a weekly schedule change moves or revokes N upcoming auto-sessions (ATT-008). */
class AutoSessionsChangeException extends AttendanceSessionException
{
    public function __construct(public readonly int $count)
    {
        parent::__construct("This changes {$count} upcoming sessions.", 409, 'AUTO_SESSIONS_CHANGE');
    }
}

function attendance_session_exception_response(AttendanceSessionException $e): void
{
    if ($e instanceof AutoSessionsChangeException) {
        emit_response(build_json_response(['status' => 'error', 'code' => $e->errorCode, 'message' => $e->getMessage(),
            'count' => $e->count, 'requestId' => function_exists('request_id') ? request_id() : null], 409));
        return;
    }
    if (!($e instanceof BookingOverlapException)) {
        emit_response(build_error_response($e->getMessage(), $e->statusCode, $e->errorCode));
        return;
    }
    emit_response(build_json_response(['status' => 'error', 'code' => $e->errorCode, 'message' => $e->getMessage(),
        'overlaps' => $e->overlaps, 'requestId' => function_exists('request_id') ? request_id() : null], 409));
}

/** One overlap entry for another class's row ($r needs cs_id, cs_name, course_code, title, instructor_user_id, faculty_name). */
function booking_overlap_entry(array $r, string $kind, string $reason, int $ownInstructorId, string $room, string $start, string $end, ?string $date, ?string $weekday): array
{
    return ['kind' => $kind, 'reason' => $reason, 'classId' => (int) $r['cs_id'], 'classCode' => (string) $r['course_code'],
        'classTitle' => (string) $r['title'], 'className' => (string) $r['cs_name'], 'facultyName' => (string) $r['faculty_name'],
        'isOwn' => (int) $r['instructor_user_id'] === $ownInstructorId, 'room' => $room, 'date' => $date, 'weekday' => $weekday,
        'start' => substr($start, 0, 5), 'end' => substr($end, 0, 5)];
}

const BOOKING_OVERLAP_CLASS_COLUMNS = "cs.cs_id, cs.cs_name, cs.instructor_user_id, c.course_code, COALESCE(cs.course_title, c.name) AS title, u.display_name AS faculty_name";
const BOOKING_OVERLAP_CLASS_JOINS = "JOIN courses c ON c.course_id = cs.course_id LEFT JOIN user_accounts u ON u.user_id = cs.instructor_user_id";

/**
 * ATT-001 overlap check (never blocks by itself): a session of another class in the same room or with the
 * same Faculty, or another class's weekly meeting in the same room within its term. Touching times do not overlap.
 */
function attendance_session_overlaps(PDO $pdo, int $csId, string $date, ?string $opening, string $end, ?string $room): array
{
    $opening ??= '00:00:00';
    $tz = new DateTimeZone('UTC'); // wall-clock arithmetic only
    $newStart = new DateTimeImmutable($date . ' ' . $opening, $tz);
    $newEnd = attendance_session_clock_moment($date, $end, $opening, $tz);
    $own = $pdo->prepare('SELECT instructor_user_id FROM class_sections WHERE cs_id = ?');
    $own->execute([$csId]);
    $ownInstructor = (int) $own->fetchColumn();
    $roomKey = room_match_key((string) $room);
    $sessionRoomKey = "lower(regexp_replace(COALESCE(s.room, ''), '[\\s.\\-]+', '', 'g'))";
    $stmt = $pdo->prepare('SELECT ' . BOOKING_OVERLAP_CLASS_COLUMNS . ", s.session_date, s.opening_time, s.class_end_time, s.room,
            ({$sessionRoomKey} = ? AND ? <> '') AS same_room, (cs.instructor_user_id = ?) AS same_faculty
        FROM attendance_sessions s JOIN class_sections cs ON cs.cs_id = s.cs_id " . BOOKING_OVERLAP_CLASS_JOINS . '
        WHERE s.cs_id <> ? AND s.status IN (\'active\', \'scheduled\') AND s.session_date BETWEEN CAST(? AS date) - 1 AND CAST(? AS date) + 1
          AND (s.session_date + COALESCE(s.opening_time, TIME \'00:00\')) < CAST(? AS timestamp)
          AND CAST(? AS timestamp) < COALESCE(' . attendance_session_end_sql('s') . ', s.session_date + TIME \'23:59:59\')
          AND (' . $sessionRoomKey . " = ? AND ? <> '' OR cs.instructor_user_id = ?)
        ORDER BY s.session_date, s.opening_time, s.session_id");
    $stmt->execute([$roomKey, $roomKey, $ownInstructor, $csId, $date, $date, $newEnd->format('Y-m-d H:i:s'), $newStart->format('Y-m-d H:i:s'), $roomKey, $roomKey, $ownInstructor]);
    $overlaps = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $sameRoom = attendance_session_bool($r['same_room']);
        $sameFaculty = attendance_session_bool($r['same_faculty']);
        $overlaps[] = booking_overlap_entry($r, 'session', $sameRoom && $sameFaculty ? 'room_faculty' : ($sameRoom ? 'room' : 'faculty'), $ownInstructor,
            (string) $r['room'], $r['opening_time'] ?? '00:00', $r['class_end_time'] ?? '23:59', $r['session_date'], null);
    }
    if ($roomKey === '') return $overlaps;
    // Weekly meetings of other active classes whose term contains the session date.
    $terms = academic_terms_read($pdo);
    $classes = $pdo->prepare('SELECT ' . BOOKING_OVERLAP_CLASS_COLUMNS . ", cs.semester, cs.school_year, cs.term_start_date, cs.term_end_date, cs.lec_room, cs.lab_room, cs.meetings_recorded
        FROM class_sections cs " . BOOKING_OVERLAP_CLASS_JOINS . " WHERE cs.status = 'Active' AND cs.archived_at IS NULL AND cs.cs_id <> ?");
    $classes->execute([$csId]);
    foreach ($classes->fetchAll(PDO::FETCH_ASSOC) as $class) {
        $term = academic_resolve_class_term_dates($class, $terms);
        if ($term['startDate'] === null || $term['endDate'] === null || $date < $term['startDate'] || $date > $term['endDate']) continue;
        foreach (class_meetings_read($pdo, $class) as $m) {
            if (room_match_key($m['room']) !== $roomKey) continue;
            foreach ([-1, 0, 1] as $shift) {
                $day = (new DateTimeImmutable($date, $tz))->modify("{$shift} day");
                if ($day->format('D') !== $m['day']) continue;
                $from = new DateTimeImmutable($day->format('Y-m-d') . ' ' . $m['startTime'], $tz);
                $to = new DateTimeImmutable($day->format('Y-m-d') . ' ' . $m['endTime'], $tz);
                if ($from < $newEnd && $newStart < $to) {
                    $overlaps[] = booking_overlap_entry($class, 'schedule', 'room', $ownInstructor, $m['room'], $m['startTime'], $m['endTime'], null, $m['day']);
                    break 2;
                }
            }
        }
    }
    return $overlaps;
}

/** Throws the SESSION_OVERLAP 409 unless the request confirmed it. With $allowConfirmation false (manual Start/Schedule),
 *  an overlap with another Faculty's class cannot be confirmed; overlaps only with the same Faculty's classes (joint sessions) still can. */
function attendance_session_overlap_gate(PDO $pdo, array $data, int $csId, string $date, ?string $opening, string $end, ?string $room, bool $allowConfirmation = true): array
{
    $overlaps = attendance_session_overlaps($pdo, $csId, $date, $opening, $end, $room);
    $confirmable = $allowConfirmation || !array_filter($overlaps, fn(array $o): bool => !$o['isOwn']);
    if ($overlaps !== [] && (!$confirmable || ($data['confirmOverlap'] ?? null) !== true)) throw new BookingOverlapException($overlaps);
    return $overlaps;
}

/** Bell notice to the other Faculty of each overlapped class; every call notifies again. $body(entry) returns the text. */
function booking_overlap_notify(PDO $pdo, array $overlaps, callable $body, string $entityType, int $entityId): void
{
    $recipient = $pdo->prepare('SELECT instructor_user_id FROM class_sections WHERE cs_id = ?');
    foreach ($overlaps as $o) {
        if ($o['isOwn']) continue;
        $recipient->execute([$o['classId']]);
        $userId = (int) $recipient->fetchColumn();
        if ($userId <= 0) continue;
        notification_create_idempotent($pdo, $userId, 'room_overlap', 'Booking overlap', $body($o),
            $entityType, (string) $entityId, 'room_overlap:' . bin2hex(random_bytes(8)));
    }
}

/** After saving a confirmed overlap: notify the other Faculty and audit who confirmed. Runs inside the save transaction. */
function attendance_session_overlap_confirmed(PDO $pdo, array $config, array $authCtx, array $context, int $sessionId, int $csId, string $date, string $opening, string $end, ?string $room, array $overlaps): void
{
    if ($overlaps === []) return;
    $clock = static fn(string $t): string => (new DateTimeImmutable($t))->format('g:i A');
    $thisClass = audit_class_label($pdo, $csId);
    $when = (new DateTimeImmutable($date))->format('D, M j') . ', ' . $clock($opening) . '–' . $clock($end);
    $who = trim((string) ($authCtx['display_name'] ?? '')) ?: 'A user';
    booking_overlap_notify($pdo, $overlaps, static fn(array $o): string => "{$who} booked {$room} on {$when} for {$thisClass}. This overlaps your {$o['className']} "
        . ($o['kind'] === 'schedule' ? 'regular schedule' : 'session') . '.', 'attendance_session', $sessionId);
    attendance_session_record_audit($pdo, $config, $authCtx, $context, 'attendance_session_overlap_confirmed', $sessionId, $csId,
        "Booked {$thisClass} on {$date} over " . count($overlaps) . ' overlapping booking(s).', null, null, ['overlaps' => $overlaps]);
}

function attendance_session_bool(mixed $value): bool
{
    return in_array($value, [true, 't', 'true', '1', 1], true);
}

function attendance_session_timestamp(?string $value): ?string
{
    if ($value === null || trim($value) === '') {
        return null;
    }

    try {
        return (new DateTimeImmutable($value, new DateTimeZone('UTC')))->format('Y-m-d\\TH:i:s.u\\Z');
    } catch (Throwable) {
        return $value;
    }
}

function attendance_session_parse_time(array $data, string $field): ?string
{
    if (!array_key_exists($field, $data) || $data[$field] === null || trim((string) $data[$field]) === '') {
        return null;
    }

    $raw = trim((string) $data[$field]);
    $time = DateTimeImmutable::createFromFormat('!H:i', $raw, new DateTimeZone('UTC'));
    $errors = DateTimeImmutable::getLastErrors();
    if (!$time || ($errors !== false && ($errors['warning_count'] > 0 || $errors['error_count'] > 0)) || $time->format('H:i') !== $raw) {
        throw new ValidationException([[
            'field' => $field,
            'message' => 'Time must use the HH:MM format.',
        ]]);
    }

    return $time->format('H:i:s');
}

function attendance_session_timing_from_request(array $data): array
{
    $opening = attendance_session_parse_time($data, 'openingTime');
    $present = attendance_session_parse_time($data, 'presentCutoff');
    $late = attendance_session_parse_time($data, 'lateCutoff');

    if ($opening === null && $present === null && $late === null) {
        throw new ValidationException([[
            'field' => 'openingTime',
            'message' => 'Opening time, Present cutoff, and Late cutoff are required.',
        ]]);
    }

    if ($opening === null || $present === null || $late === null) {
        throw new ValidationException([[
            'field' => 'openingTime',
            'message' => 'Opening time, Present cutoff, and Late cutoff must be provided together.',
        ]]);
    }

    $presentOffset = attendance_session_offset($present, $opening);
    if (!(0 < $presentOffset && $presentOffset < attendance_session_offset($late, $opening))) {
        throw new ValidationException([[
            'field' => 'openingTime',
            'message' => 'Opening time must be before Present cutoff, which must be before Late cutoff.',
        ]]);
    }

    return [$opening, $present, $late];
}

/**
 * ATT-001: required class end time (HH:MM, Asia/Manila), at or after the Late cutoff. Times
 * earlier than the opening time are on the next day; the session lasts at most 12 hours.
 * A session for today cannot end in the past.
 */
function attendance_session_class_end_time_from_request(
    array $data,
    string $opening,
    string $lateCutoff,
    string $sessionDate,
    array $config
): string {
    $classEnd = attendance_session_parse_time($data, 'classEndTime');
    if ($classEnd === null) {
        throw new ValidationException([['field' => 'classEndTime', 'message' => 'Class end time is required.']]);
    }
    if ($classEnd === $opening) {
        throw new ValidationException([['field' => 'classEndTime', 'message' => 'Class end must be after the opening time.']]);
    }
    if (attendance_session_offset($classEnd, $opening) > 12 * 3600) {
        throw new ValidationException([['field' => 'classEndTime', 'message' => 'A session can last at most 12 hours.']]);
    }
    if (attendance_session_offset($classEnd, $opening) < attendance_session_offset($lateCutoff, $opening)) {
        throw new ValidationException([['field' => 'classEndTime', 'message' => 'Class end time must be at or after the Late cutoff.']]);
    }
    $timezone = new DateTimeZone((string) $config['app']['operational_timezone']);
    if (attendance_session_clock_moment($sessionDate, $classEnd, $opening, $timezone) <= attendance_session_now_utc()) {
        throw new ValidationException([['field' => 'classEndTime', 'message' => 'Class end time has already passed.']]);
    }
    return $classEnd;
}

function attendance_session_require_timing_for_biometric(
    bool $biometricRequired,
    ?string $opening,
    ?string $present,
    ?string $late
): void {
    if (!$biometricRequired || ($opening !== null && $present !== null && $late !== null)) {
        return;
    }

    throw new ValidationException([[
        'field' => 'openingTime',
        'message' => 'Biometric-required sessions must provide openingTime, presentCutoff, and lateCutoff.',
    ]]);
}

function attendance_session_request_bool(array $data, string $field, bool $default): bool
{
    if (!array_key_exists($field, $data) || $data[$field] === null || $data[$field] === '') {
        return $default;
    }

    $value = filter_var($data[$field], FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE);
    if ($value === null) {
        throw new ValidationException([[
            'field' => $field,
            'message' => 'Field must be a boolean.',
        ]]);
    }

    return $value;
}

function attendance_session_request_float(array $data, string $field, ?float $minimum = null, ?float $maximum = null): ?float
{
    if (!array_key_exists($field, $data) || $data[$field] === null || $data[$field] === '') {
        return null;
    }
    if (is_bool($data[$field]) || !is_numeric($data[$field]) || !is_finite((float) $data[$field])) {
        throw new ValidationException([[
            'field' => $field,
            'message' => 'Field must be a finite number.',
        ]]);
    }

    $value = (float) $data[$field];
    if (($minimum !== null && $value < $minimum) || ($maximum !== null && $value > $maximum)) {
        throw new ValidationException([[
            'field' => $field,
            'message' => 'Field is outside the permitted range.',
        ]]);
    }

    return $value;
}

function attendance_session_fetch_for_manager(
    PDO $pdo,
    int $userId,
    string $role,
    int $sessionId,
    bool $forUpdate = false
): ?array {
    $scope = $role === 'faculty'
        ? 'cs.instructor_user_id = :manager_user_id'
        : 'cs.secretary_user_id = :manager_user_id';
    $sql = "SELECT s.session_id, s.cs_id, s.secretary_user_id, s.owner_user_id,
                    s.session_date, s.session_code, s.room, s.started_at, s.ended_at,
                    s.status, s.geofence_enabled, s.geofence_latitude,
                    s.geofence_longitude, s.geofence_radius_meters,
                    s.biometric_required, s.opening_time, s.present_cutoff_time,
                    s.late_cutoff_time, s.class_end_time, s.revoked_at, s.revoked_by_user_id,
                    s.revocation_reason, s.created_at, s.updated_at, s.created_by_role, s.auto_slot,
                    cs.cs_name, cs.block, c.course_id, c.course_code,
                    c.name AS course_name, u.display_name AS instructor_name
               FROM attendance_sessions s
               JOIN class_sections cs ON cs.cs_id = s.cs_id
               JOIN courses c ON c.course_id = cs.course_id
               LEFT JOIN user_accounts u ON u.user_id = cs.instructor_user_id
              WHERE s.session_id = :session_id
                AND {$scope}
              LIMIT 1";
    if ($forUpdate) {
        $sql .= ' FOR UPDATE OF s';
    }

    $stmt = $pdo->prepare($sql);
    $stmt->execute([
        ':session_id' => $sessionId,
        ':manager_user_id' => $userId,
    ]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    return $row === false ? null : $row;
}

/**
 * An edit changes only what the request sends: every unsent field keeps its stored value, so the
 * normal parser and validation run on the final merged values. Stored geofence location is only
 * carried over while the final geofence is on.
 */
function attendance_session_merge_stored_request(array $data, array $session, string $role): array
{
    $stored = [
        'sessionDate' => $session['session_date'],
        'openingTime' => $session['opening_time'] !== null ? substr((string) $session['opening_time'], 0, 5) : null,
        'presentCutoff' => $session['present_cutoff_time'] !== null ? substr((string) $session['present_cutoff_time'], 0, 5) : null,
        'lateCutoff' => $session['late_cutoff_time'] !== null ? substr((string) $session['late_cutoff_time'], 0, 5) : null,
        'classEndTime' => $session['class_end_time'] !== null ? substr((string) $session['class_end_time'], 0, 5) : null,
        'room' => $session['room'],
        'biometricRequired' => attendance_session_bool($session['biometric_required']),
        'geofenceEnabled' => attendance_session_bool($session['geofence_enabled']),
    ];
    // A sent alias must not be shadowed by the stored primary key.
    if (array_key_exists('date', $data)) { unset($stored['sessionDate']); }
    if ($role === 'secretary') {
        if (array_key_exists('requireFace', $data)) { unset($stored['biometricRequired']); }
        if (array_key_exists('requireGeo', $data)) { unset($stored['geofenceEnabled']); }
    }
    $merged = $data + $stored;
    $geoKey = array_key_exists('geofenceEnabled', $merged) ? 'geofenceEnabled' : 'requireGeo';
    if (filter_var($merged[$geoKey] ?? false, FILTER_VALIDATE_BOOLEAN)) {
        $merged += [
            'geofenceLatitude' => $session['geofence_latitude'],
            'geofenceLongitude' => $session['geofence_longitude'],
            'geofenceRadiusMeters' => $session['geofence_radius_meters'],
        ];
    }
    return $merged;
}

/** Preserve each role's creation parsing, defaults, aliases and validation messages. */
function attendance_session_update_values(array $data, array $config, string $role): array
{
    $today = app_local_date($config, attendance_session_now_utc());
    $sessionDate = $role === 'faculty'
        ? attendance_session_creation_date(trim((string) ($data['sessionDate'] ?? ($data['date'] ?? $today))), $config)
        : secretary_attendance_session_date($data, attendance_session_now_utc(), $config);
    [$openingTime, $presentCutoff, $lateCutoff] = attendance_session_timing_from_request($data);
    $classEndTime = attendance_session_class_end_time_from_request($data, $openingTime, $lateCutoff, $sessionDate, $config);

    $room = null;
    if ($role === 'faculty') {
        if (array_key_exists('room', $data) && trim((string) $data['room']) !== '') {
            $room = validate_required_string($data, 'room', 1, 255);
        }
        $biometricRequired = attendance_session_request_bool($data, 'biometricRequired', false);
    } else {
        if (array_key_exists('room', $data) && $data['room'] !== null && $data['room'] !== '') {
            $room = validate_required_string($data, 'room', 1, 255);
        }
        $biometricRequired = secretary_attendance_session_bool($data, array_key_exists('biometricRequired', $data) ? 'biometricRequired' : 'requireFace', false);
    }
    attendance_session_require_timing_for_biometric($biometricRequired, $openingTime, $presentCutoff, $lateCutoff);
    if ($role === 'faculty') {
        $geofenceEnabled = attendance_session_request_bool($data, 'geofenceEnabled', false);
        $latitude = attendance_session_request_float($data, 'geofenceLatitude', -90, 90);
        $longitude = attendance_session_request_float($data, 'geofenceLongitude', -180, 180);
        $radius = attendance_session_request_float($data, 'geofenceRadiusMeters', ATTENDANCE_GEOFENCE_RADIUS_MIN_METERS, ATTENDANCE_GEOFENCE_RADIUS_MAX_METERS);
    } else {
        $geofenceEnabled = secretary_attendance_session_bool($data, array_key_exists('geofenceEnabled', $data) ? 'geofenceEnabled' : 'requireGeo', false);
        $latitude = secretary_attendance_session_optional_float($data, 'geofenceLatitude', -90, 90);
        $longitude = secretary_attendance_session_optional_float($data, 'geofenceLongitude', -180, 180);
        $radius = secretary_attendance_session_optional_float($data, 'geofenceRadiusMeters', ATTENDANCE_GEOFENCE_RADIUS_MIN_METERS, ATTENDANCE_GEOFENCE_RADIUS_MAX_METERS);
    }
    if (($latitude === null) !== ($longitude === null)) {
        throw new ValidationException([['field' => 'geofenceLatitude', 'message' => 'Geofence latitude and longitude must be provided together.']]);
    }
    if ($geofenceEnabled && $latitude === null) {
        throw new ValidationException([['field' => 'geofenceLatitude', 'message' => 'A geofenced session requires the session location (latitude and longitude).']]);
    }
    if ($geofenceEnabled && $radius === null) {
        $radius = 100.0;
    }

    return [
        'session_date' => $sessionDate, 'opening_time' => $openingTime,
        'present_cutoff_time' => $presentCutoff, 'late_cutoff_time' => $lateCutoff,
        'class_end_time' => $classEndTime, 'room' => $room,
        'biometric_required' => $biometricRequired, 'geofence_enabled' => $geofenceEnabled,
        'geofence_latitude' => $latitude, 'geofence_longitude' => $longitude,
        'geofence_radius_meters' => $radius,
    ];
}

function attendance_session_update_audit_state(array $values): array
{
    foreach (['biometric_required', 'geofence_enabled'] as $field) {
        $values[$field] = attendance_session_bool($values[$field]);
    }
    // The audit writer requires decimal values as strings, never floats.
    foreach (['geofence_latitude', 'geofence_longitude', 'geofence_radius_meters'] as $field) {
        $values[$field] = $values[$field] !== null ? (string) $values[$field] : null;
    }
    return $values;
}

function attendance_session_update(PDO $pdo, array $config, array $authCtx, array $context, array $data, string $role): array
{
    $sessionId = faculty_attendance_positive_int($data['sessionId'] ?? null);
    if ($sessionId === null || $sessionId <= 0 || $sessionId > 2147483647) {
        throw new AttendanceSessionException('A valid attendance session ID is required.', 400, 'BAD_REQUEST');
    }
    $userId = (int) $authCtx['user_id'];
    $session = attendance_session_fetch_for_manager($pdo, $userId, $role, $sessionId);
    if ($session === null) {
        throw new AttendanceSessionException('Attendance session was not found in an assigned class.', 404, 'NOT_FOUND');
    }
    // The class section is immutable; request csId/classSectionId are ignored.
    $csId = (int) $session['cs_id'];
    $pdo->beginTransaction();
    try {
        $managerColumn = $role === 'faculty' ? 'instructor_user_id' : 'secretary_user_id';
        $lock = $pdo->prepare("SELECT cs_id FROM class_sections WHERE cs_id = ? AND {$managerColumn} = ? AND LOWER(status) = 'active' FOR UPDATE");
        $lock->execute([$csId, $userId]);
        if ($lock->fetchColumn() === false) {
            throw new AttendanceSessionException('Attendance session was not found in an assigned class.', 404, 'NOT_FOUND');
        }
        $session = attendance_session_fetch_for_manager($pdo, $userId, $role, $sessionId, true);
        if ($session === null) {
            throw new AttendanceSessionException('Attendance session was not found in an assigned class.', 404, 'NOT_FOUND');
        }
        if ($session['status'] !== 'scheduled') {
            throw new AttendanceSessionException('Only scheduled sessions can be edited.', 409, 'ATTENDANCE_SESSION_NOT_EDITABLE');
        }
        // On Secretary insert these are the actor, not the assigned class Secretary.
        if ($role === 'secretary' && (($session['created_by_role'] ?? null) !== 'secretary'
            || (int) ($session['secretary_user_id'] ?? 0) !== $userId
            || (int) ($session['owner_user_id'] ?? 0) !== $userId)) {
            throw new AttendanceSessionException('You can edit only sessions you created.', 403, 'ATTENDANCE_SESSION_EDIT_FORBIDDEN');
        }
        if (academic_class_section_is_past($pdo, $csId)) {
            throw new AttendanceSessionException(academic_view_only_message($pdo, $csId), 409, 'CONFLICT');
        }
        $values = attendance_session_update_values(attendance_session_merge_stored_request($data, $session, $role), $config, $role);
        attendance_session_require_room($pdo, $values['room']);
        $conflict = attendance_session_booking_conflict($pdo, $csId, $values['session_date'], $values['opening_time'], $values['class_end_time'], $sessionId);
        if ($conflict !== null) {
            throw new AttendanceSessionException($conflict, 409, 'CONFLICT');
        }
        $overlaps = attendance_session_overlap_gate($pdo, $data, $csId, $values['session_date'], $values['opening_time'], $values['class_end_time'], $values['room']);
        $values['status'] = attendance_session_creation_status($values['session_date'], $values['opening_time'], $config);
        $nowSql = attendance_session_now_utc()->format('Y-m-d H:i:s.u');
        $update = $pdo->prepare(
            "UPDATE attendance_sessions SET session_date = :session_date, opening_time = :opening_time,
                present_cutoff_time = :present_cutoff_time, late_cutoff_time = :late_cutoff_time,
                class_end_time = :class_end_time, room = :room, biometric_required = :biometric_required,
                geofence_enabled = :geofence_enabled, geofence_latitude = :geofence_latitude,
                geofence_longitude = :geofence_longitude, geofence_radius_meters = :geofence_radius_meters,
                status = :status, updated_at = :updated_at
             WHERE session_id = :id AND status = 'scheduled'"
        );
        $params = $values;
        $params['biometric_required'] = $values['biometric_required'] ? 1 : 0;
        $params['geofence_enabled'] = $values['geofence_enabled'] ? 1 : 0;
        $update->execute($params + ['updated_at' => $nowSql, 'id' => $sessionId]);
        if ($update->rowCount() !== 1) {
            throw new AttendanceSessionException('Only scheduled sessions can be edited.', 409, 'ATTENDANCE_SESSION_NOT_EDITABLE');
        }
        $updatedSession = attendance_session_fetch_for_manager($pdo, $userId, $role, $sessionId);
        // Audit the persisted row so NUMERIC rounding is reflected in the after-state.
        $before = attendance_session_update_audit_state(array_intersect_key($session, $values));
        $after = attendance_session_update_audit_state(array_intersect_key($updatedSession, $values));
        // R3/R4: no row when nothing changed; otherwise only the changed fields.
        $changed = audit_changed_fields($before, $after);
        if ($changed !== null) {
            attendance_session_record_audit(
                $pdo, $config, $authCtx, $context, 'attendance_session_updated', $sessionId, $csId,
                'Updated attendance session for ' . audit_class_label($pdo, $csId) . " on {$updatedSession['session_date']}.", null, $changed[0], $changed[1]
            );
        }
        if ($changed !== null) { // ATT-008: an edited auto-session keeps its edit when the schedule changes
            $pdo->prepare('UPDATE attendance_sessions SET auto_edited = true WHERE session_id = ? AND auto_slot IS NOT NULL')->execute([$sessionId]);
        }
        // Only an edit that changes the opening or a cutoff updates the class's grace periods.
        $timesChanged = $changed !== null && array_intersect(['opening_time', 'present_cutoff_time', 'late_cutoff_time'], array_keys($changed[1])) !== [];
        if ($role === 'faculty' && $timesChanged) {
            attendance_session_save_class_grace($pdo, $config, $authCtx, $context, $sessionId, $csId, $values['opening_time'], $values['present_cutoff_time'], $values['late_cutoff_time']);
        }
        attendance_session_overlap_confirmed($pdo, $config, $authCtx, $context, $sessionId, $csId, $values['session_date'], $values['opening_time'], $values['class_end_time'], $values['room'], $overlaps);
        $pdo->commit();
        return $updatedSession;
    } catch (PDOException $e) {
        if ($pdo->inTransaction()) { $pdo->rollBack(); }
        if (($e->errorInfo[0] ?? (string) $e->getCode()) === '23505') {
            throw new AttendanceSessionException('An active attendance session or duplicate session code already exists for this class section.', 409, 'CONFLICT');
        }
        throw $e;
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) { $pdo->rollBack(); }
        throw $e;
    }
}

function attendance_session_fetch_for_student(
    PDO $pdo,
    int $sessionId,
    int $studentId,
    bool $forUpdate = false
): ?array {
    $sql = "SELECT s.session_id, s.cs_id, s.secretary_user_id, s.owner_user_id,
                    s.session_date, s.session_code, s.room, s.started_at, s.ended_at,
                    s.status, s.geofence_enabled, s.geofence_latitude,
                    s.geofence_longitude, s.geofence_radius_meters,
                    s.biometric_required, s.opening_time, s.present_cutoff_time,
                    s.late_cutoff_time, s.class_end_time, s.revoked_at, s.revoked_by_user_id,
                    s.revocation_reason, s.created_at, s.updated_at,
                    e.enrollment_id, e.student_id, e.status AS enrollment_status,
                    cs.cs_name, cs.block, c.course_id, c.course_code,
                    c.name AS course_name, u.display_name AS instructor_name
               FROM attendance_sessions s
               JOIN class_sections cs ON cs.cs_id = s.cs_id
               JOIN courses c ON c.course_id = cs.course_id
               JOIN enrollments e ON e.cs_id = cs.cs_id AND e.student_id = :student_id
               LEFT JOIN user_accounts u ON u.user_id = cs.instructor_user_id
              WHERE s.session_id = :session_id
                AND e.status = 'Active'
                AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')
              LIMIT 1";
    if ($forUpdate) {
        $sql .= ' FOR UPDATE OF s, e';
    }

    $stmt = $pdo->prepare($sql);
    $stmt->execute([
        ':session_id' => $sessionId,
        ':student_id' => $studentId,
    ]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    return $row === false ? null : $row;
}

function attendance_session_map(array $row, bool $includeLocation = false): array
{
    $mapped = [
        'id' => (int) $row['session_id'],
        'sessionId' => (string) $row['session_id'],
        'csId' => (int) $row['cs_id'],
        'classId' => (string) $row['cs_id'],
        'className' => $row['cs_name'] ?? null,
        'classSection' => [
            'id' => (string) $row['cs_id'],
            'name' => $row['cs_name'] ?? null,
            'block' => $row['block'] ?? null,
        ],
        'course' => [
            'id' => (int) $row['course_id'],
            'code' => $row['course_code'],
            'name' => $row['course_name'],
        ],
        'courseCode' => $row['course_code'],
        'instructorName' => $row['instructor_name'] ?? null,
        'sessionDate' => $row['session_date'],
        'sessionCode' => $row['session_code'],
        'room' => $row['room'],
        'startedAt' => attendance_session_timestamp((string) $row['started_at']),
        'endedAt' => attendance_session_timestamp($row['ended_at'] !== null ? (string) $row['ended_at'] : null),
        'status' => strtolower((string) $row['status']),
        'openingTime' => $row['opening_time'] !== null ? substr((string) $row['opening_time'], 0, 5) : null,
        'presentCutoff' => $row['present_cutoff_time'] !== null ? substr((string) $row['present_cutoff_time'], 0, 5) : null,
        'lateCutoff' => $row['late_cutoff_time'] !== null ? substr((string) $row['late_cutoff_time'], 0, 5) : null,
        'classEndTime' => isset($row['class_end_time']) ? substr((string) $row['class_end_time'], 0, 5) : null,
        'timingConfigured' => $row['opening_time'] !== null && $row['present_cutoff_time'] !== null && $row['late_cutoff_time'] !== null,
        ...attendance_session_next_day_flags($row),
        'geofenceEnabled' => attendance_session_bool($row['geofence_enabled']),
        'geofenceRadiusMeters' => $row['geofence_radius_meters'] !== null ? (float) $row['geofence_radius_meters'] : null,
        'biometricRequired' => attendance_session_bool($row['biometric_required']),
        'revokedAt' => attendance_session_timestamp($row['revoked_at'] !== null ? (string) $row['revoked_at'] : null),
        'revocationReason' => $row['revocation_reason'] ?? null,
        'autoSession' => ($row['auto_slot'] ?? null) !== null,
        'createdAt' => attendance_session_timestamp((string) $row['created_at']),
        'updatedAt' => attendance_session_timestamp((string) $row['updated_at']),
    ];

    if ($includeLocation) {
        $mapped['geofenceLatitude'] = $row['geofence_latitude'] !== null ? (float) $row['geofence_latitude'] : null;
        $mapped['geofenceLongitude'] = $row['geofence_longitude'] !== null ? (float) $row['geofence_longitude'] : null;
    }

    return $mapped;
}

function attendance_session_timing_decision(array $session, DateTimeImmutable $nowUtc, array $config): array
{
    $status = strtolower((string) ($session['status'] ?? ''));
    if ($status === 'revoked') {
        return ['allowed' => false, 'code' => 'session_revoked', 'status' => null];
    }
    if ($status === 'scheduled') {
        return ['allowed' => false, 'code' => 'attendance_not_open', 'status' => null];
    }
    if ($status !== 'active') {
        return ['allowed' => false, 'code' => 'session_not_active', 'status' => null];
    }
    if ($session['opening_time'] === null || $session['present_cutoff_time'] === null || $session['late_cutoff_time'] === null) {
        return ['allowed' => false, 'code' => 'session_timing_unconfigured', 'status' => null];
    }

    $timezone = new DateTimeZone((string) $config['app']['operational_timezone']);
    $nowLocal = $nowUtc->setTimezone($timezone);
    $date = (string) $session['session_date'];
    $openingTime = (string) $session['opening_time'];
    $opening = new DateTimeImmutable($date . ' ' . $openingTime, $timezone);
    $presentCutoff = attendance_session_clock_moment($date, (string) $session['present_cutoff_time'], $openingTime, $timezone);
    $lateCutoff = attendance_session_clock_moment($date, (string) $session['late_cutoff_time'], $openingTime, $timezone);

    if ($nowLocal < $opening) {
        return ['allowed' => false, 'code' => 'attendance_not_open', 'status' => null];
    }
    if ($nowLocal < $presentCutoff) {
        return ['allowed' => true, 'code' => null, 'status' => 'present'];
    }
    if ($nowLocal < $lateCutoff) {
        return ['allowed' => true, 'code' => null, 'status' => 'late'];
    }

    return ['allowed' => false, 'code' => 'attendance_capture_closed', 'status' => null];
}

function attendance_session_resolve_absences(PDO $pdo, int $sessionId, DateTimeImmutable $nowUtc): int
{
    if (!$pdo->inTransaction()) {
        throw new AttendanceSessionException('Attendance resolution requires a transaction.', 500, 'attendance_resolution_failed');
    }

    $nowSql = $nowUtc->format('Y-m-d H:i:s.u');
    $stmt = $pdo->prepare(
        "INSERT INTO attendance_records (
             enrollment_id, attendance_session_id, session_date, session_code,
             session_start, session_end, status, verification_method,
             time_recorded, created_at
         )
         SELECT e.enrollment_id, s.session_id, s.session_date, s.session_code,
                s.opening_time, s.late_cutoff_time, 'absent', 'system_resolution',
                ?, ?
           FROM attendance_sessions s
           JOIN enrollments e ON e.cs_id = s.cs_id AND e.status = 'Active'
          WHERE s.session_id = ?
            AND s.status = 'ended'
            -- A legacy manual mark may cover the day; another session's mark
            -- never resolves attendance for this session.
            AND NOT EXISTS (
                SELECT 1 FROM attendance_records r
                  LEFT JOIN attendance_sessions rs ON rs.session_id = r.attendance_session_id
                 WHERE r.enrollment_id = e.enrollment_id
                   AND (r.attendance_session_id = s.session_id
                        OR (r.session_date = s.session_date
                            AND r.attendance_session_id IS NULL))
            )
         ON CONFLICT DO NOTHING"
    );
    $stmt->execute([$nowSql, $nowSql, $sessionId]);
    return $stmt->rowCount();
}

/**
 * Request metadata for audit events written while serving a request.
 */
function attendance_session_request_context(): array
{
    return [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];
}

/**
 * ATT-003: end every active session whose class end time has passed
 * (Asia/Manila) and resolve students without a record to Absent, as of the
 * class end time. Called when sessions are read or used, so a session ends
 * by the time anyone looks at it. Each session ends in its own transaction
 * and is audited as a system action. Returns the number of sessions ended.
 */
function attendance_sessions_end_overdue(PDO $pdo, array $config, array $context, ?DateTimeImmutable $nowLocal = null): int
{
    if ($pdo->inTransaction()) {
        throw new AttendanceSessionException('Automatic session end must run outside a transaction.', 500, 'attendance_resolution_failed');
    }
    $timezone = new DateTimeZone((string) $config['app']['operational_timezone']);
    $nowLocal ??= attendance_session_now_utc()->setTimezone($timezone);
    $candidates = $pdo->prepare(
        "SELECT session_id, cs_id FROM attendance_sessions
          WHERE status IN ('active', 'scheduled') AND class_end_time IS NOT NULL
            AND " . attendance_session_end_sql('attendance_sessions') . " <= CAST(? AS timestamp)
          ORDER BY session_id"
    );
    $candidates->execute([$nowLocal->format('Y-m-d H:i:s')]);
    $system = ['user_id' => null, 'login_email' => null, 'role' => 'system', 'display_name' => 'Automatic session end', 'session_id' => null];
    $ended = 0;
    foreach ($candidates->fetchAll(PDO::FETCH_ASSOC) as $candidate) {
        $sessionId = (int) $candidate['session_id'];
        $pdo->beginTransaction();
        try {
            $pdo->prepare('SELECT cs_id FROM class_sections WHERE cs_id = ? FOR UPDATE')->execute([$candidate['cs_id']]);
            $lock = $pdo->prepare(
                "SELECT session_id, cs_id, session_code, session_date, opening_time, class_end_time, status
                   FROM attendance_sessions
                  WHERE session_id = ? AND status IN ('active', 'scheduled')
                  FOR UPDATE SKIP LOCKED"
            );
            $lock->execute([(int) $sessionId]);
            $session = $lock->fetch(PDO::FETCH_ASSOC);
            if ($session === false) {
                $pdo->commit();
                continue;
            }
            $endUtc = attendance_session_clock_moment($session['session_date'], $session['class_end_time'], $session['opening_time'], $timezone)
                ->setTimezone(new DateTimeZone('UTC'));
            $endSql = $endUtc->format('Y-m-d H:i:s.u');
            $update = $pdo->prepare(
                "UPDATE attendance_sessions SET status = 'ended', ended_at = ?, updated_at = ?
                  WHERE session_id = ? AND status IN ('active', 'scheduled')"
            );
            $update->execute([$endSql, attendance_session_now_utc()->format('Y-m-d H:i:s.u'), (int) $sessionId]);
            $absent = attendance_session_resolve_absences($pdo, (int) $sessionId, $endUtc);
            attendance_session_record_audit(
                $pdo, $config, $system, $context, 'attendance_session_auto_ended', (int) $sessionId, (int) $session['cs_id'],
                "Attendance session '{$session['session_code']}' ended automatically at its class end time; {$absent} student(s) resolved to Absent.",
                null,
                ['session_id' => (int) $sessionId, 'status' => $session['status']],
                ['session_id' => (int) $sessionId, 'status' => 'ended', 'ended_at' => $endSql, 'resolved_absent_count' => $absent]
            );
            $pdo->commit();
            $ended++;
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
    }
    attendance_sessions_open_due($pdo, $config, $context, $nowLocal);
    try { // ATT-008: the daily weekly-schedule top-up must never break the request that triggered it
        auto_sessions_top_up($pdo, $config, null, $context);
    } catch (Throwable $e) {
        error_log('Weekly schedule top-up error: ' . sanitize_for_log($e));
    }
    return $ended;
}

function attendance_sessions_open_due(PDO $pdo, array $config, array $context, DateTimeImmutable $nowLocal): void
{
    $due = $pdo->prepare("SELECT session_id, cs_id, session_date, opening_time FROM attendance_sessions WHERE status = 'scheduled'
        AND (session_date + opening_time) <= CAST(? AS timestamp)
        AND " . attendance_session_end_sql('attendance_sessions') . " > CAST(? AS timestamp) ORDER BY session_id");
    $nowSql = $nowLocal->format('Y-m-d H:i:s');
    $due->execute([$nowSql, $nowSql]);
    foreach ($due->fetchAll(PDO::FETCH_ASSOC) as $candidate) {
        $pdo->beginTransaction();
        try {
            $lock = $pdo->prepare('SELECT grades_submitted_at FROM class_sections WHERE cs_id = ? FOR UPDATE');
            $lock->execute([$candidate['cs_id']]);
            if ($lock->fetchColumn() !== null) { // GRD-004: a submitted class does not open; the session stays scheduled
                $pdo->commit();
                continue;
            }
            $openedAt = (new DateTimeImmutable($candidate['session_date'] . ' ' . $candidate['opening_time'], $nowLocal->getTimezone()))->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d H:i:s.u');
            // An overdue predecessor may be skipped while biometric verification
            // holds its lock. Leave the next booking queued until it can end.
            $active = $pdo->prepare("SELECT 1 FROM attendance_sessions WHERE cs_id = ? AND status = 'active' AND (session_date = ? OR class_end_time IS NOT NULL)"); // any date while it still runs (overnight); old rows without an end time only block their own date
            $active->execute([$candidate['cs_id'], $candidate['session_date']]);
            if ($active->fetchColumn() !== false) {
                $pdo->commit();
                continue;
            }
            $update = $pdo->prepare("UPDATE attendance_sessions SET status = 'active', started_at = ?, updated_at = ? WHERE session_id = ? AND status = 'scheduled' RETURNING session_code");
            $update->execute([$openedAt, attendance_session_now_utc()->format('Y-m-d H:i:s.u'), $candidate['session_id']]);
            $code = $update->fetchColumn();
            if ($code !== false) {
                $system = ['user_id' => null, 'login_email' => null, 'role' => 'system', 'display_name' => 'Automatic session opening', 'session_id' => null];
                attendance_session_record_audit($pdo, $config, $system, $context, 'attendance_session_auto_opened', (int) $candidate['session_id'], (int) $candidate['cs_id'],
                    "Scheduled attendance session '{$code}' opened automatically.", null,
                    ['status' => 'scheduled'], ['status' => 'active']);
            }
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            throw $e;
        }
    }
}

/**
 * Append one manual-correction history row. The caller's transaction holds the
 * attendance record lock; the record keeps its original verification_method.
 */
function attendance_record_correction_insert(
    PDO $pdo,
    int $recordId,
    string $previousStatus,
    string $newStatus,
    ?string $reason,
    int $actorUserId,
    string $actorRole
): void {
    $stmt = $pdo->prepare(
        'INSERT INTO attendance_record_corrections
            (record_id, previous_status, new_status, reason, corrected_by_user_id, corrected_by_role)
         VALUES (?, ?, ?, ?, ?, ?)'
    );
    $stmt->execute([$recordId, $previousStatus, $newStatus, $reason, $actorUserId, $actorRole]);
}

/**
 * ATT-006 Excused requests with display details. $scopeSql restricts the rows
 * (for example to one Faculty member's or Secretary's classes).
 */
/** $published: the Class Secretary sees the submitted attendance while a grade change is open (GRD-004). */
function attendance_excused_requests_rows(PDO $pdo, string $scopeSql, array $params, int $limit = 200, bool $published = false): array
{
    $records = $published ? grade_change_published_sql($pdo, 'attendance_records') : 'attendance_records';
    $stmt = $pdo->prepare(
        "SELECT xr.request_id, xr.status, xr.reason, xr.session_date, xr.session_code, xr.requested_at,
                xr.decided_at, xr.decision_note, xr.attendance_session_id, xr.requested_status,
                xs.present_cutoff_time, xs.late_cutoff_time,
                requester.display_name AS requested_by, decider.display_name AS decided_by,
                s.student_id, s.student_number,
                COALESCE(pi.name_prefix, s.name_prefix) AS name_prefix,
                COALESCE(pi.first_name, s.first_name) AS first_name,
                COALESCE(pi.middle_name, s.middle_name) AS middle_name,
                COALESCE(pi.last_name, s.last_name) AS last_name,
                COALESCE(pi.name_suffix, s.name_suffix) AS name_suffix,
                cs.cs_id, cs.cs_name, c.course_code,
                (SELECT r.status FROM {$records} r
                   LEFT JOIN attendance_sessions rs ON rs.session_id = r.attendance_session_id
                  WHERE r.enrollment_id = xr.enrollment_id AND r.session_date = xr.session_date
                    AND (r.attendance_session_id = xr.attendance_session_id OR r.attendance_session_id IS NULL)
                    AND (rs.session_id IS NULL OR rs.status <> 'revoked')
                  ORDER BY r.record_id DESC LIMIT 1) AS current_status,
                (SELECT r.verification_method FROM {$records} r
                   LEFT JOIN attendance_sessions rs ON rs.session_id = r.attendance_session_id
                  WHERE r.enrollment_id = xr.enrollment_id AND r.session_date = xr.session_date
                    AND (r.attendance_session_id = xr.attendance_session_id OR r.attendance_session_id IS NULL)
                    AND (rs.session_id IS NULL OR rs.status <> 'revoked')
                  ORDER BY r.record_id DESC LIMIT 1) AS current_method
           FROM attendance_excused_requests xr
           JOIN enrollments e ON e.enrollment_id = xr.enrollment_id
           JOIN students s ON s.student_id = e.student_id
           LEFT JOIN person_identities pi ON pi.person_id = s.person_id
           JOIN class_sections cs ON cs.cs_id = e.cs_id
           JOIN courses c ON c.course_id = cs.course_id
           LEFT JOIN attendance_sessions xs ON xs.session_id = xr.attendance_session_id
           JOIN user_accounts requester ON requester.user_id = xr.requested_by_user_id
           LEFT JOIN user_accounts decider ON decider.user_id = xr.decided_by_user_id
          WHERE {$scopeSql}
          ORDER BY CASE xr.status WHEN 'pending' THEN 0 ELSE 1 END, xr.requested_at DESC, xr.request_id DESC
          LIMIT " . max(1, min(500, $limit))
    );
    $stmt->execute($params);
    return array_map(static fn(array $row): array => [
        'id' => (string) $row['request_id'],
        'status' => $row['status'],
        'studentId' => (string) $row['student_id'],
        'studentNumber' => $row['student_number'],
        'studentName' => account_identity_display_name($row),
        'classId' => (string) $row['cs_id'],
        'className' => $row['cs_name'],
        'courseCode' => $row['course_code'],
        'sessionId' => $row['attendance_session_id'] !== null ? (string) $row['attendance_session_id'] : null,
        'sessionDate' => $row['session_date'],
        'sessionCode' => $row['session_code'],
        'currentStatus' => $row['current_status'],
        'currentMethod' => $row['current_method'],
        'requestedStatus' => $row['requested_status'],
        'presentCutoff' => $row['present_cutoff_time'] !== null ? substr((string) $row['present_cutoff_time'], 0, 5) : null,
        'lateCutoff' => $row['late_cutoff_time'] !== null ? substr((string) $row['late_cutoff_time'], 0, 5) : null,
        'reason' => $row['reason'],
        'requestedBy' => $row['requested_by'],
        'requestedAt' => attendance_session_timestamp((string) $row['requested_at']),
        'decidedBy' => $row['decided_by'],
        'decidedAt' => attendance_session_timestamp($row['decided_at'] !== null ? (string) $row['decided_at'] : null),
        'decisionNote' => $row['decision_note'],
    ], $stmt->fetchAll(PDO::FETCH_ASSOC));
}

function attendance_session_record_audit(
    PDO $pdo,
    array $config,
    array $authCtx,
    array $context,
    string $actionCode,
    int $sessionId,
    int $csId,
    string $description,
    ?string $reason,
    ?array $beforeState,
    ?array $afterState,
    string $status = 'Success'
): void {
    if (!$pdo->inTransaction()) {
        throw new AuditException('Attendance session audit requires a transaction.');
    }

    $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
    $auditCtx = audit_begin_operation($pdo);
    audit_finish_operation($pdo, $auditCtx, [
        'module_code' => 'attendance_session',
        'action_code' => $actionCode,
        'event_status' => $status,
        'actor_user_id' => $authCtx['user_id'] ?? null,
        'actor_username' => $authCtx['login_email'] ?? null,
        'actor_role' => $authCtx['role'] ?? null,
        'actor_display_name' => $authCtx['display_name'] ?? null,
        'session_id' => $authCtx['session_id'] ?? null,
        'scope_cs_id' => $csId,
        'target_type' => 'attendance_session',
        'target_id' => (string) $sessionId,
        'description' => $description,
        'reason' => $reason,
        'http_method' => $context['http_method'] ?? null,
        'endpoint' => $context['endpoint'] ?? null,
        'request_id' => $context['request_id'] ?? null,
        'ip_address' => $context['ip_address'] ?? null,
        'user_agent' => $context['user_agent'] ?? null,
        'operation_uuid' => $context['operation_uuid'] ?? null, // one batch id per scheduled top-up run
    ], $macKey, $beforeState, $afterState);
}

/**
 * Human-readable attendance session code, e.g. CS12-20260928-A1B2C3.
 * Shared by Faculty- and Secretary-started sessions.
 */
function attendance_session_code(int $csId, string $sessionDate): string
{
    return 'CS' . $csId . '-' . str_replace('-', '', $sessionDate) . '-' . strtoupper(bin2hex(random_bytes(3)));
}

/**
 * ATT-006 Secretary attendance requests: one place for the audit entry and the in-app
 * notification of each request event. $event is requested | cancelled | approved |
 * rejected | auto_closed. $oldStatus is the record status before the event (looked up when null).
 */
function attendance_request_event(
    PDO $pdo,
    array $config,
    array $authCtx,
    int $requestId,
    string $event,
    ?string $note = null,
    ?string $oldStatus = null,
    ?array $context = null
): void {
    $stmt = $pdo->prepare(
        "SELECT xr.request_id, xr.requested_status, xr.session_date, xr.session_code, xr.requested_by_user_id,
                e.cs_id, e.student_id, cs.cs_name, cs.instructor_user_id,
                (SELECT r.status FROM attendance_records r
                  WHERE r.enrollment_id = xr.enrollment_id AND r.session_date = xr.session_date
                    AND (r.attendance_session_id = xr.attendance_session_id OR r.attendance_session_id IS NULL)
                  ORDER BY r.record_id DESC LIMIT 1) AS current_status
           FROM attendance_excused_requests xr
           JOIN enrollments e ON e.enrollment_id = xr.enrollment_id
           JOIN class_sections cs ON cs.cs_id = e.cs_id
          WHERE xr.request_id = ?"
    );
    $stmt->execute([$requestId]);
    $req = $stmt->fetch(PDO::FETCH_ASSOC);
    if ($req === false) {
        return;
    }
    $student = audit_student_label($pdo, (int) $req['student_id']);
    $old = $oldStatus ?? ($req['current_status'] ?? null);
    $detail = sprintf(
        'for %s in %s, session %s (%s): %s to %s',
        $student, $req['cs_name'], $req['session_code'] ?? 'no code', $req['session_date'],
        $old ?? 'no record', $req['requested_status']
    );
    [$module, $action, $label] = [
        'requested' => ['secretary', 'attendance_change_requested', 'Attendance change requested'],
        'cancelled' => ['secretary', 'attendance_request_cancelled', 'Attendance request cancelled'],
        'approved' => ['faculty_attendance', 'attendance_request_approved', 'Attendance request approved'],
        'rejected' => ['faculty_attendance', 'attendance_request_rejected', 'Attendance request rejected'],
        'auto_closed' => ['attendance_session', 'attendance_request_auto_closed', 'Attendance request closed automatically'],
    ][$event];
    audit_record_action(
        $pdo, $config, $authCtx, $module, $action, 'attendance_excused_request', (string) $requestId,
        $label . ' ' . $detail . ($note !== null && $note !== '' ? '. ' . $note : '.'),
        ['scope_cs_id' => (int) $req['cs_id'], 'reason' => $note, 'context' => $context,
         'before' => ['status' => $old], 'after' => ['requestedStatus' => $req['requested_status'], 'event' => $event]]
    );
    if ($event === 'requested' && $req['instructor_user_id'] !== null) {
        notification_create_idempotent(
            $pdo, (int) $req['instructor_user_id'], 'attendance_request_created', 'Attendance change requested',
            "A Secretary asked to mark {$student} {$req['requested_status']} in {$req['cs_name']} ({$req['session_date']}).",
            'attendance_excused_request', (string) $requestId, "att-request-created:{$requestId}"
        );
    } elseif (in_array($event, ['approved', 'rejected', 'auto_closed'], true)) {
        $outcome = $event === 'approved' ? 'approved' : 'rejected';
        notification_create_idempotent(
            $pdo, (int) $req['requested_by_user_id'], 'attendance_request_decided', "Attendance request {$outcome}",
            "Your request to mark {$student} {$req['requested_status']} in {$req['cs_name']} ({$req['session_date']}) was {$outcome}."
                . ($note !== null && $note !== '' ? " Note: {$note}" : ''),
            'attendance_excused_request', (string) $requestId, "att-request-decided:{$requestId}"
        );
    }
}

/**
 * Closes pending Secretary requests as rejected with $note: for one session (every student),
 * or for one student on a session day. Called inside the caller's transaction.
 */
function attendance_requests_auto_close(
    PDO $pdo,
    array $config,
    array $authCtx,
    string $note,
    ?int $sessionId,
    ?int $enrollmentId = null,
    ?string $sessionDate = null,
    ?array $context = null
): void {
    $sql = "SELECT request_id FROM attendance_excused_requests WHERE status = 'pending'";
    $params = [];
    if ($enrollmentId !== null) {
        $sql .= ' AND enrollment_id = ? AND session_date = ?';
        array_push($params, $enrollmentId, $sessionDate);
    }
    if ($sessionId !== null) {
        $sql .= ' AND (attendance_session_id = ?' . ($enrollmentId !== null ? ' OR attendance_session_id IS NULL' : '') . ')';
        $params[] = $sessionId;
    }
    $ids = $pdo->prepare($sql . ' FOR UPDATE');
    $ids->execute($params);
    $nowSql = attendance_session_now_utc()->format('Y-m-d H:i:s.u');
    $close = $pdo->prepare(
        "UPDATE attendance_excused_requests
            SET status = 'rejected', decided_by_user_id = ?, decided_at = ?, decision_note = ?
          WHERE request_id = ? AND status = 'pending'"
    );
    foreach ($ids->fetchAll(PDO::FETCH_COLUMN) as $requestId) {
        $close->execute([(int) $authCtx['user_id'], $nowSql, $note, (int) $requestId]);
        attendance_request_event($pdo, $config, $authCtx, (int) $requestId, 'auto_closed', $note, null, $context);
    }
}

/** ATT-001: [present, late] minutes after opening when 1 <= present < late <= 720, else null (times are HH:MM[:SS]). */
function attendance_session_grace_minutes(string $opening, string $present, string $late): ?array
{
    $minutes = static function (string $time): int {
        [$h, $m] = array_map('intval', explode(':', $time));
        return $h * 60 + $m;
    };
    $presentMinutes = ($minutes($present) - $minutes($opening) + 1440) % 1440;
    $lateMinutes = ($minutes($late) - $minutes($opening) + 1440) % 1440;
    return $presentMinutes >= 1 && $presentMinutes < $lateMinutes && $lateMinutes <= 720 ? [$presentMinutes, $lateMinutes] : null;
}

/** ATT-001: a Faculty session with other grace periods becomes the class's grace periods (one audit row). Call inside the transaction. */
function attendance_session_save_class_grace(PDO $pdo, array $config, array $authCtx, array $context, int $sessionId, int $csId, string $opening, string $present, string $late): void
{
    $grace = attendance_session_grace_minutes($opening, $present, $late);
    if ($grace === null) {
        return;
    }
    $stmt = $pdo->prepare('SELECT present_grace_minutes, late_grace_minutes FROM class_sections WHERE cs_id = ?');
    $stmt->execute([$csId]);
    $saved = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!is_array($saved) || ([(int) $saved['present_grace_minutes'], (int) $saved['late_grace_minutes']] === $grace)) {
        return;
    }
    $pdo->prepare('UPDATE class_sections SET present_grace_minutes = ?, late_grace_minutes = ? WHERE cs_id = ?')->execute([$grace[0], $grace[1], $csId]);
    attendance_session_record_audit(
        $pdo, $config, $authCtx, $context, 'class_grace_periods_updated', $sessionId, $csId,
        'Changed grace periods of ' . audit_class_label($pdo, $csId) . '.', null,
        ['present_grace_minutes' => (int) $saved['present_grace_minutes'], 'late_grace_minutes' => (int) $saved['late_grace_minutes']],
        ['present_grace_minutes' => $grace[0], 'late_grace_minutes' => $grace[1]]
    );
}

/**
 * X31: one class's whole-term attendance for the sheet export. Revoked sessions
 * are left out (ATT-001). A record saved without a session id counts toward the
 * only session of its date. Three batched queries, no per-row queries.
 *
 * @return array{sessions: list<array>, students: list<array>, records: list<array>}
 */
/** $published: the Dean reads the submitted copy while a grade change is open (GRD-004); Faculty read the draft. */
function attendance_sheet_data(PDO $pdo, int $csId, bool $published = false): array
{
    $sessionStmt = $pdo->prepare(
        "SELECT session_id, session_date, opening_time
         FROM attendance_sessions
         WHERE cs_id = ? AND status <> 'revoked'
         ORDER BY session_date, opening_time NULLS LAST, session_id"
    );
    $sessionStmt->execute([$csId]);
    $sessions = [];
    $sessionsByDate = [];
    foreach ($sessionStmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $sessions[] = [
            'id' => (string) $row['session_id'],
            'date' => $row['session_date'],
            'openingTime' => $row['opening_time'] !== null ? substr((string) $row['opening_time'], 0, 5) : null,
        ];
        $sessionsByDate[$row['session_date']][] = (string) $row['session_id'];
    }

    $studentStmt = $pdo->prepare(
        "SELECT e.enrollment_id, s.student_number, s.last_name, s.first_name, s.middle_name,
                COALESCE(pi.name_suffix, s.name_suffix) AS name_suffix
         FROM enrollments e
         JOIN students s ON s.student_id = e.student_id
         LEFT JOIN person_identities pi ON pi.person_id = s.person_id
         WHERE e.cs_id = ? AND LOWER(e.status) = 'active'
         ORDER BY s.last_name, s.first_name, e.enrollment_id"
    );
    $studentStmt->execute([$csId]);
    $students = array_map(static fn(array $row): array => [
        'enrollmentId' => (string) $row['enrollment_id'],
        'studentNumber' => $row['student_number'],
        'lastName' => $row['last_name'],
        'firstName' => $row['first_name'],
        'middleName' => $row['middle_name'],
        'suffix' => $row['name_suffix'],
    ], $studentStmt->fetchAll(PDO::FETCH_ASSOC));

    $recordStmt = $pdo->prepare(
        "SELECT r.enrollment_id, r.attendance_session_id, r.session_date, r.status
         FROM " . ($published ? grade_change_published_sql($pdo, 'attendance_records') : 'attendance_records') . " r
         JOIN enrollments e ON e.enrollment_id = r.enrollment_id
         WHERE e.cs_id = ? AND LOWER(e.status) = 'active'
         ORDER BY r.record_id"
    );
    $recordStmt->execute([$csId]);
    $validIds = array_flip(array_column($sessions, 'id'));
    $latest = [];
    foreach ($recordStmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $sessionId = $row['attendance_session_id'] !== null ? (string) $row['attendance_session_id'] : null;
        if ($sessionId === null) {
            $onDate = $sessionsByDate[$row['session_date']] ?? [];
            $sessionId = count($onDate) === 1 ? $onDate[0] : null;
        }
        if ($sessionId === null || !isset($validIds[$sessionId])) {
            continue;
        }
        $latest[$row['enrollment_id'] . ':' . $sessionId] = [
            'enrollmentId' => (string) $row['enrollment_id'],
            'sessionId' => $sessionId,
            'status' => $row['status'],
        ];
    }

    return ['sessions' => $sessions, 'students' => $students, 'records' => array_values($latest)];
}

/** Class header and sheet data shared by the Faculty and Dean attendance-sheet routes; null when the class does not exist. */
function attendance_sheet_payload(PDO $pdo, int $csId, ?int $instructorUserId): ?array
{
    $sql = "SELECT cs.cs_id, cs.cs_name, cs.block, cs.semester, cs.school_year, c.course_code, c.name AS course_name
            FROM class_sections cs
            JOIN courses c ON c.course_id = cs.course_id
            WHERE cs.cs_id = ? AND (cs.archive_reason IS NULL OR cs.archive_reason = 'finished')";
    $params = [$csId];
    if ($instructorUserId !== null) {
        $sql .= ' AND cs.instructor_user_id = ?';
        $params[] = $instructorUserId;
    }
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    $class = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!is_array($class)) {
        return null;
    }

    return [
        'class' => [
            'csId' => (string) $class['cs_id'],
            'courseCode' => $class['course_code'],
            'courseName' => $class['course_name'],
            'sectionName' => $class['cs_name'],
            'block' => $class['block'],
            'schoolYear' => $class['school_year'],
            'semester' => $class['semester'],
        ],
    ] + attendance_sheet_data($pdo, $csId, $instructorUserId === null);
}
