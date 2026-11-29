<?php

declare(strict_types=1);

$failures = [];

$assert = static function (bool $condition, string $message) use (&$failures): void {
    if (!$condition) {
        $failures[] = $message;
    }
};

$extractFunction = static function (string $source, string $name): string {
    $pattern = '/function\s+' . preg_quote($name, '/') . '\s*\([^)]*\)[^{]*\{/';
    if (!preg_match($pattern, $source, $match, PREG_OFFSET_CAPTURE)) {
        return '';
    }
    $start = $match[0][1];
    $next = strpos($source, "\nfunction ", $start + 1);
    return $next === false ? substr($source, $start) : substr($source, $start, $next - $start);
};

$superadminSource = (string) file_get_contents(__DIR__ . '/../../backend/controllers/SuperadminController.php');
$facultySource = (string) file_get_contents(__DIR__ . '/../../backend/controllers/FacultyController.php');
$secretarySource = (string) file_get_contents(__DIR__ . '/../../backend/controllers/SecretaryController.php');

// 1. SuperadminController: people_base_sql() joins person_identities and people_list() orders by last_name, first_name, middle_name.
$peopleBaseSql = $extractFunction($superadminSource, 'people_base_sql');
$assert($peopleBaseSql !== '', 'SuperadminController.php defines people_base_sql()');
$assert(
    str_contains($peopleBaseSql, 'LEFT JOIN person_identities pi ON pi.person_id = ua.person_id'),
    'people_base_sql() LEFT JOINs person_identities pi on ua.person_id'
);

$peopleList = $extractFunction($superadminSource, 'people_list');
$assert($peopleList !== '', 'SuperadminController.php defines people_list()');
$assert(
    str_contains($peopleList, "LOWER(COALESCE(NULLIF(BTRIM(pi.last_name), ''), ua.display_name))"),
    'people_list() builds last-name sort expression from pi.last_name with ua.display_name fallback'
);
$assert(
    str_contains($peopleList, "LOWER(COALESCE(NULLIF(BTRIM(pi.first_name), ''), ua.display_name))"),
    'people_list() builds first-name sort expression from pi.first_name with ua.display_name fallback'
);
$assert(
    str_contains($peopleList, "LOWER(COALESCE(NULLIF(BTRIM(pi.middle_name), ''), ''))")
    || str_contains($peopleList, "LOWER(COALESCE(BTRIM(pi.middle_name), ''))"),
    'people_list() builds middle-name sort expression from pi.middle_name'
);
$assert(
    str_contains($peopleList, 'default => "{$lastNameExpr} {$dir}, {$firstNameExpr} {$dir}, {$middleNameExpr} {$dir}, ua.user_id {$dir}"'),
    'people_list() default name sort orders by lastName, firstName, middleName, user_id'
);

// 2. FacultyController: faculty_attendance_record_payload() and handle_faculty_retention_get() expose firstName, middleName, lastName.
$attendancePayload = $extractFunction($facultySource, 'faculty_attendance_record_payload');
$assert($attendancePayload !== '', 'FacultyController.php defines faculty_attendance_record_payload()');
foreach (['firstName', 'middleName', 'lastName'] as $field) {
    $assert(
        str_contains($attendancePayload, "'{$field}' =>"),
        "faculty_attendance_record_payload() exposes {$field}"
    );
}

$retentionGet = $extractFunction($facultySource, 'handle_faculty_retention_get');
$assert($retentionGet !== '', 'FacultyController.php defines handle_faculty_retention_get()');
foreach (['firstName', 'middleName', 'lastName'] as $field) {
    $assert(
        str_contains($retentionGet, "'{$field}' =>"),
        "handle_faculty_retention_get() exposes {$field}"
    );
}

// 3. SecretaryController: handle_secretary_attendance_get() exposes firstName, middleName, lastName on both recorded and not_recorded rows.
$secretaryAttendanceGet = $extractFunction($secretarySource, 'handle_secretary_attendance_get');
$assert($secretaryAttendanceGet !== '', 'SecretaryController.php defines handle_secretary_attendance_get()');
foreach (['firstName' => 'first_name', 'middleName' => 'middle_name', 'lastName' => 'last_name'] as $field => $col) {
    $assert(
        str_contains($secretaryAttendanceGet, "'{$field}' => \$r['{$col}'] ?? null"),
        "handle_secretary_attendance_get() exposes {$field} on recorded rows"
    );
    $assert(
        str_contains($secretaryAttendanceGet, "'{$field}' => \$m['{$col}'] ?? null"),
        "handle_secretary_attendance_get() exposes {$field} on not_recorded rows"
    );
}

if ($failures !== []) {
    fwrite(STDERR, "Person name sort contract test failed:\n- " . implode("\n- ", $failures) . "\n");
    exit(1);
}

echo "Person name sort contract test passed.\n";
