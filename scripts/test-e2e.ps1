# Runs the mocked Playwright browser tests: starts Vite on 127.0.0.1:15174, runs Playwright with any arguments
# you pass (for example e2e/<file>.spec.ts), then stops Vite. Needs the root and frontend Node packages (npm ci).
# Set E2E_USE_DIST=1 (or true) to serve the built frontend/dist via vite preview instead of the dev server.
# macOS/Linux twin: scripts/test-e2e.sh.
[CmdletBinding()]
param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]] $PlaywrightArgs
)

$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $root

$frontendVite = Join-Path $root 'frontend/node_modules/vite/bin/vite.js'
if (-not (Test-Path -LiteralPath $frontendVite)) {
    Write-Host 'Frontend dependencies are missing; installing from frontend/package-lock.json.'
    & npm --prefix frontend ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency installation failed.' }
}

$playwrightCli = Join-Path $root 'node_modules/@playwright/test/cli.js'
if (-not (Test-Path -LiteralPath $playwrightCli)) {
    throw 'Root Playwright dependencies are missing; run npm ci before npm run test:e2e.'
}

$useDist = ($null -ne $env:E2E_USE_DIST) -and ($env:E2E_USE_DIST.Trim() -match '^(1|true)$')
if ($useDist) {
    $distIndex = Join-Path $root 'frontend/dist/index.html'
    if (-not (Test-Path -LiteralPath $distIndex)) {
        throw 'E2E_USE_DIST is enabled, but frontend/dist/index.html is missing. Run npm --prefix frontend run build first.'
    }
    $serverArgs = @(
        $frontendVite,
        'preview',
        '--host', '127.0.0.1',
        '--port', '15174',
        '--strictPort'
    )
    $serverLabel = 'Vite preview server'
} else {
    $serverArgs = @(
        $frontendVite,
        '--host', '127.0.0.1',
        '--port', '15174',
        '--strictPort'
    )
    $serverLabel = 'Vite development server'
}

$server = $null
$exitCode = 1
try {
    $server = Start-Process -FilePath 'node' -ArgumentList $serverArgs `
        -WorkingDirectory (Join-Path $root 'frontend') -WindowStyle Hidden -PassThru

    $ready = $false
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        try {
            $response = Invoke-WebRequest -Uri 'http://127.0.0.1:15174/' -UseBasicParsing -TimeoutSec 2
            if ($response.StatusCode -eq 200) { $ready = $true; break }
        } catch {
            if ($server.HasExited) { throw "$serverLabel exited before becoming ready." }
        }
        Start-Sleep -Milliseconds 250
    }
    if (-not $ready) { throw "Timed out waiting for the $serverLabel." }

    & node $playwrightCli test @PlaywrightArgs
    $exitCode = $LASTEXITCODE
} finally {
    if ($server -and -not $server.HasExited) {
        Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
    }
}

exit $exitCode
