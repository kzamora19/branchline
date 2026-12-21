param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("sales", "ptg", "megaframe", "flyer")]
    [string[]] $Source,
    [Parameter(Mandatory = $true)]
    [string] $EncryptedOutputRoot,
    [Parameter(Mandatory = $true)]
    [string] $ChecksumHandoff,
    [Parameter(Mandatory = $true)]
    [string] $PrivateKeyFile,
    # Single source: explicit paths. Several sources: <OutputRoot>\restore-output-<source>
    # and <SupabaseRoot>\<source>, restored one at a time with one passphrase entry.
    [string] $OutputDirectory,
    [string] $SupabaseWorkdir,
    [string] $OutputRoot,
    [string] $SupabaseRoot
)
$ErrorActionPreference = "Stop"
$Source = @($Source | Select-Object -Unique)

if (-not (Test-Path -LiteralPath $EncryptedOutputRoot -PathType Container) -or
    -not (Test-Path -LiteralPath $ChecksumHandoff -PathType Leaf) -or
    -not (Test-Path -LiteralPath $PrivateKeyFile -PathType Leaf)) {
    throw "Required local restore input is missing."
}
$plans = foreach ($name in $Source) {
    if ($Source.Count -eq 1 -and $OutputDirectory -and $SupabaseWorkdir) {
        [pscustomobject]@{ Source = $name; Output = $OutputDirectory; Workdir = $SupabaseWorkdir }
    }
    elseif ($OutputRoot -and $SupabaseRoot) {
        [pscustomobject]@{ Source = $name; Output = (Join-Path $OutputRoot "restore-output-$name"); Workdir = (Join-Path $SupabaseRoot $name) }
    }
    else { throw "Give -OutputDirectory and -SupabaseWorkdir for one source, or -OutputRoot and -SupabaseRoot." }
}
foreach ($plan in $plans) {
    if (-not ((Test-Path -LiteralPath (Join-Path $plan.Workdir "supabase\config.toml") -PathType Leaf) -or
            (Test-Path -LiteralPath (Join-Path $plan.Workdir "supabase\config.jsonc") -PathType Leaf))) {
        throw "Local Supabase workdir for $($plan.Source) is missing its config."
    }
    if (Test-Path -LiteralPath (Join-Path $plan.Workdir "supabase\.temp\project-ref")) { throw "Linked Supabase workdirs are refused." }
    if (Test-Path -LiteralPath $plan.Output) { throw "Restore output for $($plan.Source) already exists; existing data will not be overwritten." }
}
foreach ($file in "backup-vault-restore-local.mjs", "backup-vault-restore-verify.mjs", "backup-vault-restore-preflight.mjs",
    "backup-vault-crypto.mjs", "backup-vault-run.mjs", "backup-vault-transport.mjs") {
    if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $file) -PathType Leaf)) { throw "Required local restore tool is missing." }
}

foreach ($volume in @($plans | ForEach-Object { [IO.Path]::GetPathRoot([IO.Path]::GetFullPath($_.Output)) } | Select-Object -Unique)) {
    if ($volume -notmatch "^[A-Za-z]:\\$") { throw "Restore output must be on a local drive-letter volume." }
    $bitlocker = & "$env:SystemRoot\System32\manage-bde.exe" -status $volume.Substring(0, 2) 2>&1 | Out-String
    $bitlockerExitCode = $LASTEXITCODE
    $percentageLine = [regex]::Match($bitlocker, "(?im)^\s*Percentage Encrypted\s*:\s*100(?:[.,]0+)?\s*%")
    $protectionLine = [regex]::Match($bitlocker, "(?im)^\s*Protection Status\s*:\s*(?:Protection\s+)?On\b")
    if ($bitlockerExitCode -ne 0 -or -not $percentageLine.Success -or -not $protectionLine.Success) {
        $reportedPercentage = ($bitlocker -split "\r?\n" | Where-Object { $_ -match "(?i)Percentage Encrypted" } | Select-Object -First 1)
        $reportedProtection = ($bitlocker -split "\r?\n" | Where-Object { $_ -match "(?i)Protection Status" } | Select-Object -First 1)
        if (-not $reportedPercentage) { $reportedPercentage = "Percentage Encrypted: not reported" }
        if (-not $reportedProtection) { $reportedProtection = "Protection Status: not reported" }
        Write-Error ("BitLocker status not accepted: " + $reportedPercentage.Trim() + "; " + $reportedProtection.Trim())
        throw "The restore output volume must report 100% encrypted with BitLocker Protection On."
    }
}

