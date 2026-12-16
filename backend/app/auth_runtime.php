<?php

declare(strict_types=1);

class InvalidCredentialsException extends \RuntimeException {}
class PasswordChangeCurrentCredentialException extends \RuntimeException {}
class InactiveAccountException extends \RuntimeException
{
    public string $accountStatus;
    public function __construct(string $status, string $message = '')
    {
        $this->accountStatus = $status;
        parent::__construct($message ?: "Account status: $status" . ($status === 'Disabled' ? '. Contact the Associate Dean.' : ''), 403);
    }
}
class ChallengeException extends \RuntimeException {}
class MfaException extends \RuntimeException {}
class TooManyMfaCredentialsException extends \RuntimeException {}

function auth_get_dummy_hash(): string
{
    return '$2y$10$ZV3xQpmo43E.uXWEYmBKMOLs9VDb788jSmhdX3AUCm3.bZ8G2DH/O';
}

function extract_password(array $data, string $field): string
{
    if (!array_key_exists($field, $data)) {
        throw new InvalidCredentialsException('Password is required.');
    }

    $value = $data[$field];

    if (!is_string($value)) {
        throw new InvalidCredentialsException('Password must be a string.');
    }

    if (!mb_check_encoding($value, 'UTF-8')) {
        throw new InvalidCredentialsException('Password contains invalid encoding.');
    }

    reject_control_chars_no_trim($value, $field);

    $len = strlen($value);

    if ($len < 1) {
        throw new InvalidCredentialsException('Password is required.');
    }

    if ($len > 512) {
        throw new InvalidCredentialsException('Password is too long.');
    }

    return $value;
}

function reject_control_chars_no_trim(string $value, string $field): void
{
    $len = strlen($value);

    for ($i = 0; $i < $len; $i++) {
        $byte = ord($value[$i]);

        if ($byte < 0x20 && $byte !== 0x09 && $byte !== 0x0A) {
            throw new InvalidCredentialsException('Password contains invalid characters.');
        }

        if ($byte === 0x7F) {
            throw new InvalidCredentialsException('Password contains invalid characters.');
        }
    }
}

/** 12.8: the sign-in page a role uses; the Superadmin has its own, everyone else the shared /login. */
function auth_sign_in_path(string $role): string
{
    return $role === 'superadmin' ? '/superadmin/sign-in' : '/login';
}

/**
 * 12.8: which sign-in page a request came from. A missing field means the shared /login.
 * @return bool true for the Superadmin page
 */
function auth_sign_in_page_is_superadmin(array $body): bool
{
    if (!array_key_exists('sign_in_page', $body)) {
        return false;
    }
    if ($body['sign_in_page'] !== 'superadmin') {
        throw new ValidationException([['field' => 'sign_in_page', 'message' => 'sign_in_page must be "superadmin" or left out.']]);
    }
    return true;
}

/** 12.8: true when the account may not sign in on the page the request came from. */
function auth_wrong_sign_in_page(string $role, bool $superadminPage): bool
{
    return ($role === 'superadmin') !== $superadminPage;
}

