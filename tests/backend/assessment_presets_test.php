<?php

declare(strict_types=1);

$root = dirname(__DIR__, 2);

require_once $root . '/backend/app/response.php';
require_once $root . '/backend/app/assessment_presets.php';

$routes = require $root . '/backend/routes/api.php';

function assert_true(bool $condition, string $message): void
{
    if (!$condition) {
        fwrite(STDERR, "FAIL: {$message}\n");
        exit(1);
    }
}

function assert_same(mixed $expected, mixed $actual, string $message): void
{
    if ($expected !== $actual) {
        fwrite(
            STDERR,
            "FAIL: {$message}\n  expected: " . var_export($expected, true) . "\n  actual:   " . var_export($actual, true) . "\n"
        );
        exit(1);
    }
}

function assert_array_key_same(array $arr, string $key, mixed $expected, string $message): void
{
    assert_true(array_key_exists($key, $arr), "{$message} (key '{$key}' missing)");
    assert_same($expected, $arr[$key], $message);
}

/**
 * @return array<int, array{field: string, message: string}>
 */
function expect_validation_errors(callable $fn, string $label): array
{
    try {
        $fn();
    } catch (ValidationException $e) {
        return $e->getErrors();
    }
    fwrite(STDERR, "FAIL: {$label} (expected ValidationException, none thrown)\n");
    exit(1);
}

function find_field_error(array $errors, string $field): ?string
{
    foreach ($errors as $error) {
        if (($error['field'] ?? null) === $field) {
            return (string) ($error['message'] ?? '');
        }
    }
    return null;
}

// ---------------------------------------------------------------------------
// 1. assessment_preset_validate_payload()
// ---------------------------------------------------------------------------

// 1a. Valid full payload
$fullValid = assessment_preset_validate_payload([
    'name' => '  Midterm Quiz  ',
    'titleTemplate' => '  Quiz  ',
    'gradingPeriod' => 'Midterm',
    'categoryComponent' => 'Lecture',
    'categoryName' => '  Quizzes  ',
    'maxScore' => 50,
    'transmutationEnabled' => false,
    'instructions' => "Line 1\r\nLine 2\rLine 3",
]);
assert_array_key_same($fullValid, 'preset_name', 'Midterm Quiz', 'Full payload trims name');
assert_array_key_same($fullValid, 'title_template', 'Quiz', 'Full payload trims titleTemplate');
assert_array_key_same($fullValid, 'grading_period', 'Midterm', 'Full payload keeps gradingPeriod');
assert_array_key_same($fullValid, 'category_component', 'Lecture', 'Full payload keeps categoryComponent');
assert_array_key_same($fullValid, 'category_name', 'Quizzes', 'Full payload trims categoryName');
assert_array_key_same($fullValid, 'max_score', 50, 'Full payload keeps maxScore int');
assert_array_key_same($fullValid, 'transmutation_enabled', false, 'Full payload preserves explicit false transmutationEnabled');
assert_array_key_same($fullValid, 'instructions', "Line 1\nLine 2\nLine 3", 'Full payload normalizes CRLF/CR to LF');

// 1b. Minimal name-only payload with explicit JSON nulls
$minimalNulls = assessment_preset_validate_payload([
    'name' => 'Minimal Nulls',
    'titleTemplate' => null,
    'gradingPeriod' => null,
    'categoryComponent' => null,
    'categoryName' => null,
    'maxScore' => null,
    'transmutationEnabled' => null,
    'instructions' => null,
]);
assert_array_key_same($minimalNulls, 'preset_name', 'Minimal Nulls', 'Minimal null payload keeps name');
assert_array_key_same($minimalNulls, 'title_template', null, 'Minimal null payload preserves titleTemplate null');
assert_array_key_same($minimalNulls, 'grading_period', null, 'Minimal null payload preserves gradingPeriod null');
assert_array_key_same($minimalNulls, 'category_component', null, 'Minimal null payload preserves categoryComponent null');
assert_array_key_same($minimalNulls, 'category_name', null, 'Minimal null payload preserves categoryName null');
assert_array_key_same($minimalNulls, 'max_score', null, 'Minimal null payload preserves maxScore null');
assert_array_key_same($minimalNulls, 'transmutation_enabled', null, 'Minimal null payload preserves transmutationEnabled null');
assert_array_key_same($minimalNulls, 'instructions', null, 'Minimal null payload preserves instructions null');

