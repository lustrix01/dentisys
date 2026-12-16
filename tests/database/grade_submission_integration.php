<?php

declare(strict_types=1);

// Grade submission, slice 1 (docs/contracts/grade-submission.md, spec GRD-004): migration 071, the Faculty submit / withdraw
// endpoints, the submitted lock (rules 3-5, 8, 13), the term deadline (ACA-002) and the Dean's Grade Submissions list.
// Included by the full disposable PostgreSQL suite after superadmin_classes_integration.php, so it reuses $saAccount/$saPass,
// $groupedPayload, $groupedMembershipRows, $groupedCategoryIds, $groupedInsertAssessment, $groupedInsertScore,
// $adminAccessToken (the Dean), $superAccessToken, $sessionConfig and $sessionLocalTimezone. Every row it makes carries $gsTag.
// Written from the contract, not from the code. Slice 2 (drafts, batches, approve/reject) is not tested here.

$gsTag = 'gs' . strtolower(bin2hex(random_bytes(3)));
$gsLetters = strtr($gsTag, '0123456789', 'abcdefghij');
$gsYear = academic_current_school_year($pdo);
$gsPastYear = '2019-2020';
$gsRows = static function (string $sql, array $args = []) use ($pdo): array {
    $stmt = $pdo->prepare($sql);
    $stmt->execute($args);
    return $stmt->fetchAll(PDO::FETCH_ASSOC);
};
$gsOne = static function (string $sql, array $args = []) use ($gsRows): mixed {
    $rows = $gsRows($sql, $args);
    return $rows === [] ? null : array_values($rows[0])[0];
};
$gsLogin = static fn(string $email): string => (string) (integration_http_json('/api/auth/login', '', ['email' => $email, 'password' => $saPass])[1]['access_token'] ?? '');
$gsEmail = static fn(int $id): string => (string) $gsOne('SELECT login_email FROM user_accounts WHERE user_id = ?', [$id]);
$gsPath = '/api/faculty/classes/grade-submission';
$gsFacultyGet = static fn(int $csId, string $token): array => integration_http_get_json($gsPath . '?csId=' . $csId, $token);
// GRD-004 identity check (12.17): $gsSubmit sends the seeded account's password; $gsSubmitWith sends exactly the given extra fields.
$gsSubmitWith = static fn(int $csId, string $token, array $extra): array => integration_http_json($gsPath, $token, ['csId' => $csId] + $extra);
$gsSubmit = static fn(int $csId, string $token): array => $gsSubmitWith($csId, $token, ['password' => $saPass]);
$gsDeanPass = $demoPasswords['admin@bicol-u.edu.ph'];
$gsWithdraw = static fn(int $csId, string $token): array => integration_http_json($gsPath . '/withdraw', $token, ['csId' => $csId]);
$gsAuditCount = static fn(string $action, ?int $csId = null): int => (int) $gsOne(
    'SELECT count(*) FROM audit_events WHERE action_code = ?' . ($csId === null ? '' : ' AND scope_cs_id = ?'),
    $csId === null ? [$action] : [$action, $csId]
);
$gsColumns = static fn(int $csId): array => $gsRows('SELECT grades_submitted_at, grades_submitted_by, grades_grace_until FROM class_sections WHERE cs_id = ?', [$csId])[0] ?? [];
$gsMessage = static fn(array $body): string => (string) ($body['message'] ?? '');

// ---- Fixture: people, course, classes ----
$gsFa = $saAccount("gs-fa-{$gsTag}@bicol-u.edu.ph", 'faculty', "Gs Alpha {$gsLetters}");
$gsFb = $saAccount("gs-fb-{$gsTag}@bicol-u.edu.ph", 'faculty', "Gs Bravo {$gsLetters}");
$gsSecretary = $saAccount("gs-sec-{$gsTag}@bicol-u.edu.ph", 'secretary', "Gs Secretary {$gsLetters}", "GS-{$gsTag}-S");
$gsTokenFa = $gsLogin($gsEmail($gsFa));
$gsTokenFb = $gsLogin($gsEmail($gsFb));
$gsTokenSecretary = $gsLogin($gsEmail($gsSecretary));
expect_true($gsTokenFa !== '' && $gsTokenFb !== '' && $gsTokenSecretary !== '', 'Grade submission setup: every fixture account signs in');
$gsCourseInsert = $pdo->prepare("INSERT INTO courses (course_code, name, units, semester, grading_config) VALUES (?, ?, 3.0, '1ST', '{}'::jsonb) RETURNING course_id");
$gsCourseInsert->execute(["GSA{$gsTag}", "Gs Course {$gsTag}"]);
$gsCourse = (int) $gsCourseInsert->fetchColumn();
$gsClassInsert = $pdo->prepare('INSERT INTO class_sections (cs_name, course_id, instructor_user_id, semester, school_year, status) VALUES (?, ?, ?, ?, ?, ?) RETURNING cs_id');
$gsMakeClass = static function (string $section, ?int $facultyId = null, ?string $year = null) use ($gsClassInsert, $gsCourse, $gsFa, $gsYear, $gsTag): int {
    $gsClassInsert->execute(["GS-{$section}-{$gsTag}", $gsCourse, $facultyId ?? $gsFa, '1ST', $year ?? $gsYear, 'Active']);
    return (int) $gsClassInsert->fetchColumn();
};
$gsStudent = static function (string $label, int $csId) use ($pdo, $gsTag): array {
    $number = "GS-{$gsTag}-{$label}";
    $stmt = $pdo->prepare("INSERT INTO students (student_number, first_name, last_name, bu_email, status, admission_date) VALUES (?, 'Gs', ?, ?, 'active', CURRENT_DATE) RETURNING student_id");
    $stmt->execute([$number, $label, 'gs.' . strtolower($label) . ".{$gsTag}@bicol-u.edu.ph"]);
    $studentId = (int) $stmt->fetchColumn();
    $enroll = $pdo->prepare("INSERT INTO enrollments (student_id, cs_id, status, date_enrolled) VALUES (?, ?, 'Active', CURRENT_DATE) RETURNING enrollment_id");
    $enroll->execute([$studentId, $csId]);
    return ['studentId' => $studentId, 'enrollmentId' => (int) $enroll->fetchColumn(), 'number' => $number];
};
$gsG1 = $gsMakeClass('G1');   // main flow: submit, locks, weights, scheduled session, withdraw
$gsG2 = $gsMakeClass('G2');   // second section of the same course and term (shared weights); stays unsubmitted until the weights test
$gsG4 = $gsMakeClass('G4');   // grace ended, archive
$gsG5 = $gsMakeClass('G5');   // the unique-index check
$gsS1 = $gsStudent('One', $gsG1);
$gsS2 = $gsStudent('Two', $gsG1);   // has a missing score
$gsS3 = $gsStudent('Three', $gsG2);
$pdo->prepare('UPDATE class_sections SET secretary_user_id = ? WHERE cs_id IN (?, ?)')->execute([$gsSecretary, $gsG1, $gsG2]);

// Grade weights for FA's offering (course + current year), shared by G1 and G2.
$gsOffering = ['courseId' => $gsCourse, 'schoolYear' => $gsYear];
[$gsCfgStatus, $gsCfgBody] = integration_http_put_json('/api/faculty/grading-config', $gsTokenFa, $groupedPayload($gsOffering));
expect_same(201, $gsCfgStatus, 'Grade submission setup: FA saves grade weights (' . json_encode($gsCfgBody) . ')');
$gsConfigId = (int) ($gsCfgBody['configuration']['id'] ?? 0);
$gsConfigVersion = (int) ($gsCfgBody['configuration']['version'] ?? 1);
$gsCatIds = $groupedCategoryIds($groupedMembershipRows($gsConfigId));
$gsAssessment = $groupedInsertAssessment($gsG1, $gsCatIds['Midterm']['Lecture']['Quiz'], "Gs Quiz {$gsTag}", 'Midterm');
$gsAssessment2 = $groupedInsertAssessment($gsG1, $gsCatIds['Midterm']['Lecture']['Exam'], "Gs Exam {$gsTag}", 'Midterm');
$groupedInsertScore($gsAssessment, $gsS1['studentId'], 80.0);
$groupedInsertScore($gsAssessment2, $gsS1['studentId'], 70.0);
$groupedInsertScore($gsAssessment, $gsS2['studentId'], 50.0); // S2 has no score for the Exam: a missing score
$gsLockedWeights = static fn(): array => integration_http_put_json('/api/faculty/grading-config', $gsTokenFa, $groupedPayload($gsOffering, $gsCatIds) + ['id' => $gsConfigId, 'version' => $gsConfigVersion]);
// Secretary fixtures: an ended session in each section for the attendance-request checks.
$gsEndedSession = $pdo->prepare("INSERT INTO attendance_sessions (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status, ended_at) VALUES (?, ?, ?, CURRENT_DATE - 3, ?, 'ended', CURRENT_TIMESTAMP(6)) RETURNING session_id");
$gsEndedSession->execute([$gsG1, $gsSecretary, $gsSecretary, "GS-E1-{$gsTag}"]);
$gsEndedG1 = (int) $gsEndedSession->fetchColumn();
$gsEndedSession->execute([$gsG2, $gsSecretary, $gsSecretary, "GS-E2-{$gsTag}"]);
$gsEndedG2 = (int) $gsEndedSession->fetchColumn();

