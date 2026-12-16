<?php

declare(strict_types=1);

/*
 * Account administration for the system administrator (docs/contracts/roles.md section 7). Not an app feature:
 * the Superadmin account is created, its email moved and its 2FA reset (lockout) only here, on the server. Every command prints what it will do,
 * asks "Type YES to continue", runs in one transaction and audits as System with the reason.
 *
 * Usage (inside the web container):
 *   docker compose exec web php /var/www/html/backend/bin/account-admin.php create-superadmin [--skip-if-exists] --email <e> --first <f> --last <l> [--prefix <p> --middle <m> --suffix <s>] --reason "..."
 *   docker compose exec web php /var/www/html/backend/bin/account-admin.php reset-superadmin-2fa --reason "..."
 *   docker compose exec web php /var/www/html/backend/bin/account-admin.php move-email --to <new email> --reason "..."
 *   docker compose exec web php /var/www/html/backend/bin/account-admin.php unretire-email <email> --reason "..."
 */

require __DIR__ . '/../app/bootstrap.php';
require_once __DIR__ . '/../controllers/StudentAuthController.php';
require_once __DIR__ . '/../controllers/SuperadminController.php';
require_once __DIR__ . '/../controllers/FacultyInvitationController.php';

function account_admin_fail(string $message): never
{
    fwrite(STDERR, $message . "\n");
    exit(1);
}

/** @return array{0: string, 1: array<string, string>} the command and its --options; a bare word after the command is "arg". */
function account_admin_args(array $argv): array
{
    $command = $argv[1] ?? '';
    $options = [];
    for ($i = 2; $i < count($argv); $i++) {
        if ($argv[$i] === '--skip-if-exists') {
            $options['skip-if-exists'] = '1';
        } elseif (str_starts_with($argv[$i], '--')) {
            $options[substr($argv[$i], 2)] = $argv[++$i] ?? '';
        } else {
            $options['arg'] = $argv[$i];
        }
    }
    return [$command, $options];
}

/** The one Superadmin account (any status), locked; null when none exists. */
function account_admin_superadmin(PDO $pdo): ?array
{
    $row = $pdo->query("SELECT user_id, login_email, display_name, role, status FROM user_accounts WHERE role = 'superadmin' FOR UPDATE")->fetch(PDO::FETCH_ASSOC);
    return $row === false ? null : $row;
}

function account_admin_dean(PDO $pdo): ?array
{
    $row = $pdo->query("SELECT user_id, login_email, display_name, role, status FROM user_accounts WHERE role = 'admin' FOR UPDATE")->fetch(PDO::FETCH_ASSOC);
    return $row === false ? null : $row;
}

function account_admin_send_dean_invitation(PDO $pdo, array $config, array $result, array $context): void
{
    $link = app_url($config, '/activate-faculty', ['token' => $result['token']]);
    $sent = send_email($result['email'], 'DentiSYS Dean Invitation', email_dean_invitation_html($result['name'], $result['email'], $link), $config, true);
    if (!$sent) {
        $pdo->beginTransaction();
        first_dean_invitation_delivery_failed($pdo, $config, $result, $context);
        $pdo->commit();
        account_admin_fail('The Dean invitation email was not delivered and its link was revoked. Fix mail delivery and run the command again.');
    }
    echo "Dean invitation email sent to {$result['email']}.\n";
    if (!empty($config['show_dev_invitation_link'])) echo "Development Dean invitation link: {$link}\n";
}

function account_admin_send_associate_dean_invitation(PDO $pdo, array $config, array $invitation): void
{
    $link = app_url($config, '/activate-faculty', ['token' => $invitation['token']]);
    $sent = faculty_invitation_send_recorded($pdo, $config, (int) $invitation['userId'], $invitation['email'], $invitation['name'], 'DentiSYS Associate Dean Invitation',
        'Associate Dean Invitation', email_superadmin_invitation_html($invitation['name'], $invitation['email'], $link), (int) $invitation['userId']);
    if (!$sent) {
        $pdo->prepare("UPDATE security_tokens SET revoked_at = CURRENT_TIMESTAMP(6), revocation_reason = 'Associate Dean invitation email delivery failed' WHERE token_id = ? AND used_at IS NULL AND revoked_at IS NULL")
            ->execute([$invitation['tokenId']]);
        account_admin_fail('The invitation email was not delivered and its link was revoked. Fix mail delivery and run the command again.');
    }
    echo "Invitation email sent to {$invitation['email']}.\n";
    if (!empty($config['show_dev_invitation_link'])) echo "Development invitation link: {$link}\n";
}

function account_admin_confirm(array $plan): void
{
    echo "This will:\n";
    foreach ($plan as $line) echo "  - {$line}\n";
    echo 'Type YES to continue: ';
    if (trim((string) fgets(STDIN)) !== 'YES') account_admin_fail('Cancelled. Nothing was changed.');
}

