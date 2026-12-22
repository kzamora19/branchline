param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("Enroll", "EnrollDrive", "Scheduled", "PreRelease", "ProcessRequests", "SelfTest", "DriveSync")]
    [string] $Mode,
    [ValidateSet("all", "sales", "ptg", "megaframe", "flyer")]
    [string] $Scope = "all",
    [ValidateSet("auto", "database", "full")]
    [string] $Kind = "auto"
)
# Unattended Branchline Backup Vault runner.
#  Enroll          interactive, masked prompts; stores secrets with Windows DPAPI
#                  (current user only) in the restricted runner directory.
#  Scheduled       non-interactive; used by Task Scheduler at 01:00 Asia/Manila.
#                  auto = full set on Sunday, database-only set on other days.
#  PreRelease      operator-run full set of all projects before a release; kept
#                  by retention for $script:PreReleaseProtectDays days.
#  ProcessRequests non-interactive; claims one Backup Now request when
#                  Management Center reporting is enabled.
#  SelfTest        synthetic checks only; no credentials, no production access.
# Never prints, logs or passes secrets as arguments. Has no restore or deploy
# path; deletion happens only through the retention pass after each run.
# Every capture first passes the trailing 30-day production egress guard
# (event 1106, exit 4 when refused); the plan is recomputed after each run.
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0

$script:RunnerRoot = Split-Path -Parent $PSScriptRoot
$script:MutexName = "Global\BranchlineBackupVaultRunner"
$script:EventSource = "BranchlineBackupVault"
$script:Groups = @("sales", "ptg", "megaframe", "flyer")
$script:SourceLabels = @{
    sales = "Sales Tracker (Ken's Project)"
    ptg = "First Megasaver PTG"
    megaframe = "MegaFrame Studio"
    flyer = "Flyer Studio"
}
$script:SecretPrompts = [ordered]@{}
foreach ($group in $script:Groups) {
    $source = $group.ToUpperInvariant()
    $script:SecretPrompts["BRANCHLINE_SOURCE_${source}_ACCESS_TOKEN"] = "$($script:SourceLabels[$group]) scoped Supabase access token"
}
$script:SecretPrompts["BRANCHLINE_BACKUP_VAULT_DB_URL"] = "Backup Vault session-pooler database URL"
$script:SecretPrompts["BRANCHLINE_BACKUP_VAULT_STORAGE_KEY"] = "Backup Vault server-only Storage key"
foreach ($group in $script:Groups) {
    $source = $group.ToUpperInvariant()
    $label = $script:SourceLabels[$group]
    $script:SecretPrompts["BRANCHLINE_SOURCE_${source}_DB_URL"] = "$label session-pooler database URL"
    $script:SecretPrompts["BRANCHLINE_SOURCE_${source}_STORAGE_KEY"] = "$label server-only Storage key"
}
$script:RetryDelaysSeconds = @(300, 900)
$script:PreReleaseProtectDays = 30
$script:PostgresBin = "C:\Program Files\PostgreSQL\17\bin"
$script:AlertEventIds = @(1100, 1102, 1103, 1104, 1105, 1106, 1107, 1108)
$script:DriveAccount = "kennethalvinzamora19@gmail.com"
$script:DriveRemote = "branchline-gdrive"
$script:AlertsEnabled = $Mode -ne "SelfTest"

function Get-RunnerPaths([string] $Root) {
    [pscustomobject]@{
        Root    = $Root
        Bin     = Join-Path $Root "bin"
        Scripts = Join-Path $Root "scripts"
        Work    = Join-Path $Root "work"
        Output  = Join-Path $Root "encrypted-output"
        Secrets = Join-Path $Root "secrets"
        Logs    = Join-Path $Root "logs"
        Config  = Join-Path $Root "config\runner.json"
        Rclone  = Join-Path $Root "config\rclone.conf"
        Key     = Join-Path $Root "recovery-public.pem"
    }
}

function Test-BitLockerText([string] $StatusText) {
    $encrypted = [regex]::Match($StatusText, "(?im)^\s*Percentage Encrypted:\s*([0-9]+(?:\.[0-9]+)?)%")
    $protection = [regex]::Match($StatusText, "(?im)^\s*Protection Status:\s*Protection On\s*$")
    return ($encrypted.Success -and [double]$encrypted.Groups[1].Value -eq 100 -and $protection.Success)
}

function Assert-BitLockerReady {
    $text = (& "$env:SystemRoot\System32\manage-bde.exe" -status C: 2>&1 | Out-String)
    if ($LASTEXITCODE -ne 0 -or -not (Test-BitLockerText $text)) {
        throw [InvalidOperationException]::new("BITLOCKER_NOT_READY")
    }
}

function Set-PrivateAcl([string] $Path) {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $out = & "$env:SystemRoot\System32\icacls.exe" $Path /inheritance:r /grant:r "*${sid}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" 2>&1
    if ($LASTEXITCODE -ne 0) { throw "Could not restrict $Path" }
}

function Protect-SecretValue([Security.SecureString] $Value, [string] $File) {
    $cipher = ConvertFrom-SecureString -SecureString $Value
    Set-Content -LiteralPath $File -Value $cipher -NoNewline -Encoding ASCII
}

function Unprotect-SecretToEnvironment([string] $File, [string] $Name) {
    $secure = ConvertTo-SecureString -String (Get-Content -LiteralPath $File -Raw)
    $pointer = [IntPtr]::Zero
    try {
        $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
        [Environment]::SetEnvironmentVariable($Name, [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer), "Process")
    }
    finally {
        if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
        $secure.Dispose()
    }
}

function Clear-RunnerEnvironment {
    foreach ($name in @($script:SecretPrompts.Keys) + @("SUPABASE_ACCESS_TOKEN", "BRANCHLINE_BACKUP_WORK_DIR", "BRANCHLINE_BACKUP_OUTPUT_DIR", "BRANCHLINE_BACKUP_PUBLIC_KEY_FILE", "BRANCHLINE_BACKUP_PUBLIC_KEY_SHA256", "BRANCHLINE_BACKUP_ENABLE", "BRANCHLINE_BACKUP_PROTECT_DAYS", "BRANCHLINE_CENTER_ENABLE", "RCLONE_CONFIG", "RCLONE_CONFIG_PASS", "BRANCHLINE_DRIVE_CONFIG_PASS", "BRANCHLINE_DRIVE_LEDGER", "BRANCHLINE_BACKUP_DESTINATION")) {
        [Environment]::SetEnvironmentVariable($name, $null, "Process")
    }
}

function Get-NextRuns([DateTime] $Now) {
    # The runner clock is Asia/Manila (UTC+08:00, no daylight saving).
    $local = $Now.ToUniversalTime().AddHours(8)
    $daily = $local.Date.AddHours(1)
    if ($daily -le $local) { $daily = $daily.AddDays(1) }
    $weekly = $daily
    while ($weekly.DayOfWeek -ne [DayOfWeek]::Sunday) { $weekly = $weekly.AddDays(1) }
    if ($daily.DayOfWeek -eq [DayOfWeek]::Sunday) { $daily = $daily.AddDays(1) }
    $monthly = (New-Object DateTime($local.Year, $local.Month, 1)).AddHours(10)
    if ($monthly -le $local) { $monthly = $monthly.AddMonths(1) }
    $toUtc = { param($d) [DateTime]::SpecifyKind($d.AddHours(-8), [DateTimeKind]::Utc).ToString("o") }
    return @(
        @{ kind = "daily_database"; next_run_at = (& $toUtc $daily) },
        @{ kind = "weekly_full"; next_run_at = (& $toUtc $weekly) },
        @{ kind = "restore_verification"; next_run_at = (& $toUtc $monthly) }
    )
}

function Resolve-CaptureKind([string] $Requested, [DateTime] $LocalNow) {
    if ($Requested -ne "auto") { return $Requested }
    if ($LocalNow.DayOfWeek -eq [DayOfWeek]::Sunday) { return "full" }
    return "database"
}

