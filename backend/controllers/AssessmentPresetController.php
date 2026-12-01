<?php

declare(strict_types=1);

require_once dirname(__DIR__) . '/app/assessment_presets.php';
require_once __DIR__ . '/FacultyController.php';

function assessment_preset_run(callable $work): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $authCtx = faculty_verify_auth($pdo, $config);
        $work($pdo, (int) $authCtx['user_id']);
    } catch (RequestException $e) {
        safe_error_response($e->getMessage(), $e->getStatusCode());
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (AssessmentPresetException $e) {
        safe_error_response($e->getMessage(), $e->getStatusCode(), $e->getErrorCode());
    } catch (\Throwable $e) {
        error_log('Assessment presets error: ' . sanitize_for_log($e));
        safe_error_response('Unable to process assessment presets right now.', 500);
    }
}

function handle_faculty_assessment_presets_get(): void
{
    assessment_preset_run(static function (PDO $pdo, int $userId): void {
        json_response([
            'status' => 'ok',
            'presets' => assessment_preset_list($pdo, $userId),
        ], 200);
    });
}

function assessment_preset_request_object(): ?array
{
    $data = request_body()['data'] ?? [];
    if (!is_array($data)) {
        safe_error_response('Request body must be a JSON object.', 400);
        return null;
    }
    return $data;
}

function handle_faculty_assessment_presets_create(): void
{
    assessment_preset_run(static function (PDO $pdo, int $userId): void {
        $data = assessment_preset_request_object();
        if ($data === null) {
            return;
        }
        $preset = assessment_preset_create($pdo, $userId, $data);
        json_response([
            'status' => 'ok',
            'preset' => $preset,
        ], 201);
    });
}

function handle_faculty_assessment_presets_update(): void
{
    assessment_preset_run(static function (PDO $pdo, int $userId): void {
        $data = assessment_preset_request_object();
        if ($data === null) {
            return;
        }
        $preset = assessment_preset_update($pdo, $userId, $data);
        json_response([
            'status' => 'ok',
            'preset' => $preset,
        ], 200);
    });
}

function handle_faculty_assessment_presets_delete(): void
{
    assessment_preset_run(static function (PDO $pdo, int $userId): void {
        $data = assessment_preset_request_object();
        if ($data === null) {
            return;
        }
        $presetId = assessment_preset_delete($pdo, $userId, $data['id'] ?? null);
        json_response([
            'status' => 'ok',
            'presetId' => (string) $presetId,
        ], 200);
    });
}
