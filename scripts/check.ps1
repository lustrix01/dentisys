# Pre-handoff gate for runtime changes (README A12). Runs, in order: Compose config checks (development,
# single-server, single-server with the mailpit profile), a pruned single-pass scan for removed runtime
# and MariaDB/phpMyAdmin references, the frontend build and unit tests, the git hook tests, a combined
# Docker PHP check (production-validator negative test, PHP lint, backend PHP tests, documentation contract),
# and the mocked Playwright browser tests (npm run test:e2e with E2E_USE_DIST=1).
# Needs Docker running and the development images built once (start-dev.ps1).
# Optional: -DocsOnly runs only `git diff --check` and tests/documentation/doc_contract_test.php in Docker,
# recording a `.docs` stamp so doc-only commits can carry forward a prior `.check` stamp safely.
[CmdletBinding()]
param(
    [switch]$DocsOnly
)

$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $root
. (Join-Path $PSScriptRoot 'test-stamp.ps1')
$treeAtStart = Get-WorkTreeId  # publish-images.ps1 accepts only content that passed

if ($DocsOnly) {
    & git diff --check
    if ($LASTEXITCODE -ne 0) { throw 'git diff --check failed.' }

    & docker compose run --rm --no-deps -v "${root}:/workspace:ro" web php /workspace/tests/documentation/doc_contract_test.php
    if ($LASTEXITCODE -ne 0) { throw 'Documentation contract test failed.' }

    Write-TestStamp 'docs' $treeAtStart
    Write-Host 'PASS: Documentation contract passed.'
    return
}

& docker compose config --quiet
if ($LASTEXITCODE -ne 0) { throw 'Docker Compose configuration is invalid.' }

$devServices = & docker compose config --services
if ($devServices -notcontains 'pgadmin') { throw 'Default development Compose must include pgAdmin.' }

$singleServerServices = & docker compose --env-file .env.single-server.example -f docker-compose.web.yml -f docker-compose.database.yml config --services
if ($singleServerServices -contains 'pgadmin' -or $singleServerServices -contains 'mailpit') {
    throw 'Single-server Compose must not include development-only services.'
}
# EML-001: Mailpit joins single-server only through the CUSTOM e-mail profile.
$customServices = & docker compose --env-file .env.single-server.example -f docker-compose.web.yml -f docker-compose.database.yml --profile mailpit config --services
if ($customServices -notcontains 'mailpit' -or $customServices -contains 'pgadmin') {
    throw 'Single-server CUSTOM e-mail profile must add Mailpit and nothing else.'
}

$compose = Get-Content -LiteralPath (Join-Path $root 'docker-compose.yml') -Raw
if ($compose -match 'DB_HOST_PORT|xampp|XAMPP') { throw 'Docker Compose still contains a removed native-runtime reference.' }
if ($compose -notmatch 'postgres:18') { throw 'Docker Compose must use PostgreSQL 18.' }
if ($compose -match 'phpmyadmin|mariadb:') { throw 'Docker Compose contains a removed MariaDB/phpMyAdmin runtime reference.' }

# ratelimit, maintenance-backups and email_outbox.log are gitignored runtime data of the dev stack (backend/storage);
# a counter's Unix timestamp once held '3306' and failed the scan below.
$skipDirs = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@('vendor', 'node_modules', 'archive', 'test-results', 'dist', '.git', 'ratelimit', 'maintenance-backups'),
    [System.StringComparer]::OrdinalIgnoreCase
)
$obsoleteRegex = [regex]::new(
    'email_mfa|EMAIL_OTP_HMAC_KEY|XAMPP|xampp',
    [System.Text.RegularExpressions.RegexOptions]::IgnoreCase -bor [System.Text.RegularExpressions.RegexOptions]::Compiled
)
$compatibilityPatterns = @(
    'lastInsertId', 'INSERT IGNORE', 'ON DUPLICATE KEY', 'LAST_INSERT_ID',
    'GROUP_CONCAT', 'JSON_SET', 'JSON_EXTRACT', 'JSON_UNQUOTE', 'IFNULL(',
    'DATE_ADD', 'DATEDIFF(', 'FIND_IN_SET', 'mysql:', '3306'
)
$compatibilityRegex = [regex]::new(
    (($compatibilityPatterns | ForEach-Object { [regex]::Escape($_) }) -join '|'),
    [System.Text.RegularExpressions.RegexOptions]::IgnoreCase -bor [System.Text.RegularExpressions.RegexOptions]::Compiled
)
$joinedUpdateRegex = [regex]::new(
    'UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+[A-Za-z_][A-Za-z0-9_]*\s+JOIN\s+',
    [System.Text.RegularExpressions.RegexOptions]::IgnoreCase -bor [System.Text.RegularExpressions.RegexOptions]::Singleline -bor [System.Text.RegularExpressions.RegexOptions]::Compiled
)

