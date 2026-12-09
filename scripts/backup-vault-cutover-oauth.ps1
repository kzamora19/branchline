# Switch only the enrolled runner's Drive credentials and folder pin.
# Requires a previously byte-verified ciphertext staging copy. No remote
# writes, capture, restore, retention, or database changes are performed.
param(
    [Parameter(Mandatory=$true)][ValidatePattern('^[A-Za-z0-9_-]{10,200}$')][string]$CandidateFolderId,
    [Parameter(Mandatory=$true)][ValidatePattern('^oauth-vault-stage-[a-f0-9]{32}$')][string]$StageName
)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Run as Administrator." }
$root = Join-Path $env:LOCALAPPDATA "BranchlineBackupRunner"
$taskNames = @("Branchline Backup Vault","Branchline Backup Vault Backup Now")
foreach ($name in $taskNames) {
    $t = Get-ScheduledTask -TaskPath "\Branchline\" -TaskName $name
    $account = New-Object Security.Principal.NTAccount($t.Principal.UserId)
    try { $sid = $account.Translate([Security.Principal.SecurityIdentifier]).Value } catch { $sid = $t.Principal.UserId }
    if ($sid -ne $identity.User.Value -or $t.State -ne "Ready" -or $t.Actions.Count -ne 1 -or $t.Actions[0].Arguments -notmatch '-File\s+"([^"]+\\backup-vault-unattended\.ps1)"') { throw "Use the enrolled task owner with both tasks idle." }
    if ((Split-Path -Parent (Split-Path -Parent $Matches[1])) -ne $root) { throw "Unexpected installed runner root." }
}
$status = (& "$env:SystemRoot\System32\manage-bde.exe" -status C: | Out-String)
if ($LASTEXITCODE -ne 0 -or $status -notmatch '(?im)^\s*Percentage Encrypted:\s*100(\.0+)?%' -or $status -notmatch '(?im)^\s*Protection Status:\s*Protection On\s*$') { throw "BitLocker protection required." }
$config = Join-Path $root "config\rclone.conf"
$candidate = Join-Path $root "config\rclone-oauth-candidate.conf"
$secret = Join-Path $root "secrets\BRANCHLINE_DRIVE_CONFIG_PASS.dpapi"
$pin = Join-Path $root "config\drive-root-folder-id.txt"
$ledger = Join-Path $root "logs\drive-ledger.json"
$rclone = Join-Path $root "bin\rclone.exe"
$stage = Join-Path $root ("work\"+$StageName)
$stagedLedger = Join-Path $stage "registry\drive-ledger.json"
$node = Join-Path $root "bin\node.exe"
$driveModule = Join-Path $root "scripts\backup-vault-drive.mjs"
foreach ($p in @($config,$candidate,$secret,$pin,$ledger,$rclone,$stagedLedger,$node,$driveModule)) {
    if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { throw "Required file missing: $([IO.Path]::GetFileName($p))" }
}
if ((Get-Item -LiteralPath $stage).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Invalid staging directory." }
if (@(Get-ChildItem -LiteralPath $stage -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count) { throw "Reparse point found in stage." }
if ((Get-Content -LiteralPath $candidate -Raw) -notmatch '(?m)^RCLONE_ENCRYPT_V0:') { throw "Candidate configuration must be encrypted." }
$oldId = (Get-Content -LiteralPath $pin -Raw).Trim()
if ($oldId -notmatch '^[A-Za-z0-9_-]{10,200}$' -or $oldId -ceq $CandidateFolderId) { throw "Invalid source or candidate pin." }
$rollback = Join-Path $root ("oauth-cutover-rollback-"+[guid]::NewGuid().ToString("N"))
$mutex = New-Object Threading.Mutex($false,"Global\BranchlineBackupVaultRunner")
$locked = $false
$disabled = @()
$replaced = @()
$rollbackFailed = $false
$previous = @{}
$envNames = @("RCLONE_CONFIG","RCLONE_CONFIG_PASS","RCLONE_ASK_PASSWORD","BRANCHLINE_DRIVE_ROOT_FOLDER_ID","BRANCHLINE_DRIVE_LEDGER","BRANCHLINE_BACKUP_ENABLE","PATH")
foreach ($n in $envNames) { $previous[$n] = [Environment]::GetEnvironmentVariable($n,"Process") }
function Set-Password([Security.SecureString]$value) {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($value)
    try { $env:RCLONE_CONFIG_PASS = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}
function Read-Rclone([string]$ConfigFile,[string[]]$Arguments) {
    $saved = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $out = & $rclone --config $ConfigFile @Arguments 2>$null
        $code = $LASTEXITCODE
    } finally { $ErrorActionPreference = $saved }
    if ($code -ne 0) { throw "Read-only rclone $($Arguments[0]) failed (exit $code)." }
    return ($out -join [Environment]::NewLine)
}
function Verify-Vault([string]$ConfigFile,[string]$FolderId) {
    $remote = "branchline-gdrive:"
    $size = (Read-Rclone $ConfigFile @("size",$remote,"--json","--drive-root-folder-id",$FolderId)) | ConvertFrom-Json
    if ($size.count -ne $localSize.count -or $size.bytes -ne $localSize.bytes) { throw "Vault changed since staging; reconcile before switching." }
    [void](Read-Rclone $ConfigFile @("check",$stage,$remote,"--download","--drive-root-folder-id",$FolderId))
}
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw "Runner busy. No cutover performed." }
    if ((Get-FileHash -LiteralPath $ledger -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $stagedLedger -Algorithm SHA256).Hash) { throw "Local recovery ledger changed since staging. Reconcile before switching." }
    $index = Get-Content -LiteralPath $stagedLedger -Raw | ConvertFrom-Json
    if ($index.format -ne "branchline-drive-ledger-v1") { throw "Invalid ledger." }
    $groups = @("sales","ptg","megaframe","flyer")
    $seen = @{}
    $activeCount = 0
    foreach ($entry in $index.sets.PSObject.Properties) {
        $set = $entry.Value
        if ($set.PSObject.Properties["removedAt"] -and $set.removedAt) { continue }
        if ($set.group -notin $groups -or $set.id -notmatch '^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}$' -or $entry.Name -notmatch '^[a-f0-9]{64}$') { throw "Invalid set identity." }
        $files = @($set.files)
        if ($files.Count -lt 2 -or @($files | Where-Object name -eq "manifest.bin").Count -ne 1) { throw "Incomplete set." }
        foreach ($f in $files) {
            if ($f.name -notmatch '^(manifest\.bin|[0-9]{6}\.bin)$' -or $f.sha256 -notmatch '^[a-f0-9]{64}$') { throw "Invalid ledger file." }
            $p = Join-Path $stage (Join-Path $set.group (Join-Path $set.id $f.name))
            if ((Get-Item -LiteralPath $p).Length -ne $f.bytes -or (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash -ne $f.sha256) { throw "Staged checksum mismatch." }
            if ($f.name -eq "manifest.bin" -and $f.sha256 -ne $entry.Name) { throw "Manifest identity mismatch." }
        }
        if ($set.verification -eq "restore_verified" -and $set.captureKind -eq "full") { $seen[$set.group] = $true }
        $activeCount++
    }
    if (@($groups | Where-Object { -not $seen.ContainsKey($_) }).Count) { throw "Missing restore-verified full set." }
    $env:RCLONE_ASK_PASSWORD = "false"
    $env:RCLONE_CONFIG = $null
    $env:BRANCHLINE_DRIVE_ROOT_FOLDER_ID = $null
    $oldPassword = ConvertTo-SecureString -String (Get-Content -LiteralPath $secret -Raw)
    try { Set-Password $oldPassword } finally { $oldPassword.Dispose() }
    $localSize = (Read-Rclone $config @("size",$stage,"--json")) | ConvertFrom-Json
    if ($localSize.count -le 0 -or $localSize.bytes -le 0) { throw "Staging empty." }
    Write-Host "Rechecking current original vault against verified staging..."
    Verify-Vault $config $oldId
    $env:RCLONE_CONFIG_PASS = $null
    $newPassword = Read-Host "Enter NEW rclone candidate configuration password" -AsSecureString
    try {
        Set-Password $newPassword
        Write-Host "Rechecking relocated candidate vault against verified staging..."
        Verify-Vault $candidate $CandidateFolderId
        Write-Host "FRESH_LEDGER_AND_BOTH_VAULTS_VERIFIED: $activeCount sets." -ForegroundColor Green
        foreach ($name in $taskNames) {
            $t = Get-ScheduledTask -TaskPath "\Branchline\" -TaskName $name
            if ($t.State -ne "Ready") { throw "A scheduled task is not idle; retry safely." }
            Disable-ScheduledTask -TaskPath "\Branchline\" -TaskName $name | Out-Null
            $disabled += $name
        }
        New-Item -ItemType Directory -Path $rollback | Out-Null
        $aclOutput = & "$env:SystemRoot\System32\icacls.exe" $rollback /inheritance:r /grant:r "*$($identity.User.Value):(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" 2>&1
        if ($LASTEXITCODE -ne 0) { throw "Could not protect rollback directory." }
        $targets = @($config,$secret,$pin)
        foreach ($p in $targets) { Copy-Item -LiteralPath $p -Destination (Join-Path $rollback ([IO.Path]::GetFileName($p))) }
        $prepared = @(($config+".cutover-new"),($secret+".cutover-new"),($pin+".cutover-new"))
        foreach ($p in $prepared) { if (Test-Path -LiteralPath $p) { throw "Prior cutover temporary file exists; review before retry." } }
        Copy-Item -LiteralPath $candidate -Destination $prepared[0]
        [IO.File]::WriteAllText($prepared[1],(ConvertFrom-SecureString -SecureString $newPassword),[Text.Encoding]::ASCII)
        [IO.File]::WriteAllText($prepared[2],$CandidateFolderId,[Text.Encoding]::ASCII)
        Write-Host "Rollback credentials saved in: $rollback"
        for ($i=0; $i -lt $targets.Count; $i++) {
            [IO.File]::Replace($prepared[$i],$targets[$i],(Join-Path $rollback ("replaced-"+[IO.Path]::GetFileName($targets[$i]))))
            $replaced += $targets[$i]
        }
        # Test actual installed config/password and installed folder routing
        # without using an interactive password prompt or running retention.
        $env:RCLONE_CONFIG_PASS = $null
        $stored = ConvertTo-SecureString -String (Get-Content -LiteralPath $secret -Raw)
        try { Set-Password $stored } finally { $stored.Dispose() }
        $env:RCLONE_CONFIG = $config
        $env:BRANCHLINE_DRIVE_LEDGER = $ledger
        $env:BRANCHLINE_BACKUP_ENABLE = "OWNER_APPROVED_PRIVATE_RUNNER"
        $env:PATH = (Join-Path $root "bin")+";"+$previous["PATH"]
        if ((Get-Content -LiteralPath $pin -Raw).Trim() -cne $CandidateFolderId) { throw "Installed pin mismatch." }
        $installedSize = (Read-Rclone $config @("size","branchline-gdrive:","--json","--drive-root-folder-id",$CandidateFolderId)) | ConvertFrom-Json
        if ($installedSize.count -ne $localSize.count -or $installedSize.bytes -ne $localSize.bytes) { throw "Installed credential verification failed." }
        $savedPreference = $ErrorActionPreference
        try {
            $ErrorActionPreference = "Continue"
            $out = & $node $driveModule status 2>$null
            $code = $LASTEXITCODE
        } finally { $ErrorActionPreference = $savedPreference }
        if ($code -ne 0 -or -not $out) { throw "Installed runner status test failed." }
        [void](($out -join [Environment]::NewLine) | ConvertFrom-Json)
        Write-Host "OAUTH_CUTOVER_VERIFIED" -ForegroundColor Green
        Write-Host "Old vault retained. No capture or retention performed."
    } finally { $newPassword.Dispose() }
} catch {
    foreach ($p in $replaced) {
        try {
            $saved = Join-Path $rollback ([IO.Path]::GetFileName($p))
            Copy-Item -LiteralPath $saved -Destination $p -Force
            if ((Get-FileHash -LiteralPath $saved).Hash -ne (Get-FileHash -LiteralPath $p).Hash) { throw "Rollback hash mismatch." }
        } catch { $rollbackFailed = $true }
    }
    if ($rollbackFailed) { Write-Warning "Rollback incomplete. Backup tasks remain disabled. Use protected rollback directory: $rollback" }
    elseif ($replaced.Count) { Write-Warning "Previous credentials restored." }
    throw
} finally {
    try {
        foreach ($n in $envNames) { [Environment]::SetEnvironmentVariable($n,$previous[$n],"Process") }
        if (-not $rollbackFailed) {
            foreach ($name in $disabled) { Enable-ScheduledTask -TaskPath "\Branchline\" -TaskName $name | Out-Null }
        }
    } finally {
        if ($locked) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}
Get-ScheduledTask -TaskPath "\Branchline\" | Select-Object TaskName,State
