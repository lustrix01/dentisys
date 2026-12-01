<?php

declare(strict_types=1);

require_once __DIR__ . '/validation.php';

const ASSESSMENT_PRESET_MAX_PER_INSTRUCTOR = 30;
const ASSESSMENT_PRESET_PERIODS = ['Midterm', 'Final'];
const ASSESSMENT_PRESET_COMPONENTS = ['Lecture', 'Laboratory'];

class AssessmentPresetException extends \RuntimeException
{
    private int $statusCode;
    private string $errorCode;

    public function __construct(string $message, int $statusCode, string $errorCode, ?\Throwable $previous = null)
    {
        $this->statusCode = $statusCode;
        $this->errorCode = $errorCode;
        parent::__construct($message, $statusCode, $previous);
    }

    public function getStatusCode(): int
    {
        return $this->statusCode;
    }

    public function getErrorCode(): string
    {
        return $this->errorCode;
    }
}

function assessment_preset_parse_id(mixed $raw): int
{
    if (is_int($raw)) {
        if ($raw > 0 && $raw <= 2147483647) {
            return $raw;
        }
        throw new ValidationException([['field' => 'id', 'message' => 'Assessment preset ID must be a positive whole number.']]);
    }

    if (is_string($raw)) {
        $trimmed = trim($raw);
        if ($trimmed !== '' && ctype_digit($trimmed)) {
            $parsed = (int) $trimmed;
            if ((string) $parsed === $trimmed && $parsed > 0 && $parsed <= 2147483647) {
                return $parsed;
            }
        }
    }

    throw new ValidationException([['field' => 'id', 'message' => 'Assessment preset ID must be a positive whole number.']]);
}

function assessment_preset_normalize_optional_text(
    array $data,
    string $field,
    int $maxLength,
    string $label,
    array &$errors
): ?string {
    if (!array_key_exists($field, $data) || $data[$field] === null) {
        return null;
    }

    if (!is_string($data[$field])) {
        $errors[] = ['field' => $field, 'message' => "{$label} must be text."];
        return null;
    }

    $value = $field === 'instructions'
        ? str_replace(["\r\n", "\r"], "\n", $data[$field])
        : $data[$field];

    if (!mb_check_encoding($value, 'UTF-8')) {
        $errors[] = ['field' => $field, 'message' => 'This value contains unsupported characters. Re-enter it using standard text characters.'];
        return null;
    }

    try {
        reject_control_chars($value, $field);
    } catch (ValidationException $e) {
        foreach ($e->getErrors() as $err) {
            $errors[] = $err;
        }
        return null;
    }

    $trimmed = trim($value);
    if ($trimmed === '') {
        return null;
    }

    if (mb_strlen($trimmed, 'UTF-8') > $maxLength) {
        $errors[] = ['field' => $field, 'message' => "{$label} must be {$maxLength} characters or fewer."];
        return null;
    }

    return $trimmed;
}

