param(
    [string[]] $ManifestSha256
)
# Download and verify four encrypted full sets on the enrolled protected PC.
# No production capture, decryption, restore, remote mutation, or task change.
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0
$task = Get-ScheduledTask -TaskPath "\Branchline\" -TaskName "Branchline Backup Vault"
if ($task.Actions.Count -ne 1 -or $task.Actions[0].Arguments -notmatch '-File\s+"([^"]+)"') { throw "Runner path not found." }
$root = Split-Path -Parent (Split-Path -Parent $Matches[1])
if ($root -notmatch '^C:\\') { throw "Runner must be on protected C: volume." }
$status = (& "$env:SystemRoot\System32\manage-bde.exe" -status C: | Out-String)
if ($LASTEXITCODE -ne 0 -or $status -notmatch '(?im)^\s*Percentage Encrypted:\s*100(\.0+)?%' -or $status -notmatch '(?im)^\s*Protection Status:\s*Protection On\s*$') { throw "BitLocker must be fully encrypted with Protection On." }
$node = Join-Path $root "bin\node.exe"
$module = Join-Path $root "scripts\backup-vault-drive.mjs"
$ledgerPath = Join-Path $root "logs\drive-ledger.json"
$groups = @("sales","ptg","megaframe","flyer")
$names = @("PATH","RCLONE_CONFIG","RCLONE_CONFIG_PASS","RCLONE_ASK_PASSWORD","BRANCHLINE_DRIVE_LEDGER","BRANCHLINE_BACKUP_ENABLE")
$previous = @{}
foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name,"Process") }
$mutex = New-Object Threading.Mutex($false,"Global\BranchlineBackupVaultRunner")
$locked = $false
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw "Runner is busy; no download started." }
    $config = Get-Content (Join-Path $root "config\runner.json") -Raw | ConvertFrom-Json
    $ledger = Get-Content $ledgerPath -Raw | ConvertFrom-Json
    if (-not $ManifestSha256) {
        $run = Get-Content (Join-Path $root "logs\last-run.json") -Raw | ConvertFrom-Json
        if ($run.kind -ne "manual" -or $run.outcome -ne "succeeded" -or $run.captureKind -ne "full" -or @($run.results).Count -ne 4) { throw "Last run is not a successful four-project manual full backup; specify the four trusted manifest hashes." }
        $ManifestSha256 = @($run.results | ForEach-Object { $_.manifestSha256 })
    }
    if (@($ManifestSha256).Count -ne 4 -or @($ManifestSha256 | Select-Object -Unique).Count -ne 4) { throw "Exactly four distinct manifest hashes required." }
    $selected = @(
        foreach ($sha in $ManifestSha256) {
            if ($sha -cnotmatch '^[a-f0-9]{64}$') { throw "Invalid manifest hash." }
            $property = $ledger.sets.PSObject.Properties[$sha]
            if (-not $property) { throw "Manifest not in local Drive ledger." }
            $s = $property.Value
            if ($s.captureKind -ne "full" -or $s.recipientKeySha256 -ne $config.fingerprint -or $s.PSObject.Properties["removedAt"] -and $s.removedAt -or $s.verification -notin @("checksum_verified","restore_verified")) { throw "Manifest is not an eligible current-key full set." }
            [pscustomobject]@{ Sha=$sha; Group=$s.group; Bytes=$s.bytes }
        }
    )
    if (@($selected.Group | Select-Object -Unique).Count -ne 4 -or @($selected | Where-Object { $_.Group -notin $groups }).Count -gt 0) { throw "One full set from each project is required." }
    $bytes = ($selected | Measure-Object -Property Bytes -Sum).Sum
    if ((Get-PSDrive C).Free -lt ($bytes + 1GB)) { throw "Insufficient protected free space." }
    $destination = Join-Path $root ("work\drive-restore-" + [guid]::NewGuid().ToString("N"))
    $secure = ConvertTo-SecureString (Get-Content (Join-Path $root "secrets\BRANCHLINE_DRIVE_CONFIG_PASS.dpapi") -Raw)
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $env:RCLONE_CONFIG_PASS = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); $secure.Dispose() }
    $env:PATH = "$(Join-Path $root 'bin');$env:PATH"
    $env:RCLONE_CONFIG = Join-Path $root "config\rclone.conf"
    $env:RCLONE_ASK_PASSWORD = "false"
    $env:BRANCHLINE_DRIVE_LEDGER = $ledgerPath
    $env:BRANCHLINE_BACKUP_ENABLE = "OWNER_APPROVED_PRIVATE_RUNNER"
    $records = @()
    foreach ($s in $selected) {
        & $node $module fetch $s.Sha $destination | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Encrypted download verification failed for $($s.Group)." }
        $h = Get-Content (Join-Path $destination ("branchline-manifest-checksums-drive-" + $s.Group + ".json")) -Raw | ConvertFrom-Json
        if ($h.keyFingerprint -ne $config.fingerprint -or @($h.records).Count -ne 1 -or $h.records[0].manifestSha256 -ne $s.Sha -or $h.records[0].source -ne $s.Group) { throw "Verified handoff does not match selected set." }
        $records += $h.records[0]
        Write-Host "$($s.Group): encrypted SHA-256 verification passed."
    }
    $handoff = Join-Path $destination "branchline-manifest-checksums.json"
    $merged = @{format="branchline-backup-vault-manifest-checksums-v1";generatedAt=(Get-Date).ToUniversalTime().ToString("o");keyFingerprint=$config.fingerprint;origin="google-drive";records=$records}
    $merged | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $handoff -Encoding UTF8
    Write-Host "DRIVE_RESTORE_INPUTS_READY"
    Write-Host "EncryptedOutputRoot: $destination"
    Write-Host "ChecksumHandoff: $handoff"
    Write-Host "No restore was performed. Keep the offline recovery key and passphrase private."
}
finally {
    foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name,$previous[$name],"Process") }
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