function Get-FailureCode([string] $Message) {
    switch -Regex ($Message) {
        "BITLOCKER_NOT_READY|BitLocker" { return "BITLOCKER_NOT_READY" }
        "DRIVE_CAPACITY_GUARD" { return "DRIVE_CAPACITY_GUARD" }
        "unsettled top-level await" { return "RUNNER_STARTUP_FAILED" }
        "capacity" { return "VAULT_CAPACITY_GUARD" }
        "full baseline|backup-vault-retention\.sql" { return "BACKUP_BASE_UNAVAILABLE" }
        "inventory changed|size changed|content length changed" { return "STORAGE_CHANGED_DURING_CAPTURE" }
        "storage download" { return "SOURCE_STORAGE_DOWNLOAD_FAILED" }
        "upload|read-?back|manifest" { return "VAULT_UPLOAD_FAILED" }
        "public key" { return "RECOVERY_KEY_MISMATCH" }
        "credential|connection|token" { return "CREDENTIAL_REJECTED" }
        "supabase failed|pg_dump failed|psql failed" { return "EXPORT_TOOL_FAILED" }
        "registry" { return "VAULT_REGISTRY_FAILED" }
        default { return "CAPTURE_FAILED" }
    }
}

function Test-RetryableFailure([string] $Code) {
    return $Code -in @("SOURCE_STORAGE_DOWNLOAD_FAILED", "VAULT_UPLOAD_FAILED", "EXPORT_TOOL_FAILED", "STORAGE_CHANGED_DURING_CAPTURE", "VAULT_REGISTRY_FAILED", "CAPTURE_FAILED")
}

function Show-RunnerAlert([string] $Message) {
    if (-not $script:AlertsEnabled) { return }
    try {
        # A separate process shows a topmost warning dialog in the signed-in
        # session so the run itself never waits for the owner.
        $text = "$Message`n`nDetails: Windows Event Viewer > Application (source $($script:EventSource)) and the runner logs folder."
        $quoted = $text.Replace("'", "''")
        $command = "(New-Object -ComObject WScript.Shell).Popup('$quoted', 0, 'Branchline Backup Vault needs attention', 0x1030) | Out-Null"
        $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
        Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -WindowStyle Hidden -ArgumentList "-NoProfile -NonInteractive -EncodedCommand $encoded" | Out-Null
    }
    catch { }
}

function Write-RunnerEvent([int] $Id, [string] $Type, [string] $Message, [string] $LogFile) {
    $line = "{0} [{1}] {2}" -f (Get-Date).ToString("o"), $Id, $Message
    if ($LogFile) { Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8 }
    try {
        if ($Mode -ne "SelfTest" -and [Diagnostics.EventLog]::SourceExists($script:EventSource)) {
            Write-EventLog -LogName Application -Source $script:EventSource -EventId $Id -EntryType $Type -Message $Message
        }
    }
    catch {
        if ($LogFile) { Add-Content -LiteralPath $LogFile -Value "$line (event log unavailable)" -Encoding UTF8 }
    }
    # Run-level failures and plan/retention warnings reach the signed-in owner;
    # per-project 1101 is summarised by 1100.
    if ($Id -in $script:AlertEventIds) { Show-RunnerAlert $Message }
}

# Retries one project at a time so a transient failure never repeats captures
# that already succeeded. Non-retryable failures stop immediately.
function Invoke-GroupWithRetry([string] $Group, [scriptblock] $Capture, [int[]] $DelaysSeconds, [scriptblock] $Sleep, [string] $LogFile = "") {
    $attempt = 0
    while ($true) {
        $attempt++
        try {
            $result = & $Capture $Group
            return [pscustomobject]@{ Group = $Group; Ok = $true; Attempt = $attempt; Result = $result; Code = $null; Message = $null }
        }
        catch {
            $message = $_.Exception.Message
            $code = Get-FailureCode $message
            if (-not (Test-RetryableFailure $code) -or $attempt -gt $DelaysSeconds.Count) {
                return [pscustomobject]@{ Group = $Group; Ok = $false; Attempt = $attempt; Result = $null; Code = $code; Message = $message }
            }
            if ($LogFile) { Write-RunnerEvent 1109 Warning "Backup $Group attempt $attempt failed ($code); retry scheduled in $($DelaysSeconds[$attempt - 1]) seconds." $LogFile }
            & $Sleep $DelaysSeconds[$attempt - 1]
        }
    }
}

function Enter-RunnerMutex([string] $Name, [int] $WaitMilliseconds = 0) {
    $mutex = New-Object Threading.Mutex($false, $Name)
    try {
        if ($mutex.WaitOne($WaitMilliseconds)) { return $mutex }
    }
    catch [Threading.AbandonedMutexException] {
        return $mutex
    }
    $mutex.Dispose()
    return $null
}

function Assert-RunnerTools($Paths) {
    $node = Join-Path $Paths.Bin "node.exe"
    $supabase = Join-Path $Paths.Bin "supabase.exe"
    $docker = Join-Path $env:LOCALAPPDATA "Programs\Rancher Desktop\resources\resources\win32\bin\docker.exe"
    if (-not (Test-Path -LiteralPath $docker -PathType Leaf)) {
        $dockerCommand = Get-Command docker.exe -ErrorAction SilentlyContinue
        if ($dockerCommand) { $docker = $dockerCommand.Source }
    }
    foreach ($file in @($node, $supabase, $Paths.Key, (Join-Path $Paths.Scripts "backup-vault-run.mjs"))) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "RUNNER_TOOLS_MISSING" }
    }
    if (-not (Test-Path -LiteralPath $docker -PathType Leaf)) { throw "RUNNER_TOOLS_MISSING" }
    $dockerBin = Split-Path -Parent $docker
    $env:PATH = "$($Paths.Bin);$script:PostgresBin;$dockerBin;$env:SystemRoot\System32"
    if ((& $node --version) -notmatch "^v22\.") { throw "RUNNER_TOOLS_MISSING" }
    if (((& $supabase --version) | Out-String).Trim() -ne "3.5.0") { throw "RUNNER_TOOLS_MISSING" }
    $resolvedDocker = Get-Command docker.exe -ErrorAction SilentlyContinue
    if (-not $resolvedDocker) { throw "RUNNER_TOOLS_MISSING" }
    $dockerServerVersion = (& $resolvedDocker.Source version --format '{{.Server.Version}}' 2>$null | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($dockerServerVersion)) { throw "RUNNER_TOOLS_MISSING" }
    foreach ($tool in @("psql.exe", "pg_dump.exe")) {
        $version = (& (Join-Path $script:PostgresBin $tool) --version | Out-String)
        $major = [regex]::Match($version, "PostgreSQL\)\s+([0-9]+)\.")
        if (-not $major.Success -or [int]$major.Groups[1].Value -lt 17) { throw "RUNNER_TOOLS_MISSING" }
    }
    return $node
}

function Read-RunnerConfig($Paths) {
    if (-not (Test-Path -LiteralPath $Paths.Config -PathType Leaf)) { throw "RUNNER_NOT_ENROLLED" }
    $config = Get-Content -LiteralPath $Paths.Config -Raw | ConvertFrom-Json
    if ($config.version -ne 2 -or $config.fingerprint -notmatch "^[a-f0-9]{64}$" -or $config.scheduledCaptureApproval -ne "SCHEDULED_CAPTURE_APPROVED") {
        throw "RUNNER_NOT_ENROLLED"
    }
    return $config
}

