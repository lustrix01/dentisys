<?php

declare(strict_types=1);

if (!function_exists('sanitize_for_log')) {
    function sanitize_for_log(\Throwable $e): string
    {
        return get_class($e) . ' [' . ($e->getCode() > 0 ? $e->getCode() : 0) . ']';
    }
}

// Sends a Dean invitation email and records it in email_outbox (Email History).
// An outbox failure never blocks the invitation itself.
function faculty_invitation_send_recorded(PDO $pdo, array $config, int $senderId, string $email, string $name, string $subject, string $type, string $body, int $invitationUserId): bool
{
    $emailId = 0;
    try {
        $insert = $pdo->prepare(
            "INSERT INTO email_outbox
             (sender_user_id, recipient_email, recipient_name, subject, email_type, message_body, status, operation_uuid, action_uuid, invitation_user_id)
             VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?) RETURNING email_id"
        );
        $insert->execute([$senderId, mb_strtolower($email), $name, $subject, $type, $body, uuid_v4_string(), uuid_v4_string(), $invitationUserId]);
        $emailId = (int) $insert->fetchColumn();
    } catch (Throwable $e) {
        error_log('Faculty invitation outbox write error: ' . sanitize_for_log($e));
    }
    $sent = send_email($email, $subject, $body, $config, true);
    if ($emailId > 0) {
        try {
            if ($sent && !email_reaches_recipient($email, $config)) {
                $status = 'Suppressed';
                $failure = 'Custom e-mail mode: the recipient is not on the allowlist; delivered to Mailpit only.';
            } else {
                $status = $sent ? 'Sent' : 'Failed';
                $failure = $sent ? null : 'SMTP delivery failed or is not configured.';
            }
            $sentAt = $status === 'Sent' ? (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d H:i:s.u') : null;
            $pdo->prepare('UPDATE email_outbox SET status = ?, sent_at = ?, failure_reason = ? WHERE email_id = ?')
                ->execute([$status, $sentAt, $failure, $emailId]);
        } catch (Throwable $e) {
            error_log('Faculty invitation outbox update error: ' . sanitize_for_log($e));
        }
    }
    return $sent;
}

function faculty_invitation_token(): string
{
    return base64url_encode(random_bytes(32));
}

function faculty_invitation_token_row(PDO $pdo, string $token): ?array
{
    if (!preg_match('/^[A-Za-z0-9_-]{43}$/', $token)) {
        return null;
    }
    $digest = hash('sha256', $token, true);
    $stmt = $pdo->prepare(
        "SELECT t.token_id, t.user_id, t.expires_at, t.used_at, t.revoked_at,
                ua.login_email, ua.display_name, ua.role, ua.status,
                pi.name_prefix AS canonical_name_prefix,
                pi.first_name AS canonical_first_name,
                pi.middle_name AS canonical_middle_name,
                pi.last_name AS canonical_last_name,
                pi.name_suffix AS canonical_name_suffix
           FROM security_tokens t
           JOIN user_accounts ua ON ua.user_id = t.user_id
           JOIN person_identities pi ON pi.person_id = ua.person_id
          WHERE t.purpose = 'faculty_invitation' AND t.token_digest = ?
          LIMIT 1"
    );
    pdo_bind_binary($stmt, 1, $digest);
    $stmt->execute();
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    return $row === false ? null : $row;
}

function faculty_invitation_row_is_live(array $row): bool
{
    // Faculty invitations, plus the first Dean invitation (REG-010) and the
    // Superadmin's (D19), which use the same token purpose and acceptance flow.
    return in_array($row['role'], ['faculty', 'admin', 'superadmin'], true)
        && $row['status'] === 'Pending Activation'
        && $row['used_at'] === null
        && $row['revoked_at'] === null
        && isset($row['expires_at'])
        && new DateTimeImmutable((string) $row['expires_at'], new DateTimeZone('UTC')) > new DateTimeImmutable('now', new DateTimeZone('UTC'));
}

function faculty_invitation_name_from_payload(array $data): string
{
    return faculty_invitation_name_parts_from_payload($data)['displayName'];
}

function faculty_invitation_name_parts_from_payload(array $data): array
{
    $structured = array_key_exists('firstName', $data)
        || array_key_exists('middleName', $data)
        || array_key_exists('lastName', $data)
        || array_key_exists('prefix', $data)
        || array_key_exists('suffix', $data);
    if (!$structured) {
        throw new ValidationException([
            ['field' => 'firstName', 'message' => 'Provide separate firstName, middleName, and lastName fields; combined names are not split automatically.'],
        ]);
    }

    $first = validate_person_name($data, 'firstName', 2, 100);
    $last = validate_person_name($data, 'lastName', 2, 100);
    $middle = validate_optional_person_name($data, 'middleName', 1, 100);
    $prefix = validate_optional_name_affix($data, 'prefix');
    $suffix = validate_optional_name_affix($data, 'suffix');
    return [
        'displayName' => normalize_person_name(trim(implode(' ', array_filter(
            [$prefix, $first, $middle, $last, $suffix],
            static fn(mixed $part): bool => $part !== null && trim((string) $part) !== ''
        )))),
        'structured' => true,
        'prefix' => $prefix,
        'firstName' => $first,
        'middleName' => $middle,
        'lastName' => $last,
        'suffix' => $suffix,
    ];
}

