# One-command setup of a new VPS (docs/deploy-from-scratch.md): -Ip, -KeyFile, -InitialUser (root on Vultr, ubuntu
# on AWS), -User (sudo account, default devops), -Domain, -SshPort (default 2202), -NoDbTunnel, -NewInstance,
# -Production (production images and settings). Asks every question up front, uploads the bundle, then hardens,
# creates /opt/dentisys/.env, deploys and verifies on the server (provision-vps.sh).
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\z')]
    [string]$Ip,
    [Parameter(Mandatory = $true)]
    [string]$KeyFile,
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9]\z')]
    [string]$Domain,
    [ValidateRange(1024, 65535)]
    [int]$SshPort = 2202,
    [switch]$NoDbTunnel,
    [switch]$Production,
    [switch]$NewInstance,
    [string]$User = 'devops',
    # First login on a fresh server: ubuntu (AWS) or root (Vultr and most other providers).
    [ValidateSet('ubuntu', 'root')]
    [string]$InitialUser = 'ubuntu'
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$address = $null
if (-not [Net.IPAddress]::TryParse($Ip, [ref]$address) -or $address.ToString() -ne $Ip) { throw 'Ip must be an IPv4 address.' }
if ($User -cnotmatch '^[a-z_][a-z0-9_-]{0,31}\z' -or $User -in @('root', 'ubuntu')) { throw 'User must be a lowercase Linux username other than root or ubuntu.' }
if ($Production) { $NoDbTunnel = [switch]::new($true) }
if ($Domain -and $Domain -notmatch '\.') { throw 'Domain must be a hostname, without a scheme, port or path.' }
function Invoke-Native {
    param([string]$Command, [string[]]$Arguments)
    $nativePreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        & $Command @Arguments
        $nativeExit = $LASTEXITCODE
    }
    finally { $ErrorActionPreference = $nativePreference }
    if ($nativeExit -ne 0) { throw "$Command failed (exit $nativeExit)." }
}
# Standard Windows argv quoting. Credentials are never included in Arguments.
function Quote-NativeArgument {
    param([string]$Value)
    if ($Value -notmatch '[\s"]' -and $Value -ne '') { return $Value }
    return '"' + (($Value -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}
# Only public probe/key metadata uses this helper. Drain both pipes concurrently.
function Invoke-CapturedNative {
    param([string]$Command, [string[]]$Arguments, [string]$InputText = '')
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = @(Get-Command $Command -CommandType Application)[0].Source
    $start.Arguments = ($Arguments | ForEach-Object { Quote-NativeArgument $_ }) -join ' '
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.Encoding]::UTF8
    $start.StandardErrorEncoding = [Text.Encoding]::UTF8
    $child = New-Object Diagnostics.Process
    $child.StartInfo = $start
    try {
        if (-not $child.Start()) { throw "Unable to start $Command." }
        $stdout = $child.StandardOutput.ReadToEndAsync()
        $stderr = $child.StandardError.ReadToEndAsync()
        if ($InputText) { $child.StandardInput.Write($InputText) }
        $child.StandardInput.Close()
        $child.WaitForExit()
        return [pscustomobject]@{
            ExitCode = $child.ExitCode
            Output = $stdout.GetAwaiter().GetResult()
            Error = $stderr.GetAwaiter().GetResult()
        }
    }
    finally { $child.Dispose() }
}
function Show-ProbeFailure {
    param([string]$LoginUser, [int]$Port, $Result)
    $target = "${LoginUser}@${Ip}:$Port"
    $detail = $Result.Error.Trim()
    if ($detail -match 'REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed') {
        Write-Host "SSH $target : host key changed or could not be verified. Stop and verify the replacement instance's host key."
        if ($detail) { Write-Host $detail }
        throw "If you rebuilt this instance on the same IP, rerun: $newInstanceCommand"
    }
    elseif ($detail -match '(?i)timed out|no route to host|network is unreachable') {
        Write-Host "SSH $target : connection timed out or unreachable. Check that the server is running, the IP is correct, and the cloud firewall (AWS Security Group / Vultr Firewall Group) and network allow TCP $Port from your IP."
    }
    elseif ($detail -match '(?i)connection refused') {
        Write-Host "SSH $target : connection refused. The host is reachable but nothing accepts SSH on TCP $Port; check the SSH listener and port."
    }
    elseif ($detail -match '(?i)permission denied') {
        Write-Host "SSH $target : permission denied. Check the key pair/private key and login user ($LoginUser)."
    }
    else { Write-Host "SSH $target : probe failed (exit $($Result.ExitCode))." }
    if ($detail) { Write-Host $detail }
}
function Invoke-SshProbe {
    param([string]$LoginUser, [int]$Port)
    $result = Invoke-CapturedNative 'ssh' ($keyArgs + @('-T', '-p', "$Port", "$LoginUser@$Ip", $probeCommand))
    if ($result.ExitCode -ne 0) { Show-ProbeFailure $LoginUser $Port $result }
    return $result
}
function Reset-InstanceHostKeys {
    $scanned = $false
    foreach ($port in @(22, $SshPort)) {
        $scan = Invoke-CapturedNative 'ssh-keyscan' @('-T', '5', '-p', "$port", '-t', 'ed25519,ecdsa,rsa', $Ip)
        if (-not $scan.Output.Trim()) {
            Write-Host "No host key obtained on TCP $port (the other SSH port may be the active listener)."
            if ($scan.Error.Trim()) { Write-Host $scan.Error.Trim() }
            continue
        }
        $fingerprints = Invoke-CapturedNative 'ssh-keygen' @('-l', '-f', '-') $scan.Output
        if ($fingerprints.ExitCode -ne 0) { throw "Could not fingerprint the scanned host keys: $($fingerprints.Error.Trim())" }
        $scanned = $true
        Write-Host "New SSH host key fingerprints for ${Ip}:$port :"
        Write-Host $fingerprints.Output.Trim()
    }
    if (-not $scanned) {
        $fallbackTargets = @(
            @{ Port = 22; LoginUser = $InitialUser },
            @{ Port = $SshPort; LoginUser = $User }
        )
        foreach ($target in $fallbackTargets) {
            $tempKnownHosts = Join-Path ([IO.Path]::GetTempPath()) ('dentisys-known-hosts-' + [Guid]::NewGuid().ToString('N'))
            try {
                $null = Invoke-CapturedNative 'ssh' @(
                    '-i', $identity,
                    '-o', 'IdentitiesOnly=yes',
                    '-o', "UserKnownHostsFile=$tempKnownHosts",
                    '-o', 'StrictHostKeyChecking=accept-new',
                    '-o', 'BatchMode=yes',
                    '-o', 'ConnectTimeout=10',
                    '-T', '-p', "$($target.Port)",
                    "$($target.LoginUser)@$Ip",
                    'true'
                )
                if (Test-Path -LiteralPath $tempKnownHosts -PathType Leaf) {
                    $keyContent = [IO.File]::ReadAllText($tempKnownHosts, [Text.Encoding]::UTF8)
                    if ($keyContent.Trim()) {
                        $fingerprints = Invoke-CapturedNative 'ssh-keygen' @('-l', '-f', '-') $keyContent
                        if ($fingerprints.ExitCode -ne 0) { throw "Could not fingerprint the scanned host keys: $($fingerprints.Error.Trim())" }
                        $scanned = $true
                        Write-Host "New SSH host key fingerprints for ${Ip}:$($target.Port) :"
                        Write-Host $fingerprints.Output.Trim()
                        break
                    }
                }
            }
            finally {
                if (Test-Path -LiteralPath $tempKnownHosts -PathType Leaf) {
                    Remove-Item -LiteralPath $tempKnownHosts -Force -ErrorAction SilentlyContinue
                }
            }
        }
    }
    if (-not $scanned) { throw 'No replacement host key was obtained. Check the server, IP and cloud firewall; known_hosts was left unchanged.' }
    Write-Host 'Compare these fingerprints with the provider console (EC2: Actions > Monitor and troubleshoot > Get system log > BEGIN SSH HOST KEY FINGERPRINTS; Vultr: View Console, run: ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub).'
    Write-Host 'Cancel if they do not match. -NewInstance removes the old entries; the next connection accepts the newly presented key.'
    Invoke-Native 'ssh-keygen' @('-R', $Ip)
    Invoke-Native 'ssh-keygen' @('-R', "[$Ip]:$SshPort")
}
function ConvertFrom-SmtpReply {
    param([string[]]$Lines)
    $cleanLines = [Collections.Generic.List[string]]::new()
    $allValid = $true
    $lastCode = $null
    if ($null -ne $Lines) {
        foreach ($line in $Lines) {
            if ([string]::IsNullOrEmpty($line)) { continue }
            $clean = $line.TrimEnd("`r")
            if ([string]::IsNullOrEmpty($clean)) { continue }
            $cleanLines.Add($clean)
            if ($clean -match '^(\d{3})([ -].*)?$') {
                $lastCode = $Matches[1]
            }
            else {
                $allValid = $false
            }
        }
    }
    $complete = $false
    if ($allValid -and $cleanLines.Count -gt 0) {
        $lastLine = $cleanLines[$cleanLines.Count - 1]
        if ($lastLine.Length -lt 4 -or $lastLine[3] -ne '-') {
            $complete = $true
        }
    }
    return [pscustomobject]@{
        Code = $(if ($complete) { [int]$lastCode } else { $null })
        Complete = $complete
        Text = ($cleanLines -join "`n")
    }
}
function Resolve-SmtpAuthReply {
    param([string[]]$Lines)
    $parsed = ConvertFrom-SmtpReply $Lines
    $status = 'Unreachable'
    if ($parsed.Complete -and $parsed.Code -eq 235) {
        $status = 'Ok'
    }
    elseif ($parsed.Complete -and $parsed.Code -ge 500 -and $parsed.Code -le 599) {
        $status = 'Refused'
    }
    return [pscustomobject]@{
        Status = $status
        Code = $parsed.Code
        Detail = $parsed.Text
    }
}
function Test-GmailSmtpLogin {
    param(
        [string]$Username,
        [Security.SecureString]$Password,
        [string]$SmtpHost = 'smtp.gmail.com',
        [int]$Port = 587,
        [int]$TimeoutMs = 10000
    )
    $tcp = $null
    $ssl = $null
    $bstr = [IntPtr]::Zero
    $plainPass = $null
    $passBytes = $null
    $passB64Bytes = $null
    $userB64Bytes = $null
    $readReply = {
        param([IO.Stream]$Stream)
        $lines = [Collections.Generic.List[string]]::new()
        for ($lineNum = 0; $lineNum -lt 64; $lineNum++) {
            $buf = [Collections.Generic.List[byte]]::new()
            $eof = $false
            while ($true) {
                $b = $Stream.ReadByte()
                if ($b -eq -1) {
                    $eof = $true
                    break
                }
                if ($b -eq 0x0A) { break }
                if ($buf.Count -ge 8192) {
                    throw 'SMTP reply line exceeded 8192 bytes.'
                }
                $buf.Add([byte]$b)
            }
            if ($buf.Count -gt 0) {
                $line = [Text.Encoding]::UTF8.GetString($buf.ToArray()).TrimEnd("`r", "`n")
                $lines.Add($line)
            }
            if ($eof) { break }
            $parsed = ConvertFrom-SmtpReply $lines.ToArray()
            if ($parsed.Complete) { break }
        }
        return ,$lines.ToArray()
    }
    $sendBytes = {
        param([IO.Stream]$Stream, [byte[]]$Bytes)
        $Stream.Write($Bytes, 0, $Bytes.Length)
        $Stream.Flush()
    }
    $sendLine = {
        param([IO.Stream]$Stream, [string]$Command)
        $cmdBytes = [Text.Encoding]::ASCII.GetBytes($Command + "`r`n")
        & $sendBytes $Stream $cmdBytes
    }
    try {
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Password)
        $plainPass = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
        $passBytes = [Text.Encoding]::UTF8.GetBytes($plainPass)
        $passB64Bytes = [Text.Encoding]::ASCII.GetBytes([Convert]::ToBase64String($passBytes) + "`r`n")
        $userB64Bytes = [Text.Encoding]::ASCII.GetBytes([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($Username)) + "`r`n")

        $tcp = [Net.Sockets.TcpClient]::new()
        $connectTask = $tcp.ConnectAsync($SmtpHost, $Port)
        if (-not $connectTask.Wait($TimeoutMs)) {
            return [pscustomobject]@{ Status = 'Unreachable'; Code = $null; Detail = "Connection to ${SmtpHost}:${Port} timed out." }
        }
        $connectTask.GetAwaiter().GetResult()

        $netStream = $tcp.GetStream()
        $netStream.ReadTimeout = $TimeoutMs
        $netStream.WriteTimeout = $TimeoutMs

        $greeting = ConvertFrom-SmtpReply (& $readReply $netStream)
        if (-not ($greeting.Complete -and $greeting.Code -eq 220)) {
            return [pscustomobject]@{ Status = 'Unreachable'; Code = $greeting.Code; Detail = $greeting.Text }
        }

        & $sendLine $netStream 'EHLO dentisys.local'
        $ehlo = ConvertFrom-SmtpReply (& $readReply $netStream)
        if (-not ($ehlo.Complete -and $ehlo.Code -eq 250 -and $ehlo.Text -match '(?i)\bSTARTTLS\b')) {
            return [pscustomobject]@{ Status = 'Unreachable'; Code = $ehlo.Code; Detail = $ehlo.Text }
        }

        & $sendLine $netStream 'STARTTLS'
        $starttls = ConvertFrom-SmtpReply (& $readReply $netStream)
        if (-not ($starttls.Complete -and $starttls.Code -eq 220)) {
            return [pscustomobject]@{ Status = 'Unreachable'; Code = $starttls.Code; Detail = $starttls.Text }
        }

        $ssl = [Net.Security.SslStream]::new($netStream, $false)
        $ssl.ReadTimeout = $TimeoutMs
        $ssl.WriteTimeout = $TimeoutMs
        $ssl.AuthenticateAsClient($SmtpHost)

        & $sendLine $ssl 'EHLO dentisys.local'
        $ehloTls = ConvertFrom-SmtpReply (& $readReply $ssl)
        if (-not ($ehloTls.Complete -and $ehloTls.Code -eq 250)) {
            return [pscustomobject]@{ Status = 'Unreachable'; Code = $ehloTls.Code; Detail = $ehloTls.Text }
        }

        & $sendLine $ssl 'AUTH LOGIN'
        $authLines = & $readReply $ssl
        $authReply = ConvertFrom-SmtpReply $authLines
        if (-not ($authReply.Complete -and $authReply.Code -eq 334)) {
            return Resolve-SmtpAuthReply $authLines
        }

        & $sendBytes $ssl $userB64Bytes
        $userLines = & $readReply $ssl
        $userReply = ConvertFrom-SmtpReply $userLines
        if (-not ($userReply.Complete -and $userReply.Code -eq 334)) {
            return Resolve-SmtpAuthReply $userLines
        }

        & $sendBytes $ssl $passB64Bytes
        $passLines = & $readReply $ssl
        $result = Resolve-SmtpAuthReply $passLines
        try { & $sendLine $ssl 'QUIT' } catch {}
        return $result
    }
    catch {
        return [pscustomobject]@{ Status = 'Unreachable'; Code = $null; Detail = $_.Exception.Message }
    }
    finally {
        if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
        if ($passBytes) { [Array]::Clear($passBytes, 0, $passBytes.Length) }
        if ($passB64Bytes) { [Array]::Clear($passB64Bytes, 0, $passB64Bytes.Length) }
        if ($userB64Bytes) { [Array]::Clear($userB64Bytes, 0, $userB64Bytes.Length) }
        $plainPass = $null
        if ($ssl) { $ssl.Dispose() }
        if ($tcp) { $tcp.Dispose() }
    }
}
Push-Location $repoRoot
try {
    $dirty = @(& git status --porcelain --untracked-files=all)
    if ($LASTEXITCODE -ne 0 -or $dirty.Count -gt 0) { throw 'Test and commit a clean working tree before provisioning; the bundle comes from HEAD.' }
    $assetsPath = Join-Path (Split-Path $repoRoot -Parent) 'dentisys-biometric-assets'
    $modelPath = Join-Path $assetsPath 'face_landmarker.task'
    $yunetModelPath = Join-Path $assetsPath 'face_detection_yunet_2023mar.onnx'
    $sfaceModelPath = Join-Path $assetsPath 'face_recognition_sface_2021dec.onnx'
    foreach ($model in @($modelPath, $yunetModelPath, $sfaceModelPath)) {
        if (-not (Test-Path -LiteralPath $model -PathType Leaf)) { throw "Missing biometric model: $model" }
    }
    $key = Get-Item -LiteralPath $KeyFile
    if ($key.PSProvider.Name -ne 'FileSystem' -or $key.PSIsContainer) { throw 'KeyFile must be a local private-key file.' }
    $identity = $key.FullName
    $currentIdentity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $allowedSids = @($currentIdentity.User.Value, 'S-1-5-18', 'S-1-5-32-544')
    $acl = Get-Acl -LiteralPath $identity
    $unsafePrincipals = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object {
        $_.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and
        ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData) -ne 0 -and
        $_.IdentityReference.Value -notin $allowedSids
    } | ForEach-Object { $_.IdentityReference.Value } | Sort-Object -Unique)
    if ($unsafePrincipals.Count -gt 0) {
        $sshDirectory = Join-Path $HOME '.ssh'
        $fixedKey = Join-Path $sshDirectory ($key.BaseName + '-restricted' + $key.Extension)
        $quotedSource = "'" + $identity.Replace("'", "''") + "'"
        $quotedDirectory = "'" + $sshDirectory.Replace("'", "''") + "'"
        $quotedTarget = "'" + $fixedKey.Replace("'", "''") + "'"
        $quotedGrant = "'" + ($currentIdentity.Name + ':(R)').Replace("'", "''") + "'"
        Write-Host 'The key grants read access to other principals. Run these commands, then use the restricted copy:'
        Write-Host "New-Item -ItemType Directory -Force -Path $quotedDirectory | Out-Null"
        Write-Host "Copy-Item -LiteralPath $quotedSource -Destination $quotedTarget"
        Write-Host "icacls $quotedTarget /reset"
        Write-Host "icacls $quotedTarget /inheritance:r"
        Write-Host "icacls $quotedTarget /grant:r $quotedGrant"
        foreach ($sid in $unsafePrincipals) { Write-Host "icacls $quotedTarget /remove '*$sid'" }
        throw 'Key ACL check failed. No ACLs were changed.'
    }
    foreach ($command in 'git', 'ssh', 'scp') { Get-Command $command -ErrorAction Stop | Out-Null }
    $keyArgs = @('-i', $identity, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=10')
    $newInstanceCommand = ".\scripts\provision-vps.ps1 -Ip $Ip -KeyFile '" + $identity.Replace("'", "''") + "'"
    if ($InitialUser -ne 'ubuntu') { $newInstanceCommand += " -InitialUser $InitialUser" }
    if ($Domain) { $newInstanceCommand += " -Domain '$Domain'" }
    if ($SshPort -ne 2202) { $newInstanceCommand += " -SshPort $SshPort" }
    if ($Production) { $newInstanceCommand += ' -Production' }
    elseif ($NoDbTunnel) { $newInstanceCommand += ' -NoDbTunnel' }
    if ($User -ne 'devops') { $newInstanceCommand += " -User $User" }
    $newInstanceCommand += ' -NewInstance'
    if ($NewInstance) { Reset-InstanceHostKeys }
    # Probes never prompt. Changed host keys stop with a rebuild command.
    $probeCommand = 'id -un; if [ -f /opt/dentisys/.env ]; then echo ENV_EXISTS; grep -E ''^(APP_DOMAIN|GHCR_USERNAME)='' /opt/dentisys/.env; fi; if [ -d /opt/dentisys ]; then echo DEPLOY_OWNER=$(stat -c %U /opt/dentisys); fi; grep -E ''^AllowUsers[[:space:]]'' /etc/ssh/sshd_config.d/99-hardening.conf 2>/dev/null; true'
    $probeResult = Invoke-SshProbe $InitialUser 22
    $fresh = $probeResult.ExitCode -eq 0
    $loginUser = $InitialUser
    $loginPort = 22
    if (-not $fresh) {
        $probeResult = Invoke-SshProbe $User $SshPort
        if ($probeResult.ExitCode -ne 0) { throw "No SSH probe succeeded. Resolve the connection diagnostics above, then rerun. If this server was provisioned with a different sudo account, pass it with -User." }
        $loginUser = $User
        $loginPort = $SshPort
    }
    $probe = @($probeResult.Output -split '\r?\n' | Where-Object { $_ -ne '' })
    $envExists = $probe -contains 'ENV_EXISTS'
    # Refuse to create a second sudo account on a server set up for another one.
    $existingUsers = @()
    foreach ($line in $probe) {
        if ($line -match '^\s*AllowUsers\s+(.+)$') { $existingUsers += @($Matches[1].Trim() -split '\s+') }
        elseif ($line -match '^DEPLOY_OWNER=(.+)$') { $existingUsers += $Matches[1].Trim() }
    }
    $otherUsers = @($existingUsers | Where-Object { $_ -cne $User } | Sort-Object -Unique)
    if ($otherUsers.Count -gt 0) { throw "This server is already set up for sudo account '$($otherUsers -join ', ')', not '$User'. Rerun with -User $($otherUsers[0]); nothing was uploaded or changed." }
    if ($fresh) { Write-Host "Mode: fresh server ($InitialUser on 22)." }
    else { Write-Host "Mode: already hardened server ($User on $SshPort)." }
    if (-not $fresh -and -not $envExists) { Write-Host 'Resuming setup: server .env is missing; collect the fresh environment answers now.' }

    function Read-Answer {
        param([string]$Label, [string]$Default = '', [switch]$Optional)
        do {
            $prompt = $Label
            if ($Default) { $prompt += " [$Default]" }
            $answer = Read-Host $prompt
            if ($answer -eq '') { $answer = $Default }
            if ($answer -match "[`r`n`0]") { throw 'Answers must be one-line values.' }
        } while (-not $Optional -and [string]::IsNullOrWhiteSpace($answer))
        return $answer
    }
    function Read-Secret {
        param([string]$Label)
        do { $answer = Read-Host $Label -AsSecureString } while ($answer.Length -eq 0)
        Secret-Text $answer | Out-Null
        return $answer
    }
    function Secret-Text {
        param([Security.SecureString]$Secret)
        $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secret)
        try {
            $text = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
            if ($text -match "[`r`n`0]") { throw 'Secrets must be nonempty one-line values.' }
            return $text
        }
        finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    }
    # Select local defaults by key before reading their values. Never send local
    # JWT, database passwords, biometric encryption keys or sidecar shared secrets.
    $calibrationKeys = @(
        'BIOMETRIC_YUNET_SCORE_THRESHOLD', 'BIOMETRIC_MIN_FACE_PX',
        'BIOMETRIC_QUALITY_LAPLACIAN_VARIANCE', 'BIOMETRIC_SFACE_COSINE_THRESHOLD',
        'BIOMETRIC_MATCH_COUNT', 'BIOMETRIC_BLINK_THRESHOLD', 'BIOMETRIC_HEAD_TURN_RATIO',
        'BIOMETRIC_CHALLENGE_TTL_SECONDS'
    )
    $defaults = @{}
    if (-not $envExists) {
        $localEnv = Join-Path $repoRoot '.env'
        if (-not (Test-Path -LiteralPath $localEnv -PathType Leaf)) { throw 'Local .env is required for team-tested biometric calibration.' }
        foreach ($line in [IO.File]::ReadLines($localEnv)) {
            if ($line -match '^\s*([A-Z_][A-Z0-9_]*)\s*=') {
                $name = $Matches[1]
                if ($name -notin ($calibrationKeys + @('ALLOWED_EMAIL_DOMAINS', 'ALLOWED_EMAIL_DOMAIN', 'GOOGLE_CLIENT_ID'))) { continue }
                $value = $line.Substring($line.IndexOf('=') + 1).Trim()
                if ($value -match "^'(.*)'$" -or $value -match '^"(.*)"$') { $value = $Matches[1] }
                $defaults[$name] = $value
            }
        }
        foreach ($name in $calibrationKeys | Where-Object { $_ -ne 'BIOMETRIC_CHALLENGE_TTL_SECONDS' }) {
            if (-not $defaults[$name] -or $defaults[$name] -match 'replace_with_|\$') { throw "Set the team-tested $name in the local .env before provisioning." }
        }
    }
    $answers = [ordered]@{
        MODE = $(if ($envExists) { 'rerun' } else { 'fresh' })
        SUDO_USER_NAME = $User
        IP = $Ip
        DOMAIN = $Domain
        SSH_PORT = "$SshPort"
        NO_DB_TUNNEL = "$($NoDbTunnel.IsPresent)".ToLowerInvariant()
        SG_CONFIRMED = 'true'
    }
    if ($Production) { $answers.IMAGE_SET = 'prod' }
    # Only a fresh server is reached as the first-login user; reruns connect as the sudo account.
    if ($fresh -and $InitialUser -eq 'root') { $answers.INITIAL_USER = 'root' }
    $password = Read-Secret "$User sudo password"
    $passwordAgain = $null
    if ($fresh) {
        $passwordAgain = Read-Secret "Repeat $User sudo password"
        if ((Secret-Text $password) -cne (Secret-Text $passwordAgain)) { throw 'Passwords do not match; nothing was uploaded or changed.' }
        $passwordAgain.Dispose()
        $passwordAgain = $null
    }
    if (-not $envExists) {
        $answers.GHCR_USERNAME = Read-Answer 'GHCR username' 'Light505'
        if ($answers.GHCR_USERNAME -notmatch '^[A-Za-z0-9][A-Za-z0-9-]*$') { throw 'GHCR username must be a GitHub username.' }
    }
    $answers.GHCR_TOKEN = Read-Secret 'GHCR token (read:packages)'
    if (-not $envExists) {
        for ($attempt = 1; $attempt -le 3; $attempt++) {
            $smtpUser = Read-Answer 'Gmail address (SMTP sender and certificate contact)'
            if ($smtpUser -notmatch '^[^@\s]+@[^@\s]+\.[^@\s]+$') { throw 'Enter a valid Gmail address.' }
            $smtpPass = Read-Secret 'Gmail App Password'
            $smtpCheck = Test-GmailSmtpLogin -Username $smtpUser -Password $smtpPass
            if ($smtpCheck.Status -eq 'Ok') {
                $answers.SMTP_USER = $smtpUser
                $answers.SMTP_PASS = $smtpPass
                $answers.TRAEFIK_ACME_EMAIL = $smtpUser
                break
            }
            elseif ($smtpCheck.Status -eq 'Unreachable') {
                Write-Host "WARNING: Could not reach smtp.gmail.com:587 from this PC ($($smtpCheck.Detail)); continuing without checking the Gmail login (the server may still reach it)."
                $answers.SMTP_USER = $smtpUser
                $answers.SMTP_PASS = $smtpPass
                $answers.TRAEFIK_ACME_EMAIL = $smtpUser
                break
            }
            else {
                $smtpPass.Dispose()
                if ($attempt -lt 3) {
                    Write-Host 'Gmail refused this address and App Password. Check both and try again.'
                }
                else {
                    throw 'Gmail refused this address and App Password.'
                }
            }
        }
        $answers.FIRST_DEAN_FIRST_NAME = Read-Answer 'First Dean first name'
        $answers.FIRST_DEAN_LAST_NAME = Read-Answer 'First Dean last name'
        $answers.FIRST_DEAN_EMAIL = Read-Answer 'First Dean email'
        if ($Production) {
            $answers.SUPERADMIN_FIRST_NAME = Read-Answer 'Associate Dean first name'
            $answers.SUPERADMIN_LAST_NAME = Read-Answer 'Associate Dean last name'
            $answers.SUPERADMIN_EMAIL = Read-Answer 'Associate Dean email'
            # pgAdmin is off by default on production; the server accepts these placeholders when it is disabled.
            $answers.PGADMIN_ENABLED = 'false'
            $answers.PGADMIN_DEFAULT_EMAIL = 'disabled@example.invalid'
            $answers.PGADMIN_DEFAULT_PASSWORD = 'unused'
        }
        else {
            $superadminEmail = Read-Answer 'Associate Dean email' -Optional
            if (-not [string]::IsNullOrWhiteSpace($superadminEmail)) {
                $answers.SUPERADMIN_FIRST_NAME = Read-Answer 'Associate Dean first name'
                $answers.SUPERADMIN_LAST_NAME = Read-Answer 'Associate Dean last name'
                $answers.SUPERADMIN_EMAIL = $superadminEmail
            }
            $answers.PGADMIN_DEFAULT_EMAIL = Read-Answer 'pgAdmin email' $answers.SMTP_USER
            if ($answers.PGADMIN_DEFAULT_EMAIL -notmatch '^[^@\s]+@[^@\s]+\.[^@\s]+$') { throw 'Enter a valid pgAdmin email.' }
            $answers.PGADMIN_DEFAULT_PASSWORD = Read-Secret 'pgAdmin password'
        }
        $allowedDefault = $defaults['ALLOWED_EMAIL_DOMAINS']
        if (-not $allowedDefault) { $allowedDefault = $defaults['ALLOWED_EMAIL_DOMAIN'] }
        $answers.ALLOWED_EMAIL_DOMAINS = Read-Answer 'ALLOWED_EMAIL_DOMAINS (comma-separated)' $allowedDefault
        $allowed = @($answers.ALLOWED_EMAIL_DOMAINS.Split(',') | ForEach-Object { $_.Trim().ToLowerInvariant() })
        if ($answers.FIRST_DEAN_EMAIL -notmatch '^[^@\s]+@([^@\s]+)$' -or $Matches[1].ToLowerInvariant() -notin $allowed) { throw 'First Dean email must use an allowed domain.' }
        if ($answers.Contains('SUPERADMIN_EMAIL')) {
            if ($answers.SUPERADMIN_EMAIL -notmatch '^[^@\s]+@([^@\s]+)$' -or $Matches[1].ToLowerInvariant() -notin $allowed) { throw 'Associate Dean email must use an allowed domain.' }
            if ($answers.SUPERADMIN_EMAIL.Trim().ToLowerInvariant() -eq $answers.FIRST_DEAN_EMAIL.Trim().ToLowerInvariant()) { throw 'Associate Dean email must differ from First Dean email.' }
        }
        $answers.GOOGLE_CLIENT_ID = Read-Answer 'GOOGLE_CLIENT_ID' $defaults['GOOGLE_CLIENT_ID'] -Optional
        foreach ($name in 'STUDENT_AUTH_ENABLED', 'BIOMETRIC_SIDECAR_ENABLED') {
            $answers[$name] = (Read-Answer $name 'true').ToLowerInvariant()
            if ($answers[$name] -notin @('true', 'false')) { throw "$name must be true or false." }
        }
        foreach ($name in $calibrationKeys) {
            if ($defaults[$name]) { $answers[$name] = $defaults[$name] }
        }
        $siteDomain = $Domain
        if (-not $siteDomain) { $siteDomain = $Ip.Replace('.', '-') + '.sslip.io' }
    }
    else {
        $domainLine = @($probe | Where-Object { $_ -like 'APP_DOMAIN=*' }) | Select-Object -Last 1
        $siteDomain = ($domainLine -replace '^APP_DOMAIN=', '').Trim().Trim("'", '"')
        if ($siteDomain -notmatch '^[A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9]$') { throw 'Existing APP_DOMAIN must be a hostname.' }
    }

    Write-Host "`n=== Confirm provisioning ==="
    if ($Production) { Write-Host 'Environment: PRODUCTION (images ghcr.io/<namespace>/dentisys-*-prod:prod; pgAdmin off; real biometrics on by default (BIOMETRIC_SIDECAR_ENABLED prompt); no database tunnel).' }
    else { Write-Host 'Environment: demo (images ghcr.io/<namespace>/dentisys-*:demo).' }
    Write-Host "Server: $Ip; SSH: $loginUser on $loginPort -> $User on $SshPort; site: https://$siteDomain"
    Write-Host "Loopback database/Mailpit tunnels: $(-not $NoDbTunnel); existing server .env retained: $envExists"
    Write-Host "$User password: ********; GHCR token: ********"
    foreach ($entry in $answers.GetEnumerator()) {
        if ($entry.Value -is [Security.SecureString]) { if ($entry.Key -ne 'GHCR_TOKEN') { Write-Host "$($entry.Key): ********" }; continue }
        if ($entry.Key -notin @('MODE', 'SUDO_USER_NAME', 'IP', 'DOMAIN', 'SSH_PORT', 'NO_DB_TUNNEL', 'SG_CONFIRMED', 'IMAGE_SET', 'INITIAL_USER')) { Write-Host "$($entry.Key): $($entry.Value)" }
    }
    $imageNote = 'images :demo already published'
    if ($Production) { $imageNote = 'images :prod already promoted with promote-prod.ps1' }
    Write-Host "Cloud firewall checklist (AWS Security Group / Vultr Firewall Group, if you use one): TCP $SshPort from your IP and 80/443 open; hostname resolves to the fixed public IP (AWS Elastic IP; a Vultr server keeps its IP); $imageNote."
    Write-Host "Have the provider's web console ready for recovery (Vultr View Console, AWS Session Manager / EC2 Instance Connect). This command changes only the VPS."
    $confirmation = Read-Host 'Press Enter to confirm the cloud firewall checklist and start (anything else cancels)'
    if ($confirmation -ne '') { throw 'Cancelled before upload or server changes.' }

    # The only local staging is the clean-HEAD, non-secret bundle and models.
    & (Join-Path $PSScriptRoot 'upload-vps.ps1') -Server "$loginUser@$Ip" -Port $loginPort -IdentityFile $identity -ModelPath $modelPath -YuNetModelPath $yunetModelPath -SFaceModelPath $sfaceModelPath -Provision
    # Runs provision-vps.sh once over SSH, sending the password and Fields on stdin.
    function Invoke-ProvisionSession {
        param([string]$SessionUser, [int]$SessionPort, $Fields)
        $remote = 'sudo -n bash /tmp/dentisys-deploy/scripts/provision-vps.sh'
        if ($SessionUser -eq $User) {
            # Force fresh sudo authentication and put its newline password before
            # the NUL protocol. Do not rely on a cached timestamp across pipes.
            $remote = 'bash -c ''set +x; IFS= read -r -d "" password || exit 1; if sudo -n -k true >/dev/null 2>&1; then { printf "%s\0" "$password"; unset password; cat; } | sudo -n bash /tmp/dentisys-deploy/scripts/provision-vps.sh; else { printf "%s\n%s\0" "$password" "$password"; unset password; cat; } | sudo -k -S -p "" bash /tmp/dentisys-deploy/scripts/provision-vps.sh; fi'''
        }
        # Merge remote streams at their source for ordering; also capture SSH's own stderr.
        $remote = 'set +x; exec 2>&1; ' + $remote
        $start = New-Object Diagnostics.ProcessStartInfo
        $start.FileName = @(Get-Command ssh -CommandType Application)[0].Source
        $sessionArgs = $keyArgs + @('-T', '-p', "$SessionPort", "$SessionUser@$Ip", $remote)
        $start.Arguments = ($sessionArgs | ForEach-Object { Quote-NativeArgument $_ }) -join ' '
        $start.UseShellExecute = $false
        $start.RedirectStandardInput = $true
        $start.RedirectStandardOutput = $true
        $start.RedirectStandardError = $true
        $start.StandardOutputEncoding = [Text.Encoding]::UTF8
        $start.StandardErrorEncoding = [Text.Encoding]::UTF8
        $process = New-Object Diagnostics.Process
        $process.StartInfo = $start
        if (-not $process.Start()) { throw 'Unable to start SSH.' }
        $readers = @($process.StandardOutput, $process.StandardError)
        $readTasks = @($readers[0].ReadLineAsync(), $readers[1].ReadLineAsync())
        $lastLines = New-Object 'Collections.Generic.Queue[string]'
        $marker = @{ BootId = $null }
        function Receive-SessionOutput {
            for ($i = 0; $i -lt $readers.Count; $i++) {
                while ($null -ne $readTasks[$i] -and $readTasks[$i].IsCompleted) {
                    $line = $readTasks[$i].GetAwaiter().GetResult()
                    if ($null -eq $line) { $readTasks[$i] = $null; break }
                    Write-Host $line
                    if ($line -match '^DENTISYS_REBOOTING ([0-9a-f-]+)$') { $marker.BootId = $Matches[1] }
                    $lastLines.Enqueue($line)
                    while ($lastLines.Count -gt 20) { $null = $lastLines.Dequeue() }
                    $readTasks[$i] = $readers[$i].ReadLineAsync()
                }
            }
        }
        function Write-Field {
            param($Value)
            $plain = $null
            $bytes = $null
            try {
                if ($Value -is [Security.SecureString]) { $plain = Secret-Text $Value } else { $plain = [string]$Value }
                $bytes = [Text.Encoding]::UTF8.GetBytes($plain + [char]0)
                $write = $process.StandardInput.BaseStream.WriteAsync($bytes, 0, $bytes.Length)
                while (-not $write.IsCompleted) {
                    Receive-SessionOutput
                    [Threading.Thread]::Sleep(20)
                }
                $null = $write.GetAwaiter().GetResult()
                Receive-SessionOutput
            }
            finally {
                if ($bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }
                $plain = $null
            }
        }
        try {
            $inputFailed = $false
            try {
                Write-Field $password
                Write-Field 'DENTISYS_PROVISION_1'
                foreach ($entry in $Fields.GetEnumerator()) { Write-Field $entry.Key; Write-Field $entry.Value }
                Write-Field 'END'
            }
            catch { $inputFailed = $true }
            finally {
                try { $process.StandardInput.Close() } catch { $inputFailed = $true }
            }
            while ($null -ne $readTasks[0] -or $null -ne $readTasks[1]) {
                Receive-SessionOutput
                [Threading.Thread]::Sleep(20)
            }
            $process.WaitForExit()
            return [pscustomobject]@{
                ExitCode = $process.ExitCode
                InputFailed = $inputFailed
                BootId = $marker.BootId
                Tail = ($lastLines.ToArray() -join [Environment]::NewLine)
            }
        }
        finally {
            $process.StandardInput.Dispose()
            $process.Dispose()
        }
    }
    function Stop-ProvisionFailure {
        param($Session, [bool]$ShowUbuntuLog)
        $quotedKey = "'" + $identity.Replace("'", "''") + "'"
        Write-Host 'Server log: /var/log/dentisys-provision.log (root only).'
        Write-Host "Read it: ssh -i $quotedKey -o IdentitiesOnly=yes -t -p $SshPort ${User}@$Ip 'sudo tail -n 80 /var/log/dentisys-provision.log'"
        if ($ShowUbuntuLog) {
            Write-Host "If SSH has not switched yet: ssh -i $quotedKey -o IdentitiesOnly=yes -t -p 22 ${InitialUser}@$Ip 'sudo tail -n 80 /var/log/dentisys-provision.log'"
        }
        $reason = "Server provisioning failed (exit $($Session.ExitCode))."
        if ($Session.InputFailed) { $reason += ' SSH stdin transmission did not complete.' }
        $tail = $Session.Tail
        if (-not $tail) { $tail = '(No server output received; check the SSH connection.)' }
        throw "$reason Fix the reported failure and rerun.`nLast server/SSH output (up to 20 lines):`n$tail"
    }
    $session = @(Invoke-ProvisionSession $loginUser $loginPort $answers)[-1]
    # The marker is printed only after every check passed; the reboot may drop SSH (255).
    $rebooting = $session.BootId -and -not $session.InputFailed -and $session.ExitCode -in @(0, 255)
    if (-not $rebooting -and ($session.ExitCode -ne 0 -or $session.InputFailed)) { Stop-ProvisionFailure $session $fresh }
    if ($rebooting) {
        Write-Host "`n=== Reboot (guide step 1) ==="
        Write-Host "Waiting up to 5 minutes for ${User}@${Ip}:$SshPort to reboot and accept SSH again (checking every 10 s)..."
        $bootArgs = $keyArgs + @('-T', '-p', "$SshPort", "${User}@$Ip", 'cat /proc/sys/kernel/random/boot_id')
        $deadline = (Get-Date).AddMinutes(5)
        $back = $false
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Seconds 10
            $poll = Invoke-CapturedNative 'ssh' $bootArgs
            $bootId = $poll.Output.Trim()
            $stamp = Get-Date -Format 'HH:mm:ss'
            if ($poll.ExitCode -eq 0 -and $bootId -and $bootId -ne $session.BootId) { $back = $true; break }
            if ($poll.ExitCode -eq 0) { Write-Host "  $stamp SSH still up; the reboot has not started yet." }
            else { Write-Host "  $stamp SSH down; waiting for the server to come back." }
        }
        if (-not $back) {
            throw "The server did not come back on SSH ${User}@${Ip}:$SshPort within 5 minutes after the reboot. Check the server in the provider console (EC2 status checks/system log, Vultr View Console), then rerun this command to verify."
        }
        Write-Host 'SSH is back after the reboot. Waiting 30 s before reconnecting (ufw rate-limits new SSH connections; the upload and verify pass then use 4).'
        Start-Sleep -Seconds 30
        # /tmp is cleared at boot; upload the same bundle again for the verify-only pass.
        & (Join-Path $PSScriptRoot 'upload-vps.ps1') -Server "${User}@$Ip" -Port $SshPort -IdentityFile $identity -ModelPath $modelPath -YuNetModelPath $yunetModelPath -SFaceModelPath $sfaceModelPath -Provision
        $verifyFields = [ordered]@{ MODE = 'verify'; SUDO_USER_NAME = $User; SSH_PORT = "$SshPort" }
        $session = @(Invoke-ProvisionSession $User $SshPort $verifyFields)[-1]
        if ($session.ExitCode -ne 0 -or $session.InputFailed) { Stop-ProvisionFailure $session $false }
    }
    # This request comes from the Owner's PC, independently of server-side curls.
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    try {
        $health = Invoke-RestMethod -Uri "https://$siteDomain/api/health" -TimeoutSec 20
        if ($health.status -ne 'ok') { throw 'Unhealthy API.' }
    }
    catch { throw 'FAIL: public HTTPS/API health from the PC; check DNS, certificate and cloud firewall access.' }
    Write-Host 'PASS: public HTTPS and API health from the PC.'
    if ($fresh) { Write-Host 'Manual: if a cloud firewall allows TCP 22 (AWS Security Group / Vultr Firewall Group), remove it after checking the new login.' }
    $quotedKey = "'" + $identity.Replace("'", "''") + "'"
    Write-Host "Login: ssh -i $quotedKey -o IdentitiesOnly=yes -p $SshPort ${User}@$Ip"
    Write-Host "Site: https://$siteDomain"
}
finally {
    if ($password) { $password.Dispose() }
    if ($passwordAgain) { $passwordAgain.Dispose() }
    if ($answers) { foreach ($entry in $answers.GetEnumerator()) { if ($entry.Value -is [Security.SecureString]) { $entry.Value.Dispose() } }; $answers.Clear() }
    Pop-Location
}