function Invoke-Enroll($Paths) {
    if ($Paths.Root.Substring(0, 3) -cne "C:\") { throw "The private runner must stay on the C: volume checked by the BitLocker gate." }
    Assert-BitLockerReady
    $node = Assert-RunnerTools $Paths
    $fingerprint = (& $node -e "const c=require('node:crypto'),f=require('node:fs');process.stdout.write(c.createHash('sha256').update(c.createPublicKey(f.readFileSync(process.argv[1],'utf8')).export({type:'spki',format:'der'})).digest('hex'))" $Paths.Key)
    $approved = Read-Host "Enter the approved public-key SHA-256 fingerprint from the offline recovery record"
    if ($approved -cne $fingerprint) { throw "The staged public key does not match the approved fingerprint. Nothing was stored." }
    Write-Host "Scheduled runs will capture all four production projects without further prompts."
    $approval = Read-Host "Type SCHEDULED_CAPTURE_APPROVED to authorize unattended captures"
    if ($approval -cne "SCHEDULED_CAPTURE_APPROVED") { throw "Unattended captures were not approved. Nothing was stored." }
    $center = Read-Host "Type CENTER_REPORTING_APPROVED to let runs report metadata to the Sales Tracker Backup Management Center, or press Enter to keep it off"

    foreach ($dir in @($Paths.Secrets, $Paths.Logs, (Split-Path -Parent $Paths.Config), $Paths.Work, $Paths.Output)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        Set-PrivateAcl $dir
    }
    foreach ($name in $script:SecretPrompts.Keys) {
        $value = Read-Host -Prompt $script:SecretPrompts[$name] -AsSecureString
        try {
            if ($value.Length -le 20) { throw "The value for $($script:SecretPrompts[$name]) looks incomplete. Enrollment stopped; run it again." }
            Protect-SecretValue $value (Join-Path $Paths.Secrets "$name.dpapi")
        }
        finally { $value.Dispose() }
    }
    $config = [ordered]@{
        version                  = 2
        enrolledAt               = (Get-Date).ToString("o")
        enrolledBy               = [Security.Principal.WindowsIdentity]::GetCurrent().Name
        fingerprint              = $fingerprint
        scheduledCaptureApproval = "SCHEDULED_CAPTURE_APPROVED"
        centerReporting          = ($center -ceq "CENTER_REPORTING_APPROVED")
    }
    Set-Content -LiteralPath $Paths.Config -Value ($config | ConvertTo-Json) -Encoding UTF8
    Write-Host "Enrollment stored. Secrets are protected for this Windows account only."
}

function Invoke-CaptureRun($Paths, [string] $RunKind, [string] $Trigger, [string] $CaptureKind, [string[]] $Groups, [string] $RequestId, [scriptblock] $Capture, $Config, [scriptblock] $Report, [scriptblock] $Sleep) {
    $runId = [guid]::NewGuid().ToString()
    $started = (Get-Date).ToUniversalTime()
    $logFile = Join-Path $Paths.Logs ("run-{0:yyyyMMdd-HHmmss}.log" -f (Get-Date))
    $base = @{ runId = $runId; kind = $RunKind; trigger = $Trigger; startedAt = $started.ToString("o"); groups = $Groups }
    if ($RequestId) { $base.requestId = $RequestId }
    if ($Config.centerReporting) {
        try { & $Report ($base + @{ outcome = "running" }) }
        catch { Write-RunnerEvent 1102 Warning "Backup Management Center start report failed; the backup will continue." $logFile }
    }
    Write-RunnerEvent 1000 Information "Backup $RunKind started for $($Groups -join ', ') ($CaptureKind sets)." $logFile
    Write-Host "Backup $RunKind started for $($Groups -join ', ') ($CaptureKind sets)."

    $outcomes = @()
    $groupCapture = $Capture
    $kindForRun = $CaptureKind
    $wrapper = { param($g) & $groupCapture $g $kindForRun }.GetNewClosure()
    foreach ($group in $Groups) {
        Write-Host "Capturing $group ($CaptureKind); exporting, encrypting and verifying backup destination."
        $outcome = Invoke-GroupWithRetry $group $wrapper $script:RetryDelaysSeconds $Sleep $logFile
        $outcomes += $outcome
        if ($outcome.Ok) {
            Write-RunnerEvent 1001 Information "Backup $group verified on attempt $($outcome.Attempt)." $logFile
            Write-Host "Backup $group verified on attempt $($outcome.Attempt)."
            # Publish completed project checkpoints with the same running run ID.
            # Reporting remains optional and must never interrupt capture.
            if ($Config.centerReporting) {
                try {
                    $checkpoint = @($outcomes | Where-Object { $_.Ok } | ForEach-Object { $_.Result })
                    & $Report ($base + @{ outcome = "running"; results = $checkpoint })
                }
                catch { Write-RunnerEvent 1102 Warning "Backup Management Center progress report failed; capture continues." $logFile }
            }
        }
        else {
            Write-RunnerEvent 1101 Error "Backup $group failed with $($outcome.Code) after $($outcome.Attempt) attempt(s)." $logFile
            Write-Host "Backup $group failed with $($outcome.Code) after $($outcome.Attempt) attempt(s)."
            Add-Content -LiteralPath $logFile -Value ("  detail: " + $outcome.Message) -Encoding UTF8
            if ($outcome.Code -in @("BITLOCKER_NOT_READY", "RECOVERY_KEY_MISMATCH", "CREDENTIAL_REJECTED", "VAULT_CAPACITY_GUARD", "DRIVE_CAPACITY_GUARD", "RUNNER_STARTUP_FAILED")) { break }
        }
    }
    $failed = @($outcomes | Where-Object { -not $_.Ok })
    $results = @($outcomes | Where-Object { $_.Ok } | ForEach-Object { $_.Result })
    $finished = (Get-Date).ToUniversalTime()
    $final = $base + @{
        outcome    = $(if ($failed.Count -eq 0 -and $outcomes.Count -eq $Groups.Count) { "succeeded" } else { "failed" })
        finishedAt = $finished.ToString("o")
        results    = $results
        attempt    = [Math]::Min(5, [int](($outcomes | Measure-Object Attempt -Maximum).Maximum))
    }
    if ($final.outcome -eq "failed") { $final.failure = $(if ($failed.Count) { $failed[0].Code } else { "CAPTURE_FAILED" }) }
    $lastUsage = $results | Where-Object { $_.PSObject.Properties["vaultUsedBytes"] -and $null -ne $_.vaultUsedBytes } | Select-Object -Last 1
    if ($lastUsage) { $final.vaultUsedBytes = $lastUsage.vaultUsedBytes; $final.vaultLimitBytes = $lastUsage.vaultLimitBytes }
    $planFile = Join-Path (Split-Path -Parent $Paths.Config) "schedule-plan.json"
    if (Test-Path -LiteralPath $planFile -PathType Leaf) {
        $plan = Get-Content -LiteralPath $planFile -Raw | ConvertFrom-Json
        $final.retention = @{}
        foreach ($p in $plan.retention.PSObject.Properties) { $final.retention[$p.Name] = [int]$p.Value }
        $final.schedule = Get-NextRuns (Get-Date)
    }
    $summary = [ordered]@{ runId = $runId; kind = $RunKind; trigger = $Trigger; captureKind = $CaptureKind; startedAt = $final.startedAt; finishedAt = $final.finishedAt; outcome = $final.outcome; failure = $final["failure"]; results = $results }
    Set-Content -LiteralPath (Join-Path $Paths.Logs "last-run.json") -Value ($summary | ConvertTo-Json -Depth 6) -Encoding UTF8
    foreach ($r in $results) { Add-Content -LiteralPath (Join-Path $Paths.Logs "measurements.jsonl") -Value ($r | ConvertTo-Json -Compress) -Encoding UTF8 }
    if ($Config.centerReporting) {
        try { & $Report $final }
        catch { Write-RunnerEvent 1102 Warning "Backup Management Center update failed; the local result is in last-run.json." $logFile }
    }
    if ($final.outcome -eq "succeeded") {
        Write-RunnerEvent 1002 Information "Backup $RunKind succeeded for all selected projects." $logFile
        Write-Host "Backup $RunKind succeeded for all selected projects."
        return 0
    }
    Write-RunnerEvent 1100 Error "Backup $RunKind FAILED ($($final.failure)). Review $logFile on the runner." $logFile
    Write-Host "Backup $RunKind failed with $($final.failure). See the private runner status."
    return 1
}

function New-NodeCapture($Paths, [string] $Node) {
    $runScript = Join-Path $Paths.Scripts "backup-vault-run.mjs"
    return {
        param([string] $Group, [string] $CaptureKind)
        $ErrorActionPreference = "Continue"
        $output = & $Node $runScript $Group $CaptureKind 2>&1
        $code = $LASTEXITCODE
        $lines = @($output | ForEach-Object { "$_" })
        if ($code -ne 0) {
            $message = ($lines | Where-Object { $_ -notmatch "^\{" } | Select-Object -Last 1)
            throw [InvalidOperationException]::new($(if ($message) { $message } else { "Backup failed" }))
        }
        $json = $lines | Where-Object { $_ -match "^\{" } | Select-Object -Last 1
        if (-not $json) { throw [InvalidOperationException]::new("Backup produced no verified result") }
        return ($json | ConvertFrom-Json)
    }.GetNewClosure()
}

function New-CenterReporter($Paths, [string] $Node) {
    $centerScript = Join-Path $Paths.Scripts "backup-vault-center.mjs"
    $logs = $Paths.Logs
    return {
        param([hashtable] $Report)
        $file = Join-Path $logs ("center-report-" + [guid]::NewGuid().ToString("N") + ".json")
        try {
            Set-Content -LiteralPath $file -Value ($Report | ConvertTo-Json -Depth 6) -Encoding UTF8
            $env:BRANCHLINE_CENTER_ENABLE = "OWNER_APPROVED_CENTER_REPORTING"
            $ErrorActionPreference = "Continue"
            & $Node $centerScript report $file 2>&1 | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "Backup Management Center update failed" }
        }
        finally {
            $env:BRANCHLINE_CENTER_ENABLE = $null
            Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
        }
    }.GetNewClosure()
}