// 1c. Whitespace-only optional strings normalize to null
$whitespaceOptional = assessment_preset_validate_payload([
    'name' => 'Whitespace Optionals',
    'titleTemplate' => "   \t  ",
    'gradingPeriod' => '   ',
    'categoryComponent' => '   ',
    'categoryName' => "  \t ",
    'instructions' => "  \r\n  ",
]);
assert_array_key_same($whitespaceOptional, 'title_template', null, 'Whitespace titleTemplate normalizes to null');
assert_array_key_same($whitespaceOptional, 'grading_period', null, 'Whitespace gradingPeriod normalizes to null');
assert_array_key_same($whitespaceOptional, 'category_component', null, 'Whitespace categoryComponent normalizes to null');
assert_array_key_same($whitespaceOptional, 'category_name', null, 'Whitespace categoryName normalizes to null');
assert_array_key_same($whitespaceOptional, 'max_score', null, 'Omitted maxScore normalizes to null');
assert_array_key_same($whitespaceOptional, 'transmutation_enabled', null, 'Omitted transmutationEnabled normalizes to null');
assert_array_key_same($whitespaceOptional, 'instructions', null, 'Whitespace instructions normalizes to null');

// 1d. Name validation: missing, null, blank, >80 chars
$errMissingName = expect_validation_errors(static fn () => assessment_preset_validate_payload([]), 'Missing name fails');
assert_same('Enter a preset name.', find_field_error($errMissingName, 'name'), 'Missing name error message');

$errNullName = expect_validation_errors(static fn () => assessment_preset_validate_payload(['name' => null]), 'Null name fails');
assert_same('Enter a preset name.', find_field_error($errNullName, 'name'), 'Null name error message');

$errBlankName = expect_validation_errors(static fn () => assessment_preset_validate_payload(['name' => '   ']), 'Blank name fails');
assert_same('Enter a preset name.', find_field_error($errBlankName, 'name'), 'Blank name error message');

$exact80 = assessment_preset_validate_payload(['name' => str_repeat('a', 80)]);
assert_array_key_same($exact80, 'preset_name', str_repeat('a', 80), '80-char name passes');

$errLongName = expect_validation_errors(
    static fn () => assessment_preset_validate_payload(['name' => str_repeat('a', 81)]),
    '81-char name fails'
);
assert_true(find_field_error($errLongName, 'name') !== null, '81-char name produces name field error');

// 1e. Paired (categoryComponent, categoryName)
$errCompOnly = expect_validation_errors(
    static fn () => assessment_preset_validate_payload([
        'name' => 'Comp Only',
        'categoryComponent' => 'Lecture',
        'categoryName' => null,
    ]),
    'categoryComponent without categoryName fails'
);
assert_same(
    'Choose both a category component and a category name, or leave both blank.',
    find_field_error($errCompOnly, 'categoryName'),
    'Component without name reports categoryName paired error'
);

$errNameOnly = expect_validation_errors(
    static fn () => assessment_preset_validate_payload([
        'name' => 'Name Only',
        'categoryComponent' => null,
        'categoryName' => 'Quizzes',
    ]),
    'categoryName without categoryComponent fails'
);
assert_same(
    'Choose both a category component and a category name, or leave both blank.',
    find_field_error($errNameOnly, 'categoryComponent'),
    'Name without component reports categoryComponent paired error'
);

$bothPaired = assessment_preset_validate_payload([
    'name' => 'Both Paired',
    'categoryComponent' => 'Laboratory',
    'categoryName' => 'Lab Exercises',
]);
assert_array_key_same($bothPaired, 'category_component', 'Laboratory', 'Paired Laboratory component passes');
assert_array_key_same($bothPaired, 'category_name', 'Lab Exercises', 'Paired category name passes');

