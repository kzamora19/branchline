# One-time staging-only acceptance. Prompts are hidden; no secrets enter chat,
# command arguments, console output, GitHub, or a plaintext local file.
param([switch]$TemporaryTestAccounts)
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
$secretName='BRANCHLINE_HYBRID_STAGING_ACCEPTANCE'; $runtimeRole='branchline_storage_runtime_staging'
$errorCode='ACCEPTANCE_SETUP_FAILED'; $runtimeTouched=$false; $secretTouched=$false; $passed=$false; $cleanupOk=$true
$sessions=@(); $counts=@(); $operatorKey=$null; $pat=$null; $dbPassword=$null; $credential=$null; $envelope=$null
$tempAttempts=@();$stagingSecret=$null;$temporaryRun=$null;$tempDisabled=0
function Reveal([Security.SecureString]$value){$ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($value);try{[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)}finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)}}
function Random-Hex { $bytes=New-Object byte[] 32; $rng=[Security.Cryptography.RandomNumberGenerator]::Create();try{$rng.GetBytes($bytes);[BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()}finally{$rng.Dispose();[Array]::Clear($bytes,0,$bytes.Length)} }
function Scram-Verifier([string]$password){
  $salt=New-Object byte[] 16; $rng=[Security.Cryptography.RandomNumberGenerator]::Create();try{$rng.GetBytes($salt)}finally{$rng.Dispose()}
  $pbkdf=New-Object Security.Cryptography.Rfc2898DeriveBytes($password,$salt,4096,[Security.Cryptography.HashAlgorithmName]::SHA256)
  try{$salted=$pbkdf.GetBytes(32)}finally{$pbkdf.Dispose()}
  $h=New-Object Security.Cryptography.HMACSHA256(,$salted);$sha=[Security.Cryptography.SHA256]::Create()
  try{$client=$h.ComputeHash([Text.Encoding]::ASCII.GetBytes('Client Key'));$stored=$sha.ComputeHash($client);$server=$h.ComputeHash([Text.Encoding]::ASCII.GetBytes('Server Key'));
    return ('SCRAM-SHA-256$4096:'+[Convert]::ToBase64String($salt)+'$'+[Convert]::ToBase64String($stored)+':'+[Convert]::ToBase64String($server))
  }finally{$h.Dispose();$sha.Dispose();[Array]::Clear($salted,0,$salted.Length)}
}
function Sql([string]$query,[bool]$readOnly=$true){
  $response=Invoke-RestMethod -Uri "$base/database/query" -Method Post -Headers $mgmt -ContentType 'application/json' -Body (ConvertTo-Json -InputObject @{query=$query;read_only=$readOnly} -Compress) -MaximumRedirection 0 -TimeoutSec 30
  # Windows PowerShell's Invoke-RestMethod can emit an entire JSON array as a
  # single pipeline object. Explicitly enumerate rows so 3 rows count as 3,
  # rather than one nested array. Handle a documented object response too.
  if($null -eq $response){return}
  if($response -is [System.Array]){foreach($row in $response){$row};return}
  foreach($field in @('result','rows','data')){
    if($response.PSObject.Properties[$field] -and $response.$field -is [System.Array]){foreach($row in $response.$field){$row};return}
  }
  $response
}
function Ptg([hashtable]$body,$session=$null){
  $headers=@{apikey=$publicKey;Origin='http://127.0.0.1:43187'}
  if($session){$headers.Authorization="Bearer $($session.authSession.accessToken)";$headers['x-ptg-session-id']=$session.appSessionId}
  Invoke-RestMethod -Uri "$url/functions/v1/ptg-auth" -Method Post -Headers $headers -ContentType 'application/json' -Body (ConvertTo-Json -InputObject $body -Compress) -MaximumRedirection 0 -TimeoutSec 30
}
function AuthAdmin([string]$suffix,[string]$method,$body=$null){
  if($url -cne 'https://rlfdvmiqkbitetatxkju.supabase.co' -or $stagingSecret -cnotmatch '^sb_secret_[A-Za-z0-9_-]+$' -or $suffix -cnotmatch '^/users(?:/[0-9a-f-]{36})?$' -or $method -notin @('Post','Get','Put')){throw 'Invalid temporary Auth operation'}
  # This is a local non-browser administrative client. Windows PowerShell 5.1's
  # default Mozilla-based User-Agent can be mistaken for a browser, where
  # Supabase correctly denies secret API keys. Identify the actual client.
  $args=@{Uri="$url/auth/v1/admin$suffix";Method=$method;Headers=@{apikey=$stagingSecret};UserAgent='BranchlineHybridStorage-StagingAcceptance/1.0';MaximumRedirection=0;TimeoutSec=30}
  if($null -ne $body){$args.ContentType='application/json';$args.Body=ConvertTo-Json -InputObject $body -Depth 5 -Compress}
  try{Invoke-RestMethod @args}catch{
    if($_.Exception.Response.StatusCode.value__ -eq 401){Write-Host 'STAGING_AUTH_ADMIN_KEY_REJECTED: confirm the key belongs to the exact staging project and is active.'}
    throw
  }
}
function Acceptance($session,[string]$phase){
  $headers=@{apikey=$publicKey;Authorization="Bearer $($session.authSession.accessToken)";'x-ptg-session-id'=$session.appSessionId;'x-branchline-acceptance-key'=$operatorKey}
  Invoke-RestMethod -Uri $endpoint -Method Post -Headers $headers -ContentType 'application/json' -Body (ConvertTo-Json -InputObject @{phase=$phase} -Compress) -MaximumRedirection 0 -TimeoutSec 150
}
function Check($session,[string]$phase){
  $r=Acceptance $session $phase
  if($r.result -ne 'STAGING_ACCEPTANCE_PASSED' -or $r.phase -ne $phase -or $r.role -ne $session.account.role -or $r.scopeOrdinal -notin @(1,2,3)){throw 'Acceptance response mismatch'}
  return $r
}
function Google([string]$path,[string]$method='Get',$body=$null){
  if($path -notmatch '^/drive/v3/[A-Za-z0-9_/?=&(),.-]+$'){throw 'Google path not allowed'}
  $args=@{Uri="https://www.googleapis.com$path";Method=$method;Headers=@{Authorization="Bearer $driveToken"};MaximumRedirection=0;TimeoutSec=30}
  if($null -ne $body){$args.ContentType='application/json';$args.Body=ConvertTo-Json -InputObject $body -Depth 5 -Compress}
  Invoke-RestMethod @args
}
function PrivateFolder([string]$id,[string]$parent){
  if($id -cnotmatch '^[A-Za-z0-9_-]{8,200}$' -or $parent -cnotmatch '^[A-Za-z0-9_-]{8,200}$'){throw 'Invalid folder ID'}
  $item=Google "/drive/v3/files/${id}?fields=id,mimeType,parents,trashed,shared,owners(permissionId),driveId"
  $perms=Google "/drive/v3/files/$id/permissions?fields=nextPageToken,permissions(id,type,role,deleted)&pageSize=100"
  if($item.id -cne $id -or $item.mimeType -ne 'application/vnd.google-apps.folder' -or $item.trashed -ne $false -or $item.shared -ne $false -or $item.driveId -or @($item.parents).Count -ne 1 -or $item.parents[0] -cne $parent -or @($item.owners).Count -ne 1 -or $item.owners[0].permissionId -cne $credential.ownerPermissionId -or $perms.nextPageToken -or @($perms.permissions).Count -ne 1 -or $perms.permissions[0].id -cne $credential.ownerPermissionId -or $perms.permissions[0].type -ne 'user' -or $perms.permissions[0].role -ne 'owner' -or $perms.permissions[0].deleted -eq $true){throw 'Folder visibility or ancestry invalid'}
}
try {
  $cfg=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'staging-probe.private.json') -Raw | ConvertFrom-Json
  $publicKey=(Get-Content -LiteralPath (Join-Path $PSScriptRoot 'staging-acceptance-public.private.json') -Raw | ConvertFrom-Json).publishableKey
  if($cfg.environment -ne 'staging' -or $cfg.supabaseStagingRef -cne 'rlfdvmiqkbitetatxkju' -or $publicKey -cnotmatch '^sb_publishable_[A-Za-z0-9_-]+$'){throw 'Staging configuration invalid'}
  $ref=$cfg.supabaseStagingRef; $base="https://api.supabase.com/v1/projects/$ref";$url="https://$ref.supabase.co";$endpoint="$url/functions/v1/hybrid-storage-staging-acceptance"
  $dir=Join-Path $env:LOCALAPPDATA 'BranchlineHybridStorage\staging'
  $latest=Get-ChildItem -LiteralPath $dir -Filter 'synthetic-probe-report-*.json' -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if(-not $latest){throw 'Prior local Drive evidence missing'}
  $report=Get-Content -LiteralPath $latest.FullName -Raw | ConvertFrom-Json
  if($report.environment -ne 'staging' -or $report.applicationFoldersVerified -ne 7 -or $report.protectedRootsDenied -ne (1+$cfg.backupFolderIds.Count) -or $report.rootId -ceq $cfg.productionRootId -or $report.rootId -cin @($cfg.backupFolderIds)){throw 'Staging Drive evidence invalid'}
  $googleSecure=ConvertTo-SecureString -String ([IO.File]::ReadAllText((Join-Path $dir 'oauth.dpapi')))
  try{$credential=(Reveal $googleSecure)|ConvertFrom-Json}finally{$googleSecure.Dispose()}
  if($credential.enrolledScope -ne 'https://www.googleapis.com/auth/drive.file' -or $credential.expectedEmail -ne $cfg.expectedEmail -or -not $credential.clientId.StartsWith($cfg.projectNumber+'-')){throw 'Staging credential mismatch'}
  Write-Host 'Use a short-lived scoped token for Branchline Unified Integration Staging only: Project settings Read; Database Read and write; Edge function secrets Read and write.'
  $secure=Read-Host 'Staging-only Supabase token (hidden)' -AsSecureString;try{$pat=Reveal $secure}finally{$secure.Dispose()}
  if($pat -cnotmatch '^sbp_fc[A-Za-z0-9_-]+$'){throw 'Scoped PAT required'}
  $mgmt=@{Authorization="Bearer $pat"}
  $errorCode='ACCEPTANCE_PROJECT_NOT_VERIFIED';$project=Invoke-RestMethod -Uri $base -Method Get -Headers $mgmt -MaximumRedirection 0 -TimeoutSec 30
  if($project.id -cne $ref -or $project.name -cne 'Branchline Unified Integration Staging' -or $project.status -ne 'ACTIVE_HEALTHY'){throw 'Project mismatch'}
  $errorCode='ACCEPTANCE_SECRET_PRECHECK_FAILED';$secrets=@(Invoke-RestMethod -Uri "$base/secrets" -Method Get -Headers $mgmt -MaximumRedirection 0 -TimeoutSec 30)
  if(@($secrets|Where-Object {$_.name -ceq $secretName}).Count -ne 0){throw 'Existing secret; cleanup required'}
  $errorCode='ACCEPTANCE_DORMANT_ROLE_PRECHECK_FAILED'
  $role=@(Sql "select rolcanlogin,rolinherit,rolsuper,rolbypassrls,rolconnlimit from pg_roles where rolname='$runtimeRole'")
  if($role.Count -ne 1 -or $role[0].rolcanlogin -ne $false -or $role[0].rolinherit -ne $false -or $role[0].rolsuper -ne $false -or $role[0].rolbypassrls -ne $false -or $role[0].rolconnlimit -ne 2){throw 'Runtime role unsafe'}
  $errorCode='ACCEPTANCE_ANONYMOUS_DENIAL_PRECHECK_FAILED'
  $anonymous=$false;try{[void](Invoke-RestMethod -Uri $endpoint -Method Post -Headers @{apikey=$publicKey} -MaximumRedirection 0 -TimeoutSec 30)}catch{if($_.Exception.Response.StatusCode.value__ -eq 401){$anonymous=$true}}
  if(-not $anonymous){throw 'Disabled endpoint not verified'}
  Write-Host 'DORMANT_RUNTIME_AND_ANONYMOUS_DENIAL_VERIFIED'
  $errorCode='ACCEPTANCE_SYNTHETIC_SCOPES_PRECHECK_FAILED'
  $scopes=@(Sql "select id::text as scope_id from branchline_files.scopes where app='branchline' and authority_realm='ptg-staging-acceptance-v1' order by access_scope,subject_key")
  if($scopes.Count -ne 3 -or @($scopes|Where-Object{$_.scope_id -cnotmatch '^[0-9a-f-]{36}$'}).Count -ne 0){throw 'Synthetic scopes incomplete'}
  Write-Host 'THREE_SYNTHETIC_SCOPES_VERIFIED'
  if($TemporaryTestAccounts){
    # The existing owner-approved staging Auth Admin key is used locally only.
    # Keep the existing test accounts and their passwords unchanged. New users
    # are provisioned only through the actual Auth Admin API and PTG routine.
    $errorCode='ACCEPTANCE_TEMPORARY_ACCOUNT_SETUP_FAILED'
    $branches=@(Sql "select distinct b.id::text as branch_id,b.branch_code from public.branches b join public.user_profiles p on p.branch_id=b.id where b.status='ACTIVE' and b.operational_status='ON' and p.is_active and p.role_key='BRANCH_USER' and p.display_name not like 'Hybrid temporary acceptance %' order by b.branch_code")
    if($branches.Count -ne 2 -or @($branches|Where-Object{$_.branch_id -cnotmatch '^[0-9a-f-]{36}$' -or $_.branch_code -cnotmatch '^[A-Z0-9_-]{1,64}$'}).Count -ne 0){throw 'Two authorized staging branches required'}
    $secure=Read-Host 'STAGING Supabase secret API key (sb_secret_..., hidden; used only to create/disable temporary users)' -AsSecureString
    try{$stagingSecret=Reveal $secure}finally{$secure.Dispose()}
    if($stagingSecret -cnotmatch '^sb_secret_[A-Za-z0-9_-]+$'){throw 'Staging secret key required'}
    $temporaryRun=[Guid]::NewGuid().ToString('D');$specs=@(@{role='SYSTEM_ADMIN';legacy='';branchId=$null;branchCode=$null},@{role='BRANCH_USER';legacy='BRANCH USER';branchId=$branches[0].branch_id;branchCode=$branches[0].branch_code},@{role='BRANCH_USER';legacy='BRANCH USER';branchId=$branches[1].branch_id;branchCode=$branches[1].branch_code})
    for($i=0;$i -lt $specs.Count;$i++){
      $spec=$specs[$i];$email="hybrid-qa-$temporaryRun-$i@example.invalid";$display="Hybrid temporary acceptance $temporaryRun-$i";$pw=(Random-Hex)+'Aa1!'
      $attempt=[ordered]@{email=$email;run=$temporaryRun;id=$null};$tempAttempts+=@($attempt)
      try{
        $created=AuthAdmin '/users' 'Post' @{email=$email;password=$pw;email_confirm=$true;app_metadata=@{hybrid_staging_acceptance=$temporaryRun}}
        if($created.id -cnotmatch '^[0-9a-f-]{36}$' -or $created.email -cne $email -or $created.app_metadata.hybrid_staging_acceptance -cne $temporaryRun){throw 'Temporary identity creation unverified'}
        $attempt.id=$created.id;$uid=$created.id;$branchSql=if($spec.branchId){"'$($spec.branchId)'::uuid"}else{'null::uuid'}
        $guard="exists(select 1 from auth.users u where u.id='$uid'::uuid and u.email='$email' and u.raw_app_meta_data->>'hybrid_staging_acceptance'='$temporaryRun')"
        [void](Sql "select public.provision_ptg_user_profile('$uid'::uuid,'$email','$display','$($spec.role)','$($spec.legacy)',$branchSql,'$email') where $guard" $false)
        # Activate only the brand-new marked synthetic account. Never update
        # an existing profile or reuse an existing identity/password.
        $activated=@(Sql "update public.user_profiles set is_active=true,must_change_password=false,invitation_status='ACTIVATED',activated_at=clock_timestamp() where id='$uid'::uuid and display_name='$display' and is_active=false and $guard returning id::text as id" $false)
        if($activated.Count -ne 1 -or $activated[0].id -cne $uid){throw 'Temporary profile activation failed'}
        $errorCode='ACCEPTANCE_TEMPORARY_STAGING_SIGNIN_FAILED';$login=Ptg @{action='login';username=$email;password=$pw;branchCode=$spec.branchCode;rememberMe=$false}
        if($login.ok -ne $true -or $login.account.role -ne $spec.role -or $login.account.branchCode -ne $spec.branchCode -or $login.account.mustChangePassword -ne $false -or -not $login.authSession.accessToken -or -not $login.appSessionId){throw 'Temporary staging sign-in did not match'}
        $sessions+=@($login)
        $identity=Invoke-RestMethod -Uri "$url/auth/v1/user" -Method Get -Headers @{apikey=$publicKey;Authorization="Bearer $($login.authSession.accessToken)"} -MaximumRedirection 0 -TimeoutSec 30
        if($identity.id -cne $uid -or $identity.email -ine $email -or $identity.app_metadata.hybrid_staging_acceptance -cne $temporaryRun){throw 'Temporary authenticated identity mismatch'}
        Write-Host "Temporary $($spec.role) staging sign-in verified ($($i+1)/3)."
        $errorCode='ACCEPTANCE_TEMPORARY_ACCOUNT_SETUP_FAILED'
      }finally{$pw=$null;$created=$null}
    }
  }else{
  $errorCode='ACCEPTANCE_STAGING_ACCOUNT_LOOKUP_FAILED'
  # The existing stable SECURITY DEFINER username lookup is not granted to
  # supabase_read_only_user. Use the already authorized staging admin query
  # context for this fixed SELECT only; do not grant EXECUTE or change RLS.
  $accounts=@(Sql "select p.role_key,public.get_ptg_login_username(p.id) as username,b.branch_code from public.user_profiles p left join public.branches b on b.id=p.branch_id where p.is_active and not p.must_change_password and ((p.role_key='SYSTEM_ADMIN' and p.branch_id is null) or (p.role_key='BRANCH_USER' and b.status='ACTIVE' and b.operational_status='ON')) order by case when p.role_key='SYSTEM_ADMIN' then 0 else 1 end,b.branch_code" $false)
  $errorCode='ACCEPTANCE_STAGING_ACCOUNT_COVERAGE_FAILED'
  if($accounts.Count -ne 3 -or @($accounts|Where-Object {$_.role_key -eq 'SYSTEM_ADMIN'}).Count -ne 1 -or @($accounts|Where-Object {$_.role_key -eq 'BRANCH_USER'}).Count -ne 2 -or @($accounts|Where-Object {$_.role_key -eq 'BRANCH_USER'}|Select-Object -ExpandProperty branch_code -Unique).Count -ne 2){throw 'Staging account coverage incomplete'}
  $errorCode='ACCEPTANCE_STAGING_SIGNIN_REQUIRED'
  foreach($account in $accounts){
    Write-Host "Staging account: $($account.username) | $($account.role_key) | $($account.branch_code)"
    $secure=Read-Host 'Enter this STAGING test account password (hidden)' -AsSecureString;try{$pw=Reveal $secure}finally{$secure.Dispose()}
    try{$login=Ptg @{action='login';username=$account.username;password=$pw;branchCode=$account.branch_code;rememberMe=$false}}finally{$pw=$null}
    if($login.ok -ne $true -or $login.account.role -ne $account.role_key -or $login.account.branchCode -ne $account.branch_code -or $login.account.mustChangePassword -ne $false -or -not $login.authSession.accessToken -or -not $login.appSessionId){throw 'Staging sign-in did not match'}
    $sessions+=@($login)
  }
  }
  $errorCode='ACCEPTANCE_FOLDER_SETUP_FAILED'
  $refresh=Invoke-RestMethod -Uri 'https://oauth2.googleapis.com/token' -Method Post -ContentType 'application/x-www-form-urlencoded' -Body @{client_id=$credential.clientId;client_secret=$credential.clientSecret;refresh_token=$credential.refreshToken;grant_type='refresh_token'} -MaximumRedirection 0 -TimeoutSec 30
  if(-not $refresh.access_token -or ($refresh.scope -and $refresh.scope -ne $credential.enrolledScope)){throw 'Drive refresh mismatch'}
  $driveToken=$refresh.access_token;$owner=Google '/drive/v3/about?fields=user(emailAddress,permissionId)'
  if($owner.user.emailAddress -cne $cfg.expectedEmail -or $owner.user.permissionId -cne $credential.ownerPermissionId){throw 'Drive owner mismatch'}
  foreach($protectedRoot in (@($cfg.productionRootId)+@($cfg.backupFolderIds))){
    if($protectedRoot -cnotmatch '^[A-Za-z0-9_-]{8,200}$'){throw 'Protected root invalid'}
    $denied=$false;try{[void](Google "/drive/v3/files/${protectedRoot}?fields=id")}catch{
      if($_.Exception.Response.StatusCode.value__ -eq 404){$denied=$true}
      elseif($_.Exception.Response.StatusCode.value__ -eq 403){try{$providerError=$_.ErrorDetails.Message|ConvertFrom-Json;$denied=@($providerError.error.errors|Where-Object{$_.reason -in @('appNotAuthorizedToFile','insufficientFilePermissions')}).Count -gt 0}catch{}}
    }
    if(-not $denied){throw 'Protected root denial unverified'}
  }
  PrivateFolder $report.rootId $cfg.myDriveRootId
  $mapPath=Join-Path $dir 'staging-acceptance-folder-map.json'
  if(Test-Path -LiteralPath $mapPath){$mapping=Get-Content -LiteralPath $mapPath -Raw|ConvertFrom-Json}
  else{
    $ids=(Google '/drive/v3/files/generateIds?count=3&space=drive&type=files').ids
    if(@($ids).Count -ne 3){throw 'Folder ID reservation failed'}
    $entries=@();for($i=0;$i -lt 3;$i++){$entries+=@{scopeId=$scopes[$i].scope_id;folderId=$ids[$i]}}
    $mapping=@{rootId=$report.rootId;scopeFolders=$entries};ConvertTo-Json -InputObject $mapping -Depth 5 -Compress|Set-Content -LiteralPath $mapPath -Encoding UTF8
    $mapping=Get-Content -LiteralPath $mapPath -Raw|ConvertFrom-Json
  }
  if($mapping.rootId -cne $report.rootId -or @($mapping.scopeFolders).Count -ne 3 -or @($mapping.scopeFolders|Select-Object -ExpandProperty folderId -Unique).Count -ne 3){throw 'Folder reservation mismatch'}
  for($i=0;$i -lt 3;$i++){
    $entry=$mapping.scopeFolders[$i];$excluded=@($cfg.backupFolderIds)+@($report.rootId,$cfg.productionRootId,$cfg.myDriveRootId)+@($report.fixtures|Select-Object -ExpandProperty folderId)
    if($entry.scopeId -cne $scopes[$i].scope_id -or $entry.folderId -cnotmatch '^[A-Za-z0-9_-]{8,200}$' -or $entry.folderId -cin $excluded){throw 'Unsafe scope mapping'}
    try{[void](Google '/drive/v3/files?fields=id' 'Post' @{id=$entry.folderId;name=('Branchline synthetic acceptance '+($i+1));mimeType='application/vnd.google-apps.folder';parents=@($report.rootId)})}catch{if($_.Exception.Response.StatusCode.value__ -ne 409){throw 'Folder creation failed'}}
    PrivateFolder $entry.folderId $report.rootId
  }
  $driveToken=$null;$refresh=$null
  # The official Supabase CA, linked from its database-token-access guide,
  # applies to all projects. Never skip the server certificate check.
  $errorCode='ACCEPTANCE_DATABASE_CA_UNAVAILABLE'
  $caResponse=Invoke-WebRequest -UseBasicParsing -Uri 'https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt' -MaximumRedirection 0 -TimeoutSec 30
  $dbCa=if($caResponse.Content -is [byte[]]){[Text.Encoding]::ASCII.GetString($caResponse.Content)}else{[string]$caResponse.Content}
  if($dbCa.Length -gt 12000 -or $dbCa -notmatch '-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----'){throw 'Supabase CA invalid'}
  $errorCode='ACCEPTANCE_TEMPORARY_RUNTIME_PROVISION_FAILED';$dbPassword=Random-Hex;$verifier=Scram-Verifier $dbPassword
  if($verifier -cnotmatch '^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$'){throw 'Runtime verifier invalid'}
  $until=[DateTimeOffset]::UtcNow.AddMinutes(55).ToString('o');$runtimeTouched=$true
  [void](Sql "alter role $runtimeRole login password '$verifier' valid until '$until'" $false);$verifier=$null
  $operatorKey=Random-Hex;$runId=[Guid]::NewGuid().ToString('D');$operatorUntil=[DateTimeOffset]::UtcNow.AddMinutes(45).ToUnixTimeMilliseconds()
  $envelope=@{config=@{environment='staging';expectedStagingUrl=$url;operator=@{key=$operatorKey;expiresAt=$operatorUntil};runId=$runId;scopeFolders=@($mapping.scopeFolders)};dbPassword=$dbPassword;dbCa=$dbCa;credential=$credential;expectedEmail=$cfg.expectedEmail;rootId=$mapping.rootId;myDriveRootId=$cfg.myDriveRootId;protectedRoots=@($cfg.productionRootId)+@($cfg.backupFolderIds)}
  $secretBody=ConvertTo-Json -InputObject @(@{name=$secretName;value=(ConvertTo-Json -InputObject $envelope -Depth 12 -Compress)}) -Depth 4 -Compress
  $secretTouched=$true;[void](Invoke-RestMethod -Uri "$base/secrets" -Method Post -Headers $mgmt -ContentType 'application/json' -Body $secretBody -MaximumRedirection 0 -TimeoutSec 30)
  $errorCode='ACCEPTANCE_HOSTED_GATE_FAILED';Write-Host 'Temporary staging runtime enabled. Running three authenticated synthetic storage exercises.'
  $first=$null;for($attempt=0;$attempt -lt 6;$attempt++){try{$first=Check $sessions[0] 'absent';break}catch{if($_.Exception.Response.StatusCode.value__ -ne 401 -or $attempt -eq 5){throw 'Hosted readiness failed'};Start-Sleep -Seconds 5}}
  $ordinals=@()
  foreach($login in $sessions){
    $absent=Check $login 'absent';if($absent.absent -ne $true -or $absent.scopeOrdinal -in $ordinals){throw 'Cross-scope absence failed'};$ordinals+=@($absent.scopeOrdinal)
    [void](Check $login 'create');[void](Check $login 'replay');$read=Check $login 'read';if($read.integrityVerified -ne $true -or $read.revision -ne '1'){throw 'Initial integrity failed'}
    [void](Check $login 'list');$before=Check $login 'usage';[void](Check $login 'dedup');$after=Check $login 'usage';if($before.objects -ne $after.objects -or $before.verifiedBytes -ne $after.verifiedBytes){throw 'Duplicate object created'}
    [void](Check $login 'modify');$read=Check $login 'read';if($read.revision -ne '2' -or $read.integrityVerified -ne $true){throw 'Version readback failed'}
    [void](Check $login 'delete');[void](Check $login 'absent');[void](Check $login 'restore');$read=Check $login 'read';if($read.revision -ne '4' -or $read.integrityVerified -ne $true){throw 'Restore readback failed'}
    $counts+=@([ordered]@{role=$login.account.role;scopeOrdinal=$absent.scopeOrdinal;crossScopeDenied=$true;versioned=$true;deduplicated=$true;restored=$true})
    Write-Host "Scope $($absent.scopeOrdinal): storage checks passed."
  }
  foreach($login in $sessions){[void](Ptg @{action='logout'} $login);$denied=$false;try{[void](Acceptance $login 'usage')}catch{if($_.Exception.Response.StatusCode.value__ -eq 403){$denied=$true}};if(-not $denied){throw 'Revoked session was not denied'}}
  $passed=$true
}catch{Write-Host $errorCode;if($_.Exception.Response -and $_.Exception.Response.StatusCode.value__ -in (100..599)){Write-Host "SAFE_HTTP_STATUS: $($_.Exception.Response.StatusCode.value__)"}}
finally{
  # Revoke only staging sessions created by this helper. No existing user session is touched.
  foreach($login in $sessions){try{[void](Ptg @{action='logout'} $login)}catch{};try{[void](Invoke-RestMethod -Uri "$url/auth/v1/logout?scope=local" -Method Post -Headers @{apikey=$publicKey;Authorization="Bearer $($login.authSession.accessToken)"} -MaximumRedirection 0 -TimeoutSec 20)}catch{if($_.Exception.Response.StatusCode.value__ -notin @(401,403)){$cleanupOk=$false;Write-Host 'STAGING_AUTH_SESSION_CLEANUP_REQUIRED'}}}
  foreach($attempt in $tempAttempts){
    # Query by exact random email PLUS immutable server app-metadata marker;
    # also covers an uncertain Auth API creation response. No broad cleanup.
    try{
      $email=$attempt.email;$run=$attempt.run
      if($run -cnotmatch '^[0-9a-f-]{36}$' -or $email -cnotmatch ('^hybrid-qa-'+[regex]::Escape($run)+'-[012]@example\.invalid$')){throw 'Unsafe temporary cleanup identity'}
      if($attempt.id){$uid=$attempt.id}else{
        $matching=@(Sql "select id::text as id from auth.users where email='$email' and raw_app_meta_data->>'hybrid_staging_acceptance'='$run'" $false)
        if($matching.Count -eq 0){continue}
        if($matching.Count -ne 1){throw 'Temporary cleanup identity mismatch'}
        $uid=$matching[0].id
      }
      if($uid -cnotmatch '^[0-9a-f-]{36}$'){throw 'Unsafe temporary cleanup ID'}
      # Ban the verified Auth identity first, even if a subsequent SQL request fails.
      $auth=AuthAdmin "/users/$uid" 'Get'
      if($auth.id -cne $uid -or $auth.email -cne $email -or $auth.app_metadata.hybrid_staging_acceptance -cne $run){throw 'Temporary cleanup identity mismatch'}
      [void](AuthAdmin "/users/$uid" 'Put' @{ban_duration='8760h'})
      $guard="exists(select 1 from auth.users u where u.id='$uid'::uuid and u.email='$email' and u.raw_app_meta_data->>'hybrid_staging_acceptance'='$run')"
      [void](Sql "update public.user_profiles set is_active=false,must_change_password=true,session_version=session_version+1 where id='$uid'::uuid and $guard" $false)
      [void](Sql "update public.app_sessions set revoked_at=clock_timestamp(),revoke_reason='TEMPORARY_ACCEPTANCE_DISABLED' where user_id='$uid'::uuid and revoked_at is null and $guard" $false)
      $auth=AuthAdmin "/users/$uid" 'Get';$profile=@(Sql "select count(*) filter(where is_active) as active_profiles,(select count(*) from public.app_sessions where user_id='$uid'::uuid and revoked_at is null) as active_sessions from public.user_profiles where id='$uid'::uuid" $false)
      if($auth.id -cne $uid -or $auth.email -cne $email -or $auth.app_metadata.hybrid_staging_acceptance -cne $run -or -not $auth.banned_until -or ([DateTimeOffset]$auth.banned_until) -le [DateTimeOffset]::UtcNow -or $profile.Count -ne 1 -or $profile[0].active_profiles -ne 0 -or $profile[0].active_sessions -ne 0){throw 'Temporary account deactivation not verified'}
      $tempDisabled++
    }catch{$cleanupOk=$false;Write-Host 'TEMPORARY_STAGING_ACCOUNT_CLEANUP_REQUIRED'}
  }
  if($TemporaryTestAccounts -and $tempDisabled -gt 0){Write-Host "TEMPORARY_STAGING_ACCOUNTS_DISABLED: $tempDisabled"}
  if($secretTouched){try{[void](Invoke-RestMethod -Uri "$base/secrets" -Method Delete -Headers $mgmt -ContentType 'application/json' -Body (ConvertTo-Json -InputObject @($secretName) -Compress) -MaximumRedirection 0 -TimeoutSec 30);$after=@(Invoke-RestMethod -Uri "$base/secrets" -Method Get -Headers $mgmt -MaximumRedirection 0 -TimeoutSec 30);if(@($after|Where-Object{$_.name -ceq $secretName}).Count -ne 0){throw 'Temporary secret present'};Write-Host 'TEMPORARY_ACCEPTANCE_SECRET_REMOVED'}catch{$cleanupOk=$false;Write-Host 'STAGING_ACCEPTANCE_SECRET_CLEANUP_REQUIRED'}}
  if($runtimeTouched){try{[void](Sql "alter role $runtimeRole nologin password null valid until '1970-01-01T00:00:00Z'" $false);[void](Sql "select pg_terminate_backend(pid) from pg_stat_activity where usename='$runtimeRole' and pid<>pg_backend_pid()" $false);$r=@(Sql "select rolcanlogin,(select count(*) from pg_stat_activity where usename='$runtimeRole') as live_connections from pg_roles where rolname='$runtimeRole'");if($r.Count -ne 1 -or $r[0].rolcanlogin -ne $false -or $r[0].live_connections -ne 0){throw 'Runtime login still active'};Write-Host 'TEMPORARY_RUNTIME_LOGIN_DISABLED'}catch{$cleanupOk=$false;Write-Host 'STAGING_RUNTIME_LOGIN_CLEANUP_REQUIRED'}}
  $pat=$null;$credential=$null;$dbPassword=$null;$verifier=$null;$operatorKey=$null;$envelope=$null;$secretBody=$null;$mgmt=$null;$sessions=@();$login=$null;$driveToken=$null;$refresh=$null;$stagingSecret=$null;$tempAttempts=@();$auth=$null
}
if($passed -and $cleanupOk -and (-not $TemporaryTestAccounts -or $tempDisabled -eq 3)){$safe=[ordered]@{result='AUTHENTICATED_STAGING_ACCEPTANCE_PASSED';anonymousDenied=$true;scopeCount=3;scopeResults=$counts;revokedSessionsDenied=3;temporarySecretRemoved=$true;runtimeDisabled=$true;temporaryAccountsDisabled=$tempDisabled;verifiedAt=[DateTimeOffset]::UtcNow.ToString('o')};$stamp=[DateTimeOffset]::UtcNow.ToString('yyyyMMdd-HHmmss');$safe|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $dir "authenticated-acceptance-report-$stamp.json") -Encoding UTF8;Write-Host 'AUTHENTICATED_STAGING_ACCEPTANCE_PASSED: 3/3 distinct scopes; duplicate, version, integrity, restore and revocation checks passed; temporary runtime disabled.'}else{exit 1}