function Test-EgressGuard($Paths, [string] $Node, [string] $CaptureKind, [string[]] $Groups) {
    $file = Join-Path $Paths.Logs "measurements.jsonl"
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return $true }
    $log = Join-Path $Paths.Logs "egress-guard.log"
    $ErrorActionPreference = "Continue"
    $lines = @(& $Node (Join-Path $Paths.Scripts "backup-vault-schedule-plan.mjs") guard $file $CaptureKind ($Groups -join ",") 2>&1 | ForEach-Object { "$_" })
    $code = $LASTEXITCODE
    $ErrorActionPreference = "Stop"
    $json = $lines | Where-Object { $_ -match "^\{" } | Select-Object -Last 1
    Add-Content -LiteralPath $log -Value ("{0} {1} exit={2} {3}" -f (Get-Date).ToString("o"), $CaptureKind, $code, $(if ($json) { $json } else { $lines | Select-Object -Last 1 })) -Encoding UTF8
    return ($code -eq 0)
}

function Write-GuardedRun($Paths, [string] $RunKind, [string] $Trigger, [string] $CaptureKind, [string[]] $Groups, [string] $RequestId, $Config, [scriptblock] $Report) {
    $now = (Get-Date).ToUniversalTime().ToString("o")
    $log = Join-Path $Paths.Logs "egress-guard.log"
    Write-RunnerEvent 1106 Error "Backup $RunKind skipped: the trailing 30-day production egress guard would be exceeded (EGRESS_GUARD). Latest verified copies are unchanged." $log
    Write-Host "Backup $RunKind skipped by the production egress guard (EGRESS_GUARD)."
    $summary = [ordered]@{ runId = [guid]::NewGuid().ToString(); kind = $RunKind; trigger = $Trigger; captureKind = $CaptureKind; startedAt = $now; finishedAt = $now; outcome = "failed"; failure = "EGRESS_GUARD"; results = @() }
    Set-Content -LiteralPath (Join-Path $Paths.Logs "last-run.json") -Value ($summary | ConvertTo-Json -Depth 6) -Encoding UTF8
    if ($Config.centerReporting) {
        $final = @{ runId = $summary.runId; kind = $RunKind; trigger = $Trigger; startedAt = $now; finishedAt = $now; groups = $Groups; outcome = "failed"; failure = "EGRESS_GUARD"; results = @(); attempt = 1 }
        if ($RequestId) { $final.requestId = $RequestId }
        try { & $Report $final } catch { Write-RunnerEvent 1102 Warning "Backup Management Center update failed; the local result is in last-run.json." $log }
    }
    return 4
}

# Recomputes the free-plan plan from all measurements so retention and the
# provisional status follow the latest measured change rate.
function Update-SchedulePlan($Paths, [string] $Node) {
    $planFile = Join-Path (Split-Path -Parent $Paths.Config) "schedule-plan.json"
    $file = Join-Path $Paths.Logs "measurements.jsonl"
    if (-not (Test-Path -LiteralPath $planFile -PathType Leaf) -or -not (Test-Path -LiteralPath $file -PathType Leaf)) {
        Write-RunnerEvent 1107 Warning "Schedule plan or measurements missing; retention is disabled for this run." (Join-Path $Paths.Logs "retention.log")
        return $false
    }
    $ErrorActionPreference = "Continue"
    $text = (& $Node (Join-Path $Paths.Scripts "backup-vault-schedule-plan.mjs") $file 2>$null | Out-String)
    $code = $LASTEXITCODE
    $ErrorActionPreference = "Stop"
    $log = Join-Path $Paths.Logs "retention.log"
    $plan = $null
    if ($code -eq 0) { try { $plan = $text | ConvertFrom-Json } catch { $plan = $null } }
    if ($plan -and $plan.ok) {
        Set-Content -LiteralPath $planFile -Value $text -Encoding UTF8
        Write-RunnerEvent 1004 Information "Schedule plan recomputed (provisional=$($plan.provisional); projected production egress $($plan.projectedMonthlySourceEgressBytes) of $($plan.egressBudgetBytes) bytes)." $log
        return ($plan.provisional -eq $false)
    }
    else {
        $why = if ($plan) { $plan.reasons -join "; " } else { "planner failed" }
        Write-RunnerEvent 1107 Warning "Measured sizes no longer fit the free-plan plan: $why. Retention is disabled for this run; the egress guard remains active." $log
        return $false
    }
}

function Publish-EgressStatus($Paths, [string] $Node) {
    $log = Join-Path $Paths.Logs "egress-guard.log"
    $file = Join-Path $Paths.Logs "measurements.jsonl"
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return }
    $reportFile = Join-Path $Paths.Logs ("egress-center-" + [guid]::NewGuid().ToString("N") + ".json")
    $previous = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $lines = @(& $Node (Join-Path $Paths.Scripts "backup-vault-schedule-plan.mjs") center-egress $file 2>&1 | ForEach-Object { "$_" })
        $code = $LASTEXITCODE
        $ErrorActionPreference = "Stop"
        $json = $lines | Where-Object { $_ -match "^\{" } | Select-Object -Last 1
        if ($code -ne 0 -or -not $json) { throw "Egress snapshot unavailable" }
        Set-Content -LiteralPath $reportFile -Value $json -Encoding UTF8
        $env:BRANCHLINE_CENTER_ENABLE = "OWNER_APPROVED_CENTER_REPORTING"
        $ErrorActionPreference = "Continue"
        & $Node (Join-Path $Paths.Scripts "backup-vault-center.mjs") egress-status $reportFile 2>&1 | Out-Null
        $code = $LASTEXITCODE
        $ErrorActionPreference = "Stop"
        if ($code -ne 0) { throw "Egress status report failed" }
    }
    catch { Write-RunnerEvent 1102 Warning "Backup egress status reporting unavailable; backup safeguards are unchanged." $log }
    finally {
        $ErrorActionPreference = $previous
        Remove-Item -LiteralPath $reportFile -Force -ErrorAction SilentlyContinue
    }
}

function Invoke-Retention($Paths, [string] $Node) {
    $planFile = Join-Path (Split-Path -Parent $Paths.Config) "schedule-plan.json"
    if (-not (Test-Path -LiteralPath $planFile -PathType Leaf)) { return }
    $logFile = Join-Path $Paths.Logs "retention.log"
    $env:BRANCHLINE_DRIVE_LEDGER = Join-Path $Paths.Logs "drive-ledger.json"
    $ErrorActionPreference = "Continue"
    $lines = @(& $Node (Join-Path $Paths.Scripts "backup-vault-retention.mjs") apply $planFile 2>&1 | ForEach-Object { "$_" })
    $code = $LASTEXITCODE
    $ErrorActionPreference = "Stop"
    $json = $lines | Where-Object { $_ -match "^\{" } | Select-Object -Last 1
    if ($code -ne 0 -or -not $json) {
        $message = ($lines | Where-Object { $_ -notmatch "^\{" } | Select-Object -Last 1)
        Write-RunnerEvent 1105 Warning "Retention skipped; no sets were removed after the failure point. $message" $logFile
        return
    }
    Add-Content -LiteralPath $logFile -Value ("{0} {1}" -f (Get-Date).ToString("o"), $json) -Encoding UTF8
    $r = $json | ConvertFrom-Json
    Write-RunnerEvent 1003 Information "Retention kept $($r.kept) set(s), held $($r.heldUntilDriveCopy) awaiting a verified Drive copy, and removed $(@($r.pruned).Count); vault holds $($r.vaultUsedBytes) bytes." $logFile
}

