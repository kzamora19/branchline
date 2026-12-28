// Run from the enrolled owner's local Windows terminal, never a frontend or CI.
// All secrets stay inside this process; only safe status and synthetic evidence
// are emitted. The private folder map is deliberately not checked into GitHub.
import {readFile,stat,writeFile,mkdir} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {runStagingProbe} from './staging-drive-probe.mjs';

const unprotect=String.raw`
$ErrorActionPreference='Stop'
$p=Join-Path $env:LOCALAPPDATA 'BranchlineHybridStorage\staging\oauth.dpapi'
if(-not (Test-Path -LiteralPath $p -PathType Leaf)){throw 'STAGING_CREDENTIAL_MISSING'}
$secure=ConvertTo-SecureString -String ([IO.File]::ReadAllText($p))
$ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try{[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);[Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr))}
finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr);$secure.Dispose()}
`;
function loadCredential(){return new Promise((resolve,reject)=>{
  const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',unprotect],{windowsHide:true,stdio:['ignore','pipe','ignore']});
  let size=0;const chunks=[];
  child.stdout.on('data',b=>{size+=b.length;if(size>64000){child.kill();reject(Error('PROBE_CREDENTIAL_UNAVAILABLE'));}else chunks.push(b);});
  child.once('error',()=>reject(Error('PROBE_CREDENTIAL_UNAVAILABLE')));
  child.once('close',code=>{if(code!==0)return reject(Error('PROBE_CREDENTIAL_UNAVAILABLE'));try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{reject(Error('PROBE_CREDENTIAL_UNAVAILABLE'));}finally{for(const b of chunks)b.fill(0);}});
});}
async function main(){
  if(process.platform!=='win32'||!process.env.LOCALAPPDATA||process.argv.length!==2)throw Error('PROBE_LOCAL_WINDOWS_REQUIRED');
  const dir=join(process.env.LOCALAPPDATA,'BranchlineHybridStorage','staging');
  const credentialPath=join(dir,'oauth.dpapi');
  const s=await stat(credentialPath).catch(()=>null);if(!s?.isFile()||s.size>256000)throw Error('PROBE_CREDENTIAL_UNAVAILABLE');
  const config=JSON.parse(await readFile(new URL('./staging-probe.private.json',import.meta.url),'utf8'));
  if(!/^branchline-[a-z0-9-]+$/.test(config.projectId)||/backup|vault|recovery/i.test(config.projectId)||config.environment!=='staging'||!/^\d{6,20}$/.test(config.projectNumber))throw Error('PROBE_CONFIG_INVALID');
  const credential=await loadCredential();
  if(!credential.clientId?.startsWith(`${config.projectNumber}-`))throw Error('PROBE_CREDENTIAL_MISMATCH');
  const path=join(dir,'synthetic-probe-reservation.json');
  const journal={load:async()=>{try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}},
    saveNew:async value=>writeFile(path,JSON.stringify(value,null,2),{flag:'wx',mode:0o600})};
  console.log('Running owner, scope, staging folder, protected root and synthetic file checks. No production data will be changed.');
  const result=await runStagingProbe({credential,expectedEmail:config.expectedEmail,config,journal});
  const stamp=new Date().toISOString().replaceAll(':','-').replaceAll('.','-');
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,`synthetic-probe-report-${stamp}.json`),JSON.stringify({...result,verifiedAt:new Date().toISOString()},null,2),{flag:'wx',mode:0o600});
  console.log(`STAGING_PROBE_PASSED: ${result.applicationFoldersVerified}/7 folders; ${result.fixtures.length}/7 synthetic upload/readback/replay; ${result.protectedRootsDenied} protected roots denied; ${result.mode} staging tree.`);
}
main().catch(e=>{
  const code=e?.code??e?.message;
  console.error(typeof code==='string'&&/^(PROBE|DRIVE|OAUTH|BODY|FILE)_[A-Z_]+$/.test(code)?code:'STAGING_PROBE_FAILED');
  process.exitCode=1;
});