// ---- 1. Migration 071 ----
foreach ([['academic_terms', 'grade_deadline'], ['class_sections', 'grades_submitted_at'], ['class_sections', 'grades_submitted_by'], ['class_sections', 'grades_grace_until']] as [$gsTable, $gsColumn]) {
    expect_same(1, (int) $gsOne('SELECT count(*) FROM information_schema.columns WHERE table_name = ? AND column_name = ?', [$gsTable, $gsColumn]), "Migration 071: {$gsTable}.{$gsColumn} exists");
}
foreach (['batch_id', 'cs_id', 'faculty_user_id', 'status', 'reason', 'created_at', 'sent_at', 'decided_at', 'decided_by_user_id', 'decision_reason', 'snapshot', 'draft_results', 'changes'] as $gsColumn) {
    expect_same(1, (int) $gsOne("SELECT count(*) FROM information_schema.columns WHERE table_name = 'grade_change_batches' AND column_name = ?", [$gsColumn]), "Migration 071: grade_change_batches.{$gsColumn} exists");
}
expect_true((bool) $pdo->query("SELECT has_table_privilege(current_user, 'grade_change_batches', 'SELECT,INSERT,UPDATE,DELETE')")->fetchColumn(), 'Migration 071 grants grade_change_batches to the application role');
expect_true((bool) $pdo->query("SELECT has_sequence_privilege(current_user, pg_get_serial_sequence('grade_change_batches', 'batch_id'), 'USAGE')")->fetchColumn(), 'Migration 071 grants the batch identity sequence');
// At most one draft or pending batch per class (insert directly; slice 2 owns the endpoints).
$gsBatchInsert = $pdo->prepare("INSERT INTO grade_change_batches (cs_id, faculty_user_id, status) VALUES (?, ?, 'draft')");
$gsBatchInsert->execute([$gsG5, $gsFa]);
$gsSecondDraft = null;
try {
    $gsBatchInsert->execute([$gsG5, $gsFa]);
    $gsSecondDraft = 'inserted';
} catch (PDOException $e) {
    $gsSecondDraft = $e->getCode();
}
expect_same('23505', $gsSecondDraft, 'Migration 071: a second draft batch for the same class violates the partial unique index');
$pdo->prepare("UPDATE grade_change_batches SET status = 'pending' WHERE cs_id = ?")->execute([$gsG5]);
try {
    $gsBatchInsert->execute([$gsG5, $gsFa]);
    $gsSecondDraft = 'inserted';
} catch (PDOException $e) {
    $gsSecondDraft = $e->getCode();
}
expect_same('23505', $gsSecondDraft, 'Migration 071: a draft next to a pending batch is refused too');
$pdo->prepare('DELETE FROM grade_change_batches WHERE cs_id = ?')->execute([$gsG5]);

// ---- 2. Faculty endpoints: access ----
expect_same(401, integration_http_get_json($gsPath . '?csId=' . $gsG1, '')[0], 'Grade submission: GET needs a token');
expect_same(401, integration_http_json($gsPath, '', ['csId' => $gsG1])[0], 'Grade submission: POST needs a token');
expect_same(401, integration_http_json($gsPath . '/withdraw', '', ['csId' => $gsG1])[0], 'Grade submission: withdraw needs a token');
expect_same(403, $gsFacultyGet($gsG1, $gsTokenFb)[0], "Grade submission: another Faculty member's class is 403 on GET");
expect_same(403, $gsSubmit($gsG1, $gsTokenFb)[0], "Grade submission: another Faculty member's class is 403 on submit");
expect_same(403, $gsWithdraw($gsG1, $gsTokenFb)[0], "Grade submission: another Faculty member's class is 403 on withdraw");
expect_same(null, $gsColumns($gsG1)['grades_submitted_at'], 'Grade submission: a refused submit by another Faculty member changed nothing');
[$gsReadStatus, $gsRead] = $gsFacultyGet($gsG1, $gsTokenFa);
expect_same(200, $gsReadStatus, 'Grade submission: Faculty read their own class');
expect_true(($gsRead['status'] ?? 'submitted') !== 'submitted' && array_key_exists('submittedAt', $gsRead) && $gsRead['submittedAt'] === null && array_key_exists('graceUntil', $gsRead) && $gsRead['graceUntil'] === null, 'Grade submission: a new class is not submitted');
expect_true(array_key_exists('deadlineStatus', $gsRead) && array_key_exists('deadline', $gsRead) && array_key_exists('batch', $gsRead) && $gsRead['batch'] === null, 'Grade submission: the object carries deadlineStatus, deadline and batch null');
$gsMissingNumbers = array_column($gsRead['missing'] ?? [], 'studentNumber');
expect_true(in_array($gsS2['number'], $gsMissingNumbers, true) && !in_array($gsS1['number'], $gsMissingNumbers, true), 'Grade submission: missing lists the Student with a missing score and not the complete one');
$gsMissingS2 = array_values(array_filter($gsRead['missing'] ?? [], static fn(array $m): bool => ($m['studentNumber'] ?? '') === $gsS2['number']))[0] ?? [];
expect_true((int) ($gsMissingS2['missingCount'] ?? 0) >= 1 && ($gsMissingS2['name'] ?? '') !== '', 'Grade submission: a missing entry has a name and a missingCount');

// Controls before the lock: a score save and a Secretary request in an unsubmitted class work.
$gsSavePayload = static fn(float $score): array => ['assessmentId' => (string) $gsAssessment, 'scores' => [['studentId' => (string) $gsS1['studentId'], 'score' => $score, 'remarks' => 'Grouped grading integration fixture']]];
expect_same(200, integration_http_json('/api/faculty/scores', $gsTokenFa, $gsSavePayload(81.0))[0], 'Lock control: a score save works before submitting');
$gsSecretaryAsk = static fn(int $studentId, int $sessionId, string $token): array => integration_http_json('/api/secretary/attendance/override', $token, ['studentId' => (string) $studentId, 'sessionId' => (string) $sessionId, 'status' => 'present']);
$gsStudentG2 = $gsS3['studentId'];
expect_true(in_array($gsSecretaryAsk($gsStudentG2, $gsEndedG2, $gsTokenSecretary)[0], [200, 201], true), 'Lock control: a Secretary attendance request works in an unsubmitted class');

// ---- 3. Submit is refused while an attendance session is open ----
$pdo->prepare("INSERT INTO attendance_sessions (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status) VALUES (?, ?, ?, CURRENT_DATE, ?, 'active')")->execute([$gsG1, $gsSecretary, $gsSecretary, "GS-OPEN-{$gsTag}"]);
[$gsOpenStatus, $gsOpenBody] = $gsSubmit($gsG1, $gsTokenFa);
expect_same(409, $gsOpenStatus, 'Submit: refused while a session of the class is open');
expect_true(str_starts_with($gsMessage($gsOpenBody), 'End the open attendance session first.'), 'Submit: the open-session message (' . $gsMessage($gsOpenBody) . ')');
expect_same(null, $gsColumns($gsG1)['grades_submitted_at'], 'Submit: the refused submit changed nothing');
[$gsOpenNoValueStatus, $gsOpenNoValue] = $gsSubmitWith($gsG1, $gsTokenFa, []);
expect_same(409, $gsOpenNoValueStatus, 'Identity check: an open session is refused with 409 before any password is asked');
expect_true(str_starts_with($gsMessage($gsOpenNoValue), 'End the open attendance session first.') && ($gsOpenNoValue['code'] ?? '') !== 'PASSWORD_REQUIRED', 'Identity check: the open-session refusal is not PASSWORD_REQUIRED');
$pdo->prepare("UPDATE attendance_sessions SET status = 'ended', ended_at = CURRENT_TIMESTAMP(6) WHERE session_code = ?")->execute(["GS-OPEN-{$gsTag}"]);

// A scheduled session of G1 for the rule-5 check; booked on the day other suites open sessions.
$gsSessionDate = (new DateTimeImmutable('now', $sessionLocalTimezone))->modify('+3 days')->format('Y-m-d');
$pdo->prepare("INSERT INTO attendance_sessions (cs_id, secretary_user_id, owner_user_id, session_date, session_code, status, opening_time, present_cutoff_time, late_cutoff_time, class_end_time, created_by_role) VALUES (?, ?, ?, ?, ?, 'scheduled', '08:00', '08:15', '08:30', '09:30', 'faculty')")
    ->execute([$gsG1, $gsSecretary, $gsFa, $gsSessionDate, "GS-SCHED-{$gsTag}"]);
$gsSessionStatus = static fn(): string => (string) $gsOne('SELECT status FROM attendance_sessions WHERE session_code = ?', ["GS-SCHED-{$gsTag}"]);