function Test-DriveEnrolled($Paths) {
    return (Test-Path -LiteralPath $Paths.Rclone -PathType Leaf) -and (Test-Path -LiteralPath (Join-Path $Paths.Secrets "BRANCHLINE_DRIVE_CONFIG_PASS.dpapi") -PathType Leaf) -and (Test-Path -LiteralPath (Join-Path $Paths.Bin "rclone.exe") -PathType Leaf)
}

# One-time Google Drive enrollment. The browser sign-in grants rclone the
# drive.file scope only (files this runner creates); the rclone config holding the
# OAuth token is encrypted with a random password protected by DPAPI.
function Invoke-EnrollDrive($Paths) {
    $node = Assert-RunnerTools $Paths
    # rclone writes notices to stderr; success is decided by exit codes below.
    $ErrorActionPreference = "Continue"
    $rclone = Join-Path $Paths.Bin "rclone.exe"
    if (-not (Test-Path -LiteralPath $rclone -PathType Leaf)) { throw "Copy rclone.exe into $($Paths.Bin) first." }
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $pass = [Convert]::ToBase64String($bytes)
    $secure = ConvertTo-SecureString -String $pass -AsPlainText -Force
    $staged = "$($Paths.Rclone).new"
    Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue
    try {
        $env:RCLONE_CONFIG = $staged
        Write-Host "A browser window will open. Sign in as $script:DriveAccount and allow access."
        & $rclone config create $script:DriveRemote drive scope=drive.file 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Google sign-in did not complete. Nothing was stored." }
        $tokenLine = Get-Content -LiteralPath $staged | Where-Object { $_ -match "^token\s*=" } | Select-Object -First 1
        $email = $null
        if ($tokenLine) {
            $access = ((($tokenLine -replace "^token\s*=\s*", "") | ConvertFrom-Json).access_token)
            try { $email = (Invoke-RestMethod -Uri "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)" -Headers @{ Authorization = "Bearer $access" }).user.emailAddress }
            catch { $email = $null }
            finally { Remove-Variable access -ErrorAction SilentlyContinue }
        }
        if ($email -ne $script:DriveAccount) { throw "Signed in as a different or unverifiable Google account. Nothing was stored; run EnrollDrive again." }
        & $rclone mkdir "$($script:DriveRemote):Branchline Backup Vault" 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Could not create the Drive backup folder." }
        $env:BRANCHLINE_DRIVE_CONFIG_PASS = $pass
        & $rclone config encryption set --password-command "$node $(Join-Path $Paths.Scripts 'backup-vault-drive-pass.mjs')" 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Could not encrypt the Drive configuration. Nothing was stored." }
        Set-PrivateAcl (Split-Path -Parent $Paths.Rclone)
        Move-Item -LiteralPath $staged -Destination $Paths.Rclone -Force
        Protect-SecretValue $secure (Join-Path $Paths.Secrets "BRANCHLINE_DRIVE_CONFIG_PASS.dpapi")
        Write-Host "Google Drive enrolled for $email (drive.file scope, encrypted configuration)."
    }
    finally {
        Remove-Item -Path "$staged*" -Force -ErrorAction SilentlyContinue
        $secure.Dispose()
        Remove-Variable pass -ErrorAction SilentlyContinue
    }
}

# Primary copy: upload every verified local set that is not yet on Drive, then
# apply Drive retention. A Drive failure never removes a vault or local set.
function Invoke-DriveSync($Paths, [string] $Node, [bool] $CenterReporting = $false, [bool] $AllowRetention = $false) {
    if (-not (Test-DriveEnrolled $Paths)) { return $false }
    $log = Join-Path $Paths.Logs "drive.log"
    Unprotect-SecretToEnvironment (Join-Path $Paths.Secrets "BRANCHLINE_DRIVE_CONFIG_PASS.dpapi") "RCLONE_CONFIG_PASS"
    $env:RCLONE_CONFIG = $Paths.Rclone
    $env:BRANCHLINE_DRIVE_LEDGER = Join-Path $Paths.Logs "drive-ledger.json"
    $script_ = Join-Path $Paths.Scripts "backup-vault-drive.mjs"
    $failure = $null
    $runStep = {
        param([string] $step)
        $ErrorActionPreference = "Continue"
        $lines = @(& $Node $script_ $step 2>&1 | ForEach-Object { "$_" })
        $code = $LASTEXITCODE
        $ErrorActionPreference = "Stop"
        $json = $lines | Where-Object { $_ -match "^\{" } | Select-Object -Last 1
        $message = $null
        if ($code -ne 0 -or -not $json) {
            $message = $lines | Where-Object { $_ -notmatch "^\{" } | Select-Object -Last 1
            if (-not $message) { $message = "No successful Drive result was returned." }
        }
        elseif ($step -eq "sync" -and ($json | ConvertFrom-Json).skipped) {
            $message = "Drive sync skipped at least one set that did not match its registry checksum."
        }
        if ($message) {
            return @{ step = $step; message = $message; code = $(if ($message -match "DRIVE_CAPACITY_GUARD") { "DRIVE_CAPACITY_GUARD" } else { "DRIVE_TRANSFER_FAILED" }); at = (Get-Date).ToUniversalTime().ToString("o") }
        }
        Add-Content -LiteralPath $log -Value ("{0} {1} {2}" -f (Get-Date).ToString("o"), $step, $json) -Encoding UTF8
        return $null
    }
    try {
        $failure = if ($env:BRANCHLINE_BACKUP_DESTINATION -eq "google-drive") { $null } else { & $runStep "sync" }
        # A full Drive must not block the retention that would free it: prune
        # Drive by policy once, then retry the upload.
        if ($failure -and $failure.code -eq "DRIVE_CAPACITY_GUARD" -and $AllowRetention) {
            Write-RunnerEvent 1108 Warning "Google Drive budget reached; applying Drive retention before retrying the upload. $($failure.message)" $log
            $failure = & $runStep "retention"
            if (-not $failure) { $failure = & $runStep "sync" }
        }
        elseif (-not $failure -and $AllowRetention -and $env:BRANCHLINE_BACKUP_DESTINATION -ne "google-drive") { $failure = & $runStep "retention" }
        if ($failure) {
            Write-RunnerEvent 1108 Error "Google Drive $($failure.step) failed; Vault retention is disabled for this run. $($failure.message)" $log
            $failure.Remove("message")
        }
        if (-not $failure) { Write-RunnerEvent 1006 Information "Google Drive copy is up to date." $log }
        $ErrorActionPreference = "Continue"
        $statusLines = @(& $Node $script_ status 2>&1 | ForEach-Object { "$_" })
        $statusCode = $LASTEXITCODE
        $ErrorActionPreference = "Stop"
        $statusJson = $statusLines | Where-Object { $_ -match "^\{" } | Select-Object -Last 1
        if ($statusCode -ne 0 -or -not $statusJson) {
            Write-RunnerEvent 1108 Error "Google Drive status could not be measured; Vault retention is disabled for this run." $log
            return $false
        }
        $driveStatus = $statusJson | ConvertFrom-Json
        if ($failure) { $driveStatus | Add-Member -NotePropertyName failure -NotePropertyValue $failure -Force }
        if ($CenterReporting) {
            $statusFile = Join-Path $Paths.Logs ("drive-center-status-" + [guid]::NewGuid().ToString("N") + ".json")
            try {
                Set-Content -LiteralPath $statusFile -Value ($driveStatus | ConvertTo-Json -Depth 6) -Encoding UTF8
                $env:BRANCHLINE_CENTER_ENABLE = "OWNER_APPROVED_CENTER_REPORTING"
                $ErrorActionPreference = "Continue"
                & $Node (Join-Path $Paths.Scripts "backup-vault-center.mjs") drive-status $statusFile 2>&1 | Out-Null
                if ($LASTEXITCODE -ne 0) { throw "Backup Management Center Drive status update failed" }
            }
            catch { Write-RunnerEvent 1102 Warning "Backup Management Center Drive status update failed; the local Drive ledger remains available." $log }
            finally {
                $env:BRANCHLINE_CENTER_ENABLE = $null
                Remove-Item -LiteralPath $statusFile -Force -ErrorAction SilentlyContinue
            }
        }
        return ($null -eq $failure)
    }
    finally {
        foreach ($name in @("RCLONE_CONFIG", "RCLONE_CONFIG_PASS", "BRANCHLINE_DRIVE_LEDGER", "BRANCHLINE_CENTER_ENABLE")) { [Environment]::SetEnvironmentVariable($name, $null, "Process") }
    }
}

