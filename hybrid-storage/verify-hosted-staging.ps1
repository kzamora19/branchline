# One-time owner-operated hosted readback. No source/production data or backup
# secret is touched. The Google credential is decrypted only in this process,
# sent over TLS to the approved isolated staging secret store, and removed after
# the read-only probe. Never pass a PAT as an argument or paste it into chat.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$ErrorCode = 'HOSTED_SETUP_FAILED'
$created = $false
$cleanupOk = $true
$passed = $false
$secretName = 'BRANCHLINE_HYBRID_STAGING_PROBE'
$projectName = 'Branchline Unified Integration Staging'
function Unprotect-Text([Security.SecureString]$Value) {
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}
try {
  $cfg = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'staging-probe.private.json') -Raw | ConvertFrom-Json
  if ($cfg.environment -ne 'staging' -or $cfg.supabaseStagingRef -cnotmatch '^[a-z0-9]{20}$') { throw 'Invalid staging configuration' }
  $ref = $cfg.supabaseStagingRef
  $base = "https://api.supabase.com/v1/projects/$ref"
  $url = "https://$ref.supabase.co"
  $endpoint = "$url/functions/v1/hybrid-storage-staging-probe"
  $dir = Join-Path $env:LOCALAPPDATA 'BranchlineHybridStorage\staging'
  $p = Get-ChildItem -LiteralPath $dir -Filter 'synthetic-probe-report-*.json' -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $p) { throw 'Local staging report missing' }
  $report = Get-Content -LiteralPath $p.FullName -Raw | ConvertFrom-Json
  if ($report.environment -ne 'staging' -or $report.applicationFoldersVerified -ne 7 -or $report.fixtures.Count -ne 7 -or $report.protectedRootsDenied -ne (1 + $cfg.backupFolderIds.Count) -or @($report.fixtures | Where-Object { -not ($_.uploadVerified -and $_.readbackVerified -and $_.replayVerified) }).Count -ne 0) { throw 'Local staging report invalid' }
  $credentialPath = Join-Path $dir 'oauth.dpapi'
  $googleSecure = ConvertTo-SecureString -String ([IO.File]::ReadAllText($credentialPath))
  try { $credential = (Unprotect-Text $googleSecure) | ConvertFrom-Json } finally { $googleSecure.Dispose() }
  if ($credential.enrolledScope -ne 'https://www.googleapis.com/auth/drive.file' -or $credential.expectedEmail -ne $cfg.expectedEmail -or -not $credential.clientId.StartsWith($cfg.projectNumber + '-')) { throw 'Staging credential mismatch' }
  Write-Host 'Create a project-scoped Supabase token for Branchline Unified Integration Staging only. Give Project settings: Read only; Edge function secrets: Read and write. Use a short expiration. Do not use a legacy full-account token.'
  $secure = Read-Host 'Paste the project-scoped Supabase token here (input hidden)' -AsSecureString
  try { $pat = Unprotect-Text $secure } finally { $secure.Dispose() }
  if ($pat -cnotmatch '^sbp_fc[A-Za-z0-9_-]+$') { $ErrorCode='HOSTED_SCOPED_PAT_REQUIRED'; throw 'Scoped token required' }
  $mgmtHeaders = @{Authorization = "Bearer $pat"}
  $ErrorCode = 'HOSTED_PROJECT_NOT_VERIFIED'
  $project = Invoke-RestMethod -Uri $base -Method Get -Headers $mgmtHeaders -MaximumRedirection 0 -TimeoutSec 30
  if ($project.id -cne $ref -or $project.name -cne $projectName -or $project.status -ne 'ACTIVE_HEALTHY') { throw 'Project mismatch' }
  $ErrorCode = 'HOSTED_SECRET_ALREADY_EXISTS_OR_ACCESS_DENIED'
  $secrets = @(Invoke-RestMethod -Uri "$base/secrets" -Method Get -Headers $mgmtHeaders -MaximumRedirection 0 -TimeoutSec 30)
  if (@($secrets | Where-Object { $_.name -ceq $secretName }).Count -ne 0) { throw 'Refusing secret overwrite' }
  $ErrorCode = 'HOSTED_ANONYMOUS_DENIAL_UNVERIFIED'
  $deniedAnonymous = $false
  try { [void](Invoke-RestMethod -Uri $endpoint -Method Post -MaximumRedirection 0 -TimeoutSec 30) }
  catch { if ($_.Exception.Response.StatusCode.value__ -eq 401) { $deniedAnonymous = $true } }
  if (-not $deniedAnonymous) { throw 'Anonymous denial not verified' }
  # The secret never goes into command arguments or a temporary plaintext file.
  $random = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($random) } finally { $rng.Dispose() }
  $operatorKey = [BitConverter]::ToString($random).Replace('-','').ToLowerInvariant()
  [Array]::Clear($random, 0, $random.Length)
  $envelope = @{
    expectedStagingUrl=$url; credential=$credential;
    config=@{environment='staging';expectedEmail=$cfg.expectedEmail;myDriveRootId=$cfg.myDriveRootId;rootId=$report.rootId;productionRootId=$cfg.productionRootId;backupFolderIds=@($cfg.backupFolderIds);fixtures=@($report.fixtures)};
    operator=@{key=$operatorKey;expiresAt=[DateTimeOffset]::UtcNow.AddMinutes(20).ToUnixTimeMilliseconds()}
  }
  $ErrorCode = 'HOSTED_SECRET_PROVISION_FAILED'
  $secretBody = ConvertTo-Json -InputObject @(@{name=$secretName;value=(ConvertTo-Json -InputObject $envelope -Depth 12 -Compress)}) -Depth 4 -Compress
  try { [void](Invoke-RestMethod -Uri "$base/secrets" -Method Post -Headers $mgmtHeaders -ContentType 'application/json' -Body $secretBody -MaximumRedirection 0 -TimeoutSec 30) }
  catch { $ErrorCode='HOSTED_SECRET_CREATION_UNCERTAIN_CHECK_STAGING_ONLY'; throw 'Secret create not confirmed' }
  $created = $true
  Write-Host 'Temporary staging secret installed; verifying hosted readback. This may take one or two minutes.'
  $ErrorCode = 'HOSTED_STAGING_READBACK_FAILED'
  # Give the hosted runtime a short bounded propagation window. Only retry
  # authorization failure (the secret may not yet be visible), never replay a
  # potentially running expensive probe on timeout or server errors.
  for ($attempt=0; $attempt -lt 6; $attempt++) {
    try {
      $response = Invoke-RestMethod -Uri $endpoint -Method Post -Headers @{Authorization="Bearer $operatorKey"} -MaximumRedirection 0 -TimeoutSec 180
      break
    } catch {
      $status = $_.Exception.Response.StatusCode.value__
      if ($status -ne 401 -or $attempt -eq 5) { if ($status -ge 100 -and $status -le 599) { Write-Host "HOSTED_HTTP_STATUS: $status" }; throw 'Hosted request failed' }
      Start-Sleep -Seconds 5
    }
  }
  if ($response.result -ne 'HOSTED_STAGING_READBACK_PASSED' -or $response.fixturesVerified -ne 7 -or $response.bytesVerified -ne 603 -or $response.protectedRootsDenied -ne $report.protectedRootsDenied) { throw 'Hosted report mismatch' }
  $passed = $true
} catch {
  # Deliberately do not print exception bodies, headers, tokens or configuration.
  Write-Host $ErrorCode
} finally {
  if ($created) {
    try {
      $names = ConvertTo-Json -InputObject @($secretName) -Compress
      [void](Invoke-RestMethod -Uri "$base/secrets" -Method Delete -Headers $mgmtHeaders -ContentType 'application/json' -Body $names -MaximumRedirection 0 -TimeoutSec 30)
      $after = @(Invoke-RestMethod -Uri "$base/secrets" -Method Get -Headers $mgmtHeaders -MaximumRedirection 0 -TimeoutSec 30)
      if (@($after | Where-Object { $_.name -ceq $secretName }).Count -ne 0) { throw 'Secret still present' }
      Write-Host 'TEMPORARY_STAGING_SECRET_REMOVED'
    } catch { $cleanupOk=$false; Write-Host 'HOSTED_STAGING_SECRET_CLEANUP_REQUIRED' }
  }
  $pat=$null; $credential=$null; $envelope=$null; $secretBody=$null; $operatorKey=$null; $mgmtHeaders=$null
}
if ($passed -and $cleanupOk) {
  $safe = [ordered]@{result='HOSTED_STAGING_PROBE_PASSED';anonymousDenied=$true;fixturesVerified=7;bytesVerified=603;protectedRootsDenied=$response.protectedRootsDenied;temporarySecretRemoved=$true;verifiedAt=[DateTimeOffset]::UtcNow.ToString('o')}
  $stamp = [DateTimeOffset]::UtcNow.ToString('yyyyMMdd-HHmmss')
  $safe | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dir "hosted-probe-report-$stamp.json") -Encoding UTF8
  Write-Host "HOSTED_STAGING_PROBE_PASSED: 7/7 synthetic fixtures; 603 bytes; $($response.protectedRootsDenied) protected roots denied; temporary secret removed."
} else { exit 1 }