// ---- 4. Submit ----
$gsAuditBefore = $gsAuditCount('grades_submitted', $gsG1);
[$gsSubStatus, $gsSub] = $gsSubmit($gsG1, $gsTokenFa);
expect_same(200, $gsSubStatus, 'Submit: 200 (' . json_encode($gsSub) . ')');
expect_same('submitted', $gsSub['status'] ?? null, 'Submit: status is submitted');
$gsAt = strtotime((string) ($gsSub['submittedAt'] ?? ''));
$gsUntil = strtotime((string) ($gsSub['graceUntil'] ?? ''));
expect_true($gsAt !== false && $gsUntil !== false && abs(($gsUntil - $gsAt) - 86400) <= 5, 'Submit: graceUntil is submittedAt + 24 hours');
expect_true($gsAt !== false && abs($gsAt - time()) <= 120, 'Submit: submittedAt is now');
$gsDb = $gsColumns($gsG1);
expect_true($gsDb['grades_submitted_at'] !== null && (int) $gsDb['grades_submitted_by'] === $gsFa && $gsDb['grades_grace_until'] !== null, 'Submit: the class columns are set and name the Faculty member');
expect_true((float) $gsOne('SELECT EXTRACT(EPOCH FROM grades_grace_until - grades_submitted_at) FROM class_sections WHERE cs_id = ?', [$gsG1]) === 86400.0, 'Submit: the stored grace is 24 hours');
expect_same($gsAuditBefore + 1, $gsAuditCount('grades_submitted', $gsG1), 'Submit: one grades_submitted audit row');
[$gsAgainStatus, $gsAgain] = $gsSubmit($gsG1, $gsTokenFa);
expect_same(409, $gsAgainStatus, 'Submit again: 409');
expect_same('Grades are already submitted.', $gsMessage($gsAgain), 'Submit again: the message');
[$gsAgainNoValueStatus, $gsAgainNoValue] = $gsSubmitWith($gsG1, $gsTokenFa, []);
expect_same([409, 'Grades are already submitted.'], [$gsAgainNoValueStatus, $gsMessage($gsAgainNoValue)], 'Identity check: an already submitted class is refused with 409 before any password is asked');
$gsSubmittedAudit = json_decode((string) $gsOne("SELECT after_state_json FROM audit_events WHERE action_code = 'grades_submitted' AND scope_cs_id = ? ORDER BY event_id DESC LIMIT 1", [$gsG1]), true);
expect_same('password', $gsSubmittedAudit['stepUp'] ?? null, 'Identity check: the grades_submitted row records stepUp password');
expect_same($gsAuditBefore + 1, $gsAuditCount('grades_submitted', $gsG1), 'Submit again: no second audit row');
[, $gsReadAfter] = $gsFacultyGet($gsG1, $gsTokenFa);
expect_same('submitted', $gsReadAfter['status'] ?? null, 'Read after submit: status is submitted');

// ---- 5. The submitted lock (rule 3, Q23, rule 13) ----
$gsScoreBefore = $gsOne('SELECT score FROM assessment_scores WHERE assessment_id = ? AND student_id = ?', [$gsAssessment, $gsS1['studentId']]);
[$gsLockScoreStatus, $gsLockScore] = integration_http_json('/api/faculty/scores', $gsTokenFa, $gsSavePayload(33.0));
expect_same(409, $gsLockScoreStatus, 'Lock: a score save is refused');
expect_true(str_contains($gsMessage($gsLockScore), 'Grades for this class are submitted'), 'Lock: the score refusal says the grades are submitted (' . $gsMessage($gsLockScore) . ')');
expect_same($gsScoreBefore, $gsOne('SELECT score FROM assessment_scores WHERE assessment_id = ? AND student_id = ?', [$gsAssessment, $gsS1['studentId']]), 'Lock: the refused score save changed nothing');
[$gsLockEditStatus, $gsLockEdit] = integration_http_json('/api/faculty/classes/update', $gsTokenFa, ['csId' => $gsG1, 'lecRoom' => 'Locked Room']);
expect_same(409, $gsLockEditStatus, 'Lock: a class edit is refused');
expect_true(str_contains($gsMessage($gsLockEdit), 'Grades for this class are submitted'), 'Lock: the class edit refusal says the grades are submitted (' . $gsMessage($gsLockEdit) . ')');
[$gsLockRosterStatus] = integration_http_json('/api/faculty/classes/unenroll', $gsTokenFa, ['csId' => (string) $gsG1, 'studentId' => (string) $gsS2['studentId']]);
expect_same(409, $gsLockRosterStatus, 'Lock: removing a Student is refused');
expect_same('Active', $gsOne('SELECT status FROM enrollments WHERE enrollment_id = ?', [$gsS2['enrollmentId']]), 'Lock: the refused roster change changed nothing');
[$gsLockSecStatus, $gsLockSec] = $gsSecretaryAsk($gsS1['studentId'], $gsEndedG1, $gsTokenSecretary);
expect_same(409, $gsLockSecStatus, 'Lock: a Secretary attendance request is refused');
expect_same('Grades for this class are submitted. Ask your Faculty.', $gsMessage($gsLockSec), 'Lock: the Secretary refusal message');
expect_same(0, (int) $gsOne('SELECT count(*) FROM attendance_records WHERE enrollment_id = ? AND attendance_session_id = ?', [$gsS1['enrollmentId'], $gsEndedG1]), 'Lock: the refused Secretary request wrote no record');

// ---- 6. Grade weights (rule 4, Q25) ----
[$gsWeightsStatus, $gsWeights] = $gsLockedWeights();
expect_same(409, $gsWeightsStatus, 'Weights: saving is refused while a section of the offering is submitted');
expect_true(str_contains(json_encode($gsWeights), 'weights are locked'), 'Weights: the message says the weights are locked (' . json_encode($gsWeights) . ')');
expect_same(null, $gsColumns($gsG2)['grades_submitted_at'], 'Weights: the other section is itself not submitted (the lock follows the offering)');

// ---- 7. Sessions (rule 5, Q26) ----
attendance_sessions_open_due($pdo, $sessionConfig, attendance_session_request_context(), new DateTimeImmutable($gsSessionDate . ' 08:05:00', $sessionLocalTimezone));
expect_same('scheduled', $gsSessionStatus(), 'Session: a scheduled session of a submitted class does not open at its time and is not revoked');

// ---- 8. Withdraw within the grace ----
$gsWithdrawAudit = $gsAuditCount('grades_withdrawn', $gsG1);
[$gsWdStatus, $gsWd] = $gsWithdraw($gsG1, $gsTokenFa);
expect_same(200, $gsWdStatus, 'Withdraw: 200 within the grace (' . json_encode($gsWd) . ')');
expect_true(($gsWd['status'] ?? 'submitted') !== 'submitted' && array_key_exists('submittedAt', $gsWd) && $gsWd['submittedAt'] === null && array_key_exists('graceUntil', $gsWd) && $gsWd['graceUntil'] === null, 'Withdraw: the answer is not submitted and carries no dates');
$gsDb = $gsColumns($gsG1);
expect_true($gsDb['grades_submitted_at'] === null && $gsDb['grades_submitted_by'] === null && $gsDb['grades_grace_until'] === null, 'Withdraw: the class columns are cleared');
expect_same($gsWithdrawAudit + 1, $gsAuditCount('grades_withdrawn', $gsG1), 'Withdraw: one grades_withdrawn audit row');
[$gsWdAgainStatus, $gsWdAgain] = $gsWithdraw($gsG1, $gsTokenFa);
expect_same(409, $gsWdAgainStatus, 'Withdraw again: 409');
expect_same('Grades for this class are not submitted.', $gsMessage($gsWdAgain), 'Withdraw again: the message');
expect_same(200, integration_http_json('/api/faculty/scores', $gsTokenFa, $gsSavePayload(82.0))[0], 'Withdraw: the class is editable again');
[$gsWeightsOkStatus] = $gsLockedWeights();
expect_true(in_array($gsWeightsOkStatus, [200, 201], true), 'Weights: saving works again after the withdraw (got ' . $gsWeightsOkStatus . ')');
// A withdrawn class opens its waiting session normally.
attendance_sessions_open_due($pdo, $sessionConfig, attendance_session_request_context(), new DateTimeImmutable($gsSessionDate . ' 08:05:00', $sessionLocalTimezone));
expect_same('active', $gsSessionStatus(), 'Session: after the withdraw the scheduled session opens normally');
$pdo->prepare("UPDATE attendance_sessions SET status = 'ended', ended_at = CURRENT_TIMESTAMP(6) WHERE session_code = ?")->execute(["GS-SCHED-{$gsTag}"]);
// Resubmit gets a fresh grace.
[$gsReSubStatus, $gsReSub] = $gsSubmit($gsG1, $gsTokenFa);
expect_same(200, $gsReSubStatus, 'Resubmit after a withdraw is allowed');
expect_same(2, $gsAuditCount('grades_submitted', $gsG1), 'Resubmit: a second grades_submitted audit row');