function auth_runtime_login(PDO $pdo, array $config, array $body, array $context): array
{
    $email = validate_institutional_email((string) ($body['email'] ?? ''));
    $password = extract_password($body, 'password');
    $superadminPage = auth_sign_in_page_is_superadmin($body);

    $rateStorage = [
        'dir' => $config['rate_limit']['storage_dir'],
    ];
    $ipScope = bin2hex(hash('sha256', 'ip:' . $context['ip_address'], true));
    rate_limit_check($rateStorage, $ipScope, 'post_auth_login', 60, 100);
    $emailScope = bin2hex(hash('sha256', 'email:' . $email, true));
    rate_limit_assert_not_blocked($rateStorage, $emailScope, 'post_auth_failed_login', 900, 5);

    $stmt = $pdo->prepare(
        "SELECT user_id, login_email, password_hash, role, display_name, status, token_version
         FROM user_accounts WHERE login_email = ?"
    );
    $stmt->execute([$email]);
    $user = $stmt->fetch(PDO::FETCH_ASSOC);

    if ($user === false || email_is_retired($pdo, $email)) { // a retired address never signs in (12.1)
        password_verify($password, auth_get_dummy_hash());
        auth_audit_denial($pdo, $config, $context, 'login_failed', "Password sign-in failed for {$email}: no such account.");
        rate_limit_record_login_failure($rateStorage, $emailScope, 'post_auth_failed_login', 900, 5, 900);
        throw new InvalidCredentialsException('Invalid credentials.');
    }

    if (!password_verify_user_password($password, (string) $user['password_hash'])) {
        auth_audit_denial($pdo, $config, $context, 'login_failed', "Password sign-in failed for {$email}: wrong password.");
        rate_limit_record_login_failure($rateStorage, $emailScope, 'post_auth_failed_login', 900, 5, 900);
        throw new InvalidCredentialsException('Invalid credentials.');
    }

    // 12.8: the wrong page answers and counts exactly like a wrong password, before the status check.
    if (auth_wrong_sign_in_page((string) $user['role'], $superadminPage)) {
        auth_audit_denial($pdo, $config, $context, 'login_failed', "Password sign-in failed for {$email}: wrong sign-in page.");
        rate_limit_record_login_failure($rateStorage, $emailScope, 'post_auth_failed_login', 900, 5, 900);
        throw new InvalidCredentialsException('Invalid credentials.');
    }

    rate_limit_clear($rateStorage, $emailScope, 'post_auth_failed_login');

    if ($user['status'] !== 'Active') {
        auth_audit_denial($pdo, $config, $context, 'login_failed', "Password sign-in refused for {$email}: account is {$user['status']}.");
        throw new InactiveAccountException($user['status']);
    }

    if (in_array($user['role'], ['student', 'secretary'], true)) {
        auth_assert_student_eligible($pdo, $config, (int) $user['user_id']);
    }

    $stmt = $pdo->prepare(
        "SELECT COUNT(*) FROM security_tokens
         WHERE user_id = ? AND purpose = 'mfa_credential'
           AND mfa_status = 'enabled' AND revoked_at IS NULL"
    );
    $stmt->execute([$user['user_id']]);
    $authenticatorCount = (int) $stmt->fetchColumn();
    if ($authenticatorCount > 1) {
        throw new TooManyMfaCredentialsException('Multiple enabled authenticator credentials found.');
    }
    $authenticatorEnabled = $authenticatorCount === 1;

    if (!$authenticatorEnabled && $user['role'] === 'superadmin') {
        return auth_issue_mfa_setup($config, $user, 'password'); // DS11: no session until 2FA is set up
    }

    $remember = ($body['remember'] ?? false) === true;
    $trust = $authenticatorEnabled ? trusted_device_check($pdo, $config, $user) : ['skip' => false, 'headers' => []];
    if (!$authenticatorEnabled || $trust['skip']) {
        $wasInTx = $pdo->inTransaction();
        if (!$wasInTx) { $pdo->beginTransaction(); }
        try {
            $credentials = auth_issue_credentials($pdo, $user, $config, $context, 'password', null, $remember);
            // With authenticator 2FA the sign-in is audited at MFA verification.
            audit_record_action(
                $pdo,
                $config,
                [
                    'user_id' => (int) $user['user_id'],
                    'login_email' => $user['login_email'],
                    'role' => $user['role'],
                    'display_name' => $user['display_name'],
                ],
                'auth',
                'login_success',
                'user_account',
                (string) $user['user_id'],
                ($trust['skip'] ? 'Signed in with password; 2FA skipped on a remembered device.' : 'Signed in with password.') . auth_remember_audit_suffix($credentials['remembered']),
                ['context' => $context]
            );
            if (!$wasInTx) { $pdo->commit(); }
            return [
                'type' => 'direct_login',
                'credentials' => $credentials,
                'user' => $user,
                'cookie_headers' => $trust['headers'],
            ];
        } catch (\Throwable $e) {
            if (!$wasInTx && $pdo->inTransaction()) { $pdo->rollBack(); }
            throw $e;
        }
    }

    return auth_issue_two_factor_challenge($config, $user, 'password', null, $remember) + ['cookie_headers' => $trust['headers']];
}

/** Audit suffix for a sign-in success: the stored Remember me value of the new session. */
function auth_remember_audit_suffix(bool $remembered): string
{
    return $remembered ? ' Remember me: on.' : ' Remember me: off.';
}

