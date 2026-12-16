<?php

declare(strict_types=1);

// Backlog 12.8 Superadmin sign-in page, DB-free checks. The HTTP behaviour is in tests/database/superadmin_split_integration.php.
require_once __DIR__ . '/../../backend/app/config.php';
require_once __DIR__ . '/../../backend/app/jwt.php';
require_once __DIR__ . '/../../backend/app/validation.php';
require_once __DIR__ . '/../../backend/app/account_identity.php';
require_once __DIR__ . '/../../backend/app/audit_catalogue.php';
require_once __DIR__ . '/../../backend/app/auth_runtime.php';

function assert_page(bool $condition, string $label): void
{
    if (!$condition) {
        fwrite(STDERR, "FAIL: {$label}\n");
        exit(1);
    }
    echo "PASS: {$label}\n";
}

$root = __DIR__ . '/../../';
$read = static fn(string $rel): string => (string) file_get_contents($root . $rel);

foreach (['superadmin', 'admin', 'faculty', 'secretary', 'student'] as $role) {
    assert_page(auth_sign_in_path($role) === '/login', "{$role} signs in at /login");
}

$runtime = $read('backend/app/auth_runtime.php');
$loginStart = (int) strpos($runtime, 'function auth_runtime_login(');
$login = substr($runtime, $loginStart, (int) strpos($runtime, "\nfunction ", $loginStart + 10) - $loginStart);
assert_page(!str_contains($login, 'wrong sign-in page.'), 'password login does not refuse Associate Dean on shared /login');
assert_page(str_contains($runtime, 'two_factor_setup_required'), 'mandatory 2FA setup on first sign-in stays enforced');

$google = $read('backend/controllers/GoogleAuthController.php');
assert_page(!str_contains($google, 'wrong sign-in page.'), 'Google Sign-In does not refuse Associate Dean on shared /login');

$reset = $read('backend/controllers/PasswordResetController.php');
assert_page(str_contains($reset, "'sign_in_path' => auth_sign_in_path((string) \$user['role'])"), 'reset-confirm returns sign_in_path for the account role');
$faculty = $read('backend/controllers/FacultyInvitationController.php');
assert_page(str_contains($faculty, "'sign_in_path' => auth_sign_in_path((string) \$account['role'])"), 'faculty activate returns sign_in_path for the account role');

echo "All shared sign-in page checks passed.\n";
