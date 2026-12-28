// Owner-operated Windows-only staging enrollment. Never run in CI, a public
// app, a shared notebook, or a hosted frontend. The credential file is a local
// Google Desktop OAuth client JSON; no secrets are accepted as CLI arguments.
import {readFile,stat} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {enrollViaLoopback} from './operational-enrollment.mjs';

const protectScript=String.raw`
$ErrorActionPreference='Stop'
$p=Join-Path $env:LOCALAPPDATA 'BranchlineHybridStorage\staging\oauth.dpapi'
$folder=Split-Path -Parent $p
if(Test-Path -LiteralPath $p){throw 'STAGING_CREDENTIAL_EXISTS'}
if(-not (Test-Path -LiteralPath $folder)){[void](New-Item -ItemType Directory -Path $folder)}
$plain=[Console]::In.ReadToEnd()
if([string]::IsNullOrWhiteSpace($plain)){throw 'CREDENTIAL_EMPTY'}
$secure=ConvertTo-SecureString -String $plain -AsPlainText -Force
$cipher=ConvertFrom-SecureString -SecureString $secure
$file=[IO.File]::Open($p,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
try {
  $b=[Text.UTF8Encoding]::new($false).GetBytes($cipher)
  $file.Write($b,0,$b.Length)
} finally {$file.Dispose();$secure.Dispose()}
`;

function saveWindowsUserCredential(value) {
  return new Promise((resolve,reject)=>{
    // Credentials travel only through stdin directly into Windows DPAPI.
    // Neither command arguments nor stdout/stderr contain the secret.
    const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',protectScript],
      {windowsHide:true,stdio:['pipe','ignore','ignore']});
    child.once('error',()=>reject(Error('SECURE_STORAGE_UNAVAILABLE')));
    child.once('close',code=>code===0?resolve():reject(Error('SECURE_STORAGE_FAILED_OR_ALREADY_EXISTS')));
    child.stdin.on('error',()=>reject(Error('SECURE_STORAGE_UNAVAILABLE')));
    child.stdin.end(JSON.stringify(value));
  });
}
async function main(){
  if(process.platform!=='win32')throw Error('WINDOWS_REQUIRED');
  const [jsonPath,expectedProject,expectedEmail,...rest]=process.argv.slice(2);
  if(rest.length||!jsonPath||!expectedProject||!expectedEmail)throw Error('USAGE');
  if(!/^branchline-[a-z0-9-]+$/.test(expectedProject)||/backup|vault|recovery/i.test(expectedProject))
    throw Error('OPERATIONAL_PROJECT_REQUIRED');
  const f=await stat(jsonPath);if(!f.isFile()||f.size>65536)throw Error('CLIENT_JSON_INVALID');
  const client=JSON.parse(await readFile(jsonPath,'utf8')).installed;
  if(!client||client.project_id!==expectedProject||!client.client_id||!client.client_secret)throw Error('WRONG_OAUTH_CLIENT_PROJECT_OR_TYPE');
  // The owner can open this one-time URL locally. Do not share or paste it
  // into chat: it contains an ephemeral state and the owner account hint.
  const result=await enrollViaLoopback({clientId:client.client_id,clientSecret:client.client_secret,expectedEmail,
    storeSecrets:saveWindowsUserCredential,showAuthorizationUrl:async url=>{
      console.log('Open this one-time Google authorization URL in your local browser and consent only to the file-level request:');
      console.log(url);
    }});
  if(result.state==='enrolled')console.log('Staging owner verified. OAuth credentials are encrypted with Windows CurrentUser DPAPI. No application routing or production data changed.');
}
main().catch(e=>{
  const safe=new Set(['USAGE','WINDOWS_REQUIRED','OPERATIONAL_PROJECT_REQUIRED','CLIENT_JSON_INVALID','WRONG_OAUTH_CLIENT_PROJECT_OR_TYPE',
    'ENROLLMENT_CONFIG_INVALID','ENROLLMENT_CONSENT_DENIED','ENROLLMENT_TOKEN_REJECTED','ENROLLMENT_SCOPE_OR_TOKEN_INVALID',
    'ENROLLMENT_OWNER_UNVERIFIED','ENROLLMENT_OWNER_MISMATCH','ENROLLMENT_CALLBACK_DENIED','ENROLLMENT_TIMEOUT','ENROLLMENT_UNAVAILABLE']);
  const code=safe.has(e?.code)?e.code:safe.has(e?.message)?e.message:'ENROLLMENT_FAILED';
  console.error(code);
  if(code==='USAGE')console.error('Usage: node enroll-staging-drive.mjs <local-client-json-path> <operational-project-id> <owner-email>');
  process.exitCode=1;
});
