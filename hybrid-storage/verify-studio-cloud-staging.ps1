# Branchline Integration Staging ONLY. No production, Drive, vault or restore access.
# Temporary generated identities and short-lived runtime; all credentials local/hidden.
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
$ref='rlfdvmiqkbitetatxkju';$url="https://$ref.supabase.co";$base="https://api.supabase.com/v1/projects/$ref"
$endpoint="$url/functions/v1/hybrid-studio-cloud-acceptance";$runtimeRole='branchline_studio_project_runtime_staging';$secretName='BRANCHLINE_STUDIO_CLOUD_ACCEPTANCE'
$attempts=@();$sessions=@();$actors=@();$lease=$false;$leaseAttempted=$false;$runtimeTouched=$false;$secretTouched=$false;$passed=$false;$cleanupOk=$true;$disabled=0;$checks=0;$revoked=0;$errorCode='STUDIO_ACCEPTANCE_PRECHECK_FAILED'
$run=[Guid]::NewGuid().ToString('D');$pat=$null;$stagingSecret=$null;$operatorKey=$null;$dbPassword=$null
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
  $args=@{Uri="$url/auth/v1/admin$suffix";Method=$method;Headers=@{apikey=$stagingSecret};UserAgent='BranchlineStudioCloud-StagingAcceptance/1.0';MaximumRedirection=0;TimeoutSec=30}
  if($null -ne $body){$args.ContentType='application/json';$args.Body=ConvertTo-Json -InputObject $body -Depth 5 -Compress}
  try{Invoke-RestMethod @args}catch{
    if($_.Exception.Response.StatusCode.value__ -eq 401){Write-Host 'STAGING_AUTH_ADMIN_KEY_REJECTED: confirm the key belongs to the exact staging project and is active.'}
    throw
  }
}
function Acceptance($login,[string]$studio,[string]$phase,[bool]$withOperator=$true){
  $headers=@{apikey=$publicKey;Authorization="Bearer $($login.authSession.accessToken)";'x-ptg-session-id'=$login.appSessionId}
  if($withOperator){$headers['x-branchline-studio-acceptance-key']=$operatorKey}
  Invoke-RestMethod -Uri $endpoint -Method Post -Headers $headers -ContentType 'application/json' -Body (ConvertTo-Json -InputObject @{studio=$studio;phase=$phase} -Compress) -MaximumRedirection 0 -TimeoutSec 90
}
function Denied($login,[bool]$withOperator=$true){
  $denied=$false
  try{[void](Acceptance $login 'flyer' 'own' $withOperator)}catch{if($_.Exception.Response.StatusCode.value__ -in @(401,403)){$denied=$true}}
  if(-not $denied){throw 'Denial unverified'}
}
function Hash-Hex([string]$value){$sha=[Security.Cryptography.SHA256]::Create();try{[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($value))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}}
try {
  $publicKey=(Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\hybrid-storage\staging-acceptance-public.private.json') -Raw|ConvertFrom-Json).publishableKey
  if($publicKey -cnotmatch '^sb_publishable_[A-Za-z0-9_-]+$'){throw 'Staging publishable key required'}
  Write-Host 'STAGING ONLY: use the scoped token with Project settings Read; Database Read/write; Edge function secrets Read/write.'
  Write-Host 'Only new synthetic users and fixtures will be created; no existing account or source record is edited.'
  $secure=Read-Host 'Staging-only Supabase token (hidden)' -AsSecureString;try{$pat=Reveal $secure}finally{$secure.Dispose()}
  if($pat -cnotmatch '^sbp_fc[A-Za-z0-9_-]+$'){throw 'Scoped token required'}
  $mgmt=@{Authorization="Bearer $pat"}
  $errorCode='STUDIO_PRECHECK_PROJECT_ACCESS_FAILED'
  $project=Invoke-RestMethod -Uri $base -Method Get -Headers $mgmt -MaximumRedirection 0 -TimeoutSec 30
  if($project.id -cne $ref -or $project.name -cne 'Branchline Unified Integration Staging' -or $project.status -ne 'ACTIVE_HEALTHY'){throw 'Project mismatch'}
  Write-Host 'STUDIO_PROJECT_TOKEN_VERIFIED'
  $errorCode='STUDIO_PRECHECK_EDGE_SECRET_ACCESS_FAILED'
  $secrets=@(Invoke-RestMethod -Uri "$base/secrets" -Method Get -Headers $mgmt -MaximumRedirection 0 -TimeoutSec 30)
  if(@($secrets|Where-Object {$_.name -ceq $secretName}).Count -ne 0){throw 'Existing acceptance secret; preserve and investigate'}
  Write-Host 'STUDIO_EDGE_SECRET_READ_VERIFIED'
  $errorCode='STUDIO_PRECHECK_DATABASE_ROLE_STATE_FAILED'
  $roles=@(Sql "select rolname,rolcanlogin,rolinherit,rolsuper,rolbypassrls from pg_roles where rolname in ('$runtimeRole','branchline_studio_project_source_staging')")
  if($roles.Count -ne 2 -or @($roles|Where-Object{$_.rolcanlogin -ne $false -or $_.rolinherit -ne $false -or $_.rolsuper -ne $false -or $_.rolbypassrls -ne $false}).Count -ne 0){throw 'Dormant roles unverified'}
  $errorCode='STUDIO_PRECHECK_DATABASE_RUNTIME_STATE_FAILED'
  $state=@(Sql "select (select count(*) from branchline_studio_acceptance.owners) as owners,(select count(*) from pg_stat_activity where usename='$runtimeRole') as connections" $false)
  if($state.Count -ne 1 -or $state[0].owners -ne 0 -or $state[0].connections -ne 0){throw 'Existing acceptance run or connection'}
  Write-Host 'STUDIO_DATABASE_DORMANT_STATE_VERIFIED'
  $errorCode='STUDIO_PRECHECK_ANONYMOUS_DENIAL_FAILED'
  $anonymous=$false;try{[void](Invoke-RestMethod -Uri $endpoint -Method Post -Headers @{apikey=$publicKey} -MaximumRedirection 0 -TimeoutSec 30)}catch{if($_.Exception.Response.StatusCode.value__ -in @(401,403)){$anonymous=$true}}
  if(-not $anonymous){throw 'Anonymous denial unverified'}
  Write-Host 'STUDIO_DORMANT_AND_ANONYMOUS_DENIAL_VERIFIED'
  $errorCode='STUDIO_TEMPORARY_ACCOUNT_SETUP_FAILED'
  $branches=@(Sql "select distinct b.id::text as branch_id,b.branch_code from public.branches b join public.user_profiles p on p.branch_id=b.id where b.status='ACTIVE' and b.operational_status='ON' and p.is_active and p.role_key='BRANCH_USER' and p.display_name not like 'Studio cloud temporary acceptance %' order by b.branch_code")
  if($branches.Count -ne 2 -or @($branches|Where-Object{$_.branch_id -cnotmatch '^[0-9a-f-]{36}$' -or $_.branch_code -cnotmatch '^[A-Z0-9_-]{1,64}$'}).Count -ne 0){throw 'Two staging branches required'}
  $secure=Read-Host 'STAGING Supabase secret API key (sb_secret_..., hidden)' -AsSecureString;try{$stagingSecret=Reveal $secure}finally{$secure.Dispose()}
  if($stagingSecret -cnotmatch '^sb_secret_[A-Za-z0-9_-]+$'){throw 'Staging secret key required'}
  $specs=@(@{role='SYSTEM_ADMIN';legacy='';branchId=$null;branchCode=$null},@{role='BRANCH_USER';legacy='TEAM LEADER';branchId=$branches[0].branch_id;branchCode=$branches[0].branch_code},@{role='BRANCH_USER';legacy='BRANCH USER';branchId=$branches[1].branch_id;branchCode=$branches[1].branch_code})
  for($i=0;$i -lt 3;$i++){
    $spec=$specs[$i];$email="studio-cloud-qa-$run-$i@example.invalid";$display="Studio cloud temporary acceptance $run-$i";$pw=(Random-Hex)+'Aa1!'
    $attempt=[ordered]@{email=$email;id=$null};$attempts+=@($attempt)
    try{
      $created=AuthAdmin '/users' 'Post' @{email=$email;password=$pw;email_confirm=$true;app_metadata=@{studio_cloud_acceptance=$run}}
      if($created.id -cnotmatch '^[0-9a-f-]{36}$' -or $created.email -cne $email -or $created.app_metadata.studio_cloud_acceptance -cne $run){throw 'Temporary identity mismatch'}
      $uid=$created.id;$attempt.id=$uid;$branchSql=if($spec.branchId){"'$($spec.branchId)'::uuid"}else{'null::uuid'}
      $guard="exists(select 1 from auth.users u where u.id='$uid'::uuid and u.email='$email' and u.raw_app_meta_data->>'studio_cloud_acceptance'='$run')"
      [void](Sql "select public.provision_ptg_user_profile('$uid'::uuid,'$email','$display','$($spec.role)','$($spec.legacy)',$branchSql,'$email') where $guard" $false)
      $activated=@(Sql "update public.user_profiles set is_active=true,must_change_password=false,invitation_status='ACTIVATED',activated_at=clock_timestamp() where id='$uid'::uuid and display_name='$display' and is_active=false and $guard returning id::text as id" $false)
      if($activated.Count -ne 1 -or $activated[0].id -cne $uid){throw 'Temporary profile activation failed'}
      $login=Ptg @{action='login';username=$email;password=$pw;branchCode=$spec.branchCode;rememberMe=$false}
      if($login.ok -ne $true -or $login.account.role -ne $spec.role -or $login.account.branchCode -ne $spec.branchCode -or $login.account.mustChangePassword -ne $false -or -not $login.authSession.accessToken -or -not $login.appSessionId -or $login.account.legacyRole -isnot [string] -or ($i -gt 0 -and $login.account.legacyRole -cne $spec.legacy)){throw 'Temporary sign-in scope mismatch'}
      $sessions+=@($login)
      $identity=Invoke-RestMethod -Uri "$url/auth/v1/user" -Method Get -Headers @{apikey=$publicKey;Authorization="Bearer $($login.authSession.accessToken)"} -MaximumRedirection 0 -TimeoutSec 30
      if($identity.id -cne $uid -or $identity.email -ine $email -or $identity.app_metadata.studio_cloud_acceptance -cne $run){throw 'Authenticated identity mismatch'}
      $actors+=@(@{actorId=$uid;role=$login.account.role;legacyRole=$login.account.legacyRole;branchCode=$login.account.branchCode})
      Write-Host "STUDIO_TEMPORARY_SIGNIN_VERIFIED: $($i+1)/3"
    }finally{$pw=$null;$created=$null}
  }
  $errorCode='STUDIO_SYNTHETIC_FIXTURE_SETUP_FAILED'
  # Acquire one exclusive run lease by inserting both new marked owners under a table lock.
  # No overwrite/upsert and no existing-source edits.
  $a=$actors[0].actorId;$b=$actors[1].actorId;$until=[DateTimeOffset]::UtcNow.AddMinutes(50).ToString('o')
  $leaseAttempted=$true; [void](Sql "begin; set local lock_timeout='3s'; lock table branchline_studio_acceptance.owners in exclusive mode; do `$`$ begin if exists(select 1 from branchline_studio_acceptance.owners) then raise exception 'STUDIO_RUN_ALREADY_ACTIVE'; end if; if (select count(*) from auth.users where id in ('$a'::uuid,'$b'::uuid) and raw_app_meta_data->>'studio_cloud_acceptance'='$run')<>2 then raise exception 'STUDIO_OWNER_MARKER_INVALID'; end if; if exists(select 1 from public.ptg_studio_cloud_backups where owner_ptg_id in ('$a'::uuid,'$b'::uuid)) then raise exception 'STUDIO_OWNER_ALREADY_HAS_RECORD'; end if; end `$`$; insert into branchline_studio_acceptance.owners(actor_id,run_id,expires_at) values ('$a'::uuid,'$run'::uuid,'$until'),('$b'::uuid,'$run'::uuid,'$until'); commit;" $false)
  $lease=$true
  foreach($actor in @($a,$b)){foreach($studio in @('megaframe','flyer')){
    $recordKey=if($studio -eq 'megaframe'){'project_acceptance_'+$run.Replace('-','')}else{'p:current'}
    $encrypted=Hash-Hex ("${run}:${actor}:${studio}")
    $r=@(Sql "insert into public.ptg_studio_cloud_backups(studio_id,owner_ptg_id,record_key,version,iv,encrypted) select '$studio','$actor'::uuid,'$recordKey',1,'abcdefghijklmnop','$encrypted' where exists(select 1 from branchline_studio_acceptance.owners where actor_id='$actor'::uuid and run_id='$run'::uuid and expires_at>clock_timestamp()) and exists(select 1 from auth.users where id='$actor'::uuid and raw_app_meta_data->>'studio_cloud_acceptance'='$run') returning version" $false)
    if($r.Count -ne 1 -or $r[0].version -ne 1){throw 'Synthetic fixture insert failed'}
  }}
  Write-Host 'STUDIO_SYNTHETIC_FIXTURES_CREATED: 4'
  # Official Supabase CA used by the existing authenticated staging runner.
  $errorCode='STUDIO_RUNTIME_SETUP_FAILED'
  $caResponse=Invoke-WebRequest -UseBasicParsing -Uri 'https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt' -MaximumRedirection 0 -TimeoutSec 30
  $dbCa=if($caResponse.Content -is [byte[]]){[Text.Encoding]::ASCII.GetString($caResponse.Content)}else{[string]$caResponse.Content}
  if($dbCa.Length -gt 12000 -or $dbCa -notmatch '-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----'){throw 'Invalid CA'}
  $dbPassword=Random-Hex;$verifier=Scram-Verifier $dbPassword
  if($verifier -cnotmatch '^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$'){throw 'Invalid verifier'}
  $runtimeTouched=$true;[void](Sql "alter role $runtimeRole login password '$verifier' valid until '$until'" $false);$verifier=$null
  $operatorKey=Random-Hex
  $envelope=@{config=@{environment='staging';expectedStagingUrl=$url;operator=@{key=$operatorKey;expiresAt=[DateTimeOffset]::UtcNow.AddMinutes(35).ToUnixTimeMilliseconds()};runId=$run;actors=$actors};dbPassword=$dbPassword;dbCa=$dbCa}
  $secretBody=ConvertTo-Json -InputObject @(@{name=$secretName;value=(ConvertTo-Json -InputObject $envelope -Depth 8 -Compress)}) -Depth 4 -Compress
  $secretTouched=$true;[void](Invoke-RestMethod -Uri "$base/secrets" -Method Post -Headers $mgmt -ContentType 'application/json' -Body $secretBody -MaximumRedirection 0 -TimeoutSec 30)
  $errorCode='STUDIO_HOSTED_ACCEPTANCE_FAILED'
  $ready=$false;for($retry=0;$retry -lt 6;$retry++){try{$r=Acceptance $sessions[0] 'megaframe' 'own';$ready=$r.result -ceq 'STUDIO_SYNTHETIC_SOURCE_ACCEPTANCE_PASSED';if($ready){break}}catch{if($_.Exception.Response.StatusCode.value__ -ne 401 -or $retry -eq 5){throw};Start-Sleep -Seconds 5}}
  if(-not $ready){throw 'Hosted readiness unverified'}
  Denied $sessions[0] $false; Denied $sessions[2]
  foreach($login in @($sessions[0],$sessions[1])){foreach($studio in @('megaframe','flyer')){foreach($phase in @('own','wrong-version','cross-owner')){
    $r=Acceptance $login $studio $phase
    if($r.result -cne 'STUDIO_SYNTHETIC_SOURCE_ACCEPTANCE_PASSED' -or $r.phase -cne $phase -or $r.studio -cne $studio -or $r.role -cne $login.account.role){throw 'Hosted response mismatch'}
    $checks++
  }}}
  foreach($login in @($sessions[0],$sessions[1])){[void](Ptg @{action='logout'} $login);Denied $login;$revoked++}
  $passed=$true
}catch{Write-Host $errorCode;if($_.Exception.Response -and $_.Exception.Response.StatusCode.value__ -in (100..599)){Write-Host "SAFE_HTTP_STATUS: $($_.Exception.Response.StatusCode.value__)"}}
finally{
  # Disable only this run's shared runtime/secret after exclusive lease acquisition.
  if($runtimeTouched){try{[void](Sql "alter role $runtimeRole nologin password null valid until '1970-01-01T00:00:00Z'" $false);[void](Sql "select pg_terminate_backend(pid) from pg_stat_activity where usename='$runtimeRole' and pid<>pg_backend_pid()" $false);$r=@(Sql "select rolcanlogin,(select count(*) from pg_stat_activity where usename='$runtimeRole') as connections from pg_roles where rolname='$runtimeRole'");if($r.Count -ne 1 -or $r[0].rolcanlogin -ne $false -or $r[0].connections -ne 0){throw 'Runtime disable unverified'};Write-Host 'STUDIO_TEMPORARY_RUNTIME_DISABLED'}catch{$cleanupOk=$false;Write-Host 'STUDIO_RUNTIME_CLEANUP_REQUIRED'}}
  if($secretTouched){try{[void](Invoke-RestMethod -Uri "$base/secrets" -Method Delete -Headers $mgmt -ContentType 'application/json' -Body (ConvertTo-Json -InputObject @($secretName) -Compress) -MaximumRedirection 0 -TimeoutSec 30);$after=@(Invoke-RestMethod -Uri "$base/secrets" -Method Get -Headers $mgmt -MaximumRedirection 0 -TimeoutSec 30);if(@($after|Where-Object{$_.name -ceq $secretName}).Count -ne 0){throw 'Secret still present'};Write-Host 'STUDIO_TEMPORARY_SECRET_REMOVED'}catch{$cleanupOk=$false;Write-Host 'STUDIO_SECRET_CLEANUP_REQUIRED'}}
  foreach($login in $sessions){try{[void](Ptg @{action='logout'} $login)}catch{};try{[void](Invoke-RestMethod -Uri "$url/auth/v1/logout?scope=local" -Method Post -Headers @{apikey=$publicKey;Authorization="Bearer $($login.authSession.accessToken)"} -MaximumRedirection 0 -TimeoutSec 20)}catch{if($_.Exception.Response.StatusCode.value__ -notin @(401,403)){$cleanupOk=$false;Write-Host 'STUDIO_SESSION_CLEANUP_REQUIRED'}}}
  foreach($attempt in $attempts){
    try{
      $email=$attempt.email;if($email -cnotmatch ('^studio-cloud-qa-'+[regex]::Escape($run)+'-[012]@example\.invalid$')){throw 'Unsafe cleanup email'}
      if($attempt.id){$uid=$attempt.id}else{$matching=@(Sql "select id::text as id from auth.users where email='$email' and raw_app_meta_data->>'studio_cloud_acceptance'='$run'" $false);if($matching.Count -eq 0){continue};if($matching.Count -ne 1){throw 'Identity mismatch'};$uid=$matching[0].id}
      if($uid -cnotmatch '^[0-9a-f-]{36}$'){throw 'Unsafe cleanup ID'}
      $auth=AuthAdmin "/users/$uid" 'Get'
      if($auth.id -cne $uid -or $auth.email -cne $email -or $auth.app_metadata.studio_cloud_acceptance -cne $run){throw 'Cleanup marker mismatch'}
      [void](AuthAdmin "/users/$uid" 'Put' @{ban_duration='8760h'})
      $guard="exists(select 1 from auth.users u where u.id='$uid'::uuid and u.email='$email' and u.raw_app_meta_data->>'studio_cloud_acceptance'='$run')"
      [void](Sql "update public.user_profiles set is_active=false,must_change_password=true,session_version=session_version+1 where id='$uid'::uuid and $guard" $false)
      [void](Sql "update public.app_sessions set revoked_at=clock_timestamp(),revoke_reason='TEMPORARY_ACCEPTANCE_DISABLED' where user_id='$uid'::uuid and revoked_at is null and $guard" $false)
      $auth=AuthAdmin "/users/$uid" 'Get';$profile=@(Sql "select (select count(*) from public.user_profiles where id='$uid'::uuid and is_active) as active_profiles,(select count(*) from public.app_sessions where user_id='$uid'::uuid and revoked_at is null) as active_sessions" $false)
      if($auth.id -cne $uid -or $auth.app_metadata.studio_cloud_acceptance -cne $run -or -not $auth.banned_until -or ([DateTimeOffset]$auth.banned_until) -le [DateTimeOffset]::UtcNow -or $profile.Count -ne 1 -or $profile[0].active_profiles -ne 0 -or $profile[0].active_sessions -ne 0){throw 'Deactivation unverified'}
      $disabled++
    }catch{$cleanupOk=$false;Write-Host 'STUDIO_TEMPORARY_ACCOUNT_CLEANUP_REQUIRED'}
  }
  # Remove only the exact temporary run's private permit; keep synthetic records and failed evidence.
  if($leaseAttempted){try{[void](Sql "delete from branchline_studio_acceptance.owners where run_id='$run'::uuid" $false);$r=@(Sql "select count(*) as remaining from branchline_studio_acceptance.owners where run_id='$run'::uuid" $false);if($r.Count -ne 1 -or $r[0].remaining -ne 0){throw 'Permit remains'};Write-Host 'STUDIO_TEMPORARY_ALLOWLIST_REMOVED'}catch{$cleanupOk=$false;Write-Host 'STUDIO_ALLOWLIST_CLEANUP_REQUIRED'}}
  $pat=$null;$stagingSecret=$null;$dbPassword=$null;$operatorKey=$null;$verifier=$null;$envelope=$null;$secretBody=$null;$sessions=@();$login=$null;$auth=$null;$mgmt=$null
}
Write-Host "STUDIO_TEMPORARY_ACCOUNTS_DISABLED: $disabled"
if($passed -and $cleanupOk -and $checks -eq 12 -and $revoked -eq 2 -and $disabled -eq 3){
  $safe=[ordered]@{result='STUDIO_AUTHENTICATED_SOURCE_ACCEPTANCE_PASSED';checks=$checks;revokedSessionsDenied=$revoked;anonymousDenied=$true;operatorMissingDenied=$true;lowerRoleDenied=$true;temporaryAccountsDisabled=$disabled;temporarySecretRemoved=$true;runtimeDisabled=$true;allowlistRemoved=$true;verifiedAt=[DateTimeOffset]::UtcNow.ToString('o')}
  $report=Join-Path $PSScriptRoot ('studio-cloud-acceptance-report-'+$run+'.json')
  $safe|ConvertTo-Json -Depth 4|Set-Content -LiteralPath $report -Encoding UTF8
  Write-Host 'STUDIO_AUTHENTICATED_SOURCE_ACCEPTANCE_PASSED: 12/12 checks; 2 revoked sessions denied; 3 temporary identities disabled; runtime, secret and allowlist cleared.'
}else{Write-Host 'STUDIO_AUTHENTICATED_SOURCE_ACCEPTANCE_HOLD';exit 1}
