param(
    [ValidateSet("Preview","Apply","Register","Status","Disable","SelfTest")]
    [string] $Mode = "Preview",
    [switch] $SignedInOnly
)
# Separate, owner-controlled task. Never changes Backup Vault tasks or copies
# credentials outside the existing private runner.
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0
$root = Split-Path -Parent $PSScriptRoot
$node = Join-Path $root "bin\node.exe"
$scriptPath = Join-Path $PSScriptRoot "catalog-classification-sync.mjs"
$pgBin = "C:\Program Files\PostgreSQL\17\bin"
$taskPath = "\Branchline\"
$taskName = "Branchline Catalog Classification"
$secretNames = @("BRANCHLINE_SOURCE_SALES_DB_URL","BRANCHLINE_SOURCE_PTG_DB_URL","BRANCHLINE_BACKUP_VAULT_DB_URL")
$enableName = "BRANCHLINE_CLASSIFICATION_SYNC_ENABLE"
$logPath = Join-Path $root "logs\catalog-classification-last.json"
function Test-BitLockerText([string] $StatusText) {
    return ($StatusText -match "(?im)^\s*Percentage Encrypted:\s*100(\.0+)?%" -and $StatusText -match "(?im)^\s*Protection Status:\s*Protection On\s*$")
}
function Assert-Ready {
    $status = (& "$env:SystemRoot\System32\manage-bde.exe" -status C: 2>&1 | Out-String)
    if ($LASTEXITCODE -ne 0 -or -not (Test-BitLockerText $status)) { throw "BITLOCKER_NOT_READY" }
    foreach ($file in @($node,$scriptPath,(Join-Path $pgBin "psql.exe"),(Join-Path $PSScriptRoot "backup-vault-run.mjs"))) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "RUNNER_TOOLS_MISSING" }
    }
    $config = Get-Content -LiteralPath (Join-Path $root "config\runner.json") -Raw | ConvertFrom-Json
    if ($config.version -ne 2 -or $config.scheduledCaptureApproval -ne "SCHEDULED_CAPTURE_APPROVED") { throw "RUNNER_NOT_ENROLLED" }
    foreach ($name in $secretNames) {
        if (-not (Test-Path -LiteralPath (Join-Path $root "secrets\$name.dpapi") -PathType Leaf)) { throw "RUNNER_NOT_ENROLLED" }
    }
    $env:PATH = "$($root)\bin;$pgBin;$env:SystemRoot\System32"
    if ((& $node --version) -notmatch "^v22\.") { throw "RUNNER_TOOLS_MISSING" }
    if ((& (Join-Path $pgBin "psql.exe") --version) -notmatch "PostgreSQL\) 17\.") { throw "RUNNER_TOOLS_MISSING" }
}
function Import-Secret([string] $Name) {
    $secure = ConvertTo-SecureString -String (Get-Content -LiteralPath (Join-Path $root "secrets\$Name.dpapi") -Raw)
    $ptr = [IntPtr]::Zero
    try {
        $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
        [Environment]::SetEnvironmentVariable($Name,[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr),"Process")
    } finally {
        if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
        $secure.Dispose()
    }
}
function Invoke-Classification([bool] $Apply) {
    $mutex = New-Object Threading.Mutex($false,"Global\BranchlineBackupVaultRunner")
    $locked = $false
    try {
        try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
        if (-not $locked) { Write-Host "RUNNER_OVERLAP"; return 3 }
        Assert-Ready
        foreach ($name in $secretNames) { Import-Secret $name }
        $arg = if ($Apply) { "--apply" } else { "--preview" }
        if ($Apply) { [Environment]::SetEnvironmentVariable($enableName,"OWNER_APPROVED_PRIVATE_RUNNER","Process") }
        $json = (& $node $scriptPath $arg | Out-String).Trim()
        if ($LASTEXITCODE -ne 0) { throw "CLASSIFICATION_SYNC_FAILED" }
        $result = $json | ConvertFrom-Json
        if ($result.status -notin @("APPLIED","PREVIEW","NO_MISSING_CLASSIFICATIONS","NO_TRUSTED_EVIDENCE","NO_SAFE_CHANGES")) { throw "CLASSIFICATION_RESULT_INVALID" }
        $record = [pscustomobject]@{ finishedUtc=(Get-Date).ToUniversalTime().ToString("o"); mode=$arg; result=$result }
        New-Item -ItemType Directory -Path (Split-Path -Parent $logPath) -Force | Out-Null
        $record | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $logPath -Encoding UTF8
        $record | ConvertTo-Json -Depth 6 | Write-Host
        return 0
    } finally {
        foreach ($name in ($secretNames + @($enableName))) { [Environment]::SetEnvironmentVariable($name,$null,"Process") }
        if ($locked) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}
if ($Mode -eq "SelfTest") {
    if (-not (Test-BitLockerText "Percentage Encrypted: 100%`nProtection Status: Protection On")) { throw "SelfTest expected ready" }
    if (Test-BitLockerText "Percentage Encrypted: 99%`nProtection Status: Protection On") { throw "SelfTest accepted incomplete encryption" }
    if (Test-BitLockerText "Percentage Encrypted: 100%`nProtection Status: Protection Off") { throw "SelfTest accepted disabled protection" }
    Write-Host "CLASSIFICATION_SELFTEST_PASS"
    exit 0
}
if ($Mode -eq "Preview" -or $Mode -eq "Apply") { exit (Invoke-Classification ($Mode -eq "Apply")) }
if ($Mode -eq "Status") {
    $task = Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath -ErrorAction SilentlyContinue
    if ($task) { $task | Get-ScheduledTaskInfo | Select-Object TaskName,NextRunTime,LastRunTime,LastTaskResult | Format-List }
    else { Write-Host "Classification task is not registered." }
    if (Test-Path -LiteralPath $logPath) { Get-Content -LiteralPath $logPath -Raw }
    return
}
if ($Mode -eq "Disable") {
    $task = Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath -ErrorAction SilentlyContinue
    if ($task) { Disable-ScheduledTask -TaskName $taskName -TaskPath $taskPath | Out-Null }
    Write-Host "Classification schedule disabled; existing Backup Vault tasks are unchanged."
    return
}
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Run Register from Administrator PowerShell." }
Assert-Ready
$previewExit = Invoke-Classification $false
if ($previewExit -ne 0) { throw "Preview must succeed before registration." }
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Mode Apply" -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -Daily -At "06:00"
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -RestartCount 0
$common = @{TaskName=$taskName;TaskPath=$taskPath;Action=$action;Trigger=$trigger;Settings=$settings;Force=$true}
if ($SignedInOnly) {
    $principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Highest
    Register-ScheduledTask @common -Principal $principal | Out-Null
} else {
    $credential = Get-Credential -UserName $identity.Name -Message "Windows sign-in password (not PIN), used only by Task Scheduler for the separate classification task."
    $password = $credential.GetNetworkCredential().Password
    try { Register-ScheduledTask @common -RunLevel Highest -User $identity.Name -Password $password | Out-Null }
    finally { Remove-Variable password,credential -ErrorAction SilentlyContinue }
}
Get-ScheduledTaskInfo -TaskName $taskName -TaskPath $taskPath | Select-Object TaskName,NextRunTime,LastTaskResult | Format-List