function handle_admin_faculty_invitations_list(): void
{
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        admin_verify_auth($pdo, $config);
        $stmt = $pdo->query(
            "SELECT ua.user_id, ua.login_email, ua.display_name, ua.status,
                    pi.name_prefix AS canonical_name_prefix,
                    pi.first_name AS canonical_first_name,
                    pi.middle_name AS canonical_middle_name,
                    pi.last_name AS canonical_last_name,
                    pi.name_suffix AS canonical_name_suffix,
                    latest.issued_at, latest.expires_at,
                    latest.used_at, latest.revoked_at
               FROM user_accounts ua
               JOIN person_identities pi ON pi.person_id = ua.person_id
               LEFT JOIN LATERAL (
                   SELECT issued_at, expires_at, used_at, revoked_at
                     FROM security_tokens
                    WHERE purpose = 'faculty_invitation' AND user_id = ua.user_id
                    ORDER BY issued_at DESC, token_id DESC
                    LIMIT 1
               ) latest ON TRUE
              WHERE ua.role = 'faculty'
              ORDER BY ua.created_at DESC, ua.user_id DESC"
        );
        $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
        $invitations = array_map(static function (array $row) use ($now): array {
            if ($row['used_at'] !== null && $row['status'] === 'Active') {
                $status = 'Accepted';
            } elseif ($row['revoked_at'] !== null) {
                $status = 'Revoked';
            } elseif ($row['expires_at'] !== null && new DateTimeImmutable((string) $row['expires_at'], new DateTimeZone('UTC')) <= $now) {
                $status = 'Expired';
            } elseif ($row['issued_at'] !== null) {
                $status = 'Pending';
            } elseif ($row['status'] === 'Active') {
                $status = 'Active';
            } else {
                $status = 'Not invited';
            }
            return [
                'id' => (string) $row['user_id'],
                'name' => account_identity_display_name([
                    'canonical_name_prefix' => $row['canonical_name_prefix'] ?? null,
                    'canonical_first_name' => $row['canonical_first_name'] ?? null,
                    'canonical_middle_name' => $row['canonical_middle_name'] ?? null,
                    'canonical_last_name' => $row['canonical_last_name'] ?? null,
                    'canonical_name_suffix' => $row['canonical_name_suffix'] ?? null,
                    'display_name' => $row['display_name'] ?? null,
                ]),
                'prefix' => $row['canonical_name_prefix'],
                'firstName' => $row['canonical_first_name'],
                'middleName' => $row['canonical_middle_name'],
                'lastName' => $row['canonical_last_name'],
                'suffix' => $row['canonical_name_suffix'],
                'email' => (string) $row['login_email'],
                'invitedAt' => $row['issued_at'] !== null ? audit_manila_iso((string) $row['issued_at']) : null,
                'expiresAt' => $row['expires_at'] !== null ? audit_manila_iso((string) $row['expires_at']) : null,
                'status' => $status,
            ];
        }, $stmt->fetchAll(PDO::FETCH_ASSOC));
        json_response(['status' => 'ok', 'invitations' => $invitations], 200);
    } catch (AuthException | ChallengeException | \RuntimeException $e) {
        auth_error_response('Authentication required.', 401);
    } catch (Throwable $e) {
        error_log('Faculty invitation list error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

/**
 * REG-010: on a database with no Dean/Admin account, invite the first Dean
 * named in deployment configuration (FIRST_DEAN_* in .env). The Dean accepts
 * through the normal invitation flow. Runs inside the caller's transaction;
 * the caller sends the returned link after commit.
 *
 * Actions: not_configured, skipped (an active Dean exists, or a pending Dean
 * account belongs to another email), pending (a live invitation exists), or
 * invited (a new invitation token was issued).
 *
 * @param array{email?: ?string, prefix?: ?string, firstName?: ?string, middleName?: ?string, lastName?: ?string, suffix?: ?string} $settings
 */
function first_dean_invitation_issue(PDO $pdo, array $config, array $settings, array $context): array
{
    $email = trim((string) ($settings['email'] ?? ''));
    if ($email === '') {
        return ['action' => 'not_configured', 'message' => 'FIRST_DEAN_EMAIL is not set; no Dean invitation was created.'];
    }
    $pdo->query("SELECT pg_advisory_xact_lock(hashtext('dentisys_first_dean'))");
    $admins = $pdo->query(
        "SELECT user_id, login_email, status FROM user_accounts WHERE role = 'admin' ORDER BY user_id FOR UPDATE"
    )->fetchAll(PDO::FETCH_ASSOC);
    foreach ($admins as $admin) {
        if ($admin['status'] !== 'Pending Activation') {
            return ['action' => 'skipped', 'message' => 'A Dean account already exists; FIRST_DEAN_* is ignored.'];
        }
    }

    // Unset name parts are omitted: the validators reject present-but-null fields.
    $nameParts = faculty_invitation_name_parts_from_payload(array_filter([
        'prefix' => $settings['prefix'] ?? null,
        'firstName' => $settings['firstName'] ?? null,
        'middleName' => $settings['middleName'] ?? null,
        'lastName' => $settings['lastName'] ?? null,
        'suffix' => $settings['suffix'] ?? null,
    ], static fn(?string $value): bool => $value !== null && trim($value) !== ''));
    $name = $nameParts['displayName'];
    $email = validate_institutional_email($email);
    $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
    $nowSql = $now->format('Y-m-d H:i:s.u');

    if ($admins !== []) {
        // Only a pending first-Dean account exists (its invitation was not accepted).
        $pending = null;
        foreach ($admins as $admin) {
            if (strcasecmp(trim((string) $admin['login_email']), $email) === 0) {
                $pending = $admin;
            }
        }
        if ($pending === null) {
            return ['action' => 'skipped', 'message' => 'A pending Dean account exists for another email; FIRST_DEAN_* is ignored.'];
        }
        $userId = (int) $pending['user_id'];
        $liveStmt = $pdo->prepare(
            "SELECT 1 FROM security_tokens
              WHERE purpose = 'faculty_invitation' AND user_id = ?
                AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?"
        );
        $liveStmt->execute([$userId, $nowSql]);
        if ($liveStmt->fetchColumn() !== false) {
            return ['action' => 'pending', 'message' => "The first Dean invitation for {$email} is still pending."];
        }
    } else {
        $accountStmt = $pdo->prepare('SELECT 1 FROM user_accounts WHERE lower(login_email) = lower(?)');
        $accountStmt->execute([$email]);
        $studentStmt = $pdo->prepare('SELECT 1 FROM students WHERE lower(bu_email) = lower(?)');
        $studentStmt->execute([$email]);
        if ($accountStmt->fetchColumn() !== false || $studentStmt->fetchColumn() !== false) {
            // REG-008: one identity kind per person.
            throw new DomainException("{$email} already belongs to another DentiSYS identity and cannot be invited as the Dean.");
        }
        $insert = $pdo->prepare(
            "INSERT INTO user_accounts
                (login_email, password_hash, role, display_name, name_prefix, first_name, middle_name, last_name, name_suffix,
                 title, status, created_at, updated_at, approved_at, rejected_at, google_subject)
             VALUES (?, ?, 'admin', ?, ?, ?, ?, ?, ?, 'Dean', 'Pending Activation', ?, ?, ?, NULL, NULL)
             RETURNING user_id"
        );
        $insert->execute([
            $email, password_hash(faculty_invitation_token(), PASSWORD_DEFAULT), $name,
            $nameParts['prefix'], $nameParts['firstName'], $nameParts['middleName'],
            $nameParts['lastName'], $nameParts['suffix'], $nowSql, $nowSql, $nowSql,
        ]);
        $userId = (int) $insert->fetchColumn();
    }

    $revoke = $pdo->prepare(
        "UPDATE security_tokens
            SET revoked_at = ?, revocation_reason = 'Replaced by a new first Dean invitation'
          WHERE purpose = 'faculty_invitation' AND user_id = ?
            AND used_at IS NULL AND revoked_at IS NULL"
    );
    $revoke->execute([$nowSql, $userId]);
    $token = faculty_invitation_token();
    $insertToken = $pdo->prepare(
        "INSERT INTO security_tokens (purpose, user_id, token_digest, issued_at, expires_at)
         VALUES ('faculty_invitation', ?, ?, ?, ?) RETURNING token_id"
    );
    $insertToken->bindValue(1, $userId, PDO::PARAM_INT);
    pdo_bind_binary($insertToken, 2, hash('sha256', $token, true));
    $insertToken->bindValue(3, $nowSql, PDO::PARAM_STR);
    $insertToken->bindValue(4, $now->add(new DateInterval('P7D'))->format('Y-m-d H:i:s.u'), PDO::PARAM_STR);
    $insertToken->execute();
    $tokenId = (int) $insertToken->fetchColumn();

    audit_record_action(
        $pdo, $config,
        ['user_id' => null, 'login_email' => null, 'role' => 'system', 'display_name' => 'First Dean bootstrap', 'session_id' => null],
        'admin', 'first_dean_invited', 'security_token', (string) $tokenId,
        "First Dean invitation issued from deployment configuration for {$name} ({$email}).",
        ['context' => $context]
    );
    return ['action' => 'invited', 'message' => "First Dean invitation issued for {$email}.", 'userId' => $userId,
            'email' => $email, 'name' => $name, 'token' => $token, 'tokenId' => $tokenId];
}

/**
 * D3/D19: create the one Superadmin as Pending Activation with a faculty_invitation token (7 days), or reissue the link while
 * it is still pending. Called by bin/account-admin.php create-superadmin inside its transaction; the script sends the link
 * after commit. Refused (DomainException) when an Active Superadmin exists, or the email is used, retired or not institutional.
 *
 * @param array{email: string, prefix?: ?string, firstName?: ?string, middleName?: ?string, lastName?: ?string, suffix?: ?string} $input
 */
function superadmin_invitation_issue(PDO $pdo, array $config, array $input, string $reason, array $actor, array $context): array
{
    $pdo->query("SELECT pg_advisory_xact_lock(hashtext('dentisys_superadmin'))");
    $existing = $pdo->query("SELECT user_id, login_email, status FROM user_accounts WHERE role = 'superadmin' FOR UPDATE")->fetch(PDO::FETCH_ASSOC);
    if ($existing !== false && $existing['status'] !== 'Pending Activation') {
        throw new DomainException('An Associate Dean account already exists. Use move-email to give the job to another person.');
    }
    $nameParts = faculty_invitation_name_parts_from_payload(array_filter([
        'prefix' => $input['prefix'] ?? null,
        'firstName' => $input['firstName'] ?? null,
        'middleName' => $input['middleName'] ?? null,
        'lastName' => $input['lastName'] ?? null,
        'suffix' => $input['suffix'] ?? null,
    ], static fn(?string $value): bool => $value !== null && trim($value) !== ''));
    $name = $nameParts['displayName'];
    $email = validate_institutional_email((string) $input['email']);
    $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
    $nowSql = $now->format('Y-m-d H:i:s.u');

    $sameEmail = $existing !== false && strcasecmp(trim((string) $existing['login_email']), $email) === 0;
    if (!$sameEmail) {
        if (email_is_retired($pdo, $email)) {
            throw new DomainException("{$email} was retired and cannot be used again.");
        }
        $accountStmt = $pdo->prepare('SELECT 1 FROM user_accounts WHERE lower(login_email) = lower(?)');
        $accountStmt->execute([$email]);
        $studentStmt = $pdo->prepare('SELECT 1 FROM students WHERE lower(bu_email) = lower(?)');
        $studentStmt->execute([$email]);
        if ($accountStmt->fetchColumn() !== false || $studentStmt->fetchColumn() !== false) {
            throw new DomainException("{$email} already belongs to another DentiSYS identity and cannot be the Associate Dean.");
        }
    }
    if ($existing !== false) {
        // Still pending: a rerun sends a new link, and a corrected email replaces a mistyped one (the old link is revoked below).
        $userId = (int) $existing['user_id'];
        if (!$sameEmail) {
            $pdo->prepare('UPDATE user_accounts SET login_email = ?, updated_at = ? WHERE user_id = ?')->execute([$email, $nowSql, $userId]);
        }
    } else {
        $insert = $pdo->prepare(
            "INSERT INTO user_accounts
                (login_email, password_hash, role, display_name, name_prefix, first_name, middle_name, last_name, name_suffix,
                 title, status, created_at, updated_at, approved_at, rejected_at, google_subject)
             VALUES (?, ?, 'superadmin', ?, ?, ?, ?, ?, ?, 'Associate Dean', 'Pending Activation', ?, ?, ?, NULL, NULL)
             RETURNING user_id"
        );
        $insert->execute([
            $email, password_hash(faculty_invitation_token(), PASSWORD_DEFAULT), $name,
            $nameParts['prefix'], $nameParts['firstName'], $nameParts['middleName'],
            $nameParts['lastName'], $nameParts['suffix'], $nowSql, $nowSql, $nowSql,
        ]);
        $userId = (int) $insert->fetchColumn();
    }

    $pdo->prepare(
        "UPDATE security_tokens
            SET revoked_at = ?, revocation_reason = 'Replaced by a new Associate Dean invitation'
          WHERE purpose = 'faculty_invitation' AND user_id = ?
            AND used_at IS NULL AND revoked_at IS NULL"
    )->execute([$nowSql, $userId]);
    $token = faculty_invitation_token();
    $insertToken = $pdo->prepare(
        "INSERT INTO security_tokens (purpose, user_id, token_digest, issued_at, expires_at)
         VALUES ('faculty_invitation', ?, ?, ?, ?) RETURNING token_id"
    );
    $insertToken->bindValue(1, $userId, PDO::PARAM_INT);
    pdo_bind_binary($insertToken, 2, hash('sha256', $token, true));
    $insertToken->bindValue(3, $nowSql, PDO::PARAM_STR);
    $insertToken->bindValue(4, $now->add(new DateInterval('P7D'))->format('Y-m-d H:i:s.u'), PDO::PARAM_STR);
    $insertToken->execute();
    $tokenId = (int) $insertToken->fetchColumn();

    audit_record_action(
        $pdo, $config, $actor, 'people', 'superadmin_invited', 'security_token', (string) $tokenId,
        ($existing !== false ? 'Reissued the Associate Dean invitation for ' : 'Associate Dean invitation issued for ') . "{$name} ({$email}).",
        ['reason' => $reason, 'context' => $context]
    );
    return ['userId' => $userId, 'email' => $email, 'name' => $name, 'token' => $token, 'tokenId' => $tokenId];
}

/** Revoke only the undelivered bootstrap token, inside the caller's transaction. */
function first_dean_invitation_delivery_failed(PDO $pdo, array $config, array $invitation, array $context): void
{
    $revoke = $pdo->prepare(
        "UPDATE security_tokens st
            SET revoked_at = CURRENT_TIMESTAMP(6), revocation_reason = 'First Dean invitation email delivery failed'
          WHERE st.token_id = ? AND st.user_id = ? AND st.purpose = 'faculty_invitation'
            AND st.used_at IS NULL AND st.revoked_at IS NULL
            AND EXISTS (SELECT 1 FROM user_accounts ua WHERE ua.user_id = st.user_id
                         AND ua.role = 'admin' AND ua.status = 'Pending Activation')"
    );
    $revoke->execute([(int) $invitation['tokenId'], (int) $invitation['userId']]);
    if ($revoke->rowCount() === 0) {
        return;
    }
    audit_record_action(
        $pdo, $config,
        ['user_id' => null, 'login_email' => null, 'role' => 'system', 'display_name' => 'First Dean bootstrap', 'session_id' => null],
        'admin', 'first_dean_invitation_delivery_failed', 'security_token', (string) $invitation['tokenId'],
        'First Dean invitation revoked after email delivery failed; the next bootstrap may retry.',
        ['context' => $context]
    );
}

function handle_admin_faculty_invitation_create(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $actor = admin_verify_auth($pdo, $config);
        $body = request_body();
        if (!$body['has_body']) {
            safe_error_response('Request body required.', 400);
            return;
        }
        if (array_diff(array_keys($body['data']), ['name', 'email', 'prefix', 'firstName', 'middleName', 'lastName', 'suffix']) !== []) {
            safe_error_response('Invalid request.', 400);
            return;
        }
        $nameParts = faculty_invitation_name_parts_from_payload($body['data']);
        $name = $nameParts['displayName'];
        $email = validate_institutional_email((string) ($body['data']['email'] ?? ''));
        email_assert_not_retired($pdo, $email);
        $token = faculty_invitation_token();
        $digest = hash('sha256', $token, true);
        $passwordHash = password_hash(faculty_invitation_token(), PASSWORD_DEFAULT);
        $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
        $nowSql = $now->format('Y-m-d H:i:s.u');
        $expiresSql = $now->add(new DateInterval('P7D'))->format('Y-m-d H:i:s.u');

        $pdo->beginTransaction();
        try {
            $roleConflict = account_identity_email_role_conflict($pdo, $email, 'faculty');
            if ($roleConflict !== null) {
                throw new DomainException($roleConflict);
            }
            $emailCheck = $pdo->prepare(
                'SELECT user_id, login_email, role, status FROM user_accounts WHERE lower(login_email) = lower(?) FOR UPDATE'
            );
            $emailCheck->execute([$email]);
            $existing = $emailCheck->fetch(PDO::FETCH_ASSOC);
            if ($existing !== false && ($existing['role'] !== 'faculty'
                || !in_array($existing['status'], ['Pending Activation', 'Pending', 'Rejected'], true))) {
                throw new DomainException('This email already belongs to an account that cannot be re-invited. Manual reconciliation is required.');
            }

            $auditContext = audit_begin_operation($pdo);
            if ($existing === false) {
                $insert = $pdo->prepare(
                    "INSERT INTO user_accounts
                        (login_email, password_hash, role, display_name, name_prefix, first_name, middle_name, last_name, name_suffix,
                         title, status, created_at, updated_at, approved_at, rejected_at, google_subject)
                     VALUES (?, ?, 'faculty', ?, ?, ?, ?, ?, ?, 'Dental Faculty Member', 'Pending Activation', ?, ?, ?, NULL, NULL)
                     RETURNING user_id"
                );
                $insert->execute([
                    $email, $passwordHash, $name,
                    $nameParts['prefix'], $nameParts['firstName'], $nameParts['middleName'],
                    $nameParts['lastName'], $nameParts['suffix'], $nowSql, $nowSql, $nowSql,
                ]);
                $userId = (int) $insert->fetchColumn();
            } else {
                $userId = (int) $existing['user_id'];
                $personStmt = $pdo->prepare('SELECT person_id FROM user_accounts WHERE user_id = ? FOR UPDATE');
                $personStmt->execute([$userId]);
                $personId = $personStmt->fetchColumn();
                if ($personId !== false && $personId !== null) {
                    account_identity_sync_canonical_person($pdo, (int) $personId, $nameParts);
                }
                $update = $pdo->prepare(
                    "UPDATE user_accounts
                        SET login_email = ?, password_hash = ?, display_name = ?, name_prefix = ?, first_name = ?,
                            middle_name = ?, last_name = ?, name_suffix = ?, status = 'Pending Activation',
                            updated_at = ?, approved_at = ?, rejected_at = NULL, google_subject = NULL
                      WHERE user_id = ?"
                );
                $update->execute([
                    $email, $passwordHash, $name,
                    $nameParts['prefix'], $nameParts['firstName'], $nameParts['middleName'],
                    $nameParts['lastName'], $nameParts['suffix'], $nowSql, $nowSql, $userId,
                ]);
            }

            $revoke = $pdo->prepare(
                "UPDATE security_tokens
                    SET revoked_at = ?, revocation_reason = 'Replaced by a new Admin-authorized Faculty invitation'
                  WHERE purpose = 'faculty_invitation' AND user_id = ?
                    AND used_at IS NULL AND revoked_at IS NULL"
            );
            $revoke->execute([$nowSql, $userId]);
            $insertToken = $pdo->prepare(
                "INSERT INTO security_tokens (purpose, user_id, token_digest, issued_at, expires_at)
                 VALUES ('faculty_invitation', ?, ?, ?, ?) RETURNING token_id"
            );
            $insertToken->bindValue(1, $userId, PDO::PARAM_INT);
            pdo_bind_binary($insertToken, 2, $digest);
            $insertToken->bindValue(3, $nowSql, PDO::PARAM_STR);
            $insertToken->bindValue(4, $expiresSql, PDO::PARAM_STR);
            $insertToken->execute();
            $tokenId = (int) $insertToken->fetchColumn();

            $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
            audit_finish_operation($pdo, $auditContext, [
                'module_code' => 'admin',
                'action_code' => 'faculty_invited',
                'event_status' => 'Success',
                'actor_user_id' => $actor['user_id'],
                'actor_username' => $actor['login_email'],
                'actor_role' => $actor['role'],
                'actor_display_name' => $actor['display_name'],
                'session_id' => $actor['session_id'],
                'target_type' => 'security_token',
                'target_id' => (string) $tokenId,
                'description' => "Dean authorized Faculty invitation for {$name} ({$email}).",
                'reason' => null,
                'http_method' => $context['http_method'],
                'endpoint' => $context['endpoint'],
                'request_id' => $context['request_id'],
                'ip_address' => $context['ip_address'],
                'user_agent' => $context['user_agent'],
            ], $macKey);
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) { $pdo->rollBack(); }
            throw $e;
        }

        $link = app_url($config, '/activate-faculty', ['token' => $token]);
        $subject = 'DentiSYS Faculty Invitation';
        $message = email_faculty_invitation_html($name, $email, $link);
        $sent = faculty_invitation_send_recorded($pdo, $config, (int) $actor['user_id'], $email, $name, $subject, 'Faculty Invitation', $message, $userId);
        $showDevLink = !empty($config['show_dev_invitation_link']);
        json_response([
            'status' => 'ok',
            'invitation' => [
                'id' => (string) $userId,
                'name' => $name,
                'prefix' => $nameParts['prefix'],
                'firstName' => $nameParts['firstName'],
                'middleName' => $nameParts['middleName'],
                'lastName' => $nameParts['lastName'],
                'suffix' => $nameParts['suffix'],
                'email' => $email,
                'invitedAt' => audit_manila_iso($nowSql),
                'expiresAt' => audit_manila_iso($expiresSql),
                'status' => 'Pending',
            ],
            'invitation_link' => $showDevLink ? $link : null,
            'delivery_status' => $sent ? 'Sent' : 'Failed',
            'message' => $sent ? 'Faculty invitation issued and sent.' : 'Faculty invitation issued, but email delivery failed.',
        ], 201);
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (DomainException $e) {
        safe_error_response($e->getMessage(), 409);
    } catch (AuthException | ChallengeException | \RuntimeException $e) {
        auth_error_response('Authentication required.', 401);
    } catch (PDOException $e) {
        if ((string) $e->getCode() === '23505') {
            safe_error_response('This email or invitation conflicts with an existing account. Manual reconciliation is required.', 409);
            return;
        }
        error_log('Faculty invitation create error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    } catch (Throwable $e) {
        error_log('Faculty invitation create error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_admin_faculty_invitation_update(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];
    $pdo = null;
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $actor = admin_verify_auth($pdo, $config);
        $body = request_body();
        $allowed = ['id', 'name', 'email', 'prefix', 'firstName', 'middleName', 'lastName', 'suffix'];
        if (!$body['has_body'] || array_diff(array_keys($body['data']), $allowed) !== []) {
            safe_error_response('Invalid request.', 400);
            return;
        }
        $rawId = $body['data']['id'] ?? null;
        $userId = is_int($rawId) ? $rawId : (is_string($rawId) && ctype_digit(trim($rawId)) ? (int) trim($rawId) : 0);
        if ($userId < 1) {
            throw new ValidationException([['field' => 'id', 'message' => 'A valid Faculty account is required.']]);
        }
        $nameParts = faculty_invitation_name_parts_from_payload($body['data']);
        $name = $nameParts['displayName'];
        $email = validate_institutional_email((string) ($body['data']['email'] ?? ''));
        email_assert_not_retired($pdo, $email);
        $token = faculty_invitation_token();
        $digest = hash('sha256', $token, true);
        $passwordHash = password_hash(faculty_invitation_token(), PASSWORD_DEFAULT);
        $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
        $nowSql = $now->format('Y-m-d H:i:s.u');
        $expiresSql = $now->add(new DateInterval('P7D'))->format('Y-m-d H:i:s.u');

        $pdo->beginTransaction();
        $accountStmt = $pdo->prepare(
            'SELECT user_id, person_id, login_email, display_name, role, status
               FROM user_accounts WHERE user_id = ? FOR UPDATE'
        );
        $accountStmt->execute([$userId]);
        $account = $accountStmt->fetch(PDO::FETCH_ASSOC);
        if (!is_array($account) || $account['role'] !== 'faculty' || $account['status'] !== 'Pending Activation') {
            $pdo->rollBack();
            throw new DomainException('Only a pending Faculty invitation can be edited.');
        }

        $roleConflict = account_identity_email_role_conflict($pdo, $email, 'faculty', $userId);
        if ($roleConflict !== null) {
            $pdo->rollBack();
            throw new DomainException($roleConflict);
        }
        $emailConflict = $pdo->prepare(
            'SELECT user_id FROM user_accounts
              WHERE lower(login_email) = lower(?) AND user_id <> ?
              LIMIT 1 FOR UPDATE'
        );
        $emailConflict->execute([$email, $userId]);
        if ($emailConflict->fetchColumn() !== false) {
            $pdo->rollBack();
            throw new DomainException('This email already belongs to another account.');
        }

        $auditContext = audit_begin_operation($pdo);
        account_identity_sync_canonical_person($pdo, (int) ($account['person_id'] ?? 0), $nameParts);
        $update = $pdo->prepare(
            "UPDATE user_accounts
                SET login_email = ?, display_name = ?, name_prefix = ?, first_name = ?, middle_name = ?,
                    last_name = ?, name_suffix = ?, password_hash = ?, google_subject = NULL,
                    token_version = token_version + 1, updated_at = ?
              WHERE user_id = ?"
        );
        $update->execute([
            $email, $name, $nameParts['prefix'], $nameParts['firstName'], $nameParts['middleName'],
            $nameParts['lastName'], $nameParts['suffix'], $passwordHash, $nowSql, $userId,
        ]);
        $revoke = $pdo->prepare(
            "UPDATE security_tokens
                SET revoked_at = ?, revocation_reason = 'Replaced by edited Faculty invitation'
              WHERE purpose = 'faculty_invitation' AND user_id = ?
                AND used_at IS NULL AND revoked_at IS NULL"
        );
        $revoke->execute([$nowSql, $userId]);
        $insertToken = $pdo->prepare(
            "INSERT INTO security_tokens (purpose, user_id, token_digest, issued_at, expires_at)
             VALUES ('faculty_invitation', ?, ?, ?, ?) RETURNING token_id"
        );
        $insertToken->bindValue(1, $userId, PDO::PARAM_INT);
        pdo_bind_binary($insertToken, 2, $digest);
        $insertToken->bindValue(3, $nowSql, PDO::PARAM_STR);
        $insertToken->bindValue(4, $expiresSql, PDO::PARAM_STR);
        $insertToken->execute();
        $tokenId = (int) $insertToken->fetchColumn();
        $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
        // R3/R4: the invitation is still reissued, but a re-save with the same name and email writes no row.
        $changed = audit_changed_fields(
            ['name' => $account['display_name'], 'email' => $account['login_email']],
            ['name' => $name, 'email' => $email]
        );
        if ($changed !== null) {
            audit_finish_operation($pdo, $auditContext, [
                'module_code' => 'admin',
                'action_code' => 'faculty_invitation_edited',
                'event_status' => 'Success',
                'actor_user_id' => $actor['user_id'],
                'actor_username' => $actor['login_email'],
                'actor_role' => $actor['role'],
                'actor_display_name' => $actor['display_name'],
                'session_id' => $actor['session_id'],
                'target_type' => 'security_token',
                'target_id' => (string) $tokenId,
                'description' => "Edited pending Faculty invitation for {$name} ({$email}); previous tokens were revoked.",
                'reason' => null,
                'http_method' => $context['http_method'],
                'endpoint' => $context['endpoint'],
                'request_id' => $context['request_id'],
                'ip_address' => $context['ip_address'],
                'user_agent' => $context['user_agent'],
            ], $macKey, $changed[0], $changed[1]);
        }
        $pdo->commit();

        $link = app_url($config, '/activate-faculty', ['token' => $token]);
        $sent = faculty_invitation_send_recorded(
            $pdo,
            $config,
            (int) $actor['user_id'],
            $email,
            $name,
            'DentiSYS Faculty Invitation Updated',
            'Faculty Invitation (email corrected)',
            email_faculty_invitation_html($name, $email, $link, true),
            $userId
        );
        json_response([
            'status' => 'ok',
            'invitation' => [
                'id' => (string) $userId,
                'name' => $name,
                'prefix' => $nameParts['prefix'],
                'firstName' => $nameParts['firstName'],
                'middleName' => $nameParts['middleName'],
                'lastName' => $nameParts['lastName'],
                'suffix' => $nameParts['suffix'],
                'email' => $email,
                'invitedAt' => audit_manila_iso($nowSql),
                'expiresAt' => audit_manila_iso($expiresSql),
                'status' => 'Pending',
            ],
            'invitation_link' => !empty($config['show_dev_invitation_link']) ? $link : null,
            'delivery_status' => $sent ? 'Sent' : 'Failed',
        ], 200);
    } catch (ValidationException $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        validation_error_response($e->getErrors());
    } catch (DomainException $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        safe_error_response($e->getMessage(), 409);
    } catch (AuthException | ChallengeException | RuntimeException $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        auth_error_response('Authentication required.', 401);
    } catch (Throwable $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        error_log('Faculty invitation edit error: ' . sanitize_for_log($e));
        safe_error_response('Unable to edit Faculty invitation.', 500);
    }
}

/** Revokes the live Faculty invitation (own transaction). False when no live invitation exists. Throws DomainException. */
function faculty_invitation_revoke_core(PDO $pdo, array $config, array $actor, array $context, int $userId, string $reason = 'Revoked by administrator'): bool
{
    $nowSql = (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d H:i:s.u');
    $pdo->beginTransaction();
    $account = $pdo->prepare('SELECT user_id, role, status, display_name, login_email FROM user_accounts WHERE user_id = ? FOR UPDATE');
    $account->execute([$userId]);
    $row = $account->fetch(PDO::FETCH_ASSOC);
    if (!is_array($row) || $row['role'] !== 'faculty' || $row['status'] !== 'Pending Activation') {
        $pdo->rollBack();
        throw new DomainException('Only a pending Faculty invitation can be revoked.');
    }
    $revoke = $pdo->prepare(
        "UPDATE security_tokens
            SET revoked_at = ?, revocation_reason = ?
          WHERE purpose = 'faculty_invitation' AND user_id = ?
            AND used_at IS NULL AND revoked_at IS NULL"
    );
    $revoke->execute([$nowSql, $reason, $userId]);
    if ($revoke->rowCount() === 0) {
        $pdo->rollBack();
        return false;
    }
    $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
    $auditContext = audit_begin_operation($pdo);
    audit_finish_operation($pdo, $auditContext, [
        'module_code' => 'admin',
        'action_code' => 'faculty_invitation_revoked',
        'event_status' => 'Success',
        'actor_user_id' => $actor['user_id'],
        'actor_username' => $actor['login_email'],
        'actor_role' => $actor['role'],
        'actor_display_name' => $actor['display_name'],
        'session_id' => $actor['session_id'],
        'target_type' => 'user_account',
        'target_id' => (string) $userId,
        'description' => "Revoked pending Faculty invitation for {$row['display_name']} ({$row['login_email']}).",
        'reason' => $reason,
        'http_method' => $context['http_method'],
        'endpoint' => $context['endpoint'],
        'request_id' => $context['request_id'],
        'ip_address' => $context['ip_address'],
        'user_agent' => $context['user_agent'],
    ], $macKey);
    $pdo->commit();

    return true;
}

function handle_admin_faculty_invitation_revoke(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];
    $pdo = null;
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $actor = admin_verify_auth($pdo, $config);
        $body = request_body();
        $rawId = $body['has_body'] ? ($body['data']['id'] ?? null) : null;
        $userId = is_int($rawId) ? $rawId : (is_string($rawId) && ctype_digit(trim($rawId)) ? (int) trim($rawId) : 0);
        if ($userId < 1) {
            throw new ValidationException([['field' => 'id', 'message' => 'A valid Faculty account is required.']]);
        }
        if (!faculty_invitation_revoke_core($pdo, $config, $actor, $context, $userId)) {
            safe_error_response('No live Faculty invitation exists for this account.', 404);
            return;
        }
        json_response(['status' => 'ok', 'id' => (string) $userId, 'statusValue' => 'Revoked'], 200);
    } catch (ValidationException $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        validation_error_response($e->getErrors());
    } catch (DomainException $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        safe_error_response($e->getMessage(), 409);
    } catch (AuthException | ChallengeException | RuntimeException $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        auth_error_response('Authentication required.', 401);
    } catch (Throwable $e) {
        if ($pdo instanceof PDO && $pdo->inTransaction()) { $pdo->rollBack(); }
        error_log('Faculty invitation revoke error: ' . sanitize_for_log($e));
        safe_error_response('Unable to revoke Faculty invitation.', 500);
    }
}

/** Emails the link of a reissued Faculty invitation (after commit) and records it in the outbox. */
function faculty_invitation_send_reissued(PDO $pdo, array $config, array $actor, array $issued): bool
{
    $account = $issued['account'];
    $name = account_identity_display_name($account);
    $email = (string) $account['login_email'];
    $link = app_url($config, '/activate-faculty', ['token' => $issued['token']]);
    return faculty_invitation_send_recorded($pdo, $config, (int) $actor['user_id'], $email, $name, 'DentiSYS Faculty Invitation', 'Faculty Invitation (reissued)',
        email_faculty_invitation_html($name, $email, $link), (int) $account['user_id']);
}

/** Reissues a Faculty invitation (own transaction). Returns what the caller needs to email the link. Throws DomainException. */
function faculty_invitation_reissue_core(PDO $pdo, array $config, array $actor, array $context, int $userId): array
{
    $token = faculty_invitation_token();
    $digest = hash('sha256', $token, true);
    $passwordHash = password_hash(faculty_invitation_token(), PASSWORD_DEFAULT);
    $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
    $nowSql = $now->format('Y-m-d H:i:s.u');
    $expiresSql = $now->add(new DateInterval('P7D'))->format('Y-m-d H:i:s.u');

    $pdo->beginTransaction();
    try {
        $accountStmt = $pdo->prepare(
            'SELECT ua.user_id, ua.login_email, ua.display_name, ua.role, ua.status,
                    pi.name_prefix AS canonical_name_prefix,
                    pi.first_name AS canonical_first_name,
                    pi.middle_name AS canonical_middle_name,
                    pi.last_name AS canonical_last_name,
                    pi.name_suffix AS canonical_name_suffix
               FROM user_accounts ua
               JOIN person_identities pi ON pi.person_id = ua.person_id
              WHERE ua.user_id = ?
              FOR UPDATE OF ua, pi'
        );
        $accountStmt->execute([$userId]);
        $account = $accountStmt->fetch(PDO::FETCH_ASSOC);
        if ($account === false
            || $account['role'] !== 'faculty'
            || !in_array($account['status'], ['Pending Approval', 'Pending Activation', 'Pending', 'Rejected'], true)) {
            throw new DomainException('This Faculty account cannot be re-invited. Manual reconciliation is required.');
        }

        $auditContext = audit_begin_operation($pdo);
        $update = $pdo->prepare(
            "UPDATE user_accounts
                SET password_hash = ?, status = 'Pending Activation', updated_at = ?,
                    approved_at = ?, rejected_at = NULL, google_subject = NULL
              WHERE user_id = ?"
        );
        $update->execute([$passwordHash, $nowSql, $nowSql, $userId]);

        $revoke = $pdo->prepare(
            "UPDATE security_tokens
                SET revoked_at = ?, revocation_reason = 'Replaced by a new Admin-authorized Faculty invitation'
              WHERE purpose = 'faculty_invitation' AND user_id = ?
                AND used_at IS NULL AND revoked_at IS NULL"
        );
        $revoke->execute([$nowSql, $userId]);
        $insertToken = $pdo->prepare(
            "INSERT INTO security_tokens (purpose, user_id, token_digest, issued_at, expires_at)
             VALUES ('faculty_invitation', ?, ?, ?, ?) RETURNING token_id"
        );
        $insertToken->bindValue(1, $userId, PDO::PARAM_INT);
        pdo_bind_binary($insertToken, 2, $digest);
        $insertToken->bindValue(3, $nowSql, PDO::PARAM_STR);
        $insertToken->bindValue(4, $expiresSql, PDO::PARAM_STR);
        $insertToken->execute();
        $tokenId = (int) $insertToken->fetchColumn();

        $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
        audit_finish_operation($pdo, $auditContext, [
            'module_code' => 'admin',
            'action_code' => 'faculty_invited',
            'event_status' => 'Success',
            'actor_user_id' => $actor['user_id'],
            'actor_username' => $actor['login_email'],
            'actor_role' => $actor['role'],
            'actor_display_name' => $actor['display_name'],
            'session_id' => $actor['session_id'],
            'target_type' => 'security_token',
            'target_id' => (string) $tokenId,
            'description' => 'Dean reissued Faculty invitation for '
                . account_identity_display_name($account) . " ({$account['login_email']}).",
            'reason' => null,
            'http_method' => $context['http_method'],
            'endpoint' => $context['endpoint'],
            'request_id' => $context['request_id'],
            'ip_address' => $context['ip_address'],
            'user_agent' => $context['user_agent'],
        ], $macKey);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) { $pdo->rollBack(); }
        throw $e;
    }

    return ['account' => $account, 'token' => $token, 'nowSql' => $nowSql, 'expiresSql' => $expiresSql];
}

function handle_admin_faculty_invitation_reissue(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];
    try {
        $config = app_config();
        $pdo = create_pdo($config);
        $actor = admin_verify_auth($pdo, $config);
        $body = request_body();
        if (!$body['has_body'] || array_diff(array_keys($body['data']), ['id']) !== []) {
            safe_error_response('Invalid request.', 400);
            return;
        }

        $rawId = $body['data']['id'] ?? null;
        $userId = is_int($rawId) ? $rawId : (is_string($rawId) && ctype_digit(trim($rawId)) ? (int) trim($rawId) : 0);
        if ($userId < 1) {
            throw new ValidationException([['field' => 'id', 'message' => 'A valid Faculty account is required.']]);
        }

        $issued = faculty_invitation_reissue_core($pdo, $config, $actor, $context, $userId);
        $account = $issued['account'];
        $token = $issued['token'];
        $nowSql = $issued['nowSql'];
        $expiresSql = $issued['expiresSql'];

        $name = account_identity_display_name($account);
        $email = (string) $account['login_email'];
        $link = app_url($config, '/activate-faculty', ['token' => $token]);
        $sent = faculty_invitation_send_reissued($pdo, $config, $actor, $issued);
        $showDevLink = !empty($config['show_dev_invitation_link']);
        json_response([
            'status' => 'ok',
            'invitation' => [
                'id' => (string) $userId,
                'name' => $name,
                'email' => $email,
                'invitedAt' => audit_manila_iso($nowSql),
                'expiresAt' => audit_manila_iso($expiresSql),
                'status' => 'Pending',
            ],
            'invitation_link' => $showDevLink ? $link : null,
            'delivery_status' => $sent ? 'Sent' : 'Failed',
            'message' => $sent ? 'Faculty invitation reissued and sent.' : 'Faculty invitation reissued, but email delivery failed.',
        ], 201);
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (DomainException $e) {
        safe_error_response($e->getMessage(), 409);
    } catch (AuthException | ChallengeException | \RuntimeException $e) {
        auth_error_response('Authentication required.', 401);
    } catch (PDOException $e) {
        error_log('Faculty invitation reissue error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    } catch (Throwable $e) {
        error_log('Faculty invitation reissue error: ' . sanitize_for_log($e));
        safe_error_response('Internal server error.', 500);
    }
}

function handle_auth_faculty_invitation_get(): void
{
    try {
        $config = app_config();
        if (!rate_limit_allow($config, 'ip:' . request_ip(), 'get_faculty_invitation', 900, 30)) {
            return;
        }
        $pdo = create_pdo($config);
        $token = is_string($_GET['token'] ?? null) ? $_GET['token'] : '';
        $row = faculty_invitation_token_row($pdo, $token);
        if ($row === null || !faculty_invitation_row_is_live($row)) {
            auth_controller_emit(auth_build_no_store_message_response('Invalid or expired Faculty invitation.', 400));
            return;
        }
        auth_controller_emit(auth_build_no_store_json_response([
            'status' => 'ok',
            'invitation' => [
                'name' => account_identity_display_name([
                    'canonical_name_prefix' => $row['canonical_name_prefix'] ?? null,
                    'canonical_first_name' => $row['canonical_first_name'] ?? null,
                    'canonical_middle_name' => $row['canonical_middle_name'] ?? null,
                    'canonical_last_name' => $row['canonical_last_name'] ?? null,
                    'canonical_name_suffix' => $row['canonical_name_suffix'] ?? null,
                    'display_name' => $row['display_name'] ?? null,
                ]),
                'prefix' => $row['canonical_name_prefix'],
                'firstName' => $row['canonical_first_name'],
                'middleName' => $row['canonical_middle_name'],
                'lastName' => $row['canonical_last_name'],
                'suffix' => $row['canonical_name_suffix'],
                'email' => (string) $row['login_email'],
                'expiresAt' => (string) $row['expires_at'],
                'role' => (string) $row['role'],
            ],
        ], 200));
    } catch (Throwable $e) {
        error_log('Faculty invitation inspection error: ' . sanitize_for_log($e));
        auth_controller_emit(auth_build_no_store_message_response('Unable to inspect invitation.', 500));
    }
}

function handle_auth_faculty_invitation_accept(): void
{
    $context = [
        'request_id' => request_id(),
        'ip_address' => request_ip(),
        'user_agent' => request_user_agent(),
        'http_method' => request_method(),
        'endpoint' => request_path(),
    ];
    try {
        $config = app_config();
        if (!rate_limit_allow($config, 'ip:' . request_ip(), 'post_faculty_activate', 900, 20)) {
            return;
        }
        $body = request_body();
        if (!$body['has_body']) {
            auth_controller_emit(auth_build_no_store_message_response('Request body required.', 400));
            return;
        }
        $data = $body['data'];
        // REG-003: acceptance is password-only; Google is linked from the profile after activation.
        if (array_diff(array_keys($data), ['token', 'password']) !== []
            || !isset($data['token'], $data['password'])
            || !is_string($data['token'])) {
            auth_controller_emit(auth_build_no_store_message_response('Invalid request.', 400));
            return;
        }
        $password = extract_password($data, 'password');
        validate_password_policy($password);
        $row = faculty_invitation_token_row(create_pdo($config), $data['token']);
        if ($row === null || !faculty_invitation_row_is_live($row)) {
            auth_controller_emit(auth_build_no_store_message_response('Invalid or expired Faculty invitation.', 400));
            return;
        }

        $passwordHash = password_hash_user_password($password);
        $tokenDigest = hash('sha256', $data['token'], true);
        $pdo = create_pdo($config);
        $pdo->beginTransaction();
        try {
            $accountStmt = $pdo->prepare(
                'SELECT user_id, login_email, role, display_name, status, google_subject FROM user_accounts WHERE user_id = ? FOR UPDATE'
            );
            $accountStmt->execute([(int) $row['user_id']]);
            $account = $accountStmt->fetch(PDO::FETCH_ASSOC);
            $tokenStmt = $pdo->prepare(
                "SELECT token_id, user_id, expires_at, used_at, revoked_at
                   FROM security_tokens
                  WHERE purpose = 'faculty_invitation' AND token_digest = ? FOR UPDATE"
            );
            pdo_bind_binary($tokenStmt, 1, $tokenDigest);
            $tokenStmt->execute();
            $lockedToken = $tokenStmt->fetch(PDO::FETCH_ASSOC);
            $valid = $account !== false && $lockedToken !== false
                && (int) $lockedToken['user_id'] === (int) $account['user_id']
                && in_array($account['role'], ['faculty', 'admin', 'superadmin'], true)
                && $account['role'] === $row['role']
                && $account['status'] === 'Pending Activation'
                && strtolower(trim((string) $account['login_email'])) === strtolower(trim((string) $row['login_email']))
                && $lockedToken['used_at'] === null && $lockedToken['revoked_at'] === null
                && new DateTimeImmutable((string) $lockedToken['expires_at'], new DateTimeZone('UTC')) > new DateTimeImmutable('now', new DateTimeZone('UTC'));
            if (!$valid) {
                throw new DomainException('Invalid or expired Faculty invitation.');
            }
            $nowSql = (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d H:i:s.u');
            $update = $pdo->prepare(
                "UPDATE user_accounts SET password_hash = ?, google_subject = NULL, status = 'Active',
                    updated_at = ?, rejected_at = NULL WHERE user_id = ?"
            );
            $update->execute([$passwordHash, $nowSql, (int) $account['user_id']]);
            $consume = $pdo->prepare(
                'UPDATE security_tokens SET used_at = ? WHERE token_id = ? AND used_at IS NULL AND revoked_at IS NULL'
            );
            $consume->execute([$nowSql, (int) $lockedToken['token_id']]);
            if ($consume->rowCount() !== 1) {
                throw new DomainException('Invalid or expired Faculty invitation.');
            }
            $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
            $auditContext = audit_begin_operation($pdo);
            audit_finish_operation($pdo, $auditContext, [
                'module_code' => 'auth', 'action_code' => 'faculty_invitation_accepted', 'event_status' => 'Success',
                'actor_user_id' => (int) $account['user_id'], 'actor_username' => $account['login_email'],
                'actor_role' => $account['role'], 'actor_display_name' => $account['display_name'], 'session_id' => null,
                'target_type' => 'user_account', 'target_id' => (string) $account['user_id'],
                'description' => (['admin' => 'Dean', 'superadmin' => 'Associate Dean'][$account['role']] ?? 'Faculty') . ' invitation accepted and account activated.', 'reason' => null,
                'http_method' => $context['http_method'], 'endpoint' => $context['endpoint'],
                'request_id' => $context['request_id'], 'ip_address' => $context['ip_address'], 'user_agent' => $context['user_agent'],
            ], $macKey);
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) { $pdo->rollBack(); }
            throw $e;
        }
        auth_controller_emit(auth_build_no_store_json_response([
            'status' => 'ok', 'message' => 'Faculty account activated. You may now sign in.',
            'sign_in_path' => auth_sign_in_path((string) $account['role']),
        ], 200));
    } catch (ValidationException $e) {
        validation_error_response($e->getErrors());
    } catch (InvalidCredentialsException $e) {
        auth_controller_emit(auth_build_no_store_json_response([
            'status' => 'error', 'message' => $e->getMessage(),
        ], 422));
    } catch (GoogleIdentityException $e) {
        auth_controller_emit(auth_build_no_store_json_response([
            'status' => 'error', 'message' => $e->getMessage(),
        ], google_auth_identity_error_status($e->reason())));
    } catch (DomainException $e) {
        auth_controller_emit(auth_build_no_store_message_response($e->getMessage(), 409));
    } catch (PDOException $e) {
        if ((string) $e->getCode() === '23505') {
            auth_controller_emit(auth_build_no_store_message_response('This Google identity is already linked to another account.', 409));
            return;
        }
        error_log('Faculty invitation acceptance error: ' . sanitize_for_log($e));
        auth_controller_emit(auth_build_no_store_message_response('Unable to accept Faculty invitation.', 500));
    } catch (Throwable $e) {
        error_log('Faculty invitation acceptance error: ' . sanitize_for_log($e));
        auth_controller_emit(auth_build_no_store_message_response('Unable to accept Faculty invitation.', 500));
    }
}
