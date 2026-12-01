<?php

declare(strict_types=1);

// PostgreSQL integration tests for GRD-005 (12.16):
// Personal faculty assessment presets CRUD, isolation, 30-preset cap,
// DB constraints, ON DELETE CASCADE, and zero audit_events writes.

$apSuffix = strtoupper(bin2hex(random_bytes(3)));
$apConfig = app_config();
$apSigningKey = config_key_bytes_at_least($apConfig['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY');

$apCreateFaculty = static function (string $label) use ($pdo, $apSuffix, $apSigningKey): array {
    $email = 'ap-' . strtolower($label) . '-' . strtolower($apSuffix) . '@bicol-u.edu.ph';
    $stmt = $pdo->prepare(
        "INSERT INTO user_accounts (login_email, password_hash, role, display_name, status, created_at)
         VALUES (?, ?, 'faculty', ?, 'Active', CURRENT_TIMESTAMP(6))
         RETURNING user_id"
    );
    $stmt->execute([$email, password_hash('PresetFixturePass1!', PASSWORD_DEFAULT), 'Prof. Preset ' . $label . ' ' . $apSuffix]);
    $userId = (int) $stmt->fetchColumn();

    $pdo->beginTransaction();
    $locked = auth_lock_user_for_session($pdo, $userId);
    $session = auth_create_session(
        $pdo,
        $locked,
        '127.0.0.1',
        'PostgreSQL Integration Test',
        null,
        new DateTimeImmutable('+1 hour', new DateTimeZone('UTC'))
    );
    $pdo->commit();

    $token = auth_issue_access_token($locked, $session, $apSigningKey)['token'];
    return ['user_id' => $userId, 'token' => $token];
};

$apFacultyA = $apCreateFaculty('A');
$apFacultyB = $apCreateFaculty('B');
$apUserA = $apFacultyA['user_id'];
$apTokenA = $apFacultyA['token'];
$apUserB = $apFacultyB['user_id'];
$apTokenB = $apFacultyB['token'];

$apAuditBefore = (int) $pdo->query('SELECT COUNT(*) FROM audit_events')->fetchColumn();

try {
    // 1. Auth and role guards
    [$apUnauthStatus] = integration_http_get_json('/api/faculty/assessment-presets', '');
    expect_same(401, $apUnauthStatus, 'GET /api/faculty/assessment-presets returns 401 unauthenticated');

    [$apAdminGetStatus] = integration_http_get_json('/api/faculty/assessment-presets', $adminAccessToken);
    expect_same(403, $apAdminGetStatus, 'GET /api/faculty/assessment-presets returns 403 for Admin/Dean');

    [$apAdminCreateStatus] = integration_http_json('/api/faculty/assessment-presets', $adminAccessToken, ['name' => 'Forbidden']);
    expect_same(403, $apAdminCreateStatus, 'POST /api/faculty/assessment-presets returns 403 for Admin/Dean');

    [$apAdminUpdateStatus] = integration_http_json('/api/faculty/assessment-presets/update', $adminAccessToken, ['id' => '1', 'name' => 'Forbidden']);
    expect_same(403, $apAdminUpdateStatus, 'POST /api/faculty/assessment-presets/update returns 403 for Admin/Dean');

    [$apAdminDeleteStatus] = integration_http_json('/api/faculty/assessment-presets/delete', $adminAccessToken, ['id' => '1']);
    expect_same(403, $apAdminDeleteStatus, 'POST /api/faculty/assessment-presets/delete returns 403 for Admin/Dean');

    [$apSuperGetStatus] = integration_http_get_json('/api/faculty/assessment-presets', $superAccessToken);
    expect_same(403, $apSuperGetStatus, 'GET /api/faculty/assessment-presets returns 403 for Superadmin');

    [$apSeedGetStatus, $apSeedGetBody] = integration_http_get_json('/api/faculty/assessment-presets', $seedFacultyAccessToken);
    expect_same(200, $apSeedGetStatus, 'GET /api/faculty/assessment-presets returns 200 for demo Faculty');
    expect_same('ok', $apSeedGetBody['status'] ?? null, 'Demo Faculty GET presets returns status=ok');
    expect_true(is_array($apSeedGetBody['presets'] ?? null), 'Demo Faculty GET presets returns presets array');

    // 2. Empty initial list for Faculty A
    [$apEmptyStatus, $apEmptyBody] = integration_http_get_json('/api/faculty/assessment-presets', $apTokenA);
    expect_same(200, $apEmptyStatus, 'Faculty A initial GET /api/faculty/assessment-presets returns 200');
    expect_same('ok', $apEmptyBody['status'] ?? null, 'Faculty A initial GET returns status=ok');
    expect_same([], $apEmptyBody['presets'] ?? null, 'Faculty A starts with empty presets list');

    // 3. Create full preset (explicit transmutationEnabled=false)
    [$apCreate1Status, $apCreate1Body] = integration_http_json('/api/faculty/assessment-presets', $apTokenA, [
        'name' => 'Lecture Quiz',
        'titleTemplate' => 'Quiz',
        'gradingPeriod' => 'Midterm',
        'categoryComponent' => 'Lecture',
        'categoryName' => 'Quizzes',
        'maxScore' => 50,
        'transmutationEnabled' => false,
        'instructions' => "Show your work.\r\nNo notes.",
    ]);
    expect_same(201, $apCreate1Status, 'POST /api/faculty/assessment-presets returns 201 for full preset');
    expect_same('ok', $apCreate1Body['status'] ?? null, 'Create preset 1 returns status=ok');
    $apPreset1 = $apCreate1Body['preset'] ?? [];
    $apPreset1Id = (string) ($apPreset1['id'] ?? '');
    expect_true($apPreset1Id !== '' && ctype_digit($apPreset1Id), 'Created preset 1 returns numeric string id');
    expect_same('Lecture Quiz', $apPreset1['name'] ?? null, 'Preset 1 name matches');
    expect_same('Quiz', $apPreset1['titleTemplate'] ?? null, 'Preset 1 titleTemplate matches');
    expect_same('Midterm', $apPreset1['gradingPeriod'] ?? null, 'Preset 1 gradingPeriod matches');
    expect_same('Lecture', $apPreset1['categoryComponent'] ?? null, 'Preset 1 categoryComponent matches');
    expect_same('Quizzes', $apPreset1['categoryName'] ?? null, 'Preset 1 categoryName matches');
    expect_same(50, $apPreset1['maxScore'] ?? null, 'Preset 1 maxScore is int 50');
    expect_same(false, array_key_exists('transmutationEnabled', $apPreset1) ? $apPreset1['transmutationEnabled'] : 'missing', 'Preset 1 preserves explicit transmutationEnabled=false');
    expect_same("Show your work.\nNo notes.", $apPreset1['instructions'] ?? null, 'Preset 1 normalizes CRLF instructions');
    expect_true(is_string($apPreset1['updatedAt'] ?? null) && $apPreset1['updatedAt'] !== '', 'Preset 1 returns updatedAt timestamp');

    // Backdate preset 1 updated_at slightly so ordering checks are deterministic
    $pdo->prepare("UPDATE faculty_assessment_presets SET updated_at = updated_at - INTERVAL '10 seconds' WHERE preset_id = ?")
        ->execute([(int) $apPreset1Id]);

    // 4. Create minimal preset with explicit JSON nulls (including transmutationEnabled=null)
    [$apCreate2Status, $apCreate2Body] = integration_http_json('/api/faculty/assessment-presets', $apTokenA, [
        'name' => 'Minimal Preset',
        'titleTemplate' => null,
        'gradingPeriod' => null,
        'categoryComponent' => null,
        'categoryName' => null,
        'maxScore' => null,
        'transmutationEnabled' => null,
        'instructions' => null,
    ]);
    expect_same(201, $apCreate2Status, 'POST /api/faculty/assessment-presets returns 201 for minimal null preset');
    $apPreset2 = $apCreate2Body['preset'] ?? [];
    $apPreset2Id = (string) ($apPreset2['id'] ?? '');
    expect_true($apPreset2Id !== '' && ctype_digit($apPreset2Id), 'Created preset 2 returns numeric string id');
    expect_same(null, array_key_exists('titleTemplate', $apPreset2) ? $apPreset2['titleTemplate'] : 'missing', 'Preset 2 titleTemplate is null');
    expect_same(null, array_key_exists('gradingPeriod', $apPreset2) ? $apPreset2['gradingPeriod'] : 'missing', 'Preset 2 gradingPeriod is null');
    expect_same(null, array_key_exists('categoryComponent', $apPreset2) ? $apPreset2['categoryComponent'] : 'missing', 'Preset 2 categoryComponent is null');
    expect_same(null, array_key_exists('categoryName', $apPreset2) ? $apPreset2['categoryName'] : 'missing', 'Preset 2 categoryName is null');
    expect_same(null, array_key_exists('maxScore', $apPreset2) ? $apPreset2['maxScore'] : 'missing', 'Preset 2 maxScore is null');
    expect_same(null, array_key_exists('transmutationEnabled', $apPreset2) ? $apPreset2['transmutationEnabled'] : 'missing', 'Preset 2 transmutationEnabled is null');
    expect_same(null, array_key_exists('instructions', $apPreset2) ? $apPreset2['instructions'] : 'missing', 'Preset 2 instructions is null');

    // 5. GET ordering: updated_at DESC, preset_id DESC
    [$apListStatus, $apListBody] = integration_http_get_json('/api/faculty/assessment-presets', $apTokenA);
    expect_same(200, $apListStatus, 'GET /api/faculty/assessment-presets returns 200 after creates');
    $apListIds = array_map(static fn (array $row): string => (string) ($row['id'] ?? ''), $apListBody['presets'] ?? []);
    expect_same([$apPreset2Id, $apPreset1Id], $apListIds, 'GET presets orders newest updated_at first');

    // 6. Case- and whitespace-insensitive duplicate name returns 409 PRESET_NAME_EXISTS
    [$apDupStatus, $apDupBody] = integration_http_json('/api/faculty/assessment-presets', $apTokenA, [
        'name' => '  lecture quiz  ',
    ]);
    expect_same(409, $apDupStatus, 'Duplicate preset name (case/whitespace insensitive) returns 409');
    expect_same('PRESET_NAME_EXISTS', $apDupBody['code'] ?? null, 'Duplicate preset name returns code=PRESET_NAME_EXISTS');

    // 7. Update preset 1: same-preset casing rename + clearing optional fields back to null
    [$apUpdateStatus, $apUpdateBody] = integration_http_json('/api/faculty/assessment-presets/update', $apTokenA, [
        'id' => $apPreset1Id,
        'name' => 'LECTURE QUIZ',
        'titleTemplate' => null,
        'gradingPeriod' => null,
        'categoryComponent' => null,
        'categoryName' => null,
        'maxScore' => null,
        'transmutationEnabled' => null,
        'instructions' => null,
    ]);
    expect_same(200, $apUpdateStatus, 'POST /api/faculty/assessment-presets/update allows same-preset casing rename and clearing optional fields');
    $apUpdated1 = $apUpdateBody['preset'] ?? [];
    expect_same('LECTURE QUIZ', $apUpdated1['name'] ?? null, 'Updated preset 1 name reflects new casing');
    expect_same(null, array_key_exists('titleTemplate', $apUpdated1) ? $apUpdated1['titleTemplate'] : 'missing', 'Update cleared titleTemplate to null');
    expect_same(null, array_key_exists('gradingPeriod', $apUpdated1) ? $apUpdated1['gradingPeriod'] : 'missing', 'Update cleared gradingPeriod to null');
    expect_same(null, array_key_exists('categoryComponent', $apUpdated1) ? $apUpdated1['categoryComponent'] : 'missing', 'Update cleared categoryComponent to null');
    expect_same(null, array_key_exists('categoryName', $apUpdated1) ? $apUpdated1['categoryName'] : 'missing', 'Update cleared categoryName to null');
    expect_same(null, array_key_exists('maxScore', $apUpdated1) ? $apUpdated1['maxScore'] : 'missing', 'Update cleared maxScore to null');
    expect_same(null, array_key_exists('transmutationEnabled', $apUpdated1) ? $apUpdated1['transmutationEnabled'] : 'missing', 'Update cleared transmutationEnabled to null');
    expect_same(null, array_key_exists('instructions', $apUpdated1) ? $apUpdated1['instructions'] : 'missing', 'Update cleared instructions to null');

    // 8. Update conflict against another preset returns 409 PRESET_NAME_EXISTS
    [$apUpdateDupStatus, $apUpdateDupBody] = integration_http_json('/api/faculty/assessment-presets/update', $apTokenA, [
        'id' => $apPreset1Id,
        'name' => '  minimal preset  ',
    ]);
    expect_same(409, $apUpdateDupStatus, 'Update colliding with another preset name returns 409');
    expect_same('PRESET_NAME_EXISTS', $apUpdateDupBody['code'] ?? null, 'Update duplicate name returns code=PRESET_NAME_EXISTS');

    // 9. Cross-instructor isolation (Faculty B cannot view, update, or delete Faculty A's presets)
    [$apBListStatus, $apBListBody] = integration_http_get_json('/api/faculty/assessment-presets', $apTokenB);
    expect_same(200, $apBListStatus, 'Faculty B GET /api/faculty/assessment-presets returns 200');
    expect_same([], $apBListBody['presets'] ?? null, 'Faculty B cannot see Faculty A presets');

    [$apBUpdateStatus, $apBUpdateBody] = integration_http_json('/api/faculty/assessment-presets/update', $apTokenB, [
        'id' => $apPreset1Id,
        'name' => 'Hijacked Name',
    ]);
    expect_same(404, $apBUpdateStatus, 'Faculty B update on Faculty A preset returns 404');
    expect_same('PRESET_NOT_FOUND', $apBUpdateBody['code'] ?? null, 'Faculty B update returns code=PRESET_NOT_FOUND');

    [$apBDeleteStatus, $apBDeleteBody] = integration_http_json('/api/faculty/assessment-presets/delete', $apTokenB, [
        'id' => $apPreset1Id,
    ]);
    expect_same(404, $apBDeleteStatus, 'Faculty B delete on Faculty A preset returns 404');
    expect_same('PRESET_NOT_FOUND', $apBDeleteBody['code'] ?? null, 'Faculty B delete returns code=PRESET_NOT_FOUND');

    $apStillIntactStmt = $pdo->prepare('SELECT preset_name FROM faculty_assessment_presets WHERE preset_id = ? AND instructor_user_id = ?');
    $apStillIntactStmt->execute([(int) $apPreset1Id, $apUserA]);
    expect_same('LECTURE QUIZ', $apStillIntactStmt->fetchColumn(), 'Faculty A preset remains intact in PostgreSQL after Faculty B attempts');

    // 10. Hard 30-preset cap (Faculty A already has 2; add 28 more -> 30, 31st -> 422, delete 1 -> create succeeds)
    $apLastCreatedId = '';
    for ($i = 3; $i <= 30; $i++) {
        [$apCapCreateStatus, $apCapCreateBody] = integration_http_json('/api/faculty/assessment-presets', $apTokenA, [
            'name' => 'Cap Preset ' . $i,
        ]);
        expect_same(201, $apCapCreateStatus, "Create preset #{$i} under 30-preset cap returns 201");
        $apLastCreatedId = (string) ($apCapCreateBody['preset']['id'] ?? '');
    }

    [$apCap31Status, $apCap31Body] = integration_http_json('/api/faculty/assessment-presets', $apTokenA, [
        'name' => 'Cap Preset 31',
    ]);
    expect_same(422, $apCap31Status, '31st preset returns 422');
    expect_same('PRESET_LIMIT_REACHED', $apCap31Body['code'] ?? null, '31st preset returns code=PRESET_LIMIT_REACHED');

    [$apDeleteStatus, $apDeleteBody] = integration_http_json('/api/faculty/assessment-presets/delete', $apTokenA, [
        'id' => $apLastCreatedId,
    ]);
    expect_same(200, $apDeleteStatus, 'POST /api/faculty/assessment-presets/delete returns 200');
    expect_same('ok', $apDeleteBody['status'] ?? null, 'Delete preset returns status=ok');
    expect_same($apLastCreatedId, $apDeleteBody['presetId'] ?? null, 'Delete preset returns deleted presetId');

    [$apAfterDelStatus] = integration_http_json('/api/faculty/assessment-presets', $apTokenA, [
        'name' => 'Cap Preset 31',
    ]);
    expect_same(201, $apAfterDelStatus, 'Deleting one preset allows creating another (back at 30)');

    // 11. Zero audit_events rows written across all preset CRUD calls
    $apAuditAfter = (int) $pdo->query('SELECT COUNT(*) FROM audit_events')->fetchColumn();
    expect_same($apAuditBefore, $apAuditAfter, 'Assessment preset CRUD operations create zero audit_events rows');

    // 12. DB constraints: paired category CHECK and ON DELETE CASCADE
    $apPairFailed1 = false;
    try {
        $pdo->prepare(
            'INSERT INTO faculty_assessment_presets (instructor_user_id, preset_name, category_component, category_name)
             VALUES (?, ?, ?, NULL)'
        )->execute([$apUserB, 'Bad Pair Component Only', 'Lecture']);
    } catch (PDOException $e) {
        $apPairFailed1 = (string) $e->getCode() === '23514'
            && str_contains($e->getMessage(), 'ck_faculty_assessment_presets_category_pair');
    }
    expect_true($apPairFailed1, 'DB constraint ck_faculty_assessment_presets_category_pair rejects component without name');

    $apPairFailed2 = false;
    try {
        $pdo->prepare(
            'INSERT INTO faculty_assessment_presets (instructor_user_id, preset_name, category_component, category_name)
             VALUES (?, ?, NULL, ?)'
        )->execute([$apUserB, 'Bad Pair Name Only', 'Quizzes']);
    } catch (PDOException $e) {
        $apPairFailed2 = (string) $e->getCode() === '23514'
            && str_contains($e->getMessage(), 'ck_faculty_assessment_presets_category_pair');
    }
    expect_true($apPairFailed2, 'DB constraint ck_faculty_assessment_presets_category_pair rejects name without component');

    [$apBCreateStatus] = integration_http_json('/api/faculty/assessment-presets', $apTokenB, [
        'name' => 'Cascade Target Preset',
    ]);
    expect_same(201, $apBCreateStatus, 'Faculty B creates preset before cascade delete test');

    $apBCountStmt = $pdo->prepare('SELECT COUNT(*) FROM faculty_assessment_presets WHERE instructor_user_id = ?');
    $apBCountStmt->execute([$apUserB]);
    expect_same(1, (int) $apBCountStmt->fetchColumn(), 'Faculty B has 1 preset before user deletion');

    $pdo->prepare('DELETE FROM auth_sessions WHERE user_id = ?')->execute([$apUserB]);
    $pdo->prepare('DELETE FROM user_accounts WHERE user_id = ?')->execute([$apUserB]);

    $apBCountStmt->execute([$apUserB]);
    expect_same(0, (int) $apBCountStmt->fetchColumn(), 'ON DELETE CASCADE removes faculty_assessment_presets when user_accounts row is deleted');
} finally {
    $pdo->prepare('DELETE FROM faculty_assessment_presets WHERE instructor_user_id IN (?, ?)')->execute([$apUserA, $apUserB]);
    $pdo->prepare('DELETE FROM auth_sessions WHERE user_id IN (?, ?)')->execute([$apUserA, $apUserB]);
    $pdo->prepare('DELETE FROM user_accounts WHERE user_id IN (?, ?)')->execute([$apUserA, $apUserB]);
}

echo "PASS: Assessment presets PostgreSQL integration coverage completed.\n";