// 1f. Invalid gradingPeriod & categoryComponent
$errBadPeriod = expect_validation_errors(
    static fn () => assessment_preset_validate_payload(['name' => 'Bad Period', 'gradingPeriod' => 'Prelim']),
    'Invalid gradingPeriod fails'
);
assert_true(find_field_error($errBadPeriod, 'gradingPeriod') !== null, 'Invalid gradingPeriod produces gradingPeriod error');

$errBadComp = expect_validation_errors(
    static fn () => assessment_preset_validate_payload([
        'name' => 'Bad Comp',
        'categoryComponent' => 'Combined',
        'categoryName' => 'Quizzes',
    ]),
    'Invalid categoryComponent fails'
);
assert_true(find_field_error($errBadComp, 'categoryComponent') !== null, 'Invalid categoryComponent produces categoryComponent error');

// 1g. maxScore bounds & strict integer typing
assert_array_key_same(
    assessment_preset_validate_payload(['name' => 'Min Score', 'maxScore' => 1]),
    'max_score',
    1,
    'maxScore=1 passes'
);
assert_array_key_same(
    assessment_preset_validate_payload(['name' => 'Max Score', 'maxScore' => 9999]),
    'max_score',
    9999,
    'maxScore=9999 passes'
);
foreach ([0, -1, 10000, 10.5, '20', true] as $badScore) {
    $errScore = expect_validation_errors(
        static fn () => assessment_preset_validate_payload(['name' => 'Bad Score', 'maxScore' => $badScore]),
        'Invalid maxScore ' . var_export($badScore, true) . ' fails'
    );
    assert_same(
        'Maximum score must be a whole number from 1 to 9,999.',
        find_field_error($errScore, 'maxScore'),
        'Invalid maxScore ' . var_export($badScore, true) . ' error message'
    );
}

// 1h. transmutationEnabled strict bool|null
assert_array_key_same(
    assessment_preset_validate_payload(['name' => 'Trans True', 'transmutationEnabled' => true]),
    'transmutation_enabled',
    true,
    'transmutationEnabled=true passes'
);
assert_array_key_same(
    assessment_preset_validate_payload(['name' => 'Trans False', 'transmutationEnabled' => false]),
    'transmutation_enabled',
    false,
    'transmutationEnabled=false passes'
);
assert_array_key_same(
    assessment_preset_validate_payload(['name' => 'Trans Null', 'transmutationEnabled' => null]),
    'transmutation_enabled',
    null,
    'transmutationEnabled=null passes'
);
foreach (['true', 1, 0, 'false'] as $badTrans) {
    $errTrans = expect_validation_errors(
        static fn () => assessment_preset_validate_payload(['name' => 'Bad Trans', 'transmutationEnabled' => $badTrans]),
        'Invalid transmutationEnabled ' . var_export($badTrans, true) . ' fails'
    );
    assert_true(
        find_field_error($errTrans, 'transmutationEnabled') !== null,
        'Invalid transmutationEnabled ' . var_export($badTrans, true) . ' produces error'
    );
}

// 1i. instructions: CRLF normalized, <=2000 accepted, >2000 rejected, \x00 rejected
$exact2000 = assessment_preset_validate_payload([
    'name' => 'Exact 2000',
    'instructions' => str_repeat('x', 2000),
]);
assert_array_key_same($exact2000, 'instructions', str_repeat('x', 2000), '2000-char instructions passes');

$errLongInstr = expect_validation_errors(
    static fn () => assessment_preset_validate_payload(['name' => 'Long Instr', 'instructions' => str_repeat('x', 2001)]),
    '2001-char instructions fails'
);
assert_true(find_field_error($errLongInstr, 'instructions') !== null, '2001-char instructions produces error');

$errNullByteInstr = expect_validation_errors(
    static fn () => assessment_preset_validate_payload(['name' => 'Ctrl Instr', 'instructions' => "Hello\x00World"]),
    'Control char \\x00 in instructions fails'
);
assert_true(find_field_error($errNullByteInstr, 'instructions') !== null, 'Control char in instructions produces error');

