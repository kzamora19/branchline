param(
    [ValidateSet("Plan", "Register", "SyntheticProbe")]
    [string] $Mode = "Plan",
    # Register without a stored password. Tasks then run only while this
    # Windows account is signed in (VS Code and Branchline may be closed).
    [switch] $SignedInOnly
)
# Registers the unattended Branchline Backup Vault tasks after the first
# verified captures have been measured.
#  Plan           prints the measured free-plan plan; changes nothing.
#  Register       elevated; creates the event source and scheduled tasks. Windows
#                 asks for the account password so tasks run while signed out.
#  SyntheticProbe creates a temporary task that runs the runner self-test via
#                 Task Scheduler, reads its result and removes it. No credentials.
$ErrorActionPreference = "Stop"
$runnerRoot = Split-Path -Parent $PSScriptRoot
$scripts = Join-Path $runnerRoot "scripts"
$node = Join-Path $runnerRoot "bin\node.exe"
$runner = Join-Path $scripts "backup-vault-unattended.ps1"
$measurements = Join-Path $runnerRoot "logs\measurements.jsonl"
$planFile = Join-Path $runnerRoot "config\schedule-plan.json"
$taskPath = "\Branchline\"
$powershell = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"

function New-RunnerAction([string] $Arguments) {
    New-ScheduledTaskAction -Execute $powershell -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$runner`" $Arguments" -WorkingDirectory $scripts
}

function New-RunnerSettings([TimeSpan] $Limit) {
    New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -WakeToRun `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit $Limit -RestartCount 0
}

if ($Mode -eq "SyntheticProbe") {
    $name = "Branchline Backup Vault synthetic probe " + [guid]::NewGuid().ToString("N").Substring(0, 8)
    $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
    $task = Register-ScheduledTask -TaskName $name -TaskPath $taskPath -Action (New-RunnerAction "-Mode SelfTest") -Settings (New-RunnerSettings (New-TimeSpan -Minutes 10)) -Principal $principal
    try {
        Start-ScheduledTask -TaskName $name -TaskPath $taskPath
        $deadline = (Get-Date).AddMinutes(5)
        do {
            Start-Sleep -Seconds 3
            $info = Get-ScheduledTaskInfo -TaskName $name -TaskPath $taskPath
            $state = (Get-ScheduledTask -TaskName $name -TaskPath $taskPath).State
        } while (($state -eq "Running" -or $info.LastRunTime -lt $task.Date -or $info.LastTaskResult -eq 267009 -or $info.LastTaskResult -eq 267011) -and (Get-Date) -lt $deadline)
        $settings = (Get-ScheduledTask -TaskName $name -TaskPath $taskPath).Settings
        [pscustomobject]@{
            Task              = "$taskPath$name"
            LastRunTime       = $info.LastRunTime
            LastTaskResult    = $info.LastTaskResult
            MultipleInstances = $settings.MultipleInstances
            StartWhenAvailable = $settings.StartWhenAvailable
            WakeToRun         = $settings.WakeToRun
        } | Format-List | Out-String | Write-Host
        if ($info.LastTaskResult -ne 0) { throw "Synthetic scheduled self-test failed with $($info.LastTaskResult)." }
        Write-Host "SYNTHETIC_SCHEDULER_PROBE_PASS"
    }
    finally {
        Unregister-ScheduledTask -TaskName $name -TaskPath $taskPath -Confirm:$false
    }
    return
}

if (-not (Test-Path -LiteralPath $measurements -PathType Leaf)) {
    throw "No measured captures yet. Run the first verified full and database captures before scheduling."
}
$planJson = (& $node (Join-Path $scripts "backup-vault-schedule-plan.mjs") $measurements | Out-String)
if ($LASTEXITCODE -ne 0) { throw "Schedule planning failed: measured captures are incomplete." }
$plan = $planJson | ConvertFrom-Json
Write-Host $planJson
if (-not $plan.ok) { throw "The measured sizes do not fit the free plan: $($plan.reasons -join '; ')" }
if ($plan.provisional) { Write-Warning "Provisional plan: $($plan.warnings -join '; ')" }
if ($Mode -eq "Plan") { return }

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "Run Register from an Administrator PowerShell."
}
$status = (& "$env:SystemRoot\System32\manage-bde.exe" -status C: | Out-String)
if ($status -notmatch "(?im)^\s*Percentage Encrypted:\s*100(\.0+)?%" -or $status -notmatch "(?im)^\s*Protection Status:\s*Protection On\s*$") {
    throw "BitLocker on C: must be 100% encrypted with Protection On before scheduling."
}
$config = Get-Content -LiteralPath (Join-Path $runnerRoot "config\runner.json") -Raw | ConvertFrom-Json
if ($config.version -ne 2 -or $config.scheduledCaptureApproval -ne "SCHEDULED_CAPTURE_APPROVED") { throw "Run the updated runner Enroll mode first." }
if (-not [Diagnostics.EventLog]::SourceExists("BranchlineBackupVault")) {
    New-EventLog -LogName Application -Source "BranchlineBackupVault"
}
Set-Content -LiteralPath $planFile -Value $planJson -Encoding UTF8

# Password logon keeps tasks running while signed out and lets the runner
# decrypt its DPAPI secrets; highest privileges allow the BitLocker check.
# For a Microsoft account this is the Microsoft account password, not the PIN.
$password = $null
if (-not $SignedInOnly) {
    $credential = Get-Credential -UserName $identity.Name -Message "Windows sign-in password for $($identity.Name) (for a Microsoft account: its password, not the PIN). Used only by Task Scheduler for the backup tasks."
    $password = $credential.GetNetworkCredential().Password
}
function Register-RunnerTask([string] $Name, [string] $Arguments, $Trigger) {
    $common = @{ TaskName = $Name; TaskPath = $taskPath; Action = (New-RunnerAction $Arguments); Trigger = $Trigger; Settings = (New-RunnerSettings (New-TimeSpan -Hours 6)); Force = $true }
    if ($SignedInOnly) {
        $principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Highest
        Register-ScheduledTask @common -Principal $principal | Out-Null
    }
    else {
        Register-ScheduledTask @common -RunLevel Highest -User $identity.Name -Password $password | Out-Null
    }
}
try {
    Register-RunnerTask "Branchline Backup Vault" "-Mode Scheduled -Kind auto" (New-ScheduledTaskTrigger -Daily -At "01:00")
    if ($config.centerReporting) {
        $poll = New-ScheduledTaskTrigger -Once -At (Get-Date).Date.AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 15)
        Register-RunnerTask "Branchline Backup Vault Backup Now" "-Mode ProcessRequests" $poll
    }
}
finally {
    Remove-Variable password -ErrorAction SilentlyContinue
}
Get-ScheduledTask -TaskPath $taskPath | Get-ScheduledTaskInfo | Select-Object TaskName, NextRunTime, LastTaskResult | Format-Table -AutoSize