function auth_issue_two_factor_challenge(array $config, array $user, string $authenticationSource = 'password', ?string $pendingGoogleSubject = null, bool $remember = false): array
{
    $jti = jwt_generate_jti();
    $now = time();
    $jwtKey = config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY');
    $token = jwt_encode([
        'sub' => (int) $user['user_id'],
        'jti' => $jti,
        'token_type' => 'mfa_challenge',
        'token_version' => (int) $user['token_version'],
        'method' => 'authenticator',
        'authentication_source' => $authenticationSource,
        'pending_google_subject' => $pendingGoogleSubject,
        'remember' => $remember,
        'iat' => $now,
        'exp' => $now + 300,
    ], $jwtKey);

    challenge_state_init(
        ['dir' => $config['rate_limit']['storage_dir']],
        $jti,
        'mfa_challenge',
        'complete_login',
        5,
        300
    );

    return [
        'type' => 'two_factor_required',
        'two_factor_challenge_token' => $token,
        'expires_in' => 300,
        'user' => $user,
    ];
}

/** DS11: the Superadmin has no 2FA yet, so no session; this short-lived token opens only the two MFA enrol routes. */
function auth_issue_mfa_setup(array $config, array $user, string $authenticationSource = 'password', ?string $pendingGoogleSubject = null): array
{
    $now = time();
    $jwtKey = config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY');
    $token = jwt_encode([
        'sub' => (int) $user['user_id'],
        'jti' => jwt_generate_jti(),
        'token_type' => 'mfa_setup',
        'token_version' => (int) $user['token_version'],
        'authentication_source' => $authenticationSource,
        'pending_google_subject' => $pendingGoogleSubject,
        'iat' => $now,
        'exp' => $now + 300,
    ], $jwtKey);

    return ['type' => 'mfa_setup_required', 'two_factor_setup_token' => $token, 'expires_in' => 300, 'user' => $user];
}

function auth_mfa_setup_payload(array $setup): array
{
    return [
        'type' => 'two_factor_setup_required',
        'two_factor_required' => true,
        'two_factor_enrolled' => false,
        'two_factor_setup_token' => $setup['two_factor_setup_token'],
        'expires_in' => $setup['expires_in'],
    ];
}

function auth_runtime_theme(PDO $pdo, int $userId): string
{
    $stmt = $pdo->prepare('SELECT theme FROM user_accounts WHERE user_id = ?');
    $stmt->execute([$userId]);
    $theme = $stmt->fetchColumn();
    return in_array($theme, ['light', 'dark'], true) ? $theme : 'light';
}

/**
 * Save the signed-in user's own appearance preference (any role).
 * Returns the stored theme.
 */
function auth_runtime_update_theme(PDO $pdo, array $config, array $context, array $data): string
{
    $authHeader = $context['auth_header'] ?? '';
    if ($authHeader === '') {
        throw new ChallengeException('Authorization header required.');
    }
    $token = auth_extract_bearer_token($authHeader);
    $jwtKey = config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY');
    $authContext = auth_verify_access_token($pdo, $config, $token, $jwtKey);

    $theme = $data['theme'] ?? null;
    if (!is_string($theme) || !in_array($theme, ['light', 'dark'], true)) {
        throw new ValidationException([['field' => 'theme', 'message' => 'Theme must be light or dark.']]);
    }
    $stmt = $pdo->prepare('UPDATE user_accounts SET theme = ? WHERE user_id = ?');
    $stmt->execute([$theme, (int) $authContext['user_id']]);
    return $theme;
}

function auth_runtime_me(PDO $pdo, array $config, array $context): array
{
    $authHeader = $context['auth_header'] ?? '';

    if ($authHeader === '') {
        throw new ChallengeException('Authorization header required.');
    }

    $token = auth_extract_bearer_token($authHeader);
    $jwtKey = config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY');
    $authContext = auth_verify_access_token($pdo, $config, $token, $jwtKey);

    $response = [
        'user_id' => $authContext['user_id'],
        'login_email' => $authContext['login_email'],
        'role' => $authContext['role'],
        'display_name' => $authContext['display_name'],
        'session_uuid' => $authContext['session_uuid'],
        'authentication_source' => $authContext['authentication_source'] ?? 'password',
        'remembered' => (bool) ($authContext['remembered'] ?? false),
        'theme' => auth_runtime_theme($pdo, (int) $authContext['user_id']),
    ];

    if (($authContext['role'] ?? null) === 'student' && isset($authContext['student'])) {
        $response['student'] = $authContext['student'];
    }

    // BIO-010: a Secretary who is also a Student keeps access to their own
    // Student self-service. Expose the linked identity (same checks as the
    // Student biometric endpoints) so the frontend can offer Student View.
    if (($authContext['role'] ?? null) === 'secretary') {
        try {
            $linked = student_biometric_identity($pdo, $config, $authContext);
            $response['student'] = [
                'student_id' => $linked['student_id'],
                'student_number' => $linked['student_number'],
                'status' => 'active',
            ];
        } catch (StudentBiometricException $e) {
            // No usable linked Student identity: Student View stays unavailable.
        }
    }

    return $response;
}