// ---- 9. Withdraw after the grace, archive (rule 8) ----
[$gsArchiveEarlyStatus] = integration_http_json('/api/faculty/classes/archive', $gsTokenFa, ['csId' => $gsG4, 'reason' => 'finished']);
expect_same(409, $gsArchiveEarlyStatus, 'Archive: Finished is refused while the grades are not submitted');
expect_same(null, $gsOne('SELECT archive_reason FROM class_sections WHERE cs_id = ?', [$gsG4]), 'Archive: the refused archive changed nothing');
expect_same(200, $gsSubmit($gsG4, $gsTokenFa)[0], 'Archive setup: G4 submits');
$pdo->prepare("UPDATE class_sections SET grades_grace_until = CURRENT_TIMESTAMP - INTERVAL '1 hour' WHERE cs_id = ?")->execute([$gsG4]);
$gsG4Columns = $gsColumns($gsG4);
[$gsLateWdStatus, $gsLateWd] = $gsWithdraw($gsG4, $gsTokenFa);
expect_same(409, $gsLateWdStatus, 'Withdraw after the grace: 409');
expect_true(str_starts_with($gsMessage($gsLateWd), 'The withdraw period ended at'), 'Withdraw after the grace: the message (' . $gsMessage($gsLateWd) . ')');
expect_same($gsG4Columns, $gsColumns($gsG4), 'Withdraw after the grace: nothing changed');
expect_same(0, $gsAuditCount('grades_withdrawn', $gsG4), 'Withdraw after the grace: no audit row');
[$gsArchiveStatus] = integration_http_json('/api/faculty/classes/archive', $gsTokenFa, ['csId' => $gsG4, 'reason' => 'finished']);
expect_same(200, $gsArchiveStatus, 'Archive: Finished works once the grades are submitted');
[$gsRestoreStatus] = integration_http_json('/api/faculty/classes/restore', $gsTokenFa, ['csId' => $gsG4]);
expect_same(200, $gsRestoreStatus, 'Archive: a Finished class can be restored');
$gsRestored = $gsColumns($gsG4);
expect_true($gsRestored['grades_submitted_at'] !== null && $gsRestored['grades_submitted_at'] === $gsG4Columns['grades_submitted_at'], 'Restore: the class keeps its submission');
// Cancelled and Created by mistake may be archived any time.
$gsG6 = $gsMakeClass('G6');
[$gsCancelStatus] = integration_http_json('/api/admin/classes/archive', $superAccessToken, ['csId' => $gsG6, 'reason' => 'cancelled']);
expect_same(200, $gsCancelStatus, 'Archive: Cancelled needs no submission');

// ---- 10. Past school year (Q23) and the term deadline (ACA-002) ----
$gsTermPayload = ['schoolYear' => $gsPastYear, 'semester' => '1ST', 'startDate' => '2019-08-01', 'endDate' => '2019-12-31'];
[$gsTermStatus, $gsTerm] = integration_http_json('/api/admin/academic-terms', $superAccessToken, $gsTermPayload);
expect_same(200, $gsTermStatus, 'Deadline setup: the past-year term is created');
$gsTermId = (int) ($gsTerm['id'] ?? 0);
$gsL1 = $gsMakeClass('L1', null, $gsPastYear);  // not submitted
$gsL2 = $gsMakeClass('L2', null, $gsPastYear);  // submitted after the deadline
$gsL3 = $gsMakeClass('L3', null, $gsPastYear);  // cancelled
$gsL4 = $gsMakeClass('L4', null, $gsPastYear);  // created by mistake
$pdo->prepare("UPDATE class_sections SET archive_reason = 'cancelled', archived_at = CURRENT_TIMESTAMP(6) WHERE cs_id = ?")->execute([$gsL3]);
$pdo->prepare("UPDATE class_sections SET archive_reason = 'mistake', archived_at = CURRENT_TIMESTAMP(6) WHERE cs_id = ?")->execute([$gsL4]);
// An unsubmitted past-year class stays editable; a submitted one is view-only.
[$gsPastEditStatus] = integration_http_json('/api/faculty/classes/update', $gsTokenFa, ['csId' => $gsL1, 'lecRoom' => 'PastEdit Room']);
expect_same(200, $gsPastEditStatus, 'Past year: an unsubmitted class is still editable');
expect_same(200, $gsSubmit($gsL2, $gsTokenFa)[0], 'Past year: an unsubmitted class can be submitted');
[$gsPastLockStatus, $gsPastLock] = integration_http_json('/api/faculty/classes/update', $gsTokenFa, ['csId' => $gsL2, 'lecRoom' => 'PastLocked Room']);
expect_same(409, $gsPastLockStatus, 'Past year: a submitted class is view-only');
expect_true(str_contains($gsMessage($gsPastLock), 'Grades for this class are submitted'), 'Past year: the view-only message (' . $gsMessage($gsPastLock) . ')');

// Dean list: access.
$gsList = static fn(string $query, string $token): array => integration_http_get_json('/api/admin/grade-submissions' . $query, $token);
$gsListPath = "?termId={$gsTermId}&courseId={$gsCourse}";
expect_same(401, $gsList($gsListPath, '')[0], 'Dean list: needs a token');
expect_same(403, $gsList($gsListPath, $gsTokenFa)[0], 'Dean list: Faculty get 403');
expect_same(403, $gsList($gsListPath, $gsTokenSecretary)[0], 'Dean list: a Secretary gets 403');
expect_same(200, $gsList($gsListPath, $adminAccessToken)[0], 'Dean list: the Dean reads it');
expect_same(200, $gsList($gsListPath, $superAccessToken)[0], 'Dean list: the Superadmin reads it');
// Default deadline is the term end + 14 days, so the 2019 term is long past.
[, $gsDeanList] = $gsList($gsListPath, $adminAccessToken);
$gsListed = array_column($gsDeanList['classes'] ?? [], null, 'csId');
expect_true(isset($gsListed[$gsL1], $gsListed[$gsL2]) && !isset($gsListed[$gsL3]) && !isset($gsListed[$gsL4]), 'Dean list: Cancelled and Created-by-mistake classes are excluded');
expect_same('late', $gsListed[$gsL1]['deadlineStatus'] ?? null, 'Dean list: a class not submitted past the deadline is late');
expect_same('submitted_late', $gsListed[$gsL2]['deadlineStatus'] ?? null, 'Dean list: a class submitted after the deadline is submitted late');
expect_true(str_starts_with((string) ($gsListed[$gsL1]['deadline'] ?? ''), '2020-01-14'), 'Dean list: the default deadline is the term end plus 14 days (' . ($gsListed[$gsL1]['deadline'] ?? '') . ')');
expect_true(($gsListed[$gsL2]['submittedAt'] ?? null) !== null && array_key_exists('submittedAt', $gsListed[$gsL1] ?? []) && $gsListed[$gsL1]['submittedAt'] === null, 'Dean list: submittedAt is set only on the submitted class');

// Deadline validation and save.
$gsDeadlineAudit = $gsAuditCount('grade_deadline_changed');
[$gsBadDeadlineStatus, $gsBadDeadline] = integration_http_json('/api/admin/academic-terms', $superAccessToken, array_merge($gsTermPayload, ['id' => $gsTermId, 'gradeDeadline' => '2019-12-30']));
expect_same(422, $gsBadDeadlineStatus, 'Deadline: a date before the term end is 422');
expect_true(str_contains(json_encode($gsBadDeadline), 'The deadline must be on or after the term end'), 'Deadline: the message (' . json_encode($gsBadDeadline) . ')');
expect_same(null, $gsOne('SELECT grade_deadline FROM academic_terms WHERE id = ?', [$gsTermId]), 'Deadline: the refused save changed nothing');
expect_same($gsDeadlineAudit, $gsAuditCount('grade_deadline_changed'), 'Deadline: the refused save wrote no audit row');
[$gsDeadlineStatus] = integration_http_json('/api/admin/academic-terms', $superAccessToken, array_merge($gsTermPayload, ['id' => $gsTermId, 'gradeDeadline' => '2099-12-31']));
expect_same(200, $gsDeadlineStatus, 'Deadline: a date on or after the term end saves');
expect_same('2099-12-31', $gsOne('SELECT grade_deadline::text FROM academic_terms WHERE id = ?', [$gsTermId]), 'Deadline: the date is stored');
[, $gsTermList] = integration_http_get_json('/api/admin/academic-terms', $superAccessToken);
$gsTermRow = array_values(array_filter($gsTermList['terms'] ?? [], static fn(array $t): bool => (int) ($t['id'] ?? 0) === $gsTermId))[0] ?? [];
expect_true(str_starts_with((string) ($gsTermRow['gradeDeadline'] ?? ''), '2099-12-31'), 'Deadline: the term list returns gradeDeadline (' . json_encode($gsTermRow) . ')');
expect_same($gsDeadlineAudit + 1, $gsAuditCount('grade_deadline_changed'), 'Deadline: one grade_deadline_changed audit row');
// The status follows the current deadline on every read.
[, $gsDeanList2] = $gsList($gsListPath, $adminAccessToken);
$gsListed2 = array_column($gsDeanList2['classes'] ?? [], null, 'csId');
expect_true(($gsListed2[$gsL1]['deadlineStatus'] ?? 'late') !== 'late', 'Dean list: moving the deadline into the future clears Late');
expect_same('submitted', $gsListed2[$gsL2]['deadlineStatus'] ?? null, 'Dean list: a submission before the new deadline is plain submitted');
expect_same(200, integration_http_json('/api/admin/academic-terms', $superAccessToken, array_merge($gsTermPayload, ['id' => $gsTermId, 'gradeDeadline' => '2099-12-31']))[0], 'Deadline: saving the same date again is accepted');
expect_same($gsDeadlineAudit + 1, $gsAuditCount('grade_deadline_changed'), 'Deadline: an unchanged deadline writes no new audit row');