// 1j. titleTemplate >255 and categoryName >100 rejected
$errLongTitle = expect_validation_errors(
    static fn () => assessment_preset_validate_payload(['name' => 'Long Title', 'titleTemplate' => str_repeat('t', 256)]),
    '256-char titleTemplate fails'
);
assert_true(find_field_error($errLongTitle, 'titleTemplate') !== null, '256-char titleTemplate produces error');

$errLongCat = expect_validation_errors(
    static fn () => assessment_preset_validate_payload([
        'name' => 'Long Cat',
        'categoryComponent' => 'Lecture',
        'categoryName' => str_repeat('c', 101),
    ]),
    '101-char categoryName fails'
);
assert_true(find_field_error($errLongCat, 'categoryName') !== null, '101-char categoryName produces error');

// ---------------------------------------------------------------------------
// 2. assessment_preset_parse_id()
// ---------------------------------------------------------------------------
assert_same(5, assessment_preset_parse_id(5), 'parse_id accepts positive int 5');
assert_same(42, assessment_preset_parse_id('42'), 'parse_id accepts digit string "42"');
assert_same(2147483647, assessment_preset_parse_id(2147483647), 'parse_id accepts max signed 32-bit int');

foreach ([0, -1, 'abc', '01', null, true, 2147483648, '2147483648', ''] as $badId) {
    $errId = expect_validation_errors(
        static fn () => assessment_preset_parse_id($badId),
        'parse_id rejects ' . var_export($badId, true)
    );
    assert_true(find_field_error($errId, 'id') !== null, 'parse_id error targets field "id" for ' . var_export($badId, true));
}

// ---------------------------------------------------------------------------
// 3. assessment_preset_serialize()
// ---------------------------------------------------------------------------
$serializedTrue = assessment_preset_serialize([
    'preset_id' => 17,
    'preset_name' => 'Lab Practical',
    'title_template' => 'Practical',
    'grading_period' => 'Final',
    'category_component' => 'Laboratory',
    'category_name' => 'Practical Exams',
    'max_score' => '100',
    'transmutation_enabled' => 't',
    'instructions' => 'Bring instruments.',
    'updated_at' => '2026-12-01 10:15:30+00',
]);
assert_array_key_same($serializedTrue, 'id', '17', 'serialize casts preset_id to string');
assert_array_key_same($serializedTrue, 'name', 'Lab Practical', 'serialize keeps name');
assert_array_key_same($serializedTrue, 'titleTemplate', 'Practical', 'serialize keeps titleTemplate');
assert_array_key_same($serializedTrue, 'gradingPeriod', 'Final', 'serialize keeps gradingPeriod');
assert_array_key_same($serializedTrue, 'categoryComponent', 'Laboratory', 'serialize keeps categoryComponent');
assert_array_key_same($serializedTrue, 'categoryName', 'Practical Exams', 'serialize keeps categoryName');
assert_array_key_same($serializedTrue, 'maxScore', 100, 'serialize casts numeric max_score to int');
assert_array_key_same($serializedTrue, 'transmutationEnabled', true, 'serialize maps PostgreSQL "t" to bool true');
assert_array_key_same($serializedTrue, 'instructions', 'Bring instruments.', 'serialize keeps instructions');
assert_true(
    preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/', (string) ($serializedTrue['updatedAt'] ?? '')) === 1,
    'serialize formats updatedAt as ISO-8601'
);

$serializedFalse = assessment_preset_serialize([
    'preset_id' => '18',
    'preset_name' => 'Raw Quiz',
    'title_template' => null,
    'grading_period' => null,
    'category_component' => null,
    'category_name' => null,
    'max_score' => null,
    'transmutation_enabled' => 'f',
    'instructions' => null,
    'updated_at' => '2026-12-01T10:15:30+08:00',
]);
assert_array_key_same($serializedFalse, 'id', '18', 'serialize preserves string id');
assert_array_key_same($serializedFalse, 'titleTemplate', null, 'serialize preserves null titleTemplate');
assert_array_key_same($serializedFalse, 'gradingPeriod', null, 'serialize preserves null gradingPeriod');
assert_array_key_same($serializedFalse, 'categoryComponent', null, 'serialize preserves null categoryComponent');
assert_array_key_same($serializedFalse, 'categoryName', null, 'serialize preserves null categoryName');
assert_array_key_same($serializedFalse, 'maxScore', null, 'serialize preserves null maxScore');
assert_array_key_same($serializedFalse, 'transmutationEnabled', false, 'serialize maps PostgreSQL "f" to bool false');
assert_array_key_same($serializedFalse, 'instructions', null, 'serialize preserves null instructions');

