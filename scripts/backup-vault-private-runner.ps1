$ErrorActionPreference = "Stop"

$runnerRoot = Split-Path -Parent $PSScriptRoot
$runnerBin = Join-Path $runnerRoot "bin"
$node = Join-Path $runnerBin "node.exe"
$work = Join-Path $runnerRoot "work"
$output = Join-Path $runnerRoot "encrypted-output"
$publicKey = Join-Path $runnerRoot "recovery-public.pem"
$captureScript = Join-Path $PSScriptRoot "backup-vault-run.mjs"
$postgresBin = "C:\Program Files\PostgreSQL\17\bin"
$sources = [ordered]@{
    SALES = "Sales Tracker (Ken's Project)"
    PTG = "First Megasaver PTG"
    MEGAFRAME = "MegaFrame Studio"
    FLYER = "Flyer Studio"
}
$requiredSecrets = @(
    "SUPABASE_ACCESS_TOKEN",
    "BRANCHLINE_BACKUP_VAULT_DB_URL",
    "BRANCHLINE_BACKUP_VAULT_STORAGE_KEY",
    "BRANCHLINE_SOURCE_SALES_DB_URL",
    "BRANCHLINE_SOURCE_SALES_STORAGE_KEY",
    "BRANCHLINE_SOURCE_PTG_DB_URL",
    "BRANCHLINE_SOURCE_PTG_STORAGE_KEY",
    "BRANCHLINE_SOURCE_MEGAFRAME_DB_URL",
    "BRANCHLINE_SOURCE_MEGAFRAME_STORAGE_KEY",
    "BRANCHLINE_SOURCE_FLYER_DB_URL",
    "BRANCHLINE_SOURCE_FLYER_STORAGE_KEY"
) + @($sources.Keys | ForEach-Object { "BRANCHLINE_SOURCE_${_}_ACCESS_TOKEN" })
$runnerDrive = [IO.Path]::GetPathRoot($runnerRoot)
if ($runnerDrive -cne "C:\") {
    throw "The private runner must stay on the C: volume checked by the BitLocker gate."
}

function Set-SecretEnvironmentVariable {
    param([string] $Name, [string] $Prompt)

    $secureValue = Read-Host -Prompt $Prompt -AsSecureString
    $pointer = [IntPtr]::Zero
    try {
        $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureValue)
        $plainValue = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
        [Environment]::SetEnvironmentVariable($Name, $plainValue, "Process")
        Remove-Variable plainValue -ErrorAction SilentlyContinue
    }
    finally {
        if ($pointer -ne [IntPtr]::Zero) {
            [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
        }
        if ($null -ne $secureValue) {
            $secureValue.Dispose()
        }
    }
}

$statusText = (& "$env:SystemRoot\System32\manage-bde.exe" -status C: 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0) {
    throw "Cannot verify BitLocker status. Run this script from an elevated PowerShell after encryption completes."
}
$encryptedMatch = [regex]::Match($statusText, "(?im)^\s*Percentage Encrypted:\s*([0-9]+(?:\.[0-9]+)?)%")
$protectionMatch = [regex]::Match($statusText, "(?im)^\s*Protection Status:\s*(Protection On)")
if (-not $encryptedMatch.Success -or [double]$encryptedMatch.Groups[1].Value -ne 100 -or -not $protectionMatch.Success) {
    throw "BitLocker must report 100% encrypted and Protection On. No credentials were requested and no backup was started."
}
if (-not (Test-Path -LiteralPath $node -PathType Leaf) -or
    -not (Test-Path -LiteralPath (Join-Path $runnerBin "supabase.exe") -PathType Leaf) -or
    -not (Test-Path -LiteralPath $publicKey -PathType Leaf) -or
    -not (Test-Path -LiteralPath $captureScript -PathType Leaf)) {
    throw "Private runner tools or the public recovery key are missing."
}
if (-not (Test-Path -LiteralPath $postgresBin -PathType Container)) {
    throw "PostgreSQL 17 command-line tools were not found."
}

