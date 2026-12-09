# Stages a second ciphertext vault under a dedicated OAuth identity.
# Does not install credentials, change routing, delete files or run a production capture.
param(
    [Parameter(Mandatory=$true)]
    [ValidatePattern('^[A-Za-z0-9_-]{10,200}
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Run as Administrator." }
$root = Join-Path $env:LOCALAPPDATA "BranchlineBackupRunner"
$task = Get-ScheduledTask -TaskPath "\Branchline\" -TaskName "Branchline Backup Vault"
$account = New-Object Security.Principal.NTAccount($task.Principal.UserId)
try { $sid = $account.Translate([Security.Principal.SecurityIdentifier]).Value } catch { $sid = $task.Principal.UserId }
if ($sid -ne $identity.User.Value -or $task.Actions.Count -ne 1 -or $task.Actions[0].Arguments -notmatch '-File\s+"([^"]+\\backup-vault-unattended\.ps1)"') { throw "Use the enrolled task owner." }
if ((Split-Path -Parent (Split-Path -Parent $Matches[1])) -ne $root) { throw "Unexpected installed runner root." }
$bitlocker = (& "$env:SystemRoot\System32\manage-bde.exe" -status C: | Out-String)
if ($LASTEXITCODE -ne 0 -or $bitlocker -notmatch '(?im)^\s*Percentage Encrypted:\s*100(\.0+)?%' -or $bitlocker -notmatch '(?im)^\s*Protection Status:\s*Protection On\s*$') { throw "BitLocker protection required." }
$oldConfig = Join-Path $root "config\rclone.conf"
$newConfig = Join-Path $root "config\rclone-oauth-candidate.conf"
$secret = Join-Path $root "secrets\BRANCHLINE_DRIVE_CONFIG_PASS.dpapi"
$pin = Join-Path $root "config\drive-root-folder-id.txt"
$ledger = Join-Path $root "logs\drive-ledger.json"
$rclone = Join-Path $root "bin\rclone.exe"
foreach ($p in @($oldConfig,$newConfig,$secret,$pin,$ledger,$rclone)) {
    if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { throw "Required local file missing: $([IO.Path]::GetFileName($p))" }
}
$oldId = (Get-Content -LiteralPath $pin -Raw).Trim()
if ($CandidateFolderId -eq $oldId) { throw "Candidate must not be the original vault." }
if ($oldId -notmatch '^[A-Za-z0-9_-]{10,200}$') { throw "Invalid existing folder pin." }
$newName = "Branchline Backup Vault v2"
$stage = Join-Path $root ("work\oauth-vault-stage-" + [guid]::NewGuid().ToString("N"))
$mutex = New-Object Threading.Mutex($false,"Global\BranchlineBackupVaultRunner")
$locked = $false
$previous = @{}
foreach($n in @("RCLONE_CONFIG","RCLONE_CONFIG_PASS","RCLONE_ASK_PASSWORD")) { $previous[$n] = [Environment]::GetEnvironmentVariable($n,"Process") }
function Set-PrivatePassword([Security.SecureString]$secure) {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $env:RCLONE_CONFIG_PASS = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}
function Invoke-Rclone([string]$Config,[string[]]$Arguments) {
    $saved = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $out = & $rclone --config $Config @Arguments 2>$null
        $exitCode = $LASTEXITCODE
    } finally { $ErrorActionPreference = $saved }
    if ($exitCode -ne 0) { throw "rclone $($Arguments[0]) failed (exit $exitCode). Original vault and configuration are not changed by this helper." }
    return ($out -join [Environment]::NewLine)
}
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw "Backup runner busy. No migration performed." }
    $env:RCLONE_ASK_PASSWORD = "false"
    $secure = ConvertTo-SecureString -String (Get-Content -LiteralPath $secret -Raw)
    try { Set-PrivatePassword $secure } finally { $secure.Dispose() }
    $remote = "branchline-gdrive:"
    $sourceSize = (Invoke-Rclone $oldConfig @("size",$remote,"--json","--drive-root-folder-id",$oldId)) | ConvertFrom-Json
    if ($sourceSize.count -le 0 -or $sourceSize.bytes -le 0) { throw "Original vault is empty or inaccessible." }
    $disk = Get-PSDrive C
    if ($disk.Free -lt ([long]$sourceSize.bytes + 512MB)) { throw "Insufficient protected local disk space." }
    if ($ReuseLatestStage) {
        $prior = Get-ChildItem -LiteralPath (Join-Path $root "work") -Directory |
            Where-Object { $_.Name -match '^oauth-vault-stage-[a-f0-9]{32}
    $localSize = (Invoke-Rclone $oldConfig @("size",$stage,"--json")) | ConvertFrom-Json
    if ($localSize.bytes -ne $sourceSize.bytes -or $localSize.count -ne $sourceSize.count) { throw "Original snapshot size/count mismatch." }
    [void](Invoke-Rclone $oldConfig @("check",$stage,$remote,"--drive-root-folder-id",$oldId))
    $copiedLedger = Join-Path $stage "registry\drive-ledger.json"
    if ((Get-FileHash -LiteralPath $copiedLedger -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $ledger -Algorithm SHA256).Hash) { throw "Local and Drive ledgers differ. Reconcile before migration." }
    $index = Get-Content -LiteralPath $copiedLedger -Raw | ConvertFrom-Json
    if ($index.format -ne "branchline-drive-ledger-v1") { throw "Invalid backup ledger." }
    $groups = @("sales","ptg","megaframe","flyer")
    $seen = @{}
    $activeCount = 0
    foreach ($entry in $index.sets.PSObject.Properties) {
        $set = $entry.Value
        if ($set.PSObject.Properties["removedAt"] -and $set.removedAt) { continue }
        if ($set.group -notin $groups -or $set.id -notmatch '^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}$' -or $entry.Name -notmatch '^[a-f0-9]{64}$') { throw "Invalid recovery set identity." }
        $files = @($set.files)
        if ($files.Count -lt 2 -or @($files | Where-Object name -eq "manifest.bin").Count -ne 1) { throw "Incomplete set." }
        foreach ($f in $files) {
            if ($f.name -notmatch '^(manifest\.bin|[0-9]{6}\.bin)$' -or $f.sha256 -notmatch '^[a-f0-9]{64}$') { throw "Invalid ledger file." }
            $path = Join-Path $stage (Join-Path $set.group (Join-Path $set.id $f.name))
            if ((Get-Item -LiteralPath $path).Length -ne $f.bytes -or (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $f.sha256) { throw "Encrypted file checksum mismatch." }
            if ($f.name -eq "manifest.bin" -and $f.sha256 -ne $entry.Name) { throw "Manifest identity mismatch." }
        }
        if ($set.verification -eq "restore_verified" -and $set.captureKind -eq "full") { $seen[$set.group] = $true }
        $activeCount++
    }
    if (@($groups | Where-Object { -not $seen.ContainsKey($_) }).Count) { throw "A project lacks a retained restore-verified full set." }
    Write-Host "SOURCE_SNAPSHOT_VERIFIED: $activeCount active sets." -ForegroundColor Green
    $env:RCLONE_CONFIG_PASS = $null
    $candidatePassword = Read-Host "Enter NEW rclone candidate configuration password" -AsSecureString
    try { Set-PrivatePassword $candidatePassword } finally { $candidatePassword.Dispose() }
    # Match the independently confirmed candidate folder ID to the parent listing.
    # lsjson --stat on a directory may omit ID. Never fall back to the Drive root.
    $listing = (Invoke-Rclone $newConfig @("lsjson",$remote,"--dirs-only")) | ConvertFrom-Json
    $found = @($listing | Where-Object Name -eq $newName)
    if ($found.Count -ne 1 -or -not $found[0].IsDir) { throw "Expected exactly one visible candidate folder in My Drive." }
    $idProperty = $found[0].PSObject.Properties["ID"]
    if ($idProperty -and $idProperty.Value) {
        $listedId = [string]$idProperty.Value
    } else {
        $csv = Invoke-Rclone $newConfig @("lsf",$remote,"--dirs-only","--format","ip","--csv")
        $matches = @($csv | ConvertFrom-Csv -Header @("Id","Path") | Where-Object { $_.Path.TrimEnd('/') -ceq $newName })
        if ($matches.Count -ne 1) { throw "Candidate ID unavailable in directory listing." }
        $listedId = [string]$matches[0].Id
    }
    if ($listedId -cne $CandidateFolderId -or $listedId -notmatch '^[A-Za-z0-9_-]{10,200}$') { throw "Candidate ID does not match the independently verified folder. No upload performed." }
    $newId = $CandidateFolderId
    $empty = (Invoke-Rclone $newConfig @("size",$remote,"--json","--drive-root-folder-id",$newId)) | ConvertFrom-Json
    if ($empty.count -ne 0) { throw "Candidate folder is not empty. Inspect existing candidate before retrying." }
    Write-Host "Uploading encrypted snapshot into the separate candidate vault..."
    [void](Invoke-Rclone $newConfig @("copy",$stage,$remote,"--drive-root-folder-id",$newId,"--immutable"))
    $destSize = (Invoke-Rclone $newConfig @("size",$remote,"--json","--drive-root-folder-id",$newId)) | ConvertFrom-Json
    if ($destSize.count -ne $sourceSize.count -or $destSize.bytes -ne $sourceSize.bytes) { throw "Candidate size/count mismatch." }
    Write-Host "Reading candidate files back for byte-for-byte verification..."
    [void](Invoke-Rclone $newConfig @("check",$stage,$remote,"--download","--drive-root-folder-id",$newId))
    Write-Host "OAUTH_CANDIDATE_COPY_VERIFIED" -ForegroundColor Green
    Write-Host "CandidateFolderId: $newId"
    Write-Host "EncryptedFiles: $($destSize.count); Bytes: $($destSize.bytes); ActiveSets: $activeCount"
    Write-Host "Encrypted staging directory: $stage"
    Write-Host "Original vault and scheduled configuration retained. This is not a cutover."
} finally {
    foreach($n in $previous.Keys) { [Environment]::SetEnvironmentVariable($n,$previous[$n],"Process") }
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
)]
    [string]$CandidateFolderId,
    [switch]$ReuseLatestStage
)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Run as Administrator." }
$root = Join-Path $env:LOCALAPPDATA "BranchlineBackupRunner"
$task = Get-ScheduledTask -TaskPath "\Branchline\" -TaskName "Branchline Backup Vault"
$account = New-Object Security.Principal.NTAccount($task.Principal.UserId)
try { $sid = $account.Translate([Security.Principal.SecurityIdentifier]).Value } catch { $sid = $task.Principal.UserId }
if ($sid -ne $identity.User.Value -or $task.Actions.Count -ne 1 -or $task.Actions[0].Arguments -notmatch '-File\s+"([^"]+\\backup-vault-unattended\.ps1)"') { throw "Use the enrolled task owner." }
if ((Split-Path -Parent (Split-Path -Parent $Matches[1])) -ne $root) { throw "Unexpected installed runner root." }
$bitlocker = (& "$env:SystemRoot\System32\manage-bde.exe" -status C: | Out-String)
if ($LASTEXITCODE -ne 0 -or $bitlocker -notmatch '(?im)^\s*Percentage Encrypted:\s*100(\.0+)?%' -or $bitlocker -notmatch '(?im)^\s*Protection Status:\s*Protection On\s*$') { throw "BitLocker protection required." }
$oldConfig = Join-Path $root "config\rclone.conf"
$newConfig = Join-Path $root "config\rclone-oauth-candidate.conf"
$secret = Join-Path $root "secrets\BRANCHLINE_DRIVE_CONFIG_PASS.dpapi"
$pin = Join-Path $root "config\drive-root-folder-id.txt"
$ledger = Join-Path $root "logs\drive-ledger.json"
$rclone = Join-Path $root "bin\rclone.exe"
foreach ($p in @($oldConfig,$newConfig,$secret,$pin,$ledger,$rclone)) {
    if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { throw "Required local file missing: $([IO.Path]::GetFileName($p))" }
}
$oldId = (Get-Content -LiteralPath $pin -Raw).Trim()
if ($oldId -notmatch '^[A-Za-z0-9_-]{10,200}$') { throw "Invalid existing folder pin." }
$newName = "Branchline Backup Vault v2"
$stage = Join-Path $root ("work\oauth-vault-stage-" + [guid]::NewGuid().ToString("N"))
$mutex = New-Object Threading.Mutex($false,"Global\BranchlineBackupVaultRunner")
$locked = $false
$previous = @{}
foreach($n in @("RCLONE_CONFIG","RCLONE_CONFIG_PASS","RCLONE_ASK_PASSWORD")) { $previous[$n] = [Environment]::GetEnvironmentVariable($n,"Process") }
function Set-PrivatePassword([Security.SecureString]$secure) {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $env:RCLONE_CONFIG_PASS = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}
function Invoke-Rclone([string]$Config,[string[]]$Arguments) {
    $saved = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $out = & $rclone --config $Config @Arguments 2>$null
        $exitCode = $LASTEXITCODE
    } finally { $ErrorActionPreference = $saved }
    if ($exitCode -ne 0) { throw "rclone $($Arguments[0]) failed (exit $exitCode). Original vault and configuration are not changed by this helper." }
    return ($out -join [Environment]::NewLine)
}
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw "Backup runner busy. No migration performed." }
    $env:RCLONE_ASK_PASSWORD = "false"
    $secure = ConvertTo-SecureString -String (Get-Content -LiteralPath $secret -Raw)
    try { Set-PrivatePassword $secure } finally { $secure.Dispose() }
    $remote = "branchline-gdrive:"
    $sourceSize = (Invoke-Rclone $oldConfig @("size",$remote,"--json","--drive-root-folder-id",$oldId)) | ConvertFrom-Json
    if ($sourceSize.count -le 0 -or $sourceSize.bytes -le 0) { throw "Original vault is empty or inaccessible." }
    $disk = Get-PSDrive C
    if ($disk.Free -lt ([long]$sourceSize.bytes + 512MB)) { throw "Insufficient protected local disk space." }
    New-Item -ItemType Directory -Path $stage | Out-Null
    Write-Host "Downloading existing encrypted vault to protected local staging..."
    [void](Invoke-Rclone $oldConfig @("copy",$remote,$stage,"--drive-root-folder-id",$oldId,"--immutable"))
    $localSize = (Invoke-Rclone $oldConfig @("size",$stage,"--json")) | ConvertFrom-Json
    if ($localSize.bytes -ne $sourceSize.bytes -or $localSize.count -ne $sourceSize.count) { throw "Original snapshot size/count mismatch." }
    [void](Invoke-Rclone $oldConfig @("check",$stage,$remote,"--drive-root-folder-id",$oldId))
    $copiedLedger = Join-Path $stage "registry\drive-ledger.json"
    if ((Get-FileHash -LiteralPath $copiedLedger -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $ledger -Algorithm SHA256).Hash) { throw "Local and Drive ledgers differ. Reconcile before migration." }
    $index = Get-Content -LiteralPath $copiedLedger -Raw | ConvertFrom-Json
    if ($index.format -ne "branchline-drive-ledger-v1") { throw "Invalid backup ledger." }
    $groups = @("sales","ptg","megaframe","flyer")
    $seen = @{}
    $activeCount = 0
    foreach ($entry in $index.sets.PSObject.Properties) {
        $set = $entry.Value
        if ($set.PSObject.Properties["removedAt"] -and $set.removedAt) { continue }
        if ($set.group -notin $groups -or $set.id -notmatch '^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}$' -or $entry.Name -notmatch '^[a-f0-9]{64}$') { throw "Invalid recovery set identity." }
        $files = @($set.files)
        if ($files.Count -lt 2 -or @($files | Where-Object name -eq "manifest.bin").Count -ne 1) { throw "Incomplete set." }
        foreach ($f in $files) {
            if ($f.name -notmatch '^(manifest\.bin|[0-9]{6}\.bin)$' -or $f.sha256 -notmatch '^[a-f0-9]{64}$') { throw "Invalid ledger file." }
            $path = Join-Path $stage (Join-Path $set.group (Join-Path $set.id $f.name))
            if ((Get-Item -LiteralPath $path).Length -ne $f.bytes -or (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $f.sha256) { throw "Encrypted file checksum mismatch." }
            if ($f.name -eq "manifest.bin" -and $f.sha256 -ne $entry.Name) { throw "Manifest identity mismatch." }
        }
        if ($set.verification -eq "restore_verified" -and $set.captureKind -eq "full") { $seen[$set.group] = $true }
        $activeCount++
    }
    if (@($groups | Where-Object { -not $seen.ContainsKey($_) }).Count) { throw "A project lacks a retained restore-verified full set." }
    Write-Host "SOURCE_SNAPSHOT_VERIFIED: $activeCount active sets." -ForegroundColor Green
    $env:RCLONE_CONFIG_PASS = $null
    $candidatePassword = Read-Host "Enter NEW rclone candidate configuration password" -AsSecureString
    try { Set-PrivatePassword $candidatePassword } finally { $candidatePassword.Dispose() }
    # Only a separately named candidate folder is created. Never pin it yet.
    $listing = (Invoke-Rclone $newConfig @("lsjson",$remote,"--dirs-only")) | ConvertFrom-Json
    $found = @($listing | Where-Object Name -eq $newName)
    if ($found.Count -gt 1) { throw "Duplicate candidate folder names; no upload performed." }
    if ($found.Count -eq 0) { [void](Invoke-Rclone $newConfig @("mkdir",($remote+$newName))) }
    $dest = (Invoke-Rclone $newConfig @("lsjson",($remote+$newName),"--stat")) | ConvertFrom-Json
    if (-not $dest.IsDir -or $dest.ID -notmatch '^[A-Za-z0-9_-]{10,200}$' -or $dest.ID -eq $oldId) { throw "Invalid or conflicting candidate folder identity." }
    $newId = $dest.ID
    $empty = (Invoke-Rclone $newConfig @("size",$remote,"--json","--drive-root-folder-id",$newId)) | ConvertFrom-Json
    if ($empty.count -ne 0) { throw "Candidate folder is not empty. Inspect existing candidate before retrying." }
    Write-Host "Uploading encrypted snapshot into the separate candidate vault..."
    [void](Invoke-Rclone $newConfig @("copy",$stage,$remote,"--drive-root-folder-id",$newId,"--immutable"))
    $destSize = (Invoke-Rclone $newConfig @("size",$remote,"--json","--drive-root-folder-id",$newId)) | ConvertFrom-Json
    if ($destSize.count -ne $sourceSize.count -or $destSize.bytes -ne $sourceSize.bytes) { throw "Candidate size/count mismatch." }
    Write-Host "Reading candidate files back for byte-for-byte verification..."
    [void](Invoke-Rclone $newConfig @("check",$stage,$remote,"--download","--drive-root-folder-id",$newId))
    Write-Host "OAUTH_CANDIDATE_COPY_VERIFIED" -ForegroundColor Green
    Write-Host "CandidateFolderId: $newId"
    Write-Host "EncryptedFiles: $($destSize.count); Bytes: $($destSize.bytes); ActiveSets: $activeCount"
    Write-Host "Encrypted staging directory: $stage"
    Write-Host "Original vault and scheduled configuration retained. This is not a cutover."
} finally {
    foreach($n in $previous.Keys) { [Environment]::SetEnvironmentVariable($n,$previous[$n],"Process") }
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
 -and -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } |
            Sort-Object CreationTimeUtc -Descending | Select-Object -First 1
        if (-not $prior) { throw "No prior staging directory found. Retry without ReuseLatestStage." }
        $stage = $prior.FullName
        Write-Host "Rechecking previous encrypted staging copy against current original vault..."
    } else {
        New-Item -ItemType Directory -Path $stage | Out-Null
        Write-Host "Downloading existing encrypted vault to protected local staging..."
        [void](Invoke-Rclone $oldConfig @("copy",$remote,$stage,"--drive-root-folder-id",$oldId,"--immutable"))
    }
    $localSize = (Invoke-Rclone $oldConfig @("size",$stage,"--json")) | ConvertFrom-Json
    if ($localSize.bytes -ne $sourceSize.bytes -or $localSize.count -ne $sourceSize.count) { throw "Original snapshot size/count mismatch." }
    [void](Invoke-Rclone $oldConfig @("check",$stage,$remote,"--drive-root-folder-id",$oldId))
    $copiedLedger = Join-Path $stage "registry\drive-ledger.json"
    if ((Get-FileHash -LiteralPath $copiedLedger -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $ledger -Algorithm SHA256).Hash) { throw "Local and Drive ledgers differ. Reconcile before migration." }
    $index = Get-Content -LiteralPath $copiedLedger -Raw | ConvertFrom-Json
    if ($index.format -ne "branchline-drive-ledger-v1") { throw "Invalid backup ledger." }
    $groups = @("sales","ptg","megaframe","flyer")
    $seen = @{}
    $activeCount = 0
    foreach ($entry in $index.sets.PSObject.Properties) {
        $set = $entry.Value
        if ($set.PSObject.Properties["removedAt"] -and $set.removedAt) { continue }
        if ($set.group -notin $groups -or $set.id -notmatch '^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}$' -or $entry.Name -notmatch '^[a-f0-9]{64}$') { throw "Invalid recovery set identity." }
        $files = @($set.files)
        if ($files.Count -lt 2 -or @($files | Where-Object name -eq "manifest.bin").Count -ne 1) { throw "Incomplete set." }
        foreach ($f in $files) {
            if ($f.name -notmatch '^(manifest\.bin|[0-9]{6}\.bin)$' -or $f.sha256 -notmatch '^[a-f0-9]{64}$') { throw "Invalid ledger file." }
            $path = Join-Path $stage (Join-Path $set.group (Join-Path $set.id $f.name))
            if ((Get-Item -LiteralPath $path).Length -ne $f.bytes -or (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $f.sha256) { throw "Encrypted file checksum mismatch." }
            if ($f.name -eq "manifest.bin" -and $f.sha256 -ne $entry.Name) { throw "Manifest identity mismatch." }
        }
        if ($set.verification -eq "restore_verified" -and $set.captureKind -eq "full") { $seen[$set.group] = $true }
        $activeCount++
    }
    if (@($groups | Where-Object { -not $seen.ContainsKey($_) }).Count) { throw "A project lacks a retained restore-verified full set." }
    Write-Host "SOURCE_SNAPSHOT_VERIFIED: $activeCount active sets." -ForegroundColor Green
    $env:RCLONE_CONFIG_PASS = $null
    $candidatePassword = Read-Host "Enter NEW rclone candidate configuration password" -AsSecureString
    try { Set-PrivatePassword $candidatePassword } finally { $candidatePassword.Dispose() }
    # Only a separately named candidate folder is created. Never pin it yet.
    $listing = (Invoke-Rclone $newConfig @("lsjson",$remote,"--dirs-only")) | ConvertFrom-Json
    $found = @($listing | Where-Object Name -eq $newName)
    if ($found.Count -gt 1) { throw "Duplicate candidate folder names; no upload performed." }
    if ($found.Count -eq 0) { [void](Invoke-Rclone $newConfig @("mkdir",($remote+$newName))) }
    $dest = (Invoke-Rclone $newConfig @("lsjson",($remote+$newName),"--stat")) | ConvertFrom-Json
    if (-not $dest.IsDir -or $dest.ID -notmatch '^[A-Za-z0-9_-]{10,200}$' -or $dest.ID -eq $oldId) { throw "Invalid or conflicting candidate folder identity." }
    $newId = $dest.ID
    $empty = (Invoke-Rclone $newConfig @("size",$remote,"--json","--drive-root-folder-id",$newId)) | ConvertFrom-Json
    if ($empty.count -ne 0) { throw "Candidate folder is not empty. Inspect existing candidate before retrying." }
    Write-Host "Uploading encrypted snapshot into the separate candidate vault..."
    [void](Invoke-Rclone $newConfig @("copy",$stage,$remote,"--drive-root-folder-id",$newId,"--immutable"))
    $destSize = (Invoke-Rclone $newConfig @("size",$remote,"--json","--drive-root-folder-id",$newId)) | ConvertFrom-Json
    if ($destSize.count -ne $sourceSize.count -or $destSize.bytes -ne $sourceSize.bytes) { throw "Candidate size/count mismatch." }
    Write-Host "Reading candidate files back for byte-for-byte verification..."
    [void](Invoke-Rclone $newConfig @("check",$stage,$remote,"--download","--drive-root-folder-id",$newId))
    Write-Host "OAUTH_CANDIDATE_COPY_VERIFIED" -ForegroundColor Green
    Write-Host "CandidateFolderId: $newId"
    Write-Host "EncryptedFiles: $($destSize.count); Bytes: $($destSize.bytes); ActiveSets: $activeCount"
    Write-Host "Encrypted staging directory: $stage"
    Write-Host "Original vault and scheduled configuration retained. This is not a cutover."
} finally {
    foreach($n in $previous.Keys) { [Environment]::SetEnvironmentVariable($n,$previous[$n],"Process") }
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
)]
    [string]$CandidateFolderId,
    [switch]$ReuseLatestStage
)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Run as Administrator." }
$root = Join-Path $env:LOCALAPPDATA "BranchlineBackupRunner"
$task = Get-ScheduledTask -TaskPath "\Branchline\" -TaskName "Branchline Backup Vault"
$account = New-Object Security.Principal.NTAccount($task.Principal.UserId)
try { $sid = $account.Translate([Security.Principal.SecurityIdentifier]).Value } catch { $sid = $task.Principal.UserId }
if ($sid -ne $identity.User.Value -or $task.Actions.Count -ne 1 -or $task.Actions[0].Arguments -notmatch '-File\s+"([^"]+\\backup-vault-unattended\.ps1)"') { throw "Use the enrolled task owner." }
if ((Split-Path -Parent (Split-Path -Parent $Matches[1])) -ne $root) { throw "Unexpected installed runner root." }
$bitlocker = (& "$env:SystemRoot\System32\manage-bde.exe" -status C: | Out-String)
if ($LASTEXITCODE -ne 0 -or $bitlocker -notmatch '(?im)^\s*Percentage Encrypted:\s*100(\.0+)?%' -or $bitlocker -notmatch '(?im)^\s*Protection Status:\s*Protection On\s*$') { throw "BitLocker protection required." }
$oldConfig = Join-Path $root "config\rclone.conf"
$newConfig = Join-Path $root "config\rclone-oauth-candidate.conf"
$secret = Join-Path $root "secrets\BRANCHLINE_DRIVE_CONFIG_PASS.dpapi"
$pin = Join-Path $root "config\drive-root-folder-id.txt"
$ledger = Join-Path $root "logs\drive-ledger.json"
$rclone = Join-Path $root "bin\rclone.exe"
foreach ($p in @($oldConfig,$newConfig,$secret,$pin,$ledger,$rclone)) {
    if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { throw "Required local file missing: $([IO.Path]::GetFileName($p))" }
}
$oldId = (Get-Content -LiteralPath $pin -Raw).Trim()
if ($oldId -notmatch '^[A-Za-z0-9_-]{10,200}$') { throw "Invalid existing folder pin." }
$newName = "Branchline Backup Vault v2"
$stage = Join-Path $root ("work\oauth-vault-stage-" + [guid]::NewGuid().ToString("N"))
$mutex = New-Object Threading.Mutex($false,"Global\BranchlineBackupVaultRunner")
$locked = $false
$previous = @{}
foreach($n in @("RCLONE_CONFIG","RCLONE_CONFIG_PASS","RCLONE_ASK_PASSWORD")) { $previous[$n] = [Environment]::GetEnvironmentVariable($n,"Process") }
function Set-PrivatePassword([Security.SecureString]$secure) {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $env:RCLONE_CONFIG_PASS = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}
function Invoke-Rclone([string]$Config,[string[]]$Arguments) {
    $saved = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $out = & $rclone --config $Config @Arguments 2>$null
        $exitCode = $LASTEXITCODE
    } finally { $ErrorActionPreference = $saved }
    if ($exitCode -ne 0) { throw "rclone $($Arguments[0]) failed (exit $exitCode). Original vault and configuration are not changed by this helper." }
    return ($out -join [Environment]::NewLine)
}
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw "Backup runner busy. No migration performed." }
    $env:RCLONE_ASK_PASSWORD = "false"
    $secure = ConvertTo-SecureString -String (Get-Content -LiteralPath $secret -Raw)
    try { Set-PrivatePassword $secure } finally { $secure.Dispose() }
    $remote = "branchline-gdrive:"
    $sourceSize = (Invoke-Rclone $oldConfig @("size",$remote,"--json","--drive-root-folder-id",$oldId)) | ConvertFrom-Json
    if ($sourceSize.count -le 0 -or $sourceSize.bytes -le 0) { throw "Original vault is empty or inaccessible." }
    $disk = Get-PSDrive C
    if ($disk.Free -lt ([long]$sourceSize.bytes + 512MB)) { throw "Insufficient protected local disk space." }
    New-Item -ItemType Directory -Path $stage | Out-Null
    Write-Host "Downloading existing encrypted vault to protected local staging..."
    [void](Invoke-Rclone $oldConfig @("copy",$remote,$stage,"--drive-root-folder-id",$oldId,"--immutable"))
    $localSize = (Invoke-Rclone $oldConfig @("size",$stage,"--json")) | ConvertFrom-Json
    if ($localSize.bytes -ne $sourceSize.bytes -or $localSize.count -ne $sourceSize.count) { throw "Original snapshot size/count mismatch." }
    [void](Invoke-Rclone $oldConfig @("check",$stage,$remote,"--drive-root-folder-id",$oldId))
    $copiedLedger = Join-Path $stage "registry\drive-ledger.json"
    if ((Get-FileHash -LiteralPath $copiedLedger -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $ledger -Algorithm SHA256).Hash) { throw "Local and Drive ledgers differ. Reconcile before migration." }
    $index = Get-Content -LiteralPath $copiedLedger -Raw | ConvertFrom-Json
    if ($index.format -ne "branchline-drive-ledger-v1") { throw "Invalid backup ledger." }
    $groups = @("sales","ptg","megaframe","flyer")
    $seen = @{}
    $activeCount = 0
    foreach ($entry in $index.sets.PSObject.Properties) {
        $set = $entry.Value
        if ($set.PSObject.Properties["removedAt"] -and $set.removedAt) { continue }
        if ($set.group -notin $groups -or $set.id -notmatch '^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}$' -or $entry.Name -notmatch '^[a-f0-9]{64}$') { throw "Invalid recovery set identity." }
        $files = @($set.files)
        if ($files.Count -lt 2 -or @($files | Where-Object name -eq "manifest.bin").Count -ne 1) { throw "Incomplete set." }
        foreach ($f in $files) {
            if ($f.name -notmatch '^(manifest\.bin|[0-9]{6}\.bin)$' -or $f.sha256 -notmatch '^[a-f0-9]{64}$') { throw "Invalid ledger file." }
            $path = Join-Path $stage (Join-Path $set.group (Join-Path $set.id $f.name))
            if ((Get-Item -LiteralPath $path).Length -ne $f.bytes -or (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $f.sha256) { throw "Encrypted file checksum mismatch." }
            if ($f.name -eq "manifest.bin" -and $f.sha256 -ne $entry.Name) { throw "Manifest identity mismatch." }
        }
        if ($set.verification -eq "restore_verified" -and $set.captureKind -eq "full") { $seen[$set.group] = $true }
        $activeCount++
    }
    if (@($groups | Where-Object { -not $seen.ContainsKey($_) }).Count) { throw "A project lacks a retained restore-verified full set." }
    Write-Host "SOURCE_SNAPSHOT_VERIFIED: $activeCount active sets." -ForegroundColor Green
    $env:RCLONE_CONFIG_PASS = $null
    $candidatePassword = Read-Host "Enter NEW rclone candidate configuration password" -AsSecureString
    try { Set-PrivatePassword $candidatePassword } finally { $candidatePassword.Dispose() }
    # Only a separately named candidate folder is created. Never pin it yet.
    $listing = (Invoke-Rclone $newConfig @("lsjson",$remote,"--dirs-only")) | ConvertFrom-Json
    $found = @($listing | Where-Object Name -eq $newName)
    if ($found.Count -gt 1) { throw "Duplicate candidate folder names; no upload performed." }
    if ($found.Count -eq 0) { [void](Invoke-Rclone $newConfig @("mkdir",($remote+$newName))) }
    $dest = (Invoke-Rclone $newConfig @("lsjson",($remote+$newName),"--stat")) | ConvertFrom-Json
    if (-not $dest.IsDir -or $dest.ID -notmatch '^[A-Za-z0-9_-]{10,200}$' -or $dest.ID -eq $oldId) { throw "Invalid or conflicting candidate folder identity." }
    $newId = $dest.ID
    $empty = (Invoke-Rclone $newConfig @("size",$remote,"--json","--drive-root-folder-id",$newId)) | ConvertFrom-Json
    if ($empty.count -ne 0) { throw "Candidate folder is not empty. Inspect existing candidate before retrying." }
    Write-Host "Uploading encrypted snapshot into the separate candidate vault..."
    [void](Invoke-Rclone $newConfig @("copy",$stage,$remote,"--drive-root-folder-id",$newId,"--immutable"))
    $destSize = (Invoke-Rclone $newConfig @("size",$remote,"--json","--drive-root-folder-id",$newId)) | ConvertFrom-Json
    if ($destSize.count -ne $sourceSize.count -or $destSize.bytes -ne $sourceSize.bytes) { throw "Candidate size/count mismatch." }
    Write-Host "Reading candidate files back for byte-for-byte verification..."
    [void](Invoke-Rclone $newConfig @("check",$stage,$remote,"--download","--drive-root-folder-id",$newId))
    Write-Host "OAUTH_CANDIDATE_COPY_VERIFIED" -ForegroundColor Green
    Write-Host "CandidateFolderId: $newId"
    Write-Host "EncryptedFiles: $($destSize.count); Bytes: $($destSize.bytes); ActiveSets: $activeCount"
    Write-Host "Encrypted staging directory: $stage"
    Write-Host "Original vault and scheduled configuration retained. This is not a cutover."
} finally {
    foreach($n in $previous.Keys) { [Environment]::SetEnvironmentVariable($n,$previous[$n],"Process") }
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