function Complete-BackupRun($Paths, [string] $Node, [bool] $CenterReporting, [bool] $AllowRetention) {
    $driveReady = Invoke-DriveSync $Paths $Node $CenterReporting $AllowRetention
    if ($AllowRetention -and $driveReady -and $env:BRANCHLINE_BACKUP_DESTINATION -ne "google-drive") { Invoke-Retention $Paths $Node }
}

function Get-RecentlyVerifiedGroups($Paths, [string] $CaptureKind, [string[]] $Groups, [DateTime] $NowUtc, [double] $WindowHours = 12) {
    $file = Join-Path $Paths.Logs "measurements.jsonl"
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return @() }
    $recent = @()
    foreach ($line in (Get-Content -LiteralPath $file -Encoding UTF8)) {
        $text = $line.TrimStart([char]0xFEFF).Trim()
        if (-not $text) { continue }
        try { $m = $text | ConvertFrom-Json } catch { continue }
        if (-not $m.PSObject.Properties["group"] -or -not $m.PSObject.Properties["finished"] -or $m.verification -ne "checksum_verified") { continue }
        # A verified full set also satisfies a database-only request; never the reverse.
        if ($m.captureKind -ne "full" -and $m.captureKind -ne $CaptureKind) { continue }
        $finished = [DateTime]::Parse($m.finished, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal)
        $age = ($NowUtc - $finished).TotalHours
        if ($age -ge 0 -and $age -lt $WindowHours -and $m.group -in $Groups) { $recent += $m.group }
    }
    return @($recent | Sort-Object -Unique)
}

function Invoke-Unattended($Paths, [string] $RequestedMode, [string] $RequestedScope, [string] $RequestedKind) {
    # Polling normally holds the same lock briefly. Give scheduled captures a
    # chance to start after a poll ends instead of losing the day's backup.
    $waitMilliseconds = if ($RequestedMode -eq "Scheduled") { 300000 } else { 0 }
    $mutex = Enter-RunnerMutex $script:MutexName $waitMilliseconds
    if ($null -eq $mutex) {
        New-Item -ItemType Directory -Path $Paths.Logs -Force | Out-Null
        Write-RunnerEvent 1200 Warning "Backup skipped: another backup run is still active." (Join-Path $Paths.Logs "overlap.log")
        Write-Host "Backup skipped: another run is still active (RUNNER_OVERLAP)."
        return 3
    }
    try {
        $config = Read-RunnerConfig $Paths
        try { Assert-BitLockerReady }
        catch {
            Write-RunnerEvent 1103 Error "Backup blocked: BitLocker on C: is not 100% encrypted with Protection On." (Join-Path $Paths.Logs "gate.log")
            return 2
        }
        $node = Assert-RunnerTools $Paths
        # Owner opt-in on the already-enrolled private runner. Never silently fall back to Vault.
        $destinationFile = Join-Path (Split-Path -Parent $Paths.Config) "backup-destination.txt"
        if (Test-Path -LiteralPath $destinationFile -PathType Leaf) {
            if ((Get-Content -LiteralPath $destinationFile -Raw).Trim() -ne "google-drive") { throw "Invalid backup destination selection." }
            if (-not (Test-DriveEnrolled $Paths)) { throw "DRIVE_NOT_ENROLLED" }
            $env:BRANCHLINE_BACKUP_DESTINATION = "google-drive"
            Unprotect-SecretToEnvironment (Join-Path $Paths.Secrets "BRANCHLINE_DRIVE_CONFIG_PASS.dpapi") "RCLONE_CONFIG_PASS"
            $env:RCLONE_CONFIG = $Paths.Rclone
            $env:BRANCHLINE_DRIVE_LEDGER = Join-Path $Paths.Logs "drive-ledger.json"
        }
        foreach ($name in $script:SecretPrompts.Keys) {
            if ($env:BRANCHLINE_BACKUP_DESTINATION -eq "google-drive" -and $name -in @("BRANCHLINE_BACKUP_VAULT_DB_URL","BRANCHLINE_BACKUP_VAULT_STORAGE_KEY")) { continue }
            $file = Join-Path $Paths.Secrets "$name.dpapi"
            if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "RUNNER_NOT_ENROLLED" }
            Unprotect-SecretToEnvironment $file $name
        }
        $env:BRANCHLINE_BACKUP_WORK_DIR = $Paths.Work
        $env:BRANCHLINE_BACKUP_OUTPUT_DIR = $Paths.Output
        $env:BRANCHLINE_BACKUP_PUBLIC_KEY_FILE = $Paths.Key
        $env:BRANCHLINE_BACKUP_PUBLIC_KEY_SHA256 = $config.fingerprint
        $env:BRANCHLINE_BACKUP_ENABLE = "OWNER_APPROVED_PRIVATE_RUNNER"
        # This process holds the runner mutex, so a leftover lock is from a crashed run.
        Remove-Item -LiteralPath (Join-Path $Paths.Work "backup.lock") -Force -ErrorAction SilentlyContinue

        $capture = New-NodeCapture $Paths $node
        $report = New-CenterReporter $Paths $node
        $sleep = { param([int] $Seconds) Start-Sleep -Seconds $Seconds }
        $groups = if ($RequestedScope -eq "all") { $script:Groups } else { @($RequestedScope) }
        if ($RequestedMode -eq "DriveSync") {
            if (-not (Test-DriveEnrolled $Paths)) { throw "DRIVE_NOT_ENROLLED" }
            if (Invoke-DriveSync $Paths $node ([bool]$config.centerReporting)) { return 0 }
            return 1
        }
        if ($RequestedMode -eq "ProcessRequests") {
            if (-not $config.centerReporting) { return 0 }
            $env:BRANCHLINE_CENTER_ENABLE = "OWNER_APPROVED_CENTER_REPORTING"
            $ErrorActionPreference = "Continue"
            $claimed = (& $node (Join-Path $Paths.Scripts "backup-vault-center.mjs") claim 2>$null | Out-String).Trim()
            $claimExit = $LASTEXITCODE
            $ErrorActionPreference = "Stop"
            $env:BRANCHLINE_CENTER_ENABLE = $null
            if ($claimExit -ne 0) { throw "CENTER_CLAIM_FAILED" }
            if (-not $claimed -or $claimed -eq "null") { return 0 }
            $request = $claimed | ConvertFrom-Json
            if (-not (Test-EgressGuard $Paths $node "full" $script:Groups)) { return (Write-GuardedRun $Paths $request.kind "backup_now" "full" $script:Groups $request.id $config $report) }
            if ($request.kind -eq "pre_release") { $env:BRANCHLINE_BACKUP_PROTECT_DAYS = "$script:PreReleaseProtectDays" }
            $exitCode = Invoke-CaptureRun $Paths $request.kind "backup_now" "full" $script:Groups $request.id $capture $config $report $sleep
        }
        elseif ($RequestedMode -eq "PreRelease") {
            if (-not (Test-EgressGuard $Paths $node "full" $script:Groups)) { return (Write-GuardedRun $Paths "pre_release" "operator" "full" $script:Groups $null $config $report) }
            $env:BRANCHLINE_BACKUP_PROTECT_DAYS = "$script:PreReleaseProtectDays"
            $exitCode = Invoke-CaptureRun $Paths "pre_release" "operator" "full" $script:Groups $null $capture $config $report $sleep
        }
        else {
            $captureKind = Resolve-CaptureKind $RequestedKind (Get-Date)
            $runKind = if ($captureKind -eq "full") { "weekly_full" } else { "daily_database" }
            # Duplicate prevention: a set verified in the last 12 hours is not recaptured
            # (saves production egress and vault capacity); explicit runs are never skipped.
            $fresh = @(Get-RecentlyVerifiedGroups $Paths $captureKind $groups (Get-Date).ToUniversalTime())
            if ($fresh.Count) {
                Write-RunnerEvent 1005 Information "Skipped $($fresh -join ', '): a verified $captureKind-or-better set finished within 12 hours." (Join-Path $Paths.Logs "retention.log")
                $groups = @($groups | Where-Object { $_ -notin $fresh })
            }
            if ($groups.Count -eq 0) { [void](Invoke-DriveSync $Paths $node ([bool]$config.centerReporting)); return 0 }
            if (-not (Test-EgressGuard $Paths $node $captureKind $groups)) { return (Write-GuardedRun $Paths $runKind "scheduled" $captureKind $groups $null $config $report) }
            $exitCode = Invoke-CaptureRun $Paths $runKind "scheduled" $captureKind $groups $null $capture $config $report $sleep
        }
        $env:BRANCHLINE_BACKUP_PROTECT_DAYS = $null
        $planApproved = Update-SchedulePlan $Paths $node
        if ($config.centerReporting) { Publish-EgressStatus $Paths $node }
        $allowRetention = $exitCode -eq 0 -and $planApproved
        # Drive (primary) first, so Vault retention sees which sets have a verified Drive copy.
        Complete-BackupRun $Paths $node ([bool]$config.centerReporting) $allowRetention
        return $exitCode
    }
    finally {
        Clear-RunnerEnvironment
        $mutex.ReleaseMutex()
        $mutex.Dispose()
    }
}