$config = app_config();
$pdo = create_pdo($config);
[$command, $options] = account_admin_args($argv);
$reason = trim((string) ($options['reason'] ?? ''));
$allowedCommands = [
    'create-superadmin',
    'create-associate-dean',
    'create-dean',
    'bootstrap-leadership',
    'reset-superadmin-2fa',
    'reset-associate-dean-2fa',
    'move-email',
    'move-associate-dean-email',
    'unretire-email',
];
if (!in_array($command, $allowedCommands, true)) {
    account_admin_fail('Usage: account-admin.php create-associate-dean|create-superadmin|create-dean|bootstrap-leadership|reset-associate-dean-2fa|reset-superadmin-2fa|move-associate-dean-email|move-email|unretire-email ... --reason "..."');
}
if (mb_strlen($reason) < 8 || mb_strlen($reason) > 240) account_admin_fail('--reason is required (8 to 240 characters).');
$systemActor = ['user_id' => null, 'login_email' => null, 'role' => 'system', 'display_name' => 'System', 'session_id' => null];
$context = ['request_id' => 'account-admin-' . uuid_v4_string(), 'ip_address' => null, 'user_agent' => 'backend/bin/account-admin.php',
    'http_method' => 'CLI', 'endpoint' => 'bin/account-admin.php ' . $command];

