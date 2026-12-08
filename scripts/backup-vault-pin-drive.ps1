param(
    [Parameter(Mandatory=$true)]
    [ValidatePattern('^[A-Za-z0-9_-]{10,200}$')]
    [string] $FolderId
)
# Prepare the existing vault for a parent-folder move. No capture, restore,
# remote move, deletion, retention, credential enrollment or task changes.
# Run in Administrator PowerShell as the enrolled task owner.
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Run in Administrator PowerShell." }
$status = (& "$env:SystemRoot\System32\manage-bde.exe" -status C: | Out-String)
if ($LASTEXITCODE -ne 0 -or $status -notmatch '(?im)^\s*Percentage Encrypted:\s*100(\.0+)?%' -or $status -notmatch '(?im)^\s*Protection Status:\s*Protection On\s*$') { throw "BitLocker must be fully encrypted with Protection On." }
$task = Get-ScheduledTask -TaskPath "\Branchline\" -TaskName "Branchline Backup Vault"
$taskUser = New-Object Security.Principal.NTAccount($task.Principal.UserId)
try { $taskSid = $taskUser.Translate([Security.Principal.SecurityIdentifier]).Value } catch { $taskSid = $task.Principal.UserId }
if ($taskSid -ne $identity.User.Value -or $task.Principal.LogonType -ne "Interactive") { throw "Use the enrolled signed-in task owner." }
$actions = @($task.Actions)
if ($actions.Count -ne 1 -or $actions[0].Arguments -notmatch '(?i)-File\s+"([^"]+\\backup-vault-unattended\.ps1)"\s+-Mode Scheduled -Kind auto\s*$') { throw "Existing task action does not match the reviewed runner." }
$root = Split-Path -Parent (Split-Path -Parent $Matches[1])
if ($root -notmatch '^C:\\') { throw "Runner must reside on C:." }
$installed = Join-Path $root "scripts\backup-vault-drive.mjs"
$source = Join-Path $PSScriptRoot "backup-vault-drive.mjs"
$pin = Join-Path $root "config\drive-root-folder-id.txt"
$config = Join-Path $root "config\rclone.conf"
$secret = Join-Path $root "secrets\BRANCHLINE_DRIVE_CONFIG_PASS.dpapi"
$rclone = Join-Path $root "bin\rclone.exe"
$node = Join-Path $root "bin\node.exe"
foreach ($p in @($installed,$source,$config,$secret,$rclone,$node)) {
    if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { throw "Required reviewed runner files are missing." }
}
if (Test-Path -LiteralPath $pin) { throw "A Drive folder pin already exists. Inspect it instead of replacing it." }
if ($env:BRANCHLINE_DRIVE_ROOT_FOLDER_ID -and $env:BRANCHLINE_DRIVE_ROOT_FOLDER_ID -ne $FolderId) { throw "Conflicting process folder pin." }
$mutex = New-Object Threading.Mutex($false,"Global\BranchlineBackupVaultRunner")
$locked = $false
$changed = $false
$pinCreated = $false
$suffix = [guid]::NewGuid().ToString("N")
$backup = $installed + ".pre-drive-pin-" + $suffix
$tmp = $installed + ".tmp-" + $suffix
$tmpPin = $pin + ".tmp-" + $suffix
$previous = @{}
foreach ($name in @("RCLONE_CONFIG","RCLONE_CONFIG_PASS","RCLONE_ASK_PASSWORD")) { $previous[$name] = [Environment]::GetEnvironmentVariable($name,"Process") }
function Read-Remote([string[]] $Arguments) {
    # Windows PowerShell 5.1 may promote native stderr notices to errors even
    # when redirected. Only a nonzero native exit code fails this read.
    $savedPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $out = & $rclone @Arguments 2>$null
        $exitCode = $LASTEXITCODE
    }
    finally { $ErrorActionPreference = $savedPreference }
    if ($exitCode -ne 0) { throw "Read-only Drive identity check failed; nothing should be moved." }
    return ($out -join [Environment]::NewLine)
}
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw "A backup is active; rerun after it finishes." }
    $secure = ConvertTo-SecureString -String (Get-Content -LiteralPath $secret -Raw)
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $env:RCLONE_CONFIG_PASS = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); $secure.Dispose() }
    $env:RCLONE_CONFIG = $config
    $env:RCLONE_ASK_PASSWORD = "false"
    $old = Read-Remote @("cat","branchline-gdrive:Branchline Backup Vault/registry/drive-ledger.json")
    $new = Read-Remote @("cat","branchline-gdrive:registry/drive-ledger.json","--drive-root-folder-id",$FolderId)
    if (-not $old -or $old -cne $new) { throw "Pinned folder registry does not match the existing vault." }
    $ledger = $old | ConvertFrom-Json
    if ($ledger.format -ne "branchline-drive-ledger-v1" -or @($ledger.sets.PSObject.Properties).Count -eq 0) { throw "Existing recovery ledger is empty or invalid." }
    $oldSize = Read-Remote @("size","branchline-gdrive:Branchline Backup Vault","--json")
    $newSize = Read-Remote @("size","branchline-gdrive:","--json","--drive-root-folder-id",$FolderId)
    $a = $oldSize | ConvertFrom-Json
    $b = $newSize | ConvertFrom-Json
    if ($a.bytes -le 0 -or $a.bytes -ne $b.bytes -or $a.count -ne $b.count) { throw "Pinned folder size/count does not match the existing vault." }
    & $node --check $source
    if ($LASTEXITCODE -ne 0) { throw "Candidate module syntax check failed." }
    Copy-Item -LiteralPath $source -Destination $tmp
    [IO.File]::Replace($tmp,$installed,$backup)
    $changed = $true
    [IO.File]::WriteAllText($tmpPin,$FolderId,[Text.Encoding]::ASCII)
    [IO.File]::Move($tmpPin,$pin)
    $pinCreated = $true
    Write-Host "DRIVE_PIN_PREPARED: existing ledger and size/count matched; installed route pinned. No remote files moved."
}
catch {
    if ($pinCreated) { Remove-Item -LiteralPath $pin -Force }
    if ($changed) { [IO.File]::Replace($backup,$installed,$null) }
    throw
}
finally {
    foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name,$previous[$name],"Process") }
    foreach ($p in @($tmp,$tmpPin)) { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue }
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
