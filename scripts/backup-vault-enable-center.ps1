param()
# Activate reporting on the already-enrolled, signed-in-only private runner.
# Run elevated under the enrolled Windows account from a reviewed checkout.
# No credentials are read, no backup is triggered, no daily task is changed.
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Run in Administrator PowerShell." }
$status = (& "$env:SystemRoot\System32\manage-bde.exe" -status C: | Out-String)
if ($LASTEXITCODE -ne 0 -or $status -notmatch "(?im)^\s*Percentage Encrypted:\s*100(\.0+)?%" -or $status -notmatch "(?im)^\s*Protection Status:\s*Protection On\s*$") { throw "BitLocker must be fully encrypted with Protection On." }
$taskPath = "\Branchline\"
$task = Get-ScheduledTask -TaskPath $taskPath -TaskName "Branchline Backup Vault"
if ($task.Principal.LogonType -ne "Interactive") { throw "This helper only supports the existing signed-in-only task." }
$taskUser = New-Object Security.Principal.NTAccount($task.Principal.UserId)
try { $taskSid = $taskUser.Translate([Security.Principal.SecurityIdentifier]).Value }
catch { $taskSid = $task.Principal.UserId }
if ($taskSid -ne $identity.User.Value) { throw "Use the account that owns the existing backup task." }
$actions = @($task.Actions)
if ($actions.Count -ne 1 -or $actions[0].Arguments -notmatch '(?i)-File\s+"([^"]+\\backup-vault-unattended\.ps1)"\s+-Mode Scheduled -Kind auto\s*$') { throw "Existing task action does not match the reviewed runner." }
$runner = $Matches[1]
$root = Split-Path -Parent (Split-Path -Parent $runner)
if ($root -notmatch '^C:\\') { throw "Runner must reside on the BitLocker-protected C: drive." }
$configFile = Join-Path $root "config\runner.json"
$config = Get-Content -LiteralPath $configFile -Raw | ConvertFrom-Json
if ($config.version -ne 2 -or $config.scheduledCaptureApproval -ne "SCHEDULED_CAPTURE_APPROVED" -or $config.enrolledBy -ne $identity.Name -or $config.fingerprint -notmatch '^[a-f0-9]{64}$') { throw "Existing enrollment did not pass validation." }
$source = Join-Path $PSScriptRoot "backup-vault-unattended.ps1"
$center = Join-Path (Split-Path -Parent $runner) "backup-vault-center.mjs"
foreach ($f in @($source,$runner,$center)) { if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { throw "Required reviewed runner scripts are missing." } }
$pollName = "Branchline Backup Vault Backup Now"
$existing = Get-ScheduledTask -TaskPath $taskPath -TaskName $pollName -ErrorAction SilentlyContinue
if ($existing) { throw "A Backup Now task already exists; inspect it rather than overwriting it." }
$mutex = New-Object Threading.Mutex($false,"Global\BranchlineBackupVaultRunner")
$locked = $false
$registered = $false
$configChanged = $false
$runnerChanged = $false
$backupSuffix = ".pre-center-" + [guid]::NewGuid().ToString("N")
$configBackup = $configFile + $backupSuffix
$runnerBackup = $runner + $backupSuffix
$tmpConfig = $configFile + ".tmp-" + [guid]::NewGuid().ToString("N")
$tmpRunner = $runner + ".tmp-" + [guid]::NewGuid().ToString("N")
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked -or (Get-ScheduledTask -TaskPath $taskPath -TaskName "Branchline Backup Vault").State -eq "Running") { throw "A backup is active; rerun when it finishes." }
    # Atomic replacement retains the existing private directory ACL. The original
    # files stay beside the installed files for rollback; they contain no secrets.
    Copy-Item -LiteralPath $source -Destination $tmpRunner
    [IO.File]::Replace($tmpRunner,$runner,$runnerBackup)
    $runnerChanged = $true
    $config.centerReporting = $true
    Set-Content -LiteralPath $tmpConfig -Value ($config | ConvertTo-Json -Depth 5) -Encoding UTF8
    [IO.File]::Replace($tmpConfig,$configFile,$configBackup)
    $configChanged = $true
    $action = New-ScheduledTaskAction -Execute $actions[0].Execute -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $runner + '" -Mode ProcessRequests') -WorkingDirectory (Split-Path -Parent $runner)
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 15)
    Register-ScheduledTask -TaskName $pollName -TaskPath $taskPath -Action $action -Trigger $trigger -Principal $task.Principal -Settings $task.Settings | Out-Null
    $registered = $true
    Write-Host "CENTER_LOCAL_ACTIVATED: the existing daily backup schedule is unchanged."
}
catch {
    if ($registered) { Unregister-ScheduledTask -TaskName $pollName -TaskPath $taskPath -Confirm:$false }
    if ($configChanged) { [IO.File]::Replace($configBackup,$configFile,$null) }
    if ($runnerChanged) { [IO.File]::Replace($runnerBackup,$runner,$null) }
    throw
}
finally {
    foreach ($f in @($tmpConfig,$tmpRunner)) { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
# The new poll task will check in; no manual capture is queued by this helper.