try {
    $afterCommit = [];
    if ($command === 'create-superadmin' || $command === 'create-associate-dean') {
        $pdo->beginTransaction();
        if (isset($options['skip-if-exists'])) {
            $pdo->query("SELECT pg_advisory_xact_lock(hashtext('dentisys_superadmin'))");
            if (account_admin_superadmin($pdo) !== null) {
                $pdo->rollBack();
                echo "Associate Dean already exists; nothing to do.\n";
                exit(0);
            }
        }
        $invitation = superadmin_invitation_issue($pdo, $config, [
            'email' => (string) ($options['email'] ?? ''), 'prefix' => $options['prefix'] ?? null, 'firstName' => $options['first'] ?? null,
            'middleName' => $options['middle'] ?? null, 'lastName' => $options['last'] ?? null, 'suffix' => $options['suffix'] ?? null,
        ], $reason, $systemActor, $context);
        account_admin_confirm(["create the Associate Dean account for {$invitation['name']} ({$invitation['email']}) as Pending Activation, or replace its still-unused set-password link",
            'email a set-password link to that address (expires in 7 days); the Associate Dean sets up 2FA at the first sign-in']);
        $pdo->commit();
        account_admin_send_associate_dean_invitation($pdo, $config, $invitation);
    } elseif ($command === 'create-dean') {
        $pdo->beginTransaction();
        if (isset($options['skip-if-exists'])) {
            $pdo->query("SELECT pg_advisory_xact_lock(hashtext('dentisys_first_dean'))");
            if (account_admin_dean($pdo) !== null) {
                $pdo->rollBack();
                echo "Dean already exists; nothing to do.\n";
                exit(0);
            }
        }
        $deanResult = first_dean_invitation_issue($pdo, $config, [
            'email' => (string) ($options['email'] ?? ''), 'prefix' => $options['prefix'] ?? null, 'firstName' => $options['first'] ?? null,
            'middleName' => $options['middle'] ?? null, 'lastName' => $options['last'] ?? null, 'suffix' => $options['suffix'] ?? null,
        ], $context);
        if ($deanResult['action'] !== 'invited') {
            $pdo->rollBack();
            if ($deanResult['action'] === 'not_configured') {
                account_admin_fail('--email is required.');
            }
            echo $deanResult['message'] . "\n";
            exit(0);
        }
        account_admin_confirm(["create the first Dean account for {$deanResult['name']} ({$deanResult['email']}) as Pending Activation, or replace its expired invitation",
            'email a set-password link to that address (expires in 7 days)']);
        $pdo->commit();
        account_admin_send_dean_invitation($pdo, $config, $deanResult, $context);
    } elseif ($command === 'bootstrap-leadership') {
        $pdo->beginTransaction();
        $pdo->query("SELECT pg_advisory_xact_lock(hashtext('dentisys_first_dean'))");
        $pdo->query("SELECT pg_advisory_xact_lock(hashtext('dentisys_superadmin'))");
        $skipExisting = isset($options['skip-if-exists']);
        $plan = [];
        $deanInvitation = null;
        $assocInvitation = null;
        $existingDean = account_admin_dean($pdo);
        if ($existingDean !== null && $skipExisting) {
            echo "Dean already exists; skipping Dean.\n";
        } else {
            $deanResult = first_dean_invitation_issue($pdo, $config, [
                'email' => (string) ($options['dean-email'] ?? ''), 'prefix' => $options['dean-prefix'] ?? null, 'firstName' => $options['dean-first'] ?? null,
                'middleName' => $options['dean-middle'] ?? null, 'lastName' => $options['dean-last'] ?? null, 'suffix' => $options['dean-suffix'] ?? null,
            ], $context);
            if ($deanResult['action'] === 'not_configured') {
                account_admin_fail('--dean-email is required.');
            }
            if ($deanResult['action'] === 'invited') {
                $deanInvitation = $deanResult;
                $plan[] = "create/reissue the Dean account for {$deanResult['name']} ({$deanResult['email']}) and email a 7-day set-password link";
            } else {
                echo $deanResult['message'] . "\n";
            }
        }
        $existingAssoc = account_admin_superadmin($pdo);
        if ($existingAssoc !== null && $skipExisting) {
            echo "Associate Dean already exists; skipping Associate Dean.\n";
        } else {
            $assocInvitation = superadmin_invitation_issue($pdo, $config, [
                'email' => (string) ($options['associate-dean-email'] ?? ''), 'prefix' => $options['associate-dean-prefix'] ?? null, 'firstName' => $options['associate-dean-first'] ?? null,
                'middleName' => $options['associate-dean-middle'] ?? null, 'lastName' => $options['associate-dean-last'] ?? null, 'suffix' => $options['associate-dean-suffix'] ?? null,
            ], $reason, $systemActor, $context);
            $plan[] = "create/reissue the Associate Dean account for {$assocInvitation['name']} ({$assocInvitation['email']}) and email a 7-day set-password link (2FA required on first sign-in)";
        }
        if ($plan === []) {
            $pdo->rollBack();
            echo "Leadership accounts already exist; nothing to do.\n";
            exit(0);
        }
        account_admin_confirm($plan);
        $pdo->commit();
        if ($deanInvitation !== null) {
            account_admin_send_dean_invitation($pdo, $config, $deanInvitation, $context);
        }
        if ($assocInvitation !== null) {
            account_admin_send_associate_dean_invitation($pdo, $config, $assocInvitation);
        }
    } elseif ($command === 'reset-superadmin-2fa' || $command === 'reset-associate-dean-2fa') {
        $pdo->beginTransaction();
        $superadmin = account_admin_superadmin($pdo);
        if ($superadmin === null || $superadmin['status'] !== 'Active') account_admin_fail('Refused: there is no active Associate Dean account.');
        account_admin_confirm(["remove the authenticator and recovery codes of the Associate Dean {$superadmin['display_name']} ({$superadmin['login_email']})",
            'sign the Associate Dean out everywhere; the next sign-in opens Set up 2FA']);
        $revoke = $pdo->prepare(
            "UPDATE security_tokens
             SET mfa_status = CASE WHEN purpose = 'mfa_credential' THEN 'revoked' ELSE mfa_status END,
                 revoked_at = ?, revocation_reason = 'Reset on the server'
             WHERE user_id = ? AND purpose IN ('mfa_credential', 'mfa_recovery') AND revoked_at IS NULL"
        );
        $revoke->execute([(new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d H:i:s.u'), $superadmin['user_id']]);
        if ($revoke->rowCount() === 0) account_admin_fail('Refused: the Associate Dean does not use 2FA.');
        people_end_sessions($pdo, (int) $superadmin['user_id'], '2FA reset on the server');
        audit_record_action($pdo, $config, $systemActor, 'people', 'superadmin_2fa_reset', 'user_account', (string) $superadmin['user_id'],
            "Reset 2FA for the Associate Dean {$superadmin['display_name']} on the server.", ['reason' => $reason, 'context' => $context]);
        $pdo->commit();
    } elseif ($command === 'move-email' || $command === 'move-associate-dean-email') {
        $email = validate_institutional_email((string) ($options['to'] ?? ''));
        $pdo->beginTransaction();
        $superadmin = account_admin_superadmin($pdo);
        if ($superadmin === null || $superadmin['status'] !== 'Active') account_admin_fail('Refused: there is no active Associate Dean account.');
        account_move_email_check($pdo, $superadmin, $email);
        account_admin_confirm(["move the Associate Dean {$superadmin['display_name']} from {$superadmin['login_email']} to {$email}", "retire {$superadmin['login_email']} for good",
            'sign the Associate Dean out, remove the password, 2FA and Google link, and email a password-setup link to the new address only']);
        $send = account_move_email($pdo, $config, array_merge($systemActor, ['context' => $context]), $superadmin, $email, $reason, false);
        $pdo->commit();
        $send();
    } else {
        $email = validate_email((string) ($options['arg'] ?? ''));
        $pdo->beginTransaction();
        $stmt = $pdo->prepare('SELECT user_id FROM retired_emails WHERE email = ? FOR UPDATE');
        $stmt->execute([$email]);
        $formerOwner = $stmt->fetchColumn();
        if ($formerOwner === false) account_admin_fail("{$email} is not a retired address.");
        account_admin_confirm(["release {$email} so it can be used again"]);
        $pdo->prepare('DELETE FROM retired_emails WHERE email = ?')->execute([$email]);
        audit_record_action($pdo, $config, $systemActor, 'people', 'email_unretired', 'user_account', (string) $formerOwner,
            "Released the retired email {$email}.", ['reason' => $reason, 'context' => $context]);
        $pdo->commit();
    }
} catch (SuperadminConflict | ValidationException | DomainException $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    account_admin_fail('Refused: ' . ($e instanceof ValidationException ? ($e->getErrors()[0]['message'] ?? 'invalid input') : $e->getMessage()));
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    account_admin_fail('Failed, nothing was changed: ' . $e->getMessage());
}
echo "Done.\n";