// ---- 10b. Identity check on Submit (backlog 12.17, GRD-004) ----
$gsIdRows = static fn(int $csId): array => $gsRows("SELECT actor_user_id, event_status, module_code, target_type, target_id, scope_cs_id, description, reason, before_state_json, after_state_json FROM audit_events WHERE action_code = 'identity_check_failed' AND target_id = ? ORDER BY event_id", [(string) $csId]);
$gsMaxNotification = static fn(): int => (int) $gsOne('SELECT COALESCE(MAX(notification_id), 0) FROM notifications');
$gsErr = static fn(array $r): array => [$r[0], $r[1]['code'] ?? null, $gsMessage($r[1])];
$gsMint = static function (int $userId) use ($pdo): string {
    $mintConfig = app_config();
    $pdo->beginTransaction();
    $locked = auth_lock_user_for_session($pdo, $userId);
    $session = auth_create_session($pdo, $locked, '127.0.0.1', 'Grade Submission Integration Test', null, new DateTimeImmutable('+1 hour', new DateTimeZone('UTC')));
    $pdo->commit();
    return auth_issue_access_token($locked, $session, config_key_bytes_at_least($mintConfig['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY'))['token'];
};
$gsStepUp = static fn(int $csId): ?string => (json_decode((string) $gsOne("SELECT after_state_json FROM audit_events WHERE action_code = 'grades_submitted' AND scope_cs_id = ? ORDER BY event_id DESC LIMIT 1", [$csId]), true) ?: [])['stepUp'] ?? null;

// Password account: no value, wrong value, right value.
$gsI1 = $gsMakeClass('I1');
$gsNotesBefore = $gsMaxNotification();
$gsSubmittedBefore = $gsAuditCount('grades_submitted', $gsI1);
expect_same([403, 'PASSWORD_REQUIRED', 'Enter your password to continue.'], $gsErr($gsSubmitWith($gsI1, $gsTokenFa, [])), 'Identity check: submit without a password is 403 PASSWORD_REQUIRED');
expect_same([403, 'PASSWORD_REQUIRED', 'Enter your password to continue.'], $gsErr($gsSubmitWith($gsI1, $gsTokenFa, ['password' => ''])), 'Identity check: an empty password is 403 PASSWORD_REQUIRED');
expect_same(0, count($gsIdRows($gsI1)), 'Identity check: a missing password writes no identity_check_failed row');
$gsWrong = "Wrong-{$gsTag}-Pw9!";
expect_same([403, 'INVALID_PASSWORD', 'Incorrect password.'], $gsErr($gsSubmitWith($gsI1, $gsTokenFa, ['password' => $gsWrong])), 'Identity check: a wrong password is 403 INVALID_PASSWORD');
expect_same(null, $gsColumns($gsI1)['grades_submitted_at'], 'Identity check: a failed submit leaves grades_submitted_at NULL');
expect_same($gsSubmittedBefore, $gsAuditCount('grades_submitted', $gsI1), 'Identity check: a failed submit writes no grades_submitted row');
expect_same($gsNotesBefore, $gsMaxNotification(), 'Identity check: a failed submit creates no notification');
$gsFailRows = $gsIdRows($gsI1);
expect_same(1, count($gsFailRows), 'Identity check: one wrong password writes one identity_check_failed row');
$gsFailRow = $gsFailRows[0] ?? [];
$gsFailAfter = json_decode((string) ($gsFailRow['after_state_json'] ?? ''), true) ?: [];
expect_same(['Failed', 'grading', 'class_section', (string) $gsI1, $gsFa], [$gsFailRow['event_status'] ?? null, $gsFailRow['module_code'] ?? null, $gsFailRow['target_type'] ?? null, $gsFailRow['target_id'] ?? null, (int) ($gsFailRow['actor_user_id'] ?? 0)], 'Identity check: the failed row is Failed, grading, class_section, the class and the actor');
expect_same($gsI1, (int) ($gsFailRow['scope_cs_id'] ?? 0), 'Identity check: the failed row sets scope_cs_id to the class');
expect_same(['action' => 'submit_grades', 'csId' => $gsI1, 'kind' => 'password'], array_intersect_key($gsFailAfter, array_flip(['action', 'csId', 'kind'])), 'Identity check: the failed row records action, csId and kind password');
expect_true(is_string($gsFailAfter['class'] ?? null) && $gsFailAfter['class'] !== '', 'Identity check: the failed row names the class');
expect_true(!str_contains(json_encode($gsFailRow), $gsWrong) && !str_contains(json_encode($gsFailRow), $saPass), 'Identity check: the typed password appears nowhere in the failed row');
expect_same(0, (int) $gsOne("SELECT count(*) FROM audit_events WHERE description LIKE ? OR COALESCE(reason, '') LIKE ? OR COALESCE(after_state_json::text, '') LIKE ? OR COALESCE(before_state_json::text, '') LIKE ?", array_fill(0, 4, '%' . $gsWrong . '%')),'Identity check: no audit row at all carries the typed password');
[$gsRightStatus, $gsRight] = $gsSubmitWith($gsI1, $gsTokenFa, ['password' => $saPass]);
expect_same(200, $gsRightStatus, 'Identity check: the right password submits (' . json_encode($gsRight) . ')');
expect_same('password', $gsStepUp($gsI1), 'Identity check: the grades_submitted row records stepUp password');
expect_same(1, count($gsIdRows($gsI1)), 'Identity check: a right password writes no failed row');
$gsOtherPass = $gsSubmitWith($gsI1, $gsTokenFa, ['password' => $saPass]);
expect_same(409, $gsOtherPass[0], 'Identity check: a second submit is still 409 (refusals come first)');
// Withdraw needs no password.
expect_same(200, $gsWithdraw($gsI1, $gsTokenFa)[0], 'Identity check: withdraw needs no password');

// Authenticator account: password alone is not enough; the current code works once; recovery codes are refused.
$gsMfa = $createMfaFixture($pdo, $config, "gs-mfa-{$gsTag}@bicol-u.edu.ph");
$gsMfaToken = $gsMint($gsMfa['user_id']);
$gsI2 = $gsMakeClass('I2', $gsMfa['user_id']);
$gsI3 = $gsMakeClass('I3', $gsMfa['user_id']);
$gsMfaNotes = $gsMaxNotification();
$gsTotp = static fn(int $offset = 0): string => mfa_compute_totp($gsMfa['secret'], intdiv(time(), 30) + $offset)['code'];
expect_same([403, 'TWO_FACTOR_REQUIRED', 'Enter your current authenticator code to continue.'], $gsErr($gsSubmitWith($gsI2, $gsMfaToken, [])), 'Identity check: a 2FA account without a code is 403 TWO_FACTOR_REQUIRED');
expect_same([403, 'TWO_FACTOR_REQUIRED', 'Enter your current authenticator code to continue.'], $gsErr($gsSubmitWith($gsI2, $gsMfaToken, ['password' => 'GoogleMfaPass1!'])), 'Identity check: a 2FA account sending only its password is 403 TWO_FACTOR_REQUIRED');
expect_same(0, count($gsIdRows($gsI2)), 'Identity check: the 2FA missing-code refusals write no row');
$gsBadCode = $gsTotp(10);
expect_same([403, 'INVALID_TWO_FACTOR_CODE', 'Invalid or already used authenticator code.'], $gsErr($gsSubmitWith($gsI2, $gsMfaToken, ['code' => $gsBadCode])), 'Identity check: a wrong authenticator code is 403 INVALID_TWO_FACTOR_CODE');
expect_same([403, 'INVALID_TWO_FACTOR_CODE', 'Invalid or already used authenticator code.'], $gsErr($gsSubmitWith($gsI2, $gsMfaToken, ['code' => $gsMfa['recovery_code']])), 'Identity check: a recovery code is refused');
expect_same(null, $gsColumns($gsI2)['grades_submitted_at'], 'Identity check: failed 2FA submits leave grades_submitted_at NULL');
expect_same($gsMfaNotes, $gsMaxNotification(), 'Identity check: failed 2FA submits create no notification');
$gsMfaFails = $gsIdRows($gsI2);
expect_same(2, count($gsMfaFails), 'Identity check: each wrong code and recovery code writes one failed row');
$gsMfaAfter = json_decode((string) ($gsMfaFails[0]['after_state_json'] ?? ''), true) ?: [];
expect_same(['action' => 'submit_grades', 'csId' => $gsI2, 'kind' => 'totp'], array_intersect_key($gsMfaAfter, array_flip(['action', 'csId', 'kind'])), 'Identity check: the 2FA failed row records kind totp');
expect_same(['action', 'class', 'csId', 'kind'], (static function (array $a): array { $k = array_keys($a); sort($k); return $k; })($gsMfaAfter), 'Identity check: the failed row holds no typed value, only action, class, csId and kind');
expect_true(!str_contains(json_encode($gsMfaFails[1] ?? []), (string) $gsMfa['recovery_code']), 'Identity check: the typed recovery code appears nowhere in its failed row');
$gsGoodCode = $gsTotp(0); // the current window only (backlog 9.36)
[$gsTotpStatus, $gsTotpBody] = $gsSubmitWith($gsI2, $gsMfaToken, ['code' => $gsGoodCode]);
expect_same(200, $gsTotpStatus, 'Identity check: the current authenticator code submits (' . json_encode($gsTotpBody) . ')');
expect_same('totp', $gsStepUp($gsI2), 'Identity check: the grades_submitted row records stepUp totp');
expect_same([403, 'INVALID_TWO_FACTOR_CODE', 'Invalid or already used authenticator code.'], $gsErr($gsSubmitWith($gsI3, $gsMfaToken, ['code' => $gsGoodCode])), 'Identity check: the same code reused on another class is refused');
expect_same(null, $gsColumns($gsI3)['grades_submitted_at'], 'Identity check: the reused-code submit changed nothing');

// Rate limit: 10 requests carrying a value per user per 5 minutes; missing-value requests do not count.
$gsRl = $saAccount("gs-rl-{$gsTag}@bicol-u.edu.ph", 'faculty', "Gs Limit {$gsLetters}");
$gsRlToken = $gsLogin($gsEmail($gsRl));
$gsRlClass = $gsMakeClass('RL', $gsRl);
for ($gsI = 0; $gsI < 11; $gsI++) {
    expect_same(200, $gsSubmitWith($gsRlClass, $gsRlToken, ['password' => $saPass])[0], "Rate limit: valid submit #{$gsI} is not rate-limited");
    expect_same(200, $gsWithdraw($gsRlClass, $gsRlToken)[0], "Rate limit: withdraw after valid submit #{$gsI}");
}
for ($gsI = 0; $gsI < 3; $gsI++) {
    $gsSubmitWith($gsRlClass, $gsRlToken, []);
}
$gsRlStatuses = [];
for ($gsI = 0; $gsI < 10; $gsI++) {
    $gsRlStatuses[] = $gsErr($gsSubmitWith($gsRlClass, $gsRlToken, ['password' => "Nope-{$gsTag}-{$gsI}"]))[1];
}
expect_same(array_fill(0, 10, 'INVALID_PASSWORD'), $gsRlStatuses, 'Rate limit: ten wrong passwords are all answered INVALID_PASSWORD (missing-value requests did not count)');
expect_same([429, 'RATE_LIMITED', 'Too many attempts. Wait 5 minutes, then try again.'], $gsErr($gsSubmitWith($gsRlClass, $gsRlToken, ['password' => $saPass])), 'Rate limit: the eleventh request with a value is 429 RATE_LIMITED, even with the right password');
expect_same(null, $gsColumns($gsRlClass)['grades_submitted_at'], 'Rate limit: the limited submit changed nothing');
expect_same(10, count($gsIdRows($gsRlClass)), 'Rate limit: the 429 writes no identity_check_failed row');

// ---- 10c. POST /api/auth/identity-check, purpose show_names (backlog 15.2) ----
// Faculty, Dean and Superadmin re-enter their password (or the current authenticator code) to show student names. It shares the
// attempt counter of 10b, audits only a wrong value (module auth, target the user's own account) and changes no data.
$gsShowPath = '/api/auth/identity-check';
$gsShow = static fn(string $token, array $body): array => integration_http_json($gsShowPath, $token, $body + ['purpose' => 'show_names']);
$gsShowRows = static fn(int $userId): array => $gsRows("SELECT actor_user_id, event_status, module_code, target_type, target_id, scope_cs_id, description, reason, before_state_json, after_state_json FROM audit_events WHERE action_code = 'identity_check_failed' AND target_type = 'user_account' AND target_id = ? ORDER BY event_id", [(string) $userId]);
$gsActorEvents = static fn(int $userId): int => (int) $gsOne('SELECT count(*) FROM audit_events WHERE actor_user_id = ?', [$userId]);
$gsMfaOn = static fn(int $userId): bool => (int) $gsOne("SELECT count(*) FROM security_tokens WHERE user_id = ? AND purpose = 'mfa_credential' AND mfa_status = 'enabled' AND revoked_at IS NULL", [$userId]) > 0;
$gsRaw = static function (string $token, ?string $body): array {
    $headers = "Accept: application/json\r\n" . ($body !== null ? "Content-Type: application/json\r\n" : '') . ($token !== '' ? "Authorization: Bearer {$token}\r\n" : '');
    $http = ['method' => 'POST', 'header' => $headers, 'ignore_errors' => true, 'timeout' => 10];
    if ($body !== null) {
        $http['content'] = $body;
    }
    $raw = @file_get_contents('http://127.0.0.1/api/auth/identity-check', false, stream_context_create(['http' => $http]));
    $status = 0;
    foreach ($http_response_header ?? [] as $headerLine) {
        if (preg_match('/^HTTP\/\S+\s+(\d{3})/', $headerLine, $match)) {
            $status = (int) $match[1];
            break;
        }
    }
    return [$status, is_string($raw) ? (json_decode($raw, true) ?: []) : []];
};

// Faculty with a password: right value, missing value, wrong value.
$gsSn = $saAccount("gs-sn-{$gsTag}@bicol-u.edu.ph", 'faculty', "Gs Names {$gsLetters}");
$gsSnToken = $gsLogin($gsEmail($gsSn));
$gsSnEvents = $gsActorEvents($gsSn);
$gsSnRight = $gsShow($gsSnToken, ['password' => $saPass]);
expect_same([200, ['status' => 'ok']], $gsSnRight, 'Show names: the right password is 200 {status: ok}');
expect_same($gsSnEvents, $gsActorEvents($gsSn), 'Show names: a right password writes no audit row at all');
expect_same(0, count($gsShowRows($gsSn)), 'Show names: a right password writes no identity_check_failed row');
expect_same([403, 'PASSWORD_REQUIRED', 'Enter your password to continue.'], $gsErr($gsShow($gsSnToken, [])), 'Show names: no password is 403 PASSWORD_REQUIRED');
expect_same([403, 'PASSWORD_REQUIRED', 'Enter your password to continue.'], $gsErr($gsShow($gsSnToken, ['password' => ''])), 'Show names: an empty password is 403 PASSWORD_REQUIRED');
expect_same(0, count($gsShowRows($gsSn)), 'Show names: a missing password writes no identity_check_failed row');
$gsShowWrong = "Wrong-show-{$gsTag}-Pw9!";
expect_same([403, 'INVALID_PASSWORD', 'Incorrect password.'], $gsErr($gsShow($gsSnToken, ['password' => $gsShowWrong])), 'Show names: a wrong password is 403 INVALID_PASSWORD');
$gsShowFails = $gsShowRows($gsSn);
expect_same(1, count($gsShowFails), 'Show names: one wrong password writes one identity_check_failed row');
$gsShowFail = $gsShowFails[0] ?? [];
expect_same(['Failed', 'auth', 'user_account', (string) $gsSn, $gsSn], [$gsShowFail['event_status'] ?? null, $gsShowFail['module_code'] ?? null, $gsShowFail['target_type'] ?? null, $gsShowFail['target_id'] ?? null, (int) ($gsShowFail['actor_user_id'] ?? 0)], 'Show names: the failed row is Failed, auth, user_account, the user and the actor');
expect_same(['Wrong password when showing student names.', 'Wrong password'], [$gsShowFail['description'] ?? null, $gsShowFail['reason'] ?? null], 'Show names: the failed row description and reason');
expect_same(['action' => 'show_names', 'kind' => 'password'], json_decode((string) ($gsShowFail['after_state_json'] ?? ''), true), 'Show names: the failed row records only action show_names and kind password');
expect_true(array_key_exists('scope_cs_id', $gsShowFail) && $gsShowFail['scope_cs_id'] === null, 'Show names: the failed row has no class scope');
expect_true(array_key_exists('before_state_json', $gsShowFail) && $gsShowFail['before_state_json'] === null, 'Show names: the failed row has no before state');
expect_true(!str_contains(json_encode($gsShowFail), $gsShowWrong) && !str_contains(json_encode($gsShowFail), $saPass), 'Show names: the typed password appears nowhere in the failed row');
expect_same(0, (int) $gsOne("SELECT count(*) FROM audit_events WHERE description LIKE ? OR COALESCE(reason, '') LIKE ? OR COALESCE(after_state_json::text, '') LIKE ? OR COALESCE(before_state_json::text, '') LIKE ?", array_fill(0, 4, '%' . $gsShowWrong . '%')), 'Show names: no audit row at all carries the typed password');
expect_same(200, $gsShow($gsSnToken, ['password' => $saPass])[0], 'Show names: the right password still works after a wrong one');
expect_same(1, count($gsShowRows($gsSn)), 'Show names: a right password after a wrong one adds no row');
// Request shape.
expect_same([400, 'Request body required.'], [$gsRaw($gsSnToken, null)[0], $gsRaw($gsSnToken, null)[1]['message'] ?? null], 'Show names: no body is 400 "Request body required."');
expect_same(400, integration_http_json($gsShowPath, $gsSnToken, ['password' => $saPass])[0], 'Show names: no purpose is 400');
expect_same(400, integration_http_json($gsShowPath, $gsSnToken, ['purpose' => 'submit_grades', 'password' => $saPass])[0], 'Show names: another purpose is 400');
expect_same(400, integration_http_json($gsShowPath, $gsSnToken, ['purpose' => 'SHOW_NAMES', 'password' => $saPass])[0], 'Show names: the purpose is matched exactly');
expect_same(1, count($gsShowRows($gsSn)), 'Show names: the 400 refusals write no row');

// Roles and tokens.
$gsStudentToken = (string) (integration_http_json('/api/auth/login', '', ['email' => 'student@bicol-u.edu.ph', 'password' => $demoPasswords['student@bicol-u.edu.ph']])[1]['access_token'] ?? '');
expect_true($gsStudentToken !== '', 'Show names setup: the seeded Student signs in');
expect_same(403, $gsShow($gsStudentToken, ['password' => $demoPasswords['student@bicol-u.edu.ph']])[0], 'Show names: a Student is 403');
expect_same(403, $gsShow($gsTokenSecretary, ['password' => $saPass])[0], 'Show names: a Class Secretary is 403');
expect_same(401, $gsShow('', ['password' => $saPass])[0], 'Show names: no token is 401');
expect_same(401, $gsShow('not-a-real-token', ['password' => $saPass])[0], 'Show names: a bad token is 401');
expect_same(0, (int) $gsOne("SELECT count(*) FROM audit_events WHERE action_code = 'identity_check_failed' AND actor_user_id IN (SELECT user_id FROM user_accounts WHERE login_email = 'student@bicol-u.edu.ph') AND target_type = 'user_account'"), 'Show names: the refused roles write no identity_check_failed row');

// Dean and Superadmin.
$gsDeanId = (int) $gsOne("SELECT user_id FROM user_accounts WHERE login_email = 'admin@bicol-u.edu.ph'");
if ($gsMfaOn($gsDeanId)) {
    echo "SKIP: Show names for the Dean (the Dean has an authenticator in this database)\n";
} else {
    $gsDeanEvents = $gsActorEvents($gsDeanId);
    expect_same([200, ['status' => 'ok']], $gsShow($adminAccessToken, ['password' => $gsDeanPass]), 'Show names: the Dean with the right password is 200');
    expect_same($gsDeanEvents, $gsActorEvents($gsDeanId), 'Show names: the Dean right password writes no audit row');
}
if ($gsMfaOn($superUserId)) {
    $gsSuperRowsBefore = count($gsShowRows($superUserId));
    // 2FA is required for the Superadmin: the value is the current authenticator code, never the password.
    expect_same([403, 'TWO_FACTOR_REQUIRED', 'Enter your current authenticator code to continue.'], $gsErr($gsShow($superAccessToken, [])), 'Show names: the Superadmin without a code is 403 TWO_FACTOR_REQUIRED');
    expect_same($gsSuperRowsBefore, count($gsShowRows($superUserId)), 'Show names: the missing-code refusal writes no row');
    $gsSuperSecret = null;
    try {
        $gsSuperStmt = $pdo->prepare("SELECT ciphertext, nonce, auth_tag FROM security_tokens WHERE user_id = ? AND purpose = 'mfa_credential' AND mfa_status = 'enabled' AND revoked_at IS NULL");
        $gsSuperStmt->execute([$superUserId]);
        $gsSuperToken = $gsSuperStmt->fetch(PDO::FETCH_ASSOC);
        $gsSuperSecret = mfa_decrypt_secret(pdo_binary_value($gsSuperToken['ciphertext']), pdo_binary_value($gsSuperToken['nonce']), pdo_binary_value($gsSuperToken['auth_tag']), config_key_bytes_exact(app_config()['mfa']['encryption_key_b64'], 32, 'MFA_ENCRYPTION_KEY'));
    } catch (Throwable) {
        echo "SKIP: Show names with the Superadmin authenticator code (the stored secret cannot be read with this key)\n";
    }
    $gsSuperBad = $gsSuperSecret !== null ? mfa_compute_totp($gsSuperSecret, intdiv(time(), 30) + 10)['code'] : '000000';
    expect_same([403, 'INVALID_TWO_FACTOR_CODE', 'Invalid or already used authenticator code.'], $gsErr($gsShow($superAccessToken, ['code' => $gsSuperBad])), 'Show names: the Superadmin with a wrong code is 403 INVALID_TWO_FACTOR_CODE');
    $gsSuperRows = $gsShowRows($superUserId);
    expect_same($gsSuperRowsBefore + 1, count($gsSuperRows), 'Show names: a wrong Superadmin code writes one row');
    $gsSuperLast = $gsSuperRows[count($gsSuperRows) - 1] ?? [];
    expect_same(['Wrong authenticator code when showing student names.', 'Wrong authenticator code', ['action' => 'show_names', 'kind' => 'totp']], [$gsSuperLast['description'] ?? null, $gsSuperLast['reason'] ?? null, json_decode((string) ($gsSuperLast['after_state_json'] ?? ''), true)], 'Show names: the Superadmin failed row records kind totp');
    if ($gsSuperSecret !== null) {
        $gsSuperEvents = $gsActorEvents($superUserId);
        expect_same([200, ['status' => 'ok']], $gsShow($superAccessToken, ['code' => mfa_compute_totp($gsSuperSecret, intdiv(time(), 30))['code']]), 'Show names: the Superadmin with the current code is 200');
        expect_same($gsSuperEvents, $gsActorEvents($superUserId), 'Show names: the Superadmin right code writes no audit row');
    }
} elseif (password_verify('Superadmin123!', (string) $gsOne('SELECT password_hash FROM user_accounts WHERE user_id = ?', [$superUserId]))) {
    $gsSuperEvents = $gsActorEvents($superUserId);
    expect_same([200, ['status' => 'ok']], $gsShow($superAccessToken, ['password' => 'Superadmin123!']), 'Show names: the Superadmin without 2FA and the right password is 200');
    expect_same($gsSuperEvents, $gsActorEvents($superUserId), 'Show names: the Superadmin right password writes no audit row');
} else {
    echo "SKIP: Show names for the Superadmin (no authenticator and no known password in this database)\n";
}

// Authenticator account: the value is the current code; password alone and recovery codes are refused.
$gsShowMfa = $createMfaFixture($pdo, $config, "gs-shmfa-{$gsTag}@bicol-u.edu.ph");
$gsShowMfaToken = $gsMint($gsShowMfa['user_id']);
$gsShowTotp = static fn(int $offset = 0): string => mfa_compute_totp($gsShowMfa['secret'], intdiv(time(), 30) + $offset)['code'];
expect_same([403, 'TWO_FACTOR_REQUIRED', 'Enter your current authenticator code to continue.'], $gsErr($gsShow($gsShowMfaToken, [])), 'Show names: a 2FA account without a code is 403 TWO_FACTOR_REQUIRED');
expect_same([403, 'TWO_FACTOR_REQUIRED', 'Enter your current authenticator code to continue.'], $gsErr($gsShow($gsShowMfaToken, ['password' => 'GoogleMfaPass1!'])), 'Show names: a 2FA account sending only its password is 403 TWO_FACTOR_REQUIRED');
expect_same(0, count($gsShowRows($gsShowMfa['user_id'])), 'Show names: the 2FA missing-code refusals write no row');
expect_same([403, 'INVALID_TWO_FACTOR_CODE', 'Invalid or already used authenticator code.'], $gsErr($gsShow($gsShowMfaToken, ['code' => $gsShowTotp(10)])), 'Show names: a wrong authenticator code is 403 INVALID_TWO_FACTOR_CODE');
expect_same([403, 'INVALID_TWO_FACTOR_CODE', 'Invalid or already used authenticator code.'], $gsErr($gsShow($gsShowMfaToken, ['code' => $gsShowMfa['recovery_code']])), 'Show names: a recovery code is refused');
$gsShowMfaRows = $gsShowRows($gsShowMfa['user_id']);
expect_same(2, count($gsShowMfaRows), 'Show names: each wrong code and recovery code writes one row');
expect_same(['Wrong authenticator code when showing student names.', 'Wrong authenticator code', ['action' => 'show_names', 'kind' => 'totp']], [$gsShowMfaRows[0]['description'] ?? null, $gsShowMfaRows[0]['reason'] ?? null, json_decode((string) ($gsShowMfaRows[0]['after_state_json'] ?? ''), true)], 'Show names: the 2FA failed row records kind totp and the authenticator wording');
expect_true(!str_contains(json_encode($gsShowMfaRows[1] ?? []), (string) $gsShowMfa['recovery_code']) && !str_contains(json_encode($gsShowMfaRows[0] ?? []), $gsShowTotp(10)), 'Show names: the typed codes appear nowhere in the failed rows');
$gsShowMfaEvents = $gsActorEvents($gsShowMfa['user_id']);
expect_same([200, ['status' => 'ok']], $gsShow($gsShowMfaToken, ['code' => $gsShowTotp(0)]), 'Show names: the current authenticator code is 200');
expect_same($gsShowMfaEvents, $gsActorEvents($gsShowMfa['user_id']), 'Show names: a right code writes no audit row');

// Shared counter: 10 wrong values per user per 5 minutes across Submit grades, Approve grade change and Show names (a throwaway user per direction).
$gsShA = $saAccount("gs-sha-{$gsTag}@bicol-u.edu.ph", 'faculty', "Gs ShareA {$gsLetters}");
$gsShAToken = $gsLogin($gsEmail($gsShA));
$gsShAClass = $gsMakeClass('SHA', $gsShA);
for ($gsI = 0; $gsI < 10; $gsI++) {
    expect_same('INVALID_PASSWORD', $gsErr($gsShow($gsShAToken, ['password' => "Nope-sha-{$gsTag}-{$gsI}"]))[1], "Show names: wrong attempt #{$gsI} is INVALID_PASSWORD");
}
expect_same([429, 'RATE_LIMITED', 'Too many attempts. Wait 5 minutes, then try again.'], $gsErr($gsShow($gsShAToken, ['password' => $saPass])), 'Show names: the eleventh request is 429 RATE_LIMITED, even with the right password');
expect_same([429, 'RATE_LIMITED', 'Too many attempts. Wait 5 minutes, then try again.'], $gsErr($gsSubmitWith($gsShAClass, $gsShAToken, ['password' => $saPass])), 'Show names: ten wrong attempts also block Submit grades (shared counter)');
expect_same(null, $gsColumns($gsShAClass)['grades_submitted_at'], 'Show names: the blocked submit changed nothing');
expect_same(10, count($gsShowRows($gsShA)), 'Show names: the 429 writes no row (ten wrong attempts, ten rows)');
expect_same(0, count($gsIdRows($gsShAClass)), 'Show names: show_names rows are not written against a class');
$gsShB = $saAccount("gs-shb-{$gsTag}@bicol-u.edu.ph", 'faculty', "Gs ShareB {$gsLetters}");
$gsShBToken = $gsLogin($gsEmail($gsShB));
$gsShBClass = $gsMakeClass('SHB', $gsShB);
for ($gsI = 0; $gsI < 10; $gsI++) {
    expect_same('INVALID_PASSWORD', $gsErr($gsSubmitWith($gsShBClass, $gsShBToken, ['password' => "Nope-shb-{$gsTag}-{$gsI}"]))[1], "Show names: wrong Submit attempt #{$gsI} is INVALID_PASSWORD");
}
expect_same([429, 'RATE_LIMITED', 'Too many attempts. Wait 5 minutes, then try again.'], $gsErr($gsShow($gsShBToken, ['password' => $saPass])), 'Show names: ten wrong Submit attempts also block Show names (shared counter)');
expect_same(0, count($gsShowRows($gsShB)), 'Show names: the blocked request writes no row');
// A missing value does not count toward the limit.
$gsShC = $saAccount("gs-shc-{$gsTag}@bicol-u.edu.ph", 'faculty', "Gs ShareC {$gsLetters}");
$gsShCToken = $gsLogin($gsEmail($gsShC));
for ($gsI = 0; $gsI < 12; $gsI++) {
    $gsShow($gsShCToken, []);
}
expect_same(200, $gsShow($gsShCToken, ['password' => $saPass])[0], 'Show names: requests with no value do not count toward the limit');

// ---- 11. Fallback when academic_terms has no row for the current term (9.30) ----
$gsFbClass = $gsMakeClass('FB');
$pdo->prepare('UPDATE class_sections SET term_end_date = ? WHERE cs_id = ?')->execute(['2026-11-20', $gsFbClass]);
$gsClassInsert->execute(["GS-FB2-{$gsTag}", $gsCourse, $gsFa, '2ND', $gsYear, 'Active']);
$gsFbFuture2nd = (int) $gsClassInsert->fetchColumn();
$gsFutureStart = (new DateTimeImmutable('now', $sessionLocalTimezone))->modify('+30 days')->format('Y-m-d');
$gsFutureEnd = (new DateTimeImmutable('now', $sessionLocalTimezone))->modify('+150 days')->format('Y-m-d');
$pdo->prepare('UPDATE class_sections SET term_start_date = ?, term_end_date = ? WHERE cs_id = ?')->execute([$gsFutureStart, $gsFutureEnd, $gsFbFuture2nd]);
$gsFbLatePast = $gsMakeClass('FBLP', null, '2018-2019');
$pdo->prepare('UPDATE class_sections SET term_end_date = ? WHERE cs_id = ?')->execute(['2018-12-31', $gsFbLatePast]);
$pdo->prepare('UPDATE class_sections SET term_end_date = ? WHERE cs_id = ?')->execute(['2019-12-31', $gsL1]);
$gsBioBackup = $gsRows('SELECT profile_id, reference_term_id FROM biometric_profiles WHERE reference_term_id IS NOT NULL');
$gsTermsBackup = $gsRows('SELECT * FROM academic_terms');
try {
    $pdo->exec('UPDATE biometric_profiles SET reference_term_id = NULL WHERE reference_term_id IS NOT NULL');
    // Only past-year term $gsTermId (grade_deadline = 2099-12-31) remains; current term is missing.
    $pdo->prepare('DELETE FROM academic_terms WHERE id <> ?')->execute([$gsTermId]);
    [$gsPartialStatus, $gsPartialList] = $gsList('', $adminAccessToken);
    expect_same(200, $gsPartialStatus, 'Dean list fallback: 200 when current term is missing from academic_terms');
    expect_same(0, (int) ($gsPartialList['term']['id'] ?? -1), 'Dean list fallback: term id is 0');
    expect_same($gsYear, $gsPartialList['term']['schoolYear'] ?? null, 'Dean list fallback: schoolYear is current school year');
    expect_same('1ST', $gsPartialList['term']['semester'] ?? null, 'Dean list fallback: future 2ND class does not shadow active 1ST term');
    $gsPartialRows = array_column($gsPartialList['classes'] ?? [], null, 'csId');
    expect_true(!isset($gsPartialRows[$gsFbFuture2nd]), 'Dean list fallback: future 2ND class is excluded from 1ST term list');
    $gsLateWithPastTerm = (int) ($gsPartialList['lateFromEarlierTerms'] ?? -1);
    expect_true($gsLateWithPastTerm >= 1, 'Dean list fallback: earlier-term class without academic_terms row counts in lateFromEarlierTerms while $gsL1 keeps its 2099 deadline');

    // Completely empty academic_terms: $gsL1 also falls back to its 2019-12-31 term_end_date (+14d) and joins lateFromEarlierTerms.
    $pdo->exec('DELETE FROM academic_terms');
    [$gsFallbackStatus, $gsFallbackList] = $gsList('', $adminAccessToken);
    expect_same(200, $gsFallbackStatus, 'Dean list fallback: 200 when academic_terms is empty');
    expect_same(0, (int) ($gsFallbackList['term']['id'] ?? -1), 'Dean list fallback: term id is 0 when academic_terms is empty');
    expect_same($gsYear, $gsFallbackList['term']['schoolYear'] ?? null, 'Dean list fallback: schoolYear is current school year');
    expect_same('1ST', $gsFallbackList['term']['semester'] ?? null, 'Dean list fallback: semester is derived from active classes');
    $gsFallbackRows = array_column($gsFallbackList['classes'] ?? [], null, 'csId');
    expect_true(isset($gsFallbackRows[$gsFbClass]), 'Dean list fallback: class is listed when academic_terms is empty');
    expect_same('2026-12-04', $gsFallbackRows[$gsFbClass]['deadline'] ?? null, 'Dean list fallback: deadline uses class term_end_date + 14 days');
    expect_true(isset($gsFallbackRows[$gsG1]), 'Dean list fallback: G1 without term_end_date is also listed');
    expect_true(array_key_exists('deadline', $gsFallbackRows[$gsG1]) && $gsFallbackRows[$gsG1]['deadline'] === null, 'Dean list fallback: G1 without term_end_date has null deadline');
    expect_true(!isset($gsFallbackRows[$gsFbFuture2nd]), 'Dean list fallback: future 2ND class stays excluded when academic_terms is empty');
    expect_same($gsLateWithPastTerm + 1, (int) ($gsFallbackList['lateFromEarlierTerms'] ?? -1), 'Dean list fallback: lateFromEarlierTerms counts unsubmitted past-due earlier-term classes when academic_terms is empty');
    [$gsFbCourseStatus, $gsFbCourseList] = $gsList('?courseId=' . $gsCourse, $adminAccessToken);
    expect_true(isset(array_column($gsFbCourseList['classes'] ?? [], null, 'csId')[$gsFbClass]), 'Dean list fallback: courseId filter works');
    [$gsFbOtherStatus, $gsFbOtherList] = $gsList('?courseId=999999', $adminAccessToken);
    expect_same([], $gsFbOtherList['classes'] ?? ['not-empty'], 'Dean list fallback: non-matching courseId returns empty classes');
} finally {
    $pdo->prepare('UPDATE class_sections SET term_end_date = NULL WHERE cs_id = ?')->execute([$gsL1]);
    $pdo->prepare('DELETE FROM class_sections WHERE cs_id IN (?, ?)')->execute([$gsFbFuture2nd, $gsFbLatePast]);
    foreach ($gsTermsBackup as $t) {
        $pdo->prepare('INSERT INTO academic_terms (id, school_year, semester, start_date, end_date, created_by_user_id, updated_by_user_id, created_at, updated_at, grade_deadline) OVERRIDING SYSTEM VALUE VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$t['id'], $t['school_year'], $t['semester'], $t['start_date'], $t['end_date'], $t['created_by_user_id'], $t['updated_by_user_id'], $t['created_at'], $t['updated_at'], $t['grade_deadline']]);
    }
    if ($gsTermsBackup !== []) {
        $pdo->exec("SELECT setval(pg_get_serial_sequence('academic_terms', 'id'), COALESCE((SELECT MAX(id) FROM academic_terms), 1))");
    }
    foreach ($gsBioBackup as $b) {
        $pdo->prepare('UPDATE biometric_profiles SET reference_term_id = ? WHERE profile_id = ?')->execute([$b['reference_term_id'], $b['profile_id']]);
    }
}
