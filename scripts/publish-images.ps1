# Builds or retags the web, frontend and biometric images from a clean, committed HEAD and publishes them to GHCR as
# ghcr.io/<namespace>/dentisys-{web,frontend,biometric} with the tags sha-<12-character commit> and a moving
# tag (-Tag, default demo; sha-* is refused). -Namespace defaults to light505. Needs docker login ghcr.io first.
# Unchanged services since the last published commit recorded in .git/dentisys-publish/<namespace>-<tag>.sha
# are retagged registry-side via docker buildx imagetools create; changed services build in parallel when 2+ need building.
# Pass -RebuildAll to force a full docker build --pull + push for all 3 images, or -DryRun to print the plan and exit.
# Refuses a commit whose files have not passed scripts/check.ps1, plus scripts/check-postgres.ps1 when server-side
# files changed since its last pass (see scripts/test-stamp.ps1). -Force publishes anyway, with a warning.
[CmdletBinding()]
param(
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9-]*$')]
    [string]$Namespace = 'light505',
    [ValidatePattern('^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$')]
    [string]$Tag = 'demo',
    [switch]$Force,
    [switch]$RebuildAll,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Namespace = $Namespace.ToLowerInvariant()
if ($Tag -like 'sha-*') { throw 'Use a moving tag such as demo; sha-* tags identify commits.' }

function Invoke-Native {
    param([string]$Command, [string[]]$Arguments)
    # Windows PowerShell treats redirected native stderr as an error record.
    $nativeCommand = Get-Command -Name $Command -ErrorAction Stop
    $nativePreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        & $nativeCommand @Arguments
        $nativeExit = $LASTEXITCODE
    }
    finally { $ErrorActionPreference = $nativePreference }
    if ($nativeExit -ne 0) { throw "$Command failed (exit $nativeExit)." }
}

function Get-NativeOutput {
    param([string]$Command, [string[]]$Arguments)
    $nativeCommand = Get-Command -Name $Command -ErrorAction Stop
    $nativePreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $text = (& $nativeCommand @Arguments 2>$null | Out-String).Trim()
        $nativeExit = $LASTEXITCODE
    }
    finally { $ErrorActionPreference = $nativePreference }
    if ($nativeExit -ne 0) { return $null }
    return $text
}

function Test-Native {
    param([string]$Command, [string[]]$Arguments)
    $nativeCommand = Get-Command -Name $Command -ErrorAction Stop
    $nativePreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $null = & $nativeCommand @Arguments 2>$null
        return ($LASTEXITCODE -eq 0)
    }
    finally { $ErrorActionPreference = $nativePreference }
}