function assessment_preset_validate_payload(array $data): array
{
    $errors = [];

    // name (required, 1..80 chars)
    $name = null;
    if (!array_key_exists('name', $data) || $data['name'] === null) {
        $errors[] = ['field' => 'name', 'message' => 'Enter a preset name.'];
    } elseif (!is_string($data['name'])) {
        $errors[] = ['field' => 'name', 'message' => 'Preset name must be text.'];
    } else {
        $rawName = $data['name'];
        if (!mb_check_encoding($rawName, 'UTF-8')) {
            $errors[] = ['field' => 'name', 'message' => 'This value contains unsupported characters. Re-enter it using standard text characters.'];
        } else {
            $controlValid = true;
            try {
                reject_control_chars($rawName, 'name');
            } catch (ValidationException $e) {
                $controlValid = false;
                foreach ($e->getErrors() as $err) {
                    $errors[] = $err;
                }
            }
            if ($controlValid) {
                $trimmedName = trim($rawName);
                if ($trimmedName === '') {
                    $errors[] = ['field' => 'name', 'message' => 'Enter a preset name.'];
                } elseif (mb_strlen($trimmedName, 'UTF-8') > 80) {
                    $errors[] = ['field' => 'name', 'message' => 'Preset name must be 80 characters or fewer.'];
                } else {
                    $name = $trimmedName;
                }
            }
        }
    }

    // titleTemplate (optional, <= 255 chars)
    $titleTemplate = assessment_preset_normalize_optional_text($data, 'titleTemplate', 255, 'Title template', $errors);

    // gradingPeriod (optional, Midterm | Final | null)
    $gradingPeriod = null;
    if (array_key_exists('gradingPeriod', $data) && $data['gradingPeriod'] !== null) {
        if (!is_string($data['gradingPeriod'])) {
            $errors[] = ['field' => 'gradingPeriod', 'message' => 'Choose Midterm, Final, or leave blank.'];
        } else {
            $trimmedPeriod = trim($data['gradingPeriod']);
            if ($trimmedPeriod !== '') {
                if (!in_array($trimmedPeriod, ASSESSMENT_PRESET_PERIODS, true)) {
                    $errors[] = ['field' => 'gradingPeriod', 'message' => 'Choose Midterm, Final, or leave blank.'];
                } else {
                    $gradingPeriod = $trimmedPeriod;
                }
            }
        }
    }

    // categoryComponent (optional, Lecture | Laboratory | null)
    $categoryComponent = null;
    $categoryComponentValid = true;
    if (array_key_exists('categoryComponent', $data) && $data['categoryComponent'] !== null) {
        if (!is_string($data['categoryComponent'])) {
            $categoryComponentValid = false;
            $errors[] = ['field' => 'categoryComponent', 'message' => 'Choose Lecture, Laboratory, or leave blank.'];
        } else {
            $trimmedComponent = trim($data['categoryComponent']);
            if ($trimmedComponent !== '') {
                if (!in_array($trimmedComponent, ASSESSMENT_PRESET_COMPONENTS, true)) {
                    $categoryComponentValid = false;
                    $errors[] = ['field' => 'categoryComponent', 'message' => 'Choose Lecture, Laboratory, or leave blank.'];
                } else {
                    $categoryComponent = $trimmedComponent;
                }
            }
        }
    }

    // categoryName (optional, <= 100 chars)
    $errorsBeforeCategoryName = count($errors);
    $categoryName = assessment_preset_normalize_optional_text($data, 'categoryName', 100, 'Category name', $errors);
    $categoryNameValid = count($errors) === $errorsBeforeCategoryName;

    // Paired category check
    if ($categoryComponentValid && $categoryNameValid && (($categoryComponent === null) !== ($categoryName === null))) {
        $missingField = $categoryComponent === null ? 'categoryComponent' : 'categoryName';
        $errors[] = ['field' => $missingField, 'message' => 'Choose both a category component and a category name, or leave both blank.'];
    }

    // maxScore (optional, strict integer 1..9999)
    $maxScore = null;
    if (array_key_exists('maxScore', $data) && $data['maxScore'] !== null) {
        if (!is_int($data['maxScore']) || $data['maxScore'] < 1 || $data['maxScore'] > 9999) {
            $errors[] = ['field' => 'maxScore', 'message' => 'Maximum score must be a whole number from 1 to 9,999.'];
        } else {
            $maxScore = $data['maxScore'];
        }
    }

    // transmutationEnabled (optional, strict bool or null)
    $transmutationEnabled = null;
    if (array_key_exists('transmutationEnabled', $data) && $data['transmutationEnabled'] !== null) {
        if (!is_bool($data['transmutationEnabled'])) {
            $errors[] = ['field' => 'transmutationEnabled', 'message' => 'Transmutation preference must be true, false, or null.'];
        } else {
            $transmutationEnabled = $data['transmutationEnabled'];
        }
    }

    // instructions (optional, <= 2000 chars)
    $instructions = assessment_preset_normalize_optional_text($data, 'instructions', 2000, 'Instructions', $errors);

    if ($errors !== []) {
        throw new ValidationException($errors);
    }

    return [
        'preset_name' => $name,
        'title_template' => $titleTemplate,
        'grading_period' => $gradingPeriod,
        'category_component' => $categoryComponent,
        'category_name' => $categoryName,
        'max_score' => $maxScore,
        'transmutation_enabled' => $transmutationEnabled,
        'instructions' => $instructions,
    ];
}

function assessment_preset_to_nullable_bool(mixed $value): ?bool
{
    if ($value === null) {
        return null;
    }
    if (is_bool($value)) {
        return $value;
    }
    if (is_int($value)) {
        return $value !== 0;
    }
    return in_array(strtolower(trim((string) $value)), ['t', 'true', '1'], true);
}

function assessment_preset_format_timestamp(mixed $value): string
{
    return (new \DateTimeImmutable((string) $value))->format(\DATE_ATOM);
}