$runnerBin = Join-Path $env:LOCALAPPDATA "BranchlineBackupRunner\bin"
$postgresBin = Join-Path $env:ProgramFiles "PostgreSQL\17\bin"
$nodePath = Join-Path $runnerBin "node.exe"
$supabasePath = Join-Path $runnerBin "supabase.exe"
$psqlPath = Join-Path $postgresBin "psql.exe"
$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
$tarCommand = Get-Command tar.exe -ErrorAction SilentlyContinue
$supabaseCommand = Get-Command supabase.exe -ErrorAction SilentlyContinue
$psqlCommand = Get-Command psql.exe -ErrorAction SilentlyContinue
if (-not (Test-Path -LiteralPath $nodePath -PathType Leaf) -and $nodeCommand) { $nodePath = $nodeCommand.Source }
if (-not (Test-Path -LiteralPath $supabasePath -PathType Leaf) -and $supabaseCommand) { $supabasePath = $supabaseCommand.Source }
if (-not (Test-Path -LiteralPath $psqlPath -PathType Leaf) -and $psqlCommand) { $psqlPath = $psqlCommand.Source }
if (-not (Test-Path -LiteralPath $nodePath -PathType Leaf) -or
    -not (Test-Path -LiteralPath $supabasePath -PathType Leaf) -or
    -not $tarCommand -or
    -not (Test-Path -LiteralPath $psqlPath -PathType Leaf)) {
    throw "Node.js 22, tar.exe, Supabase CLI and psql are required on the isolated restore host."
}
if ((& $nodePath --version | Out-String).Trim() -notmatch "^v22\.") { throw "The isolated restore requires Node.js 22." }
if (((& $supabasePath --version) | Out-String).Trim() -ne "3.5.0") { throw "The isolated restore requires the reviewed Supabase CLI 3.5.0." }
if (((& $psqlPath --version) | Out-String) -notmatch "PostgreSQL\)\s+17\.") { throw "PostgreSQL 17 psql is required." }
$dockerCommand = Get-Command docker.exe -ErrorAction SilentlyContinue
$rancherDocker = Join-Path $env:LOCALAPPDATA "Programs\Rancher Desktop\resources\resources\win32\bin\docker.exe"
$dockerDirectory = if ($dockerCommand) { Split-Path -Parent $dockerCommand.Source } elseif (Test-Path -LiteralPath $rancherDocker) { Split-Path -Parent $rancherDocker } else { $null }