Push-Location $repoRoot
$stagingRoot = $null
try {
    $dirty = @(& git status --porcelain --untracked-files=all)
    if ($LASTEXITCODE -ne 0) { throw 'Unable to check the working tree.' }
    if ($dirty.Count -gt 0) { throw 'Refusing to publish a dirty working tree. Test and commit the changes first.' }
    $sha = (& git rev-parse --short=12 HEAD | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $sha -notmatch '^[0-9a-f]+$') { throw 'Unable to read the tested commit SHA.' }
    . (Join-Path $PSScriptRoot 'test-stamp.ps1')
    $blockers = @(Get-PublishBlockers)
    if ($blockers.Count -gt 0) {
        $list = ($blockers | ForEach-Object { "  - $_" }) -join [Environment]::NewLine
        if (-not $Force) { throw "Refusing to publish $sha because its tests have not passed:$([Environment]::NewLine)$list$([Environment]::NewLine)Run the missing gate on these files, or pass -Force to publish untested." }
        Write-Warning "Publishing $sha UNTESTED (-Force):$([Environment]::NewLine)$list"
    }
    Write-Host "Publishing commit $sha for linux/amd64. Run docker login ghcr.io first."

    $gitCommonDir = Get-NativeOutput git @('rev-parse', '--path-format=absolute', '--git-common-dir')
    if (-not $gitCommonDir) { throw 'Unable to locate the shared .git directory.' }
    $ledgerDir = Join-Path $gitCommonDir 'dentisys-publish'
    $ledgerPath = Join-Path $ledgerDir "$Namespace-$Tag.sha"
    $prevSha = $null
    if (Test-Path -LiteralPath $ledgerPath) {
        $candidate = [IO.File]::ReadAllText($ledgerPath).Trim()
        if ($candidate -match '^[0-9a-f]{7,40}$' -and (Test-Native git @('cat-file', '-e', "$candidate^{commit}"))) {
            $prevSha = $candidate
        }
    }

    $images = @(
        @{ Name = 'web'; SubPath = ''; Target = 'runtime'; WatchPaths = @('Dockerfile', '.dockerignore', 'backend', 'docker/php/zz-dentisys.ini') },
        @{ Name = 'frontend'; SubPath = 'frontend'; Target = 'production'; WatchPaths = @('frontend') },
        @{ Name = 'biometric'; SubPath = 'biometric-sidecar'; Target = ''; WatchPaths = @('biometric-sidecar') }
    )
    foreach ($image in $images) {
        $image.Repository = "ghcr.io/$Namespace/dentisys-$($image.Name)"
        $image.Action = 'BUILD'
        $image.Reason = ''
        if (-not $RebuildAll -and $prevSha) {
            $diffArgs = @('diff', '--name-only', $prevSha, 'HEAD', '--') + $image.WatchPaths
            $changed = Get-NativeOutput git $diffArgs
            if ($null -ne $changed -and $changed -eq '') {
                $remoteRef = "$($image.Repository):sha-$prevSha"
                $manifest = Get-NativeOutput docker @('buildx', 'imagetools', 'inspect', '--format', '{{json .Manifest}}', $remoteRef)
                if ($manifest) {
                    $image.Action = 'RETAG'
                    $image.SourceRef = $remoteRef
                }
                else {
                    $image.Reason = "remote $remoteRef not found; falling back to BUILD"
                }
            }
        }
    }

    foreach ($image in $images) {
        if ($image.Action -eq 'RETAG') {
            Write-Host ("  {0,-10} RETAG from sha-{1}" -f $image.Name, $prevSha)
        }
        elseif ($image.Reason) {
            Write-Host ("  {0,-10} BUILD ({1})" -f $image.Name, $image.Reason)
        }
        else {
            Write-Host ("  {0,-10} BUILD" -f $image.Name)
        }
    }

    if ($DryRun) {
        Write-Host 'Dry run: nothing was built or published.'
        return
    }

    $retagImages = @($images | Where-Object { $_.Action -eq 'RETAG' })
    $buildImages = @($images | Where-Object { $_.Action -eq 'BUILD' })

    # Build all changed images before mutating GHCR (retag or push) so a build failure never half-publishes.
    if ($buildImages.Count -gt 0) {
        # Build the committed tree only. Extra ignore rules live in this disposable
        # archive, so existing development contexts and Dockerfiles stay unchanged.
        $tempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
        $stagingRoot = Join-Path $tempBase ("dentisys-publish-" + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $stagingRoot | Out-Null
        $archive = Join-Path $stagingRoot 'commit.tar'
        $snapshot = Join-Path $stagingRoot 'source'
        New-Item -ItemType Directory -Path $snapshot | Out-Null
        Invoke-Native git @('archive', '--format=tar', '-o', $archive, 'HEAD')
        # Relative paths also work when Git's GNU tar is first on Windows PATH.
        Push-Location $stagingRoot
        try { Invoke-Native tar @('-xf', 'commit.tar', '-C', 'source') }
        finally { Pop-Location }
        $privatePatterns = @(
            '**/.env*', '**/*.key', '**/*.pem', '**/*.p12', '**/*.pfx',
            '**/keys', '**/secrets', '**/backups', '**/*.dump', '**/*.backup', '**/*.sql', '**/*.sql.gz',
            '**/*.task', '**/*.onnx', '**/face_landmarker*', '**/face_detection_yunet*',
            '**/face_recognition_sface*', '**/.docker', '**/id_rsa*', '**/id_ed25519*'
        ) -join "`n"
        foreach ($image in $buildImages) {
            $image.Context = if ($image.SubPath) { Join-Path $snapshot $image.SubPath } else { $snapshot }
            $ignorePath = Join-Path $image.Context '.dockerignore'
            if (-not (Test-Path -LiteralPath $ignorePath)) { throw "Missing ignore file: $ignorePath" }
            $ignore = [IO.File]::ReadAllText($ignorePath) + "`n" + $privatePatterns + "`n"
            [IO.File]::WriteAllText((Join-Path $image.Context 'Dockerfile.dockerignore'), $ignore, [Text.UTF8Encoding]::new($false))
            $buildArgs = @('build', '--pull', '--platform', 'linux/amd64', '-f', (Join-Path $image.Context 'Dockerfile'), '-t', "$($image.Repository):sha-$sha", '-t', "$($image.Repository):$Tag")
            if ($image.Target) { $buildArgs += @('--target', $image.Target) }
            $buildArgs += $image.Context
            $image.BuildArgs = $buildArgs
        }

        if ($buildImages.Count -eq 1) {
            Invoke-Native docker $buildImages[0].BuildArgs
        }
        else {
            $jobs = @()
            foreach ($image in $buildImages) {
                $job = Start-Job -Name "build-$($image.Name)" -ArgumentList @(, $image.BuildArgs) -ScriptBlock {
                    param([string[]]$DockerArgs)
                    $ErrorActionPreference = 'Continue'
                    $lines = @(& docker @DockerArgs 2>&1 | ForEach-Object { "$_" })
                    [pscustomobject]@{ ExitCode = $LASTEXITCODE; Lines = $lines }
                }
                $jobs += @{ Name = $image.Name; Job = $job }
            }
            $null = Wait-Job -Job ($jobs | ForEach-Object { $_.Job })
            $failed = @()
            foreach ($entry in $jobs) {
                $result = Receive-Job -Job $entry.Job -ErrorAction Continue | Select-Object -Last 1
                if ($result -and $result.Lines) {
                    foreach ($line in $result.Lines) { Write-Host "[$($entry.Name)] $line" }
                }
                if ($entry.Job.State -ne 'Completed' -or $null -eq $result -or $result.ExitCode -ne 0) {
                    $failed += $entry.Name
                }
                Remove-Job -Job $entry.Job -Force
            }
            if ($failed.Count -gt 0) {
                throw "Parallel docker build failed for: $($failed -join ', ')."
            }
        }

        foreach ($image in $buildImages) {
            foreach ($imageTag in @("sha-$sha", $Tag)) {
                try { Invoke-Native docker @('push', "$($image.Repository):$imageTag") }
                catch {
                    throw 'Push failed. Run docker login ghcr.io with package write access, then rerun this script. It does not handle tokens.'
                }
            }
        }
    }

    foreach ($image in $retagImages) {
        try {
            Invoke-Native docker @('buildx', 'imagetools', 'create', '-t', "$($image.Repository):sha-$sha", '-t', "$($image.Repository):$Tag", $image.SourceRef)
        }
        catch {
            throw 'Push failed. Run docker login ghcr.io with package write access, then rerun this script. It does not handle tokens.'
        }
    }

    if (-not (Test-Path -LiteralPath $ledgerDir)) {
        New-Item -ItemType Directory -Path $ledgerDir -Force | Out-Null
    }
    [IO.File]::WriteAllText($ledgerPath, "$sha`n", [Text.UTF8Encoding]::new($false))
    Write-Host "Published web, frontend and biometric as sha-$sha and $Tag."
}
finally {
    if ($stagingRoot -and (Test-Path -LiteralPath $stagingRoot)) {
        $resolvedStage = [IO.Path]::GetFullPath($stagingRoot)
        $resolvedTemp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
        if (-not $resolvedStage.StartsWith($resolvedTemp, [StringComparison]::OrdinalIgnoreCase) -or (Split-Path $resolvedStage -Leaf) -notmatch '^dentisys-publish-[0-9a-f]{32}$') {
            throw 'Refusing to remove an unexpected staging path.'
        }
        Remove-Item -LiteralPath $resolvedStage -Recurse -Force
    }
    Pop-Location
}