function assessment_preset_serialize(array $row): array
{
    return [
        'id' => (string) $row['preset_id'],
        'name' => (string) $row['preset_name'],
        'titleTemplate' => $row['title_template'] !== null ? (string) $row['title_template'] : null,
        'gradingPeriod' => $row['grading_period'] !== null ? (string) $row['grading_period'] : null,
        'categoryComponent' => $row['category_component'] !== null ? (string) $row['category_component'] : null,
        'categoryName' => $row['category_name'] !== null ? (string) $row['category_name'] : null,
        'maxScore' => $row['max_score'] !== null ? (int) $row['max_score'] : null,
        'transmutationEnabled' => assessment_preset_to_nullable_bool($row['transmutation_enabled'] ?? null),
        'instructions' => $row['instructions'] !== null ? (string) $row['instructions'] : null,
        'updatedAt' => assessment_preset_format_timestamp($row['updated_at']),
    ];
}

function assessment_preset_bind_fields(\PDOStatement $stmt, array $fields): void
{
    $stmt->bindValue(':preset_name', $fields['preset_name'], \PDO::PARAM_STR);
    $stmt->bindValue(':title_template', $fields['title_template'], $fields['title_template'] === null ? \PDO::PARAM_NULL : \PDO::PARAM_STR);
    $stmt->bindValue(':grading_period', $fields['grading_period'], $fields['grading_period'] === null ? \PDO::PARAM_NULL : \PDO::PARAM_STR);
    $stmt->bindValue(':category_component', $fields['category_component'], $fields['category_component'] === null ? \PDO::PARAM_NULL : \PDO::PARAM_STR);
    $stmt->bindValue(':category_name', $fields['category_name'], $fields['category_name'] === null ? \PDO::PARAM_NULL : \PDO::PARAM_STR);
    $stmt->bindValue(':max_score', $fields['max_score'], $fields['max_score'] === null ? \PDO::PARAM_NULL : \PDO::PARAM_INT);
    $stmt->bindValue(':transmutation_enabled', $fields['transmutation_enabled'], $fields['transmutation_enabled'] === null ? \PDO::PARAM_NULL : \PDO::PARAM_BOOL);
    $stmt->bindValue(':instructions', $fields['instructions'], $fields['instructions'] === null ? \PDO::PARAM_NULL : \PDO::PARAM_STR);
}

function assessment_preset_list(PDO $pdo, int $instructorUserId): array
{
    $stmt = $pdo->prepare(
        'SELECT preset_id, preset_name, title_template, grading_period,
                category_component, category_name, max_score, transmutation_enabled,
                instructions, updated_at
           FROM faculty_assessment_presets
          WHERE instructor_user_id = ?
          ORDER BY updated_at DESC, preset_id DESC'
    );
    $stmt->execute([$instructorUserId]);
    $rows = $stmt->fetchAll(\PDO::FETCH_ASSOC);

    return array_map('assessment_preset_serialize', $rows);
}

