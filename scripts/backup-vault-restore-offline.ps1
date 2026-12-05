param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("sales", "ptg", "megaframe", "flyer")]
    [string] $Source,
    [Parameter(Mandatory = $true)]
    [string] $EncryptedSetDirectory,
    [Parameter(Mandatory = $true)]
    [string] $ChecksumHandoff,
    [Parameter(Mandatory = $true)]
    [string] $PrivateKeyFile,
    [Parameter(Mandatory = $true)]
    [string] $OutputDirectory
)
$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $EncryptedSetDirectory -PathType Container) -or
    -not (Test-Path -LiteralPath $ChecksumHandoff -PathType Leaf) -or
    -not (Test-Path -LiteralPath $PrivateKeyFile -PathType Leaf)) {
    throw "Required offline restore input is missing."
}
foreach ($file in @(
    (Join-Path $PSScriptRoot "backup-vault-restore-preflight.mjs"),
    (Join-Path $PSScriptRoot "backup-vault-crypto.mjs"),
    (Join-Path $PSScriptRoot "backup-vault-run.mjs"),
    (Join-Path $PSScriptRoot "backup-vault-transport.mjs")
)) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required offline restore tool is missing." }
}
if (-not (Test-Path -LiteralPath $OutputDirectory -PathType Container)) {
    if (Test-Path -LiteralPath $OutputDirectory) { throw "Restore output path is not a directory." }
} else {
    throw "Choose a new, empty restore output directory; existing data will not be overwritten."
}

$volume = [IO.Path]::GetPathRoot([IO.Path]::GetFullPath($OutputDirectory))
if ($volume -notmatch "^[A-Za-z]:\\$") { throw "Restore output must be on a local drive-letter volume." }
$volume = $volume.Substring(0, 2)
$bitlocker = & "$env:SystemRoot\System32\manage-bde.exe" -status $volume 2>&1 | Out-String
if ($LASTEXITCODE -ne 0 -or
    $bitlocker -notmatch "(?im)^\s*Percentage Encrypted:\s*100(?:\.0+)?%" -or
    $bitlocker -notmatch "(?im)^\s*Protection Status:\s*Protection On\s*$") {
    throw "The restore output volume must report 100% encrypted with BitLocker Protection On."
}

$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
$tarCommand = Get-Command tar.exe -ErrorAction SilentlyContinue
if (-not $nodeCommand -or -not $tarCommand) { throw "Node.js 22 and tar.exe are required on the offline restore host." }
$nodeVersion = (& $nodeCommand.Source --version | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch "^v22\.") { throw "The offline restore requires Node.js 22." }
$env:PATH = "$(Split-Path -Parent $tarCommand.Source);$env:PATH"

New-Item -ItemType Directory -Path $OutputDirectory | Out-Null
$ownerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$aclOutput = & "$env:SystemRoot\System32\icacls.exe" $OutputDirectory /inheritance:r /grant:r `
    "*${ownerSid}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" 2>&1
if ($LASTEXITCODE -ne 0) { throw "Could not restrict restore output permissions." }

Write-Host "Offline preflight only: this decrypts and verifies the full set. It does not import SQL, restore Storage, or connect to Supabase."
$securePassphrase = Read-Host "Private recovery key passphrase (entered locally; leave blank only if the key is unencrypted)" -AsSecureString
$pointer = [IntPtr]::Zero
$previousPassphrase = [Environment]::GetEnvironmentVariable("BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE", "Process")
try {
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassphrase)
    $plainPassphrase = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    [Environment]::SetEnvironmentVariable("BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE", $plainPassphrase, "Process")
    $script = Join-Path $PSScriptRoot "backup-vault-restore-preflight.mjs"
    & $nodeCommand.Source $script $Source $EncryptedSetDirectory $ChecksumHandoff $PrivateKeyFile $OutputDirectory
    if ($LASTEXITCODE -ne 0) { throw "Offline restore preflight failed with exit code $LASTEXITCODE." }
}
finally {
    [Environment]::SetEnvironmentVariable("BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE", $previousPassphrase, "Process")
    Remove-Variable plainPassphrase -ErrorAction SilentlyContinue
    if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    if ($null -ne $securePassphrase) { $securePassphrase.Dispose() }
}