function auth_runtime_change_password(
    PDO $pdo,
    array $config,
    array $authContext,
    string $currentPassword,
    string $newPassword,
    array $context
): void {
    $userId = (int) ($authContext['user_id'] ?? 0);
    $expectedTokenVersion = (int) ($authContext['token_version'] ?? -1);

    if ($userId < 1 || $expectedTokenVersion < 0) {
        throw new AuthException('Authentication required.');
    }

    $pdo->beginTransaction();
    try {
        // Lock the account before checking the current credential. This makes
        // a simultaneous password change serialize cleanly and lets the
        // token-version check reject an access token that became stale while
        // this request was waiting for the row lock.
        $userStmt = $pdo->prepare(
            "SELECT user_id, login_email, role, display_name, status,
                    password_hash, token_version
             FROM user_accounts
             WHERE user_id = ?
             FOR UPDATE"
        );
        $userStmt->execute([$userId]);
        $user = $userStmt->fetch(PDO::FETCH_ASSOC);

        if ($user === false
            || $user['status'] !== 'Active'
            || (int) $user['token_version'] !== $expectedTokenVersion
        ) {
            throw new AuthException('Authentication required.');
        }

        if (!password_verify_user_password($currentPassword, (string) $user['password_hash'])) {
            throw new PasswordChangeCurrentCredentialException();
        }

        if (hash_equals(password_normalize_nfc($currentPassword), password_normalize_nfc($newPassword))) {
            throw new ValidationException([
                ['field' => 'new_password', 'message' => 'New password must differ from the current password.'],
            ]);
        }

        try {
            $passwordHash = password_hash_user_password($newPassword);
        } catch (Throwable) {
            throw new AuthException('Unable to update password.');
        }

        $nowSql = (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d H:i:s.u');
        $update = $pdo->prepare(
            "UPDATE user_accounts
             SET password_hash = ?, token_version = token_version + 1, updated_at = ?
             WHERE user_id = ? AND token_version = ?"
        );
        $update->execute([$passwordHash, $nowSql, $userId, $expectedTokenVersion]);

        if ($update->rowCount() !== 1) {
            throw new AuthException('Authentication required.');
        }

        $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
        $auditCtx = audit_begin_operation($pdo);
        audit_finish_operation($pdo, $auditCtx, [
            'module_code' => 'auth',
            'action_code' => 'password_changed',
            'event_status' => 'Success',
            'actor_user_id' => $userId,
            'actor_username' => $user['login_email'],
            'actor_role' => $user['role'],
            'actor_display_name' => $user['display_name'],
            'session_id' => $authContext['session_id'] ?? null,
            'target_type' => 'user_account',
            'target_id' => (string) $userId,
            'description' => 'Password changed; existing authentication credentials invalidated.',
            'reason' => null,
            'http_method' => $context['http_method'] ?? null,
            'endpoint' => $context['endpoint'] ?? null,
            'request_id' => $context['request_id'] ?? null,
            'ip_address' => $context['ip_address'] ?? null,
            'user_agent' => $context['user_agent'] ?? null,
        ], $macKey);

        $pdo->commit();
    } catch (\Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

function auth_controller_emit(array $response): void
{
    $GLOBALS['_STAGE2B1B1_EMIT_COUNT'] = ($GLOBALS['_STAGE2B1B1_EMIT_COUNT'] ?? 0) + 1;
    $GLOBALS['_STAGE2B1B1_LAST_RESPONSE'] = $response;
    emit_response($response);
}

function auth_build_no_store_message_response(string $message, int $statusCode): array
{
    $response = build_error_response($message, $statusCode);
    $response['headers'] = array_merge(
        $response['headers'],
        build_no_store_headers()
    );
    return $response;
}

function auth_build_no_store_json_response(array $payload, int $statusCode): array
{
    $response = build_json_response($payload, $statusCode);
    $response['headers'] = array_merge(
        $response['headers'],
        build_no_store_headers()
    );
    return $response;
}

function auth_audit_denial(PDO $pdo, array $config, array $context, string $actionCode, string $description): void
{
    try {
        $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');

        $pdo->beginTransaction();
        try {
            $auditCtx = audit_begin_operation($pdo);
            audit_finish_operation($pdo, $auditCtx, [
                'module_code' => 'auth',
                'action_code' => $actionCode,
                'event_status' => 'Failed',
                'actor_user_id' => null,
                'actor_username' => null,
                'actor_role' => null,
                'actor_display_name' => null,
                'session_id' => null,
                'target_type' => null,
                'target_id' => null,
                'description' => $description,
                'reason' => null,
                'http_method' => $context['http_method'],
                'endpoint' => $context['endpoint'],
                'request_id' => $context['request_id'],
                'ip_address' => $context['ip_address'],
                'user_agent' => $context['user_agent'],
            ], $macKey);
            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) { $pdo->rollBack(); }
            throw $e;
        }
    } catch (\Throwable $e) {
        error_log(sprintf(
            'Denial audit skipped [%s] [%s]: %s',
            $context['request_id'] ?? '?',
            $actionCode,
            $e->getMessage()
        ));
    }
}

const REFRESH_TOKEN_LENGTH = 43;
const REFRESH_TOKEN_PATTERN = '/^[A-Za-z0-9_-]{43}$/';

function auth_runtime_apply_reuse(
    PDO $pdo,
    array $auditCtx,
    array $tokenRow,
    array $sessionRow,
    array $lockedUser,
    array $context,
    string $macKey
): void {
    $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
    auth_revoke_session($pdo, $sessionRow['session_id'], 'Refresh token reuse detected', $now);
    audit_finish_operation($pdo, $auditCtx, [
        'module_code' => 'auth',
        'action_code' => 'refresh_reuse_detected',
        'event_status' => 'Warning',
        'actor_user_id' => $lockedUser['user_id'],
        'actor_username' => $lockedUser['login_email'],
        'actor_role' => $lockedUser['role'],
        'actor_display_name' => $lockedUser['display_name'],
        'session_id' => $sessionRow['session_id'],
        'target_type' => 'session',
        'target_id' => (string) $sessionRow['session_id'],
        'description' => 'Previously consumed refresh token presented. Session revoked.',
        'reason' => 'Refresh token reuse detected',
        'http_method' => $context['http_method'],
        'endpoint' => $context['endpoint'],
        'request_id' => $context['request_id'],
        'ip_address' => $context['ip_address'],
        'user_agent' => $context['user_agent'],
    ], $macKey);
}

function auth_runtime_refresh(PDO $pdo, array $config, array $context, string $refreshCookie): array
{
    $digest = hash('sha256', $refreshCookie, true);

    $stmt = $pdo->prepare(
        "SELECT * FROM security_tokens
         WHERE token_digest = ? AND purpose = 'refresh'
         LIMIT 1"
    );
    pdo_bind_binary($stmt, 1, $digest);
    $stmt->execute();
    $tokenRow = $stmt->fetch(PDO::FETCH_ASSOC);

    if ($tokenRow === false) {
        throw new ChallengeException('Authentication required.');
    }

    $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');
    $jwtKey = config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY');
    $rateStorage = ['dir' => $config['rate_limit']['storage_dir']];

    $pdo->beginTransaction();
    try {
        $stmtLock = $pdo->prepare(
            "SELECT * FROM security_tokens
             WHERE token_id = ? AND purpose = 'refresh'
             FOR UPDATE"
        );
        $stmtLock->execute([$tokenRow['token_id']]);
        $lockedToken = $stmtLock->fetch(PDO::FETCH_ASSOC);

        $stmtSess = $pdo->prepare(
            "SELECT * FROM auth_sessions WHERE session_id = ? FOR UPDATE"
        );
        $stmtSess->execute([$lockedToken['session_id']]);
        $sessionRow = $stmtSess->fetch(PDO::FETCH_ASSOC);

        if ($sessionRow === false) {
            throw new ChallengeException('Authentication required.');
        }

        $lockedUser = auth_lock_user_for_session($pdo, $sessionRow['user_id']);

        // Per-session refresh rate limit, enforced before the user-status checks
        // (restored from 086cc51; the idle-expiry commit had moved it later).
        $sessionScope = bin2hex(hash('sha256', 'session:' . $sessionRow['session_uuid'], true));
        rate_limit_check($rateStorage, $sessionScope, 'post_auth_refresh', 60, 300);

        $sessionExpiresAt = new DateTimeImmutable($sessionRow['expires_at'], new DateTimeZone('UTC'));
        $nowUtc = new DateTimeImmutable('now', new DateTimeZone('UTC'));

        if ($sessionExpiresAt <= $nowUtc) {
            throw new ChallengeException('Authentication required.');
        }

        if ($sessionRow['revoked_at'] !== null) {
            throw new ChallengeException('Authentication required.');
        }

        $sessionRemembered = filter_var($sessionRow['remembered'] ?? false, FILTER_VALIDATE_BOOLEAN);
        if (auth_session_idle_expired($sessionRow['last_seen_at'] ?? null, (string) $sessionRow['created_at'], $nowUtc->getTimestamp(), $sessionRemembered)) {
            $auditCtx = audit_begin_operation($pdo);
            auth_revoke_session($pdo, (int) $sessionRow['session_id'], 'Idle timeout', $nowUtc);
            audit_finish_operation($pdo, $auditCtx, [
                'module_code' => 'auth',
                'action_code' => 'logout',
                'event_status' => 'Success',
                'actor_user_id' => (int) $lockedUser['user_id'],
                'actor_username' => $lockedUser['login_email'],
                'actor_role' => $lockedUser['role'],
                'actor_display_name' => $lockedUser['display_name'],
                'session_id' => (int) $sessionRow['session_id'],
                'target_type' => 'session',
                'target_id' => (string) $sessionRow['session_id'],
                'description' => 'User session expired after 30 minutes of inactivity.',
                'reason' => 'Idle timeout',
                'http_method' => $context['http_method'],
                'endpoint' => $context['endpoint'],
                'request_id' => $context['request_id'],
                'ip_address' => $context['ip_address'],
                'user_agent' => $context['user_agent'],
            ], $macKey);
            $pdo->commit();
            return ['type' => 'expired'];
        }

        if ($lockedUser['status'] !== 'Active') {
            throw new ChallengeException('Authentication required.');
        }

        if ($lockedUser['role'] === 'student') {
            $authenticationSource = (string) ($sessionRow['authentication_source'] ?? 'password');
            if ($authenticationSource === 'development_mock' && !student_auth_mock_is_available($config)) {
                student_auth_record_eligibility_denied($pdo, $config, (int) $lockedUser['user_id'], 'development_mock_unavailable');
                throw new ChallengeException('Authentication required.');
            }
            // Re-check the canonical Student identity at refresh time. This
            // deliberately does not require an active enrollment; object
            // ownership is enforced separately by require_owned_enrollment().
            auth_assert_student_eligible($pdo, $config, (int) $lockedUser['user_id'], true);
        }

        if ((int) $sessionRow['issued_token_version'] !== (int) $lockedUser['token_version']) {
            throw new ChallengeException('Authentication required.');
        }

        if ((int) $lockedToken['user_id'] !== (int) $sessionRow['user_id']) {
            throw new ChallengeException('Authentication required.');
        }

        if ((int) $lockedToken['session_id'] !== (int) $sessionRow['session_id']) {
            throw new ChallengeException('Authentication required.');
        }

        if ($lockedToken['family_uuid'] === null || $lockedToken['family_uuid'] === '') {
            throw new ChallengeException('Authentication required.');
        }

        if (!preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i', $lockedToken['family_uuid'])) {
            throw new ChallengeException('Authentication required.');
        }

        // Defer the audit-chain row lock until all Student provenance and
        // eligibility checks have passed. Those checks may append a denial on
        // an independent connection so a rejected refresh cannot lose its
        // audit evidence to this transaction's rollback.
        $auditCtx = audit_begin_operation($pdo);

        if ($lockedToken['used_at'] !== null) {
            $usedAt = new DateTimeImmutable($lockedToken['used_at'], new DateTimeZone('UTC'));
            $ageSeconds = $nowUtc->getTimestamp() - $usedAt->getTimestamp();
            $childCheck = $pdo->prepare(
                "SELECT COUNT(*)
                   FROM security_tokens
                  WHERE parent_token_id = ?
                    AND purpose = 'refresh'
                    AND revoked_at IS NULL"
            );
            $childCheck->execute([$lockedToken['token_id']]);
            if ($ageSeconds >= 0 && $ageSeconds <= 10 && (int) $childCheck->fetchColumn() === 1) {
                $pdo->rollBack();
                return ['type' => 'concurrent'];
            }
            if ($sessionRow['revoked_at'] === null) {
                auth_runtime_apply_reuse($pdo, $auditCtx, $lockedToken, $sessionRow, $lockedUser, $context, $macKey);
                $pdo->commit();
                return ['type' => 'reuse'];
            }
            throw new ChallengeException('Authentication required.');
        }

        $parentExpiry = new DateTimeImmutable($lockedToken['expires_at'], new DateTimeZone('UTC'));

        if ($parentExpiry <= $nowUtc) {
            throw new ChallengeException('Authentication required.');
        }

        if ($lockedToken['revoked_at'] !== null) {
            throw new ChallengeException('Authentication required.');
        }

        $childExpiry = $parentExpiry < $sessionExpiresAt ? $parentExpiry : $sessionExpiresAt;

        if ($childExpiry <= $nowUtc) {
            throw new AuthException('Child refresh token would be immediately expired.');
        }

        $upd = $pdo->prepare(
            "UPDATE security_tokens SET used_at = ? WHERE token_id = ? AND used_at IS NULL"
        );
        $nowSql = $nowUtc->format('Y-m-d H:i:s.u');
        $upd->execute([$nowSql, $lockedToken['token_id']]);

        if ($upd->rowCount() !== 1) {
            throw new AuthException('Failed to mark token consumed.');
        }

        $rawBytes = random_bytes(32);
        $childRawToken = base64url_encode($rawBytes);
        $childDigest = hash('sha256', $childRawToken, true);
        $childExpiresSql = $childExpiry->format('Y-m-d H:i:s.u');

        $stmtIns = $pdo->prepare(
            "INSERT INTO security_tokens
             (purpose, user_id, session_id, token_digest, family_uuid, parent_token_id, issued_at, expires_at)
             VALUES ('refresh', ?, ?, ?, ?, ?, ?, ?)
             RETURNING token_id"
        );
        $stmtIns->bindValue(1, (int) $lockedToken['user_id'], PDO::PARAM_INT);
        $stmtIns->bindValue(2, (int) $lockedToken['session_id'], PDO::PARAM_INT);
        pdo_bind_binary($stmtIns, 3, $childDigest);
        $stmtIns->bindValue(4, $lockedToken['family_uuid'], PDO::PARAM_STR);
        $stmtIns->bindValue(5, (int) $lockedToken['token_id'], PDO::PARAM_INT);
        $stmtIns->bindValue(6, $nowSql, PDO::PARAM_STR);
        $stmtIns->bindValue(7, $childExpiresSql, PDO::PARAM_STR);
        $stmtIns->execute();
        $childTokenId = (int) $stmtIns->fetchColumn();

        $accessResult = auth_issue_access_token($lockedUser, $sessionRow, $jwtKey, 900);
        if (($context['user_activity'] ?? false) === true) {
            $touchSession = $pdo->prepare('UPDATE auth_sessions SET last_seen_at = ? WHERE session_id = ?');
            $touchSession->execute([$nowSql, (int) $sessionRow['session_id']]);
        }

        $childExpiryParsed = new DateTimeImmutable($childExpiresSql, new DateTimeZone('UTC'));
        $responseTime = new DateTimeImmutable('now', new DateTimeZone('UTC'));
        $cookieTtl = max(0, $childExpiryParsed->getTimestamp() - $responseTime->getTimestamp());

        // Rotation is not audited (SEC-005); reuse detection above still is.
        $pdo->commit();

        return [
            'type' => 'rotated',
            'access_token' => $accessResult['token'],
            'child_raw_token' => $childRawToken,
            'cookie_ttl' => $sessionRemembered ? $cookieTtl : null,
            'user_id' => (int) $lockedUser['user_id'],
        ];
    } catch (\Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

function auth_runtime_logout(PDO $pdo, array $config, array $context, string $refreshCookie): array
{
    $digest = hash('sha256', $refreshCookie, true);

    $stmt = $pdo->prepare(
        "SELECT * FROM security_tokens
         WHERE token_digest = ? AND purpose = 'refresh'
         LIMIT 1"
    );
    pdo_bind_binary($stmt, 1, $digest);
    $stmt->execute();
    $tokenRow = $stmt->fetch(PDO::FETCH_ASSOC);

    if ($tokenRow === false) {
        return ['type' => 'completed'];
    }

    $macKey = config_key_bytes_at_least($config['audit']['mac_key_b64'], 32, 'AUDIT_MAC_KEY');

    $pdo->beginTransaction();
    try {
        $stmtLock = $pdo->prepare(
            "SELECT * FROM security_tokens
             WHERE token_id = ? AND purpose = 'refresh'
             FOR UPDATE"
        );
        $stmtLock->execute([$tokenRow['token_id']]);
        $lockedToken = $stmtLock->fetch(PDO::FETCH_ASSOC);

        if ($lockedToken['purpose'] !== 'refresh' || $lockedToken['user_id'] === null || $lockedToken['session_id'] === null) {
            throw new AuthException('Corrupt refresh token row.');
        }

        $stmtSess = $pdo->prepare(
            "SELECT * FROM auth_sessions WHERE session_id = ? FOR UPDATE"
        );
        $stmtSess->execute([$lockedToken['session_id']]);
        $sessionRow = $stmtSess->fetch(PDO::FETCH_ASSOC);

        if ($sessionRow === false) {
            throw new AuthException('Session not found for logout.');
        }

        if ((int) $lockedToken['user_id'] !== (int) $sessionRow['user_id']) {
            throw new AuthException('Token-session user mismatch during logout.');
        }

        $lockedUser = auth_lock_user_for_session($pdo, $sessionRow['user_id']);

        if ($sessionRow['revoked_at'] !== null) {
            $pdo->commit();
            return ['type' => 'completed'];
        }

        // Match refresh, password change, and password reset lock ordering:
        // token/session/account first, then the shared audit-chain row.
        $auditCtx = audit_begin_operation($pdo);

        $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
        auth_revoke_session($pdo, $sessionRow['session_id'], 'User logout', $now);

        audit_finish_operation($pdo, $auditCtx, [
            'module_code' => 'auth',
            'action_code' => 'logout',
            'event_status' => 'Success',
            'actor_user_id' => (int) $lockedUser['user_id'],
            'actor_username' => $lockedUser['login_email'],
            'actor_role' => $lockedUser['role'],
            'actor_display_name' => $lockedUser['display_name'],
            'session_id' => (int) $sessionRow['session_id'],
            'target_type' => 'session',
            'target_id' => (string) $sessionRow['session_id'],
            'description' => 'User logged out.',
            'http_method' => $context['http_method'],
            'endpoint' => $context['endpoint'],
            'request_id' => $context['request_id'],
            'ip_address' => $context['ip_address'],
            'user_agent' => $context['user_agent'],
        ], $macKey);

        $pdo->commit();

        return ['type' => 'completed'];
    } catch (\Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

function auth_issue_credentials(PDO $pdo, array $lockedUser, array $config, array $context, string $authenticationSource = 'password', ?string $pendingGoogleSubject = null, bool $remember = false): array
{
    if ($pendingGoogleSubject !== null) {
        if ($authenticationSource !== 'google' || $pendingGoogleSubject === '' || strlen($pendingGoogleSubject) > 255) {
            throw new AuthException('Invalid pending Google identity.');
        }
        $bind = $pdo->prepare(
            'UPDATE user_accounts SET google_subject = ? WHERE user_id = ? AND google_subject IS NULL'
        );
        $bind->execute([$pendingGoogleSubject, (int) $lockedUser['user_id']]);
        if ($bind->rowCount() !== 1) {
            throw new AuthException('Google identity is already linked.');
        }
    }
    $remembered = $remember && $lockedUser['role'] !== 'superadmin';
    $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
    $sessionExpiry = $now->add(new DateInterval('P7D'));
    $refreshExpiry = $sessionExpiry->modify('-1 second');

    $session = auth_create_session(
        $pdo,
        $lockedUser,
        $context['ip_address'],
        $context['user_agent'],
        null,
        $sessionExpiry,
        null,
        $authenticationSource,
        $remembered
    );

    $refreshResult = auth_issue_initial_refresh_token(
        $pdo,
        $session,
        $lockedUser['user_id'],
        $refreshExpiry
    );

    $jwtKey = config_key_bytes_at_least($config['jwt']['signing_key_b64'], 32, 'JWT_SIGNING_KEY');
    $accessResult = auth_issue_access_token(
        $lockedUser,
        $session,
        $jwtKey,
        900
    );

    $refreshExpiryUtc = DateTimeImmutable::createFromFormat(
        'Y-m-d H:i:s.u',
        $refreshResult['expires_at'],
        new DateTimeZone('UTC')
    );
    $responseTime = new DateTimeImmutable('now', new DateTimeZone('UTC'));
    $cookieTtl = max(0, $refreshExpiryUtc->getTimestamp() - $responseTime->getTimestamp());

    return [
        'session' => $session,
        'refresh_token' => $refreshResult['raw_token'],
        'access_token' => $accessResult['token'],
        'access_claims' => $accessResult['claims'],
        'cookie_ttl' => $remembered ? $cookieTtl : null,
        'remembered' => $remembered,
    ];
}
