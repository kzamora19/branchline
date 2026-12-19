# Install only reviewed backup runner code; never alter credentials, policy,
# scheduled tasks, folder pins, ledgers, or backup artifacts. Run after release
# gates are satisfied, from the reviewed candidate worktree as the task owner.
param([Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{40}$')][string]$ReviewedCommit)
$ErrorActionPreference="Stop"
Set-StrictMode -Version 2.0
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Run as Administrator." }
$task=Get-ScheduledTask -TaskPath "\Branchline\" -TaskName "Branchline Backup Vault"
$requestTask=Get-ScheduledTask -TaskPath "\Branchline\" -TaskName "Branchline Backup Vault Backup Now"
if ($task.State -ne "Ready" -or $requestTask.State -ne "Ready") { throw "Both backup tasks must be idle and enabled." }
foreach($t in @($task,$requestTask)){
    $account=New-Object Security.Principal.NTAccount($t.Principal.UserId)
    try { $sid=$account.Translate([Security.Principal.SecurityIdentifier]).Value } catch { $sid=$t.Principal.UserId }
    if ($sid -ne $identity.User.Value) { throw "Run as enrolled task owner." }
}
if ($task.Actions.Count -ne 1 -or $task.Actions[0].Arguments -notmatch '-File\s+"([^"]+\\backup-vault-unattended\.ps1)"') { throw "Unexpected scheduled action." }
$root=Split-Path -Parent (Split-Path -Parent $Matches[1])
if ($root -notmatch '^C:\\') { throw "Runner must reside on protected C:." }
$status=(& "$env:SystemRoot\System32\manage-bde.exe" -status C: | Out-String)
if ($LASTEXITCODE -ne 0 -or $status -notmatch '(?im)^\s*Percentage Encrypted:\s*100(\.0+)?%' -or $status -notmatch '(?im)^\s*Protection Status:\s*Protection On\s*$') { throw "BitLocker protection required." }
$repo=Split-Path -Parent $PSScriptRoot
$head=(& git -C $repo rev-parse HEAD | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $head -cne $ReviewedCommit) { throw "Checkout is not the reviewed commit." }
$dirty=(& git -C $repo status --porcelain --untracked-files=no | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $dirty) { throw "Reviewed worktree contains tracked changes." }
$node=Join-Path $root "bin\node.exe"
$files=@("backup-vault-run.mjs","backup-vault-drive.mjs","backup-vault-center.mjs","backup-vault-schedule-plan.mjs","backup-vault-unattended.ps1")
$pin=Join-Path $root "config\drive-root-folder-id.txt"
if (-not (Test-Path -LiteralPath $pin -PathType Leaf) -or (Get-Content -LiteralPath $pin -Raw).Trim() -notmatch '^[A-Za-z0-9_-]{10,200}$') { throw "Verified vault folder pin required." }
foreach($name in $files){
    $source=Join-Path $PSScriptRoot $name
    $installed=Join-Path $root ("scripts\"+$name)
    if (-not (Test-Path -LiteralPath $source -PathType Leaf) -or -not (Test-Path -LiteralPath $installed -PathType Leaf)) { throw "Required code missing: $name" }
    if ($name.EndsWith(".mjs")){
        & $node --check $source
        if ($LASTEXITCODE -ne 0) { throw "Node syntax check failed: $name" }
    } else {
        $tokens=$null; $errors=$null
        [void][System.Management.Automation.Language.Parser]::ParseFile($source,[ref]$tokens,[ref]$errors)
        if ($errors.Count) { throw "PowerShell syntax check failed: $name" }
    }
}
$mutex=New-Object Threading.Mutex($false,"Global\BranchlineBackupVaultRunner")
$locked=$false
$disabled=@()
$replaced=@()
$rollback=Join-Path $root ("code-rollback-"+[guid]::NewGuid().ToString("N"))
try {
    try { $locked=$mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked=$true }
    if (-not $locked) { throw "Runner busy; no files changed." }
    foreach($t in @($task,$requestTask)){
        $fresh=Get-ScheduledTask -TaskPath $t.TaskPath -TaskName $t.TaskName
        if ($fresh.State -ne "Ready") { throw "A backup task is not idle." }
        Disable-ScheduledTask -TaskPath $t.TaskPath -TaskName $t.TaskName | Out-Null
        $disabled+= $t.TaskName
    }
    New-Item -ItemType Directory -Path $rollback | Out-Null
    foreach($name in $files){
        $installed=Join-Path $root ("scripts\"+$name)
        $temporary=$installed+".upgrade-"+[guid]::NewGuid().ToString("N")
        try{
            Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $temporary
            [IO.File]::Replace($temporary,$installed,(Join-Path $rollback $name))
            $replaced+=$name
        }finally{Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue}
    }
    foreach($name in $files){
        if((Get-FileHash -LiteralPath (Join-Path $root ("scripts\"+$name))).Hash -ne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $name)).Hash){throw "Installed code hash mismatch: $name"}
    }
    Write-Host "RUNNER_CODE_UPGRADE_INSTALLED"
    Write-Host "Rollback code: $rollback"
} catch {
    foreach($name in $replaced){
        Copy-Item -LiteralPath (Join-Path $rollback $name) -Destination (Join-Path $root ("scripts\"+$name)) -Force
    }
    throw
} finally {
    try { foreach($name in $disabled){Enable-ScheduledTask -TaskPath "\Branchline\" -TaskName $name | Out-Null} }
    finally{if($locked){$mutex.ReleaseMutex()};$mutex.Dispose()}
}
Get-ScheduledTask -TaskPath "\Branchline\" | Select-Object TaskName,State
Write-Host "No backup requested; egress policy and schedules unchanged."
