<?php

declare(strict_types=1);

function assert_onboarding_contract(bool $condition, string $label): void
{
    if (!$condition) {
        fwrite(STDERR, "FAIL: {$label}\n");
        exit(1);
    }
    echo "PASS: {$label}\n";
}

$root = dirname(__DIR__, 2);
$faculty = file_get_contents($root . '/backend/controllers/FacultyController.php');
$superadmin = file_get_contents($root . '/backend/controllers/SuperadminController.php');
$facultyInvitation = file_get_contents($root . '/backend/controllers/FacultyInvitationController.php');
$migration = file_get_contents($root . '/database/migrations/017_faculty_structured_name.sql');
$studentManagement = file_get_contents($root . '/frontend/src/pages/admin/PeopleAndAccounts.tsx');
$apiClient = file_get_contents($root . '/frontend/src/services/apiClient.ts');
$facultyActivation = file_get_contents($root . '/frontend/src/pages/auth/ActivateFaculty.tsx');
$studentActivation = file_get_contents($root . '/frontend/src/pages/auth/ActivateStudent.tsx');
$secretaryActivation = file_get_contents($root . '/frontend/src/pages/auth/ActivateSecretary.tsx');
$resetPassword = file_get_contents($root . '/frontend/src/pages/auth/ResetPassword.tsx');
$passwordChangeCard = file_get_contents($root . '/frontend/src/components/PasswordChangeCard.tsx');
$ssoLogin = file_get_contents($root . '/frontend/src/pages/auth/SsoLogin.tsx');

assert_onboarding_contract(is_string($faculty) && is_string($superadmin) && is_string($studentManagement), 'Student onboarding sources are readable');
assert_onboarding_contract(str_contains($superadmin, 'account_identity_name_parts'), 'Student create uses structured account_identity_name_parts validation');
assert_onboarding_contract(!str_contains($superadmin, 'if (empty($firstName) && !empty($name))'), 'Student create does not guess components by splitting a whole name');
assert_onboarding_contract(str_contains($superadmin, 'people_student_create'), 'Superadmin Student create handler exists');
assert_onboarding_contract(str_contains($studentManagement, 'firstName:') && !str_contains($studentManagement, 'name: fullName'), 'Student UI sends structured name fields without a whole-name field');

assert_onboarding_contract(str_contains($migration, 'name_prefix') && str_contains($migration, 'first_name') && str_contains($migration, 'last_name') && str_contains($migration, 'ADD COLUMN IF NOT EXISTS'), 'Faculty structured name columns are additive and nullable');
assert_onboarding_contract(
    str_contains($facultyInvitation, 'faculty_invitation_name_parts_from_payload')
        && str_contains($facultyInvitation, 'pi.name_prefix AS canonical_name_prefix'),
    'Faculty invitation persists and returns canonical structured components'
);
assert_onboarding_contract(str_contains($facultyInvitation, "'prefix' => \$row['canonical_name_prefix']"), 'Faculty response keeps prefix mapped to the canonical prefix field');
assert_onboarding_contract(str_contains($facultyInvitation, 'name_parts_from_payload($body[\'data\'])'), 'Faculty invitation validates structured payloads without legacy splitting');

foreach ([$facultyActivation, $studentActivation] as $activation) {
    assert_onboarding_contract(is_string($activation) && str_contains($activation, 'minLength={8}'), 'Activation password fields expose the server minimum');
    assert_onboarding_contract(str_contains($activation, 'maxLength={256}'), 'Activation password fields allow decomposed NFC input while validation enforces 32 normalized code points');
    assert_onboarding_contract(str_contains($activation, '8–32 characters'), 'Activation password requirements show the 8–32 character range');
    assert_onboarding_contract(str_contains($activation, 'Use at most 32 characters.'), 'Activation password length error uses the approved copy');
    assert_onboarding_contract(str_contains($activation, 'validatePasswordRequirements') && str_contains($activation, 'PasswordRequirement'), 'Activation password requirements are visible and live');
    assert_onboarding_contract(str_contains($activation, "type={showPassword ? 'text' : 'password'}"), 'Activation password has an accessible reveal control');
    assert_onboarding_contract(str_contains($activation, 'aria-controls="') && str_contains($activation, 'aria-pressed=') && str_contains($activation, 'focus-visible:ring-inset'), 'Activation reveal control is wired to its input, exposes pressed state, and has a keyboard focus ring');
}
foreach ([
    'Secretary activation' => $secretaryActivation,
    'Password reset' => $resetPassword,
    'Password change card' => $passwordChangeCard,
] as $formName => $formSource) {
    assert_onboarding_contract(is_string($formSource) && str_contains($formSource, 'maxLength={256}'), "{$formName} permits decomposed NFC input while live validation enforces 32 normalized code points");
    assert_onboarding_contract(str_contains($formSource, 'Use at most 32 characters.'), "{$formName} uses the approved maximum-length copy");
    assert_onboarding_contract(str_contains($formSource, 'focus-visible:ring-inset') && str_contains($formSource, 'aria-controls="') && str_contains($formSource, 'aria-pressed='), "{$formName} reveal controls keep the accessible control contract");
}
assert_onboarding_contract(str_contains($secretaryActivation, '8–32 characters') && str_contains($resetPassword, '8–32 characters'), 'Set-password forms show the 8–32 character requirement');
assert_onboarding_contract(str_contains($passwordChangeCard, '8–32 characters'), 'Password change card lists the 8–32 character requirement');
assert_onboarding_contract(str_contains($ssoLogin, 'aria-controls="login-password"') && str_contains($ssoLogin, 'aria-controls="google-link-password"') && str_contains($ssoLogin, 'aria-pressed='), 'Sign-in and Google linking prompts have visible reveal controls');
$loginPasswordStart = strpos($ssoLogin, 'id="login-password"');
$loginPasswordAttributes = substr($ssoLogin, (int) $loginPasswordStart, 400);
assert_onboarding_contract($loginPasswordStart !== false && !str_contains($loginPasswordAttributes, 'maxLength'), 'Sign-in password keeps accepting existing passwords (no maximum)');
// REG-003: invitation acceptance is password-only; Google is linked from the profile afterwards.
assert_onboarding_contract(str_contains($apiClient, "request('POST', '/auth/faculty/activate', { token, password })"), 'Faculty activation sends only the token and password');
assert_onboarding_contract(str_contains($apiClient, "request('POST', '/auth/student/activate', { token, password })"), 'Student activation sends only the token and password');
foreach (['Faculty' => $facultyActivation, 'Student' => $studentActivation] as $role => $activation) {
    assert_onboarding_contract(!str_contains($activation, 'google.accounts') && !str_contains($activation, 'credential'), "{$role} activation does not offer Google");
}
foreach (['FacultyInvitationController.php', 'StudentAuthController.php'] as $controller) {
    $source = (string) file_get_contents(__DIR__ . '/../../backend/controllers/' . $controller);
    assert_onboarding_contract(!str_contains($source, "['token', 'password', 'credential']") && !str_contains($source, "\$data['credential']"), "{$controller} rejects a Google credential during acceptance");
}

echo "ALL ONBOARDING NAME AND PASSWORD CONTRACT TESTS PASSED.\n";