function Invoke-SelfTest {
    $failures = New-Object Collections.Generic.List[string]
    function Check([bool] $Condition, [string] $Name) { if ($Condition) { Write-Host "PASS $Name" } else { Write-Host "FAIL $Name"; $failures.Add($Name) } }

    Check (Test-BitLockerText "    Percentage Encrypted: 100.0%`r`n    Protection Status:    Protection On") "BitLocker gate accepts 100% with Protection On"
    Check (-not (Test-BitLockerText "    Percentage Encrypted: 99.9%`r`n    Protection Status:    Protection On")) "BitLocker gate rejects partial encryption"
    Check (-not (Test-BitLockerText "    Percentage Encrypted: 100.0%`r`n    Protection Status:    Protection Off")) "BitLocker gate rejects Protection Off"
    Check (-not (Test-BitLockerText "    Percentage Encrypted: 100.0%`r`n    Protection Status:    Protection On (suspended)")) "BitLocker gate rejects suspended protection"
    Check ((Resolve-CaptureKind "auto" ([DateTime]"2026-12-06T01:00:00")) -eq "full") "Sunday run captures a full set"
    Check ((Resolve-CaptureKind "auto" ([DateTime]"2026-12-07T01:00:00")) -eq "database") "Weekday run captures a database set"
    $next = Get-NextRuns ([DateTimeOffset]::Parse("2026-12-05T18:30:00+08:00").UtcDateTime)
    Check ($next[0].next_run_at -eq "2026-12-06T17:00:00.0000000Z" -and $next[1].next_run_at -eq "2026-12-05T17:00:00.0000000Z" -and $next[2].next_run_at -eq "2027-01-01T02:00:00.0000000Z") "Next runs follow 01:00 Manila daily, Sunday full and monthly restore check"

    $root = Join-Path $env:TEMP ("bl-runner-selftest-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
    $paths = Get-RunnerPaths $root
    try {
        foreach ($dir in @($paths.Secrets, $paths.Logs)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null; Set-PrivateAcl $dir }
        $acl = Get-Acl $paths.Secrets
        Check ($acl.AreAccessRulesProtected -and -not ($acl.Access | Where-Object { $_.IdentityReference -match "Users|Everyone|Authenticated" })) "Secret folder is not inherited or shared"

        $sample = "synthetic-" + [guid]::NewGuid().ToString("N")
        $secure = New-Object Security.SecureString
        foreach ($c in $sample.ToCharArray()) { $secure.AppendChar($c) }
        $file = Join-Path $paths.Secrets "SYNTHETIC.dpapi"
        Protect-SecretValue $secure $file
        $secure.Dispose()
        Check (-not ((Get-Content -LiteralPath $file -Raw).Contains($sample))) "DPAPI file does not contain the plaintext"
        Unprotect-SecretToEnvironment $file "BRANCHLINE_SELFTEST_SECRET"
        Check ($env:BRANCHLINE_SELFTEST_SECRET -ceq $sample) "DPAPI value round-trips for this Windows account"
        $env:BRANCHLINE_SELFTEST_SECRET = $null
        $tokenName = "BRANCHLINE_SOURCE_SALES_ACCESS_TOKEN"
        $env:SUPABASE_ACCESS_TOKEN = "synthetic-legacy-token"
        Unprotect-SecretToEnvironment $file $tokenName
        Check ($env:BRANCHLINE_SOURCE_SALES_ACCESS_TOKEN -ceq $sample) "Source token loads under its project-specific name"
        Clear-RunnerEnvironment
        Check ($null -eq $env:BRANCHLINE_SOURCE_SALES_ACCESS_TOKEN -and $null -eq $env:SUPABASE_ACCESS_TOKEN) "Source and legacy tokens are cleared from the process"

        $name = "Global\BranchlineBackupVaultSelfTest-" + [guid]::NewGuid().ToString("N")
        $first = Enter-RunnerMutex $name
        $holder = Start-Job -ScriptBlock { param($n) $m = New-Object Threading.Mutex($false, $n); [bool]$got = $m.WaitOne(0); if ($got) { $m.ReleaseMutex() }; $m.Dispose(); $got } -ArgumentList $name
        $otherGot = Receive-Job $holder -Wait -AutoRemoveJob
        Check ($null -ne $first -and -not $otherGot) "Second runner is blocked while one is active"
        $first.ReleaseMutex(); $first.Dispose()
        $again = Enter-RunnerMutex $name
        Check ($null -ne $again) "Runner can start again after the previous run ends"
        $again.ReleaseMutex(); $again.Dispose()
        $first = Enter-RunnerMutex $name
        $waiter = Start-Job -ScriptBlock { param($n) $m = New-Object Threading.Mutex($false, $n); [bool]$got = $m.WaitOne(5000); if ($got) { $m.ReleaseMutex() }; $m.Dispose(); $got } -ArgumentList $name
        Start-Sleep -Seconds 1
        $first.ReleaseMutex(); $first.Dispose()
        Check ([bool](Receive-Job $waiter -Wait -AutoRemoveJob)) "Waiting runner starts after the lock is released"

        $script:sleeps = @()
        $sleep = { param([int] $s) $script:sleeps += $s }
        $script:calls = @{}
        $flaky = {
            param([string] $g, [string] $k)
            $script:calls[$g] = 1 + [int]$script:calls[$g]
            if ($g -eq "ptg" -and $script:calls[$g] -lt 3) { throw [InvalidOperationException]::new("Vault upload read-back mismatch") }
            if ($g -eq "flyer") { throw [InvalidOperationException]::new("Unapproved recovery public key") }
            [pscustomobject]@{ group = $g; captureKind = $k; verification = "checksum_verified"; finished = (Get-Date).ToUniversalTime().ToString("o"); durationMs = 1000; vaultBytes = 10; ciphertextBytes = 9; vaultUsedBytes = 40; vaultLimitBytes = 700000000 }
        }
        $script:reports = @()
        $reporter = { param([hashtable] $r) $script:reports += , $r }
        $config = [pscustomobject]@{ centerReporting = $true }
        $exit = Invoke-CaptureRun $paths "daily_database" "scheduled" "database" @("sales", "ptg", "megaframe", "flyer") $null $flaky $config $reporter $sleep
        Check ($exit -eq 1) "Run with a failed project exits with failure"
        Check ($script:calls["sales"] -eq 1 -and $script:calls["megaframe"] -eq 1) "Succeeded projects are not repeated"
        Check ($script:calls["ptg"] -eq 3 -and ($script:sleeps -join ",") -eq "300,900") "Transient failure retried with backoff"
        Check ($script:calls["flyer"] -eq 1) "Key mismatch is not retried"
        $retryLog = Get-ChildItem -LiteralPath $paths.Logs -Filter "run-*.log" | Select-Object -First 1
        Check ([bool](Select-String -LiteralPath $retryLog.FullName -Pattern "attempt 1 failed.*retry scheduled" -Quiet)) "Intermediate retry is visible in the run log"
        Check ((Get-FailureCode "DRIVE_CAPACITY_GUARD: budget exceeded") -eq "DRIVE_CAPACITY_GUARD" -and -not (Test-RetryableFailure "DRIVE_CAPACITY_GUARD")) "Drive budget errors are not retried"
        $finalReport = $script:reports[-1]
        Check ($script:reports.Count -eq 5 -and $script:reports[0].outcome -eq "running" -and @($script:reports[3].results).Count -eq 3 -and $finalReport.outcome -eq "failed" -and $finalReport.failure -eq "RECOVERY_KEY_MISMATCH") "Center receives running checkpoints and final failure code"
        $last = Get-Content -LiteralPath (Join-Path $paths.Logs "last-run.json") -Raw | ConvertFrom-Json
        Check ($last.outcome -eq "failed" -and @($last.results).Count -eq 3) "Local status records the outcome and measured sets"
        $logText = (Get-ChildItem $paths.Logs -Filter "run-*.log" | Get-Content -Raw)
        Check ($logText -match "ptg verified on attempt 3" -and $logText -match "flyer failed with RECOVERY_KEY_MISMATCH") "Run log records retries and failures"

        $script:calls = @{}
        $script:reports = @()
        $ok = { param([string] $g, [string] $k) $script:calls[$g] = 1; [pscustomobject]@{ group = $g; captureKind = $k; verification = "checksum_verified"; finished = (Get-Date).ToUniversalTime().ToString("o"); durationMs = 1000; vaultBytes = 10 } }
        $exit = Invoke-CaptureRun $paths "weekly_full" "scheduled" "full" @("sales", "ptg", "megaframe", "flyer") $null $ok ([pscustomobject]@{ centerReporting = $false }) $reporter $sleep
        Check ($exit -eq 0 -and $script:calls.Count -eq 4 -and $script:reports.Count -eq 0) "Successful run reports nothing when center reporting is off"

        $script:calls = @{}
        $brokenReporter = { param([hashtable] $r) throw "Synthetic Center reporting failure" }
        $exit = Invoke-CaptureRun $paths "weekly_full" "scheduled" "full" @("sales", "ptg", "megaframe", "flyer") $null $ok $config $brokenReporter $sleep
        Check ($exit -eq 0 -and $script:calls.Count -eq 4) "Center reporting failure does not prevent successful backup capture"
        $last = Get-Content -LiteralPath (Join-Path $paths.Logs "last-run.json") -Raw | ConvertFrom-Json
        Check ($last.outcome -eq "succeeded" -and @($last.results).Count -eq 4) "Successful capture remains recorded locally during reporting failure"

        $planDir = Split-Path -Parent $paths.Config
        New-Item -ItemType Directory -Path $planDir -Force | Out-Null
        $planFile = Join-Path $planDir "schedule-plan.json"
        $savedPlan = '{"ok":true,"provisional":false}'
        Set-Content -LiteralPath $planFile -Value $savedPlan -Encoding UTF8
        Set-Content -LiteralPath (Join-Path $paths.Logs "measurements.jsonl") -Value "" -Encoding UTF8
        $paths.Scripts = $PSScriptRoot
        $nodePath = Join-Path $script:RunnerRoot "bin\node.exe"
        if (-not (Test-Path -LiteralPath $nodePath -PathType Leaf)) {
            $nodePath = (Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
        }
        $approved = Update-SchedulePlan $paths $nodePath
        $retentionLog = Get-Content -LiteralPath (Join-Path $paths.Logs "retention.log") -Raw
        Check (($approved -eq $false) -and ((Get-Content -LiteralPath $planFile -Raw).Trim() -eq $savedPlan) -and ($retentionLog -match "Measured sizes no longer fit")) "Rejected recomputation keeps the saved plan without authorizing pruning"

        & {
            $driveCalls = New-Object Collections.Generic.List[string]
            function Test-DriveEnrolled($Paths) { return $true }
            function Unprotect-SecretToEnvironment([string] $File, [string] $Name) { }
            function Invoke-Retention($Paths, [string] $Node) { $driveCalls.Add("vault-retention") }
            function Invoke-SyntheticDrive([string] $ScriptPath, [string] $Step) {
                $driveCalls.Add($Step)
                $global:LASTEXITCODE = 0
                if ($Step -eq "sync" -and $capacityFailures.Value -gt 0) {
                    $capacityFailures.Value--
                    $global:LASTEXITCODE = 1
                    return "DRIVE_CAPACITY_GUARD: synthetic"
                }
                if ($Step -eq $failureStep) {
                    $global:LASTEXITCODE = 1
                    return "Synthetic Drive failure"
                }
                if ($Step -eq "sync") {
                    if ($skipSet) { return '{"skipped":[{}]}' }
                    return '{"skipped":[]}'
                }
                return '{}'
            }
            $capacityFailures = [ref] 0
            $skipSet = $false
            $failureStep = "sync"
            Complete-BackupRun $paths "Invoke-SyntheticDrive" $false $true
            Check (($driveCalls -join ",") -eq "sync,status") "Drive sync failure prevents both retention passes"
            $driveCalls.Clear()
            $failureStep = $null
            $skipSet = $true
            Complete-BackupRun $paths "Invoke-SyntheticDrive" $false $true
            Check (($driveCalls -join ",") -eq "sync,status") "A set skipped because of a checksum mismatch prevents both retention passes"
            $driveCalls.Clear()
            $skipSet = $false
            $failureStep = "status"
            Complete-BackupRun $paths "Invoke-SyntheticDrive" $false $true
            Check (($driveCalls -join ",") -eq "sync,retention,status") "Failed Drive status prevents Vault retention"
            $driveCalls.Clear()
            $failureStep = $null
            Complete-BackupRun $paths "Invoke-SyntheticDrive" $false $true
            Check (($driveCalls -join ",") -eq "sync,retention,status,vault-retention") "Vault retention runs only after successful Drive operations"
            $driveCalls.Clear()
            $capacityFailures.Value = 1
            Complete-BackupRun $paths "Invoke-SyntheticDrive" $false $true
            Check (($driveCalls -join ",") -eq "sync,retention,sync,status,vault-retention") "A full Drive applies Drive retention, then retries the upload"
            $driveCalls.Clear()
            $capacityFailures.Value = 2
            Complete-BackupRun $paths "Invoke-SyntheticDrive" $false $true
            Check (($driveCalls -join ",") -eq "sync,retention,sync,status") "A Drive still full after retention keeps Vault retention disabled"
        }
    }
    finally {
        Clear-RunnerEnvironment
        Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($failures.Count) { Write-Host "SELFTEST_FAIL $($failures.Count)"; return 1 }
    Write-Host "SELFTEST_PASS"
    return 0
}

$paths = Get-RunnerPaths $script:RunnerRoot
switch ($Mode) {
    "SelfTest" { exit (Invoke-SelfTest) }
    "Enroll" { try { Invoke-Enroll $paths } finally { Clear-RunnerEnvironment } }
    "EnrollDrive" { try { Invoke-EnrollDrive $paths } finally { Clear-RunnerEnvironment } }
    default {
        try { exit (Invoke-Unattended $paths $Mode $Scope $Kind) }
        catch {
            $code = if ($_.Exception.Message -match "^[A-Z][A-Z0-9_]{2,63}$") { $_.Exception.Message } else { "RUNNER_ERROR" }
            New-Item -ItemType Directory -Path $paths.Logs -Force -ErrorAction SilentlyContinue | Out-Null
            Write-RunnerEvent 1104 Error "Backup runner stopped: $code." (Join-Path $paths.Logs "runner.log")
            Write-Host "Backup runner stopped: $code."
            exit 1
        }
    }
}