foreach ($scanRoot in @('backend', 'tests', 'e2e', 'frontend')) {
    $startDir = Join-Path $root $scanRoot
    if (-not [System.IO.Directory]::Exists($startDir)) { continue }
    $isRuntimeRoot = ($scanRoot -eq 'backend' -or $scanRoot -eq 'frontend')

    $dirs = [System.Collections.Generic.Stack[string]]::new()
    $dirs.Push($startDir)
    while ($dirs.Count -gt 0) {
        $currentDir = $dirs.Pop()
        foreach ($subDir in [System.IO.Directory]::EnumerateDirectories($currentDir)) {
            $dirName = [System.IO.Path]::GetFileName($subDir)
            if (-not $skipDirs.Contains($dirName)) {
                $dirs.Push($subDir)
            }
        }
        foreach ($filePath in [System.IO.Directory]::EnumerateFiles($currentDir)) {
            if ([System.IO.Path]::GetFileName($filePath) -eq 'email_outbox.log') { continue }
            $raw = [System.IO.File]::ReadAllText($filePath)
            if ($isRuntimeRoot) {
                $ext = [System.IO.Path]::GetExtension($filePath)
                if ($ext -eq '.php' -or $ext -eq '.ts' -or $ext -eq '.tsx') {
                    if ($obsoleteRegex.IsMatch($raw)) {
                        throw "Removed runtime references remain in $filePath."
                    }
                }
            }
            $compatMatch = $compatibilityRegex.Match($raw)
            if ($compatMatch.Success) {
                $lineNumber = 1 + ($raw.Substring(0, $compatMatch.Index).Split("`n").Length - 1)
                throw "PostgreSQL compatibility regression ($($compatMatch.Value)): ${filePath}:${lineNumber}"
            }
            if ($joinedUpdateRegex.IsMatch($raw)) {
                throw "MariaDB joined UPDATE remains active in $filePath."
            }
        }
    }
}

# Frontend build and unit tests run natively, like the browser tests below (about twice as fast as in Docker on
# Windows; they use frontend/node_modules, which the browser tests need anyway).
& npm --prefix frontend run build
if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }

& npm --prefix frontend test
if ($LASTEXITCODE -ne 0) { throw 'Frontend unit tests failed.' }

# The commit-message rules and the guard that stops Claude skipping them (tests/workflow/).
& node --test tests/workflow/
if ($LASTEXITCODE -ne 0) { throw 'Git hook tests failed.' }

# The runtime validator is the last line of defence against accidentally shipping development
# identity/biometric/location providers. Run it alongside PHP lint, backend tests, and the
# documentation contract in a single Docker container invocation.
$phpChecksScript = @(
    'set -eu',
    'if APP_ENV=production DEV_MOCK_IDENTITY_ENABLED=true DEV_MOCK_BIOMETRIC_ENABLED=false DEV_MOCK_LOCATION_ENABLED=false DEV_BROWSER_ATTENDANCE_PROTOTYPE_ENABLED=false php /var/www/html/backend/bin/validate-config.php >/dev/null 2>&1; then echo "Production runtime validator accepted a mock identity provider." >&2; exit 1; fi',
    'find /var/www/html/backend /var/www/html/tests/backend -type d -name vendor -prune -o -name "*.php" -print0 | xargs -0 -n1 -P4 php -l || { echo "PHP syntax validation failed." >&2; exit 1; }',
    'printf "%s\0" /var/www/html/tests/backend/*_test.php /var/www/html/tests/database/academic_notifications_migration_test.php | xargs -0 -n1 -P4 php || { echo "Backend tests failed." >&2; exit 1; }',
    'php /workspace/tests/documentation/doc_contract_test.php || { echo "Documentation contract test failed." >&2; exit 1; }'
) -join "`n"

& docker compose run --rm --no-deps `
    -v "${root}\tests:/var/www/html/tests:ro" `
    -v "${root}\docs:/var/www/html/docs:ro" `
    -v "${root}\database:/var/www/html/database:ro" `
    -v "${root}\frontend:/var/www/html/frontend:ro" `
    -v "${root}:/workspace:ro" `
    web sh -lc $phpChecksScript
if ($LASTEXITCODE -ne 0) { throw 'Docker PHP checks failed.' }

$previousE2eUseDist = $env:E2E_USE_DIST
try {
    $env:E2E_USE_DIST = '1'
    & npm run test:e2e
    if ($LASTEXITCODE -ne 0) { throw 'Mocked UI E2E tests failed.' }
} finally {
    if ($null -eq $previousE2eUseDist) {
        Remove-Item Env:E2E_USE_DIST -ErrorAction SilentlyContinue
    } else {
        $env:E2E_USE_DIST = $previousE2eUseDist
    }
}

Write-TestStamp 'check' $treeAtStart
Write-Host 'PASS: Fast checks and mocked UI tests passed. Run .\scripts\check-postgres.ps1 for PostgreSQL integration/live validation.'
