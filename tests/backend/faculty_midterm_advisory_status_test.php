<?php

declare(strict_types=1);

// Contract test: handle_faculty_retention_get() populates $sentAdvisoryKeys from
// email_outbox (email_type = 'Midterm Advisory' AND status = 'Sent'), captures it
// in the array_map closure, and uses it to set 'midtermAdvisorySent'.

$root = dirname(__DIR__, 2);
$failures = 0;

function faculty_midterm_advisory_assert(bool $condition, string $message): void
{
    global $failures;
    echo ($condition ? 'PASS: ' : 'FAIL: ') . $message . "\n";
    if (!$condition) {
        $failures++;
    }
}

$source = (string) file_get_contents("{$root}/backend/controllers/FacultyController.php");
$start = strpos($source, 'function handle_faculty_retention_get(): void');
faculty_midterm_advisory_assert($start !== false, 'handle_faculty_retention_get() exists in FacultyController.php');

$fnBody = '';
if ($start !== false) {
    $nextFn = strpos($source, "\nfunction ", $start + 1);
    $fnBody = $nextFn !== false ? substr($source, $start, $nextFn - $start) : substr($source, $start);
}

faculty_midterm_advisory_assert(
    str_contains($fnBody, 'FROM email_outbox')
        && str_contains($fnBody, "email_type = 'Midterm Advisory' AND status = 'Sent'"),
    'handle_faculty_retention_get() queries email_outbox for Sent Midterm Advisory emails'
);

faculty_midterm_advisory_assert(
    str_contains($fnBody, '$sentAdvisoryKeys = [];')
        && str_contains($fnBody, '$sentAdvisoryKeys['),
    'handle_faculty_retention_get() populates $sentAdvisoryKeys from the query results'
);

faculty_midterm_advisory_assert(
    (bool) preg_match('/array_map\s*\(\s*static\s+function\s*\([^)]*\)\s+use\s*\([^)]*\$sentAdvisoryKeys[^)]*\)/', $fnBody),
    'array_map closure captures $sentAdvisoryKeys in its use (...) clause'
);

faculty_midterm_advisory_assert(
    (bool) preg_match("/'midtermAdvisorySent'\s*=>\s*isset\(\s*\\\$sentAdvisoryKeys\[/", $fnBody),
    "midtermAdvisorySent is computed from \$sentAdvisoryKeys"
);

if ($failures > 0) {
    exit(1);
}
echo "ALL FACULTY MIDTERM ADVISORY STATUS CONTRACT TESTS PASSED.\n";