function Invoke-Quiet([scriptblock] $Command) {
    $previous = $ErrorActionPreference
    try { $ErrorActionPreference = "Continue"; & $Command *> $null; return $LASTEXITCODE }
    finally { $ErrorActionPreference = $previous }
}
function Test-StackRunning([string] $Workdir) {
    (Invoke-Quiet { & $supabasePath status --workdir $Workdir --output json }) -eq 0
}
function Assert-RestorePortsAvailable([string] $Workdir) {
    # Check configured TCP ports before starting a new disposable stack. Include
    # disabled services conservatively: a false positive is safer than stopping
    # another stack or starting a partial restore on overlapping ports.
    $config = @("config.toml", "config.jsonc") | ForEach-Object { Join-Path $Workdir "supabase\$_" } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (-not $config) { throw "Local Supabase configuration is missing." }
    $text = Get-Content -LiteralPath $config -Raw
    $matches = [regex]::Matches($text, '(?im)^\s*(?:"[a-z_]*port"|[a-z_]*port)\s*[:=]\s*(\d+)\s*(?:[,#]|$)')
    $ports = @($matches | ForEach-Object { [int]$_.Groups[1].Value } | Where-Object { $_ -gt 0 -and $_ -le 65535 } | Select-Object -Unique)
    if (-not $ports.Count) { throw "No local Supabase ports found; review the recovery configuration before starting." }
    $listening = @([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | ForEach-Object { $_.Port })
    $conflicts = @($ports | Where-Object { $_ -in $listening })
    if ($conflicts.Count) { throw ("LOCAL_RESTORE_PORT_CONFLICT: configured ports already in use: " + ($conflicts -join ", ") + ". Choose unused recovery ports; existing services were not stopped.") }
}
function Start-Stack([string] $Workdir) {
    if (Test-StackRunning $Workdir) { return $false }
    if (-not $dockerDirectory) { throw "Docker is required to start the disposable local Supabase stack." }
    Write-Host "Starting the disposable local stack in $Workdir ..."
    if ((Invoke-Quiet { & $supabasePath start --workdir $Workdir -x edge-runtime,vector }) -ne 0) { throw "LOCAL_SUPABASE_START_FAILED" }
    return $true
}
function Read-Report([string] $Path) {
    if (Test-Path -LiteralPath $Path -PathType Leaf) { Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json } else { $null }
}

$previousPath = $env:PATH
$previousSupabasePath = [Environment]::GetEnvironmentVariable("BRANCHLINE_LOCAL_SUPABASE_CLI", "Process")
$previousPassphrase = [Environment]::GetEnvironmentVariable("BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE_JSON", "Process")
$env:PATH = "$(Split-Path -Parent $nodePath);$(Split-Path -Parent $supabasePath);$(Split-Path -Parent $tarCommand.Source);$(Split-Path -Parent $psqlPath);$dockerDirectory;$previousPath"
$env:BRANCHLINE_LOCAL_SUPABASE_CLI = $supabasePath
$restoreScript = Join-Path $PSScriptRoot "backup-vault-restore-local.mjs"
$verifyScript = Join-Path $PSScriptRoot "backup-vault-restore-verify.mjs"
$pointer = [IntPtr]::Zero
$securePassphrase = $null
$summary = @()
try {
    # Detect conflicts before asking for the recovery key or starting anything.
    foreach ($plan in $plans) {
        if (-not (Test-StackRunning $plan.Workdir)) { Assert-RestorePortsAvailable $plan.Workdir }
    }
    # With one source and a running stack, refuse a busy or unreachable target before any prompt.
    if ($plans.Count -eq 1 -and (Test-StackRunning $plans[0].Workdir)) {
        & $nodePath $restoreScript --check-target $plans[0].Workdir $psqlPath
        if ($LASTEXITCODE -ne 0) { throw "The local Supabase target is unreachable or not fresh; nothing was decrypted or imported." }
    }
    Write-Host ("Sources: " + ($Source -join ", ") + ". Each is imported into its own fresh local Supabase stack only. Nothing is deployed and no hosted project is contacted. A failure may leave partial data in that disposable local stack.")
    $approval = Read-Host "Type RESTORE_TO_LOCAL_ONLY to continue"
    if ($approval -cne "RESTORE_TO_LOCAL_ONLY") { throw "Local restore was not approved." }
    Write-Host "The passphrase is the one you chose (twice, at least 20 characters) when this recovery key was created. Typing is hidden."
    $unlocked = $false
    for ($attempt = 1; $attempt -le 3 -and -not $unlocked; $attempt++) {
        if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $pointer = [IntPtr]::Zero }
        if ($null -ne $securePassphrase) { $securePassphrase.Dispose() }
        $securePassphrase = Read-Host "Private recovery key passphrase (attempt $attempt of 3)" -AsSecureString
        $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassphrase)
        $plainPassphrase = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
        $encodedPassphrase = ConvertTo-Json -InputObject $plainPassphrase -Compress
        Remove-Variable plainPassphrase
        [Environment]::SetEnvironmentVariable("BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE_JSON", $encodedPassphrase, "Process")
        $unlocked = (Invoke-Quiet { & $nodePath $restoreScript --check-key $PrivateKeyFile }) -eq 0
        [Environment]::SetEnvironmentVariable("BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE_JSON", $null, "Process")
        if (-not $unlocked) {
            $hint = if ($securePassphrase.Length -lt 20) { " It was $($securePassphrase.Length) characters; this key's passphrase is at least 20." } else { "" }
            Write-Warning "That passphrase did not unlock the key.$hint Check capitals, spaces, Caps Lock and keyboard layout."
        }
    }
    if (-not $unlocked) { throw "The private key was not unlocked; nothing was started, decrypted or imported." }
    Write-Host "Key unlocked."
    $ownerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value

    foreach ($plan in $plans) {
        $result = "failed"
        $started = $false
        try {
            $started = Start-Stack $plan.Workdir
            & $nodePath $restoreScript --check-target $plan.Workdir $psqlPath
            if ($LASTEXITCODE -ne 0) { throw "The local target for $($plan.Source) is unreachable or not fresh; nothing was decrypted or imported." }
            New-Item -ItemType Directory -Path $plan.Output | Out-Null
            & "$env:SystemRoot\System32\icacls.exe" $plan.Output /inheritance:r /grant:r `
                "*${ownerSid}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "Could not restrict restore output permissions." }
            Write-Host "Restoring $($plan.Source) ..."
            [Environment]::SetEnvironmentVariable("BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE_JSON", $encodedPassphrase, "Process")
            & $nodePath $restoreScript $plan.Source $EncryptedOutputRoot $ChecksumHandoff $PrivateKeyFile $plan.Output $plan.Workdir $psqlPath
            $restoreExitCode = $LASTEXITCODE
            [Environment]::SetEnvironmentVariable("BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE_JSON", $null, "Process")
            if ($restoreExitCode -ne 0) { throw "Local restore of $($plan.Source) failed; the reason is saved in restore-error.json." }
            Write-Host "Verifying $($plan.Source) ..."
            & $nodePath $verifyScript $plan.Output $plan.Workdir $supabasePath $psqlPath
            $result = if ($LASTEXITCODE -eq 0) { "verified" } else { "mismatch" }
        }
        catch { Write-Warning $_.Exception.Message }
        finally {
            [Environment]::SetEnvironmentVariable("BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE_JSON", $null, "Process")
            # Stop only stacks started by this invocation. A pre-existing stack
            # may contain development data and must remain running on failure.
            if ($plans.Count -gt 1 -and $started) {
                Invoke-Quiet { & $supabasePath stop --workdir $plan.Workdir } | Out-Null
            }
        }
        $verification = Read-Report (Join-Path $plan.Output "restore-verification.json")
        $failure = Read-Report (Join-Path $plan.Output "restore-error.json")
        $summary += [pscustomobject]@{
            Source = $plan.Source
            Result = $result
            Rows   = if ($verification) { $verification.summary.rowsCompared } else { $null }
            Status = if ($verification) { $verification.status } elseif ($failure) { $failure.error } else { $null }
        }
    }
}
finally {
    $env:PATH = $previousPath
    [Environment]::SetEnvironmentVariable("BRANCHLINE_LOCAL_SUPABASE_CLI", $previousSupabasePath, "Process")
    [Environment]::SetEnvironmentVariable("BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE_JSON", $previousPassphrase, "Process")
    Remove-Variable encodedPassphrase -ErrorAction SilentlyContinue
    Remove-Variable plainPassphrase -ErrorAction SilentlyContinue
    if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    if ($null -ne $securePassphrase) { $securePassphrase.Dispose() }
}
$summary | Format-Table -AutoSize | Out-String | Write-Host
if (@($summary | Where-Object { $_.Result -ne "verified" }).Count -gt 0) { throw "Not every local restore was verified; see the table above." }
Write-Host "LOCAL_RESTORE_VERIFIED"