function assessment_preset_create(PDO $pdo, int $instructorUserId, array $input): array
{
    $fields = assessment_preset_validate_payload($input);
    $startedTransaction = !$pdo->inTransaction();

    if ($startedTransaction) {
        $pdo->beginTransaction();
    }

    try {
        $lock = $pdo->prepare('SELECT user_id FROM user_accounts WHERE user_id = ? FOR UPDATE');
        $lock->execute([$instructorUserId]);

        $countStmt = $pdo->prepare('SELECT COUNT(*) FROM faculty_assessment_presets WHERE instructor_user_id = ?');
        $countStmt->execute([$instructorUserId]);
        if ((int) $countStmt->fetchColumn() >= ASSESSMENT_PRESET_MAX_PER_INSTRUCTOR) {
            throw new AssessmentPresetException(
                'Maximum of 30 presets reached. Delete one before saving a new preset.',
                422,
                'PRESET_LIMIT_REACHED'
            );
        }

        $dupStmt = $pdo->prepare(
            'SELECT 1
               FROM faculty_assessment_presets
              WHERE instructor_user_id = ?
                AND lower(btrim(preset_name)) = lower(btrim(?))
              LIMIT 1'
        );
        $dupStmt->execute([$instructorUserId, $fields['preset_name']]);
        if ($dupStmt->fetchColumn() !== false) {
            throw new AssessmentPresetException(
                'A preset with this name already exists. Choose another name.',
                409,
                'PRESET_NAME_EXISTS'
            );
        }

        $stmt = $pdo->prepare(
            'INSERT INTO faculty_assessment_presets (
                instructor_user_id, preset_name, title_template, grading_period,
                category_component, category_name, max_score, transmutation_enabled, instructions
             ) VALUES (
                :instructor_user_id, :preset_name, :title_template, :grading_period,
                :category_component, :category_name, :max_score, :transmutation_enabled, :instructions
             )
             RETURNING preset_id, preset_name, title_template, grading_period,
                       category_component, category_name, max_score, transmutation_enabled,
                       instructions, updated_at'
        );
        $stmt->bindValue(':instructor_user_id', $instructorUserId, \PDO::PARAM_INT);
        assessment_preset_bind_fields($stmt, $fields);
        $stmt->execute();
        $row = $stmt->fetch(\PDO::FETCH_ASSOC);

        if ($startedTransaction) {
            $pdo->commit();
        }

        return assessment_preset_serialize($row);
    } catch (\PDOException $e) {
        if ($startedTransaction && $pdo->inTransaction()) {
            $pdo->rollBack();
        }
        if ((string) $e->getCode() === '23505') {
            throw new AssessmentPresetException(
                'A preset with this name already exists. Choose another name.',
                409,
                'PRESET_NAME_EXISTS',
                $e
            );
        }
        throw $e;
    } catch (\Throwable $e) {
        if ($startedTransaction && $pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

function assessment_preset_update(PDO $pdo, int $instructorUserId, array $input): array
{
    $presetId = assessment_preset_parse_id($input['id'] ?? null);
    $fields = assessment_preset_validate_payload($input);
    $startedTransaction = !$pdo->inTransaction();

    if ($startedTransaction) {
        $pdo->beginTransaction();
    }

    try {
        $lock = $pdo->prepare('SELECT user_id FROM user_accounts WHERE user_id = ? FOR UPDATE');
        $lock->execute([$instructorUserId]);

        $ownStmt = $pdo->prepare(
            'SELECT preset_id
               FROM faculty_assessment_presets
              WHERE preset_id = ?
                AND instructor_user_id = ?'
        );
        $ownStmt->execute([$presetId, $instructorUserId]);
        if ($ownStmt->fetchColumn() === false) {
            throw new AssessmentPresetException(
                'Assessment preset not found.',
                404,
                'PRESET_NOT_FOUND'
            );
        }

        $dupStmt = $pdo->prepare(
            'SELECT 1
               FROM faculty_assessment_presets
              WHERE instructor_user_id = ?
                AND lower(btrim(preset_name)) = lower(btrim(?))
                AND preset_id <> ?
              LIMIT 1'
        );
        $dupStmt->execute([$instructorUserId, $fields['preset_name'], $presetId]);
        if ($dupStmt->fetchColumn() !== false) {
            throw new AssessmentPresetException(
                'A preset with this name already exists. Choose another name.',
                409,
                'PRESET_NAME_EXISTS'
            );
        }

        $stmt = $pdo->prepare(
            'UPDATE faculty_assessment_presets
                SET preset_name = :preset_name,
                    title_template = :title_template,
                    grading_period = :grading_period,
                    category_component = :category_component,
                    category_name = :category_name,
                    max_score = :max_score,
                    transmutation_enabled = :transmutation_enabled,
                    instructions = :instructions,
                    updated_at = NOW()
              WHERE preset_id = :preset_id
                AND instructor_user_id = :instructor_user_id
          RETURNING preset_id, preset_name, title_template, grading_period,
                    category_component, category_name, max_score, transmutation_enabled,
                    instructions, updated_at'
        );
        $stmt->bindValue(':preset_id', $presetId, \PDO::PARAM_INT);
        $stmt->bindValue(':instructor_user_id', $instructorUserId, \PDO::PARAM_INT);
        assessment_preset_bind_fields($stmt, $fields);
        $stmt->execute();
        $row = $stmt->fetch(\PDO::FETCH_ASSOC);

        if ($row === false) {
            throw new AssessmentPresetException(
                'Assessment preset not found.',
                404,
                'PRESET_NOT_FOUND'
            );
        }

        if ($startedTransaction) {
            $pdo->commit();
        }

        return assessment_preset_serialize($row);
    } catch (\PDOException $e) {
        if ($startedTransaction && $pdo->inTransaction()) {
            $pdo->rollBack();
        }
        if ((string) $e->getCode() === '23505') {
            throw new AssessmentPresetException(
                'A preset with this name already exists. Choose another name.',
                409,
                'PRESET_NAME_EXISTS',
                $e
            );
        }
        throw $e;
    } catch (\Throwable $e) {
        if ($startedTransaction && $pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

function assessment_preset_delete(PDO $pdo, int $instructorUserId, mixed $rawId): int
{
    $presetId = assessment_preset_parse_id($rawId);
    $stmt = $pdo->prepare(
        'DELETE FROM faculty_assessment_presets
          WHERE preset_id = ?
            AND instructor_user_id = ?'
    );
    $stmt->execute([$presetId, $instructorUserId]);

    if ($stmt->rowCount() !== 1) {
        throw new AssessmentPresetException(
            'Assessment preset not found.',
            404,
            'PRESET_NOT_FOUND'
        );
    }

    return $presetId;
}