$serializedNullTrans = assessment_preset_serialize([
    'preset_id' => 19,
    'preset_name' => 'Default Transmutation',
    'title_template' => null,
    'grading_period' => null,
    'category_component' => null,
    'category_name' => null,
    'max_score' => null,
    'transmutation_enabled' => null,
    'instructions' => null,
    'updated_at' => '2026-12-01T10:15:30Z',
]);
assert_array_key_same($serializedNullTrans, 'transmutationEnabled', null, 'serialize preserves null transmutationEnabled');

// ---------------------------------------------------------------------------
// 4. build_error_response / safe_error_response signature check
// ---------------------------------------------------------------------------
foreach (['build_error_response', 'safe_error_response'] as $fnName) {
    $ref = new ReflectionFunction($fnName);
    $params = $ref->getParameters();
    assert_true(count($params) >= 3, "{$fnName} must accept at least 3 parameters");
    $codeParam = $params[2];
    assert_same('code', $codeParam->getName(), "{$fnName} 3rd parameter must be named \$code");
    assert_true($codeParam->isOptional(), "{$fnName} 3rd parameter \$code must be optional");
    assert_same(null, $codeParam->getDefaultValue(), "{$fnName} 3rd parameter \$code default must be null");
    $type = $codeParam->getType();
    assert_true($type instanceof ReflectionNamedType && $type->getName() === 'string' && $type->allowsNull(), "{$fnName} 3rd parameter \$code must be ?string");
}

$customErr = build_error_response('Preset conflict.', 409, 'PRESET_NAME_EXISTS');
assert_same(409, $customErr['status_code'], 'build_error_response preserves status code');
$decodedErr = json_decode((string) $customErr['body'], true);
assert_same('PRESET_NAME_EXISTS', $decodedErr['code'] ?? null, 'build_error_response emits custom error code');

// ---------------------------------------------------------------------------
// 5. Route contract check on backend/routes/api.php
// ---------------------------------------------------------------------------
$expectedRoutes = [
    ['method' => 'GET', 'path' => '/api/faculty/assessment-presets', 'handler' => 'handle_faculty_assessment_presets_get'],
    ['method' => 'POST', 'path' => '/api/faculty/assessment-presets', 'handler' => 'handle_faculty_assessment_presets_create'],
    ['method' => 'POST', 'path' => '/api/faculty/assessment-presets/update', 'handler' => 'handle_faculty_assessment_presets_update'],
    ['method' => 'POST', 'path' => '/api/faculty/assessment-presets/delete', 'handler' => 'handle_faculty_assessment_presets_delete'],
];

foreach ($expectedRoutes as $expected) {
    $matched = null;
    foreach ($routes as $route) {
        if (($route['method'] ?? null) === $expected['method'] && ($route['path'] ?? null) === $expected['path']) {
            $matched = $route;
            break;
        }
    }
    assert_true(is_array($matched), "Route {$expected['method']} {$expected['path']} must be registered in backend/routes/api.php");
    assert_same($expected['handler'], $matched['handler'] ?? null, "Route {$expected['method']} {$expected['path']} handler matches");
    assert_same(false, $matched['has_params'] ?? null, "Route {$expected['method']} {$expected['path']} must have has_params: false");
    assert_true(function_exists($expected['handler']), "Handler function {$expected['handler']} must exist");
}

// ---------------------------------------------------------------------------
// 6. Zero audit_record_action references
// ---------------------------------------------------------------------------
foreach ([
    $root . '/backend/app/assessment_presets.php',
    $root . '/backend/controllers/AssessmentPresetController.php',
] as $filePath) {
    $source = (string) file_get_contents($filePath);
    assert_true(!str_contains($source, 'audit_record_action'), basename($filePath) . ' must not call audit_record_action');
}

echo "PASS: Assessment presets unit and contract tests verified.\n";