$env:PATH = "$runnerBin;$postgresBin;$env:SystemRoot\System32;$env:PATH"
$nodeVersion = (& $node --version | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch "^v22\.") {
    throw "The private runner requires Node 22."
}
$cliVersion = (& (Join-Path $runnerBin "supabase.exe") --version | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $cliVersion -ne "3.5.0") {
    throw "The private runner requires the reviewed Supabase CLI 3.5.0."
}
foreach ($tool in @("psql.exe", "pg_dump.exe")) {
    $toolPath = Join-Path $postgresBin $tool
    $toolVersion = (& $toolPath --version | Out-String).Trim()
    $majorMatch = [regex]::Match($toolVersion, "PostgreSQL\)\s+([0-9]+)\.")
    if ($LASTEXITCODE -ne 0 -or -not $majorMatch.Success -or [int]$majorMatch.Groups[1].Value -lt 17) {
        throw "Required version check failed for $tool."
    }
}
$tarVersion = (& "$env:SystemRoot\System32\tar.exe" --version | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $tarVersion -notmatch "^(bsdtar|tar)\s") {
    throw "Required version check failed for tar.exe."
}

$windowApproval = Read-Host "After pausing schema changes and Storage uploads, type CAPTURE_WINDOW_APPROVED to authorize this capture window"
if ($windowApproval -cne "CAPTURE_WINDOW_APPROVED") {
    throw "Capture window was not approved. No credentials were requested and no backup was started."
}
$approvedFingerprint = Read-Host "Enter the approved public-key SHA-256 fingerprint from the offline recovery record"
if ($approvedFingerprint -notmatch "^[a-f0-9]{64}$") {
    throw "Invalid approved public-key fingerprint."
}

try {
    New-Item -ItemType Directory -Path $work, $output -Force | Out-Null
    $env:BRANCHLINE_BACKUP_WORK_DIR = $work
    $env:BRANCHLINE_BACKUP_OUTPUT_DIR = $output
    $env:BRANCHLINE_BACKUP_PUBLIC_KEY_FILE = $publicKey
    $env:BRANCHLINE_BACKUP_PUBLIC_KEY_SHA256 = $approvedFingerprint
    $env:BRANCHLINE_BACKUP_ENABLE = "OWNER_APPROVED_PRIVATE_RUNNER"

    foreach ($source in $sources.Keys) {
        Set-SecretEnvironmentVariable "BRANCHLINE_SOURCE_${source}_ACCESS_TOKEN" "$($sources[$source]) scoped Supabase access token"
    }
    Set-SecretEnvironmentVariable "BRANCHLINE_BACKUP_VAULT_DB_URL" "Backup Vault session-pooler database URL"
    Set-SecretEnvironmentVariable "BRANCHLINE_BACKUP_VAULT_STORAGE_KEY" "Backup Vault server-only Storage key"
    foreach ($source in @("SALES", "PTG", "MEGAFRAME", "FLYER")) {
        Set-SecretEnvironmentVariable "BRANCHLINE_SOURCE_${source}_DB_URL" "$source session-pooler database URL"
        Set-SecretEnvironmentVariable "BRANCHLINE_SOURCE_${source}_STORAGE_KEY" "$source server-only Storage key"
    }

    & $node $captureScript all
    if ($LASTEXITCODE -ne 0) {
        throw "Backup runner failed with exit code $LASTEXITCODE."
    }
}
finally {
    foreach ($name in $requiredSecrets) {
        [Environment]::SetEnvironmentVariable($name, $null, "Process")
    }
    foreach ($name in @(
        "BRANCHLINE_BACKUP_WORK_DIR",
        "BRANCHLINE_BACKUP_OUTPUT_DIR",
        "BRANCHLINE_BACKUP_PUBLIC_KEY_FILE",
        "BRANCHLINE_BACKUP_PUBLIC_KEY_SHA256",
        "BRANCHLINE_BACKUP_ENABLE"
    )) {
        [Environment]::SetEnvironmentVariable($name, $null, "Process")
    }
}
