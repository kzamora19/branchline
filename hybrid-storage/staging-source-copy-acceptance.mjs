// Owner-attended, isolated synthetic acceptance only. No production endpoint,
// source deletion, application reference change, or backup mutation is exposed.
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {deflateSync} from 'node:zlib';
import {createDriveProvider,readLimited} from './drive-provider.mjs';
import {createOperationalTokenProvider,OPERATIONAL_SCOPE} from './google-oauth-provider.mjs';
import {createMigrationManifest} from './migration-manifest.mjs';
import {createSupabaseVersionTransport} from './supabase-source-transport.mjs';
import {createSupabaseStorageSource,createPgMigrationLedger,createShadowCopyWorker} from './shadow-copy-worker.mjs';

const REF='rlfdvmiqkbitetatxkju', URL_SB='https://'+REF+'.supabase.co';
const BUCKET='flyer-shared-assets', REALM='hybrid-source-copy-acceptance-v1', MIME='image/png';
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{8,200}$/.test(x);
const sha=b=>createHash('sha256').update(b).digest('hex');
const assert=(yes,code)=>{if(!yes)throw Error(code);};
// Valid 1x1 RGB PNG with a synthetic identifier in its tEXt chunk. This avoids
// changing the staging bucket's existing image-only MIME allowlist.
export function syntheticPng(run,variant){
  assert(uuid(run)&&['source','denied'].includes(variant),'SOURCE_COPY_FIXTURE_INVALID');
  const signature=Buffer.from([137,80,78,71,13,10,26,10]);
  const chunk=(type,payload)=>{
    const raw=Buffer.concat([Buffer.from(type,'ascii'),payload]);let crc=0xffffffff;
    for(const b of raw){crc^=b;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
    const len=Buffer.alloc(4),checksum=Buffer.alloc(4);len.writeUInt32BE(payload.length);checksum.writeUInt32BE((crc^0xffffffff)>>>0);
    return Buffer.concat([len,raw,checksum]);
  };
  const header=Buffer.alloc(13);header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=2;
  const rgb=variant==='source'?[0,32,96,180]:[0,180,96,32];
  return Buffer.concat([signature,chunk('IHDR',header),chunk('tEXt',Buffer.from('Synthetic\0'+run+':'+variant)),chunk('IDAT',deflateSync(Buffer.from(rgb))),chunk('IEND',Buffer.alloc(0))]);
}
// Only fixed SQL templates are executed. Data is hex-encoded, never interpolated
// as SQL syntax. No arbitrary caller-supplied SQL or function name is supported.
export const sqlText=x=>{assert(typeof x==='string'&&x.length<=2048&&!x.includes('\0'),'SOURCE_COPY_SQL_VALUE_INVALID');return "convert_from(decode('"+Buffer.from(x).toString('hex')+"','hex'),'UTF8')";};
const sqlUUID=x=>{assert(uuid(x),'SOURCE_COPY_SQL_UUID_INVALID');return "'"+x+"'::uuid";};
const sqlInt=x=>{assert(Number.isSafeInteger(x)&&x>=0&&x<=64000000,'SOURCE_COPY_SQL_VALUE_INVALID');return String(x);};
const methods={claim_migration_copy:['uuid'],reserve_migration_object:['uuid','uuid','text','text','text'],commit_migration_copy:['uuid','uuid','text','text','text','text'],fail_migration_copy:['uuid','uuid','text','bool']};
export function ledgerStatement(query,args,planId){
  const match=/^select branchline_files\.([a-z_]+)\(([^)]*)\) as value$/.exec(query);
  const types=match&&Object.hasOwn(methods,match[1])?methods[match[1]]:null;
  assert(types&&args.length===types.length&&args[0]===planId&&match[2]===types.map((_,i)=>'$'+(i+1)).join(','),'SOURCE_COPY_LEDGER_SCOPE_DENIED');
  return 'select branchline_files.'+match[1]+'('+args.map((x,i)=>{
    if(types[i]==='uuid')return sqlUUID(x);
    if(types[i]==='text')return sqlText(x);
    assert(typeof x==='boolean','SOURCE_COPY_SQL_VALUE_INVALID');return x?'true':'false';
  }).join(',')+') as value';
}
export function fixturePolicy(run,uid){
  assert(uuid(run)&&uuid(uid),'SOURCE_COPY_SQL_UUID_INVALID');
  const name='hybrid_source_qa_'+run.replaceAll('-','');
  const key='hybrid-source-qa/'+run+'/source.png';
  // Identity, exact bucket/key, server-controlled app metadata and DB-clock
  // expiry: even an interrupted local process cannot leave lasting access.
  const create='create policy '+name+' on storage.objects for select to authenticated using (bucket_id='+sqlText(BUCKET)+' and name='+sqlText(key)+' and (select auth.uid())='+sqlUUID(uid)+" and (select auth.jwt())->'app_metadata'->>'hybrid_source_copy_run'="+sqlText(run)+" and clock_timestamp() < "+sqlText(new Date(Date.now()+30*60_000).toISOString())+'::timestamptz)';
  return {name,key,create,drop:'drop policy if exists '+name+' on storage.objects'};
}

async function jsonRequest(url,{method='GET',headers={},body,expected=[200],fetchImpl=fetch}={}){
  const response=await fetchImpl(url,{method,headers,body,redirect:'error',cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(30_000)});
  if(!expected.includes(response.status)){await response.body?.cancel().catch(()=>{});throw Error('SOURCE_COPY_HTTP_'+response.status);}
  const data=await readLimited(response,512_000);
  return data.length?JSON.parse(data.toString('utf8')):null;
}
const body=x=>JSON.stringify(x);
const JSON_HEADER={'Content-Type':'application/json','User-Agent':'BranchlineHybridStorage-SourceCopyQA/1.0'};
function rows(x,{allowEmpty=false}={}){if(x===null&&allowEmpty)return [];const r=Array.isArray(x)?x:x?.result??x?.rows??x?.data;assert(Array.isArray(r),'SOURCE_COPY_SQL_RESPONSE_INVALID');return r;}
// Sign out before banning the disposable identity. A ban can make logout
// return 403 without removing a session; never treat that response as cleanup.
// Even if sign-out fails, ban the identity, then independently verify zero
// Auth sessions and unrevoked refresh tokens. No other user is touched.
export async function revokeFixtureSession({signOut,disable,verifyNoSessions}){
  if(signOut)try{await signOut();}catch{/* independent verification below is authoritative */}
  await disable();
  assert(await verifyNoSessions()===true,'SOURCE_COPY_SESSION_CLEANUP_FAILED');
}

export async function mustDeny(url,headers,fetchImpl=fetch){
  const r=await fetchImpl(url,{headers,redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(20_000)});
  if(r.status===400){
    // Legacy hosted Storage returns HTTP 400 for a concealed object even when
    // its body reports 404/not_found. Never accept a generic 400: the exact
    // synthetic object must already have been independently verified to exist.
    let data;
    try{data=JSON.parse((await readLimited(r,4096)).toString('utf8'));}catch{throw Error('SOURCE_COPY_DENIAL_UNVERIFIED');}
    const status=data?.statusCode;
    assert((status===404||status==='404')&&data?.error==='not_found'&&data?.message==='Object not found','SOURCE_COPY_DENIAL_UNVERIFIED');
    return;
  }
  await r.body?.cancel().catch(()=>{});
  assert([401,403,404].includes(r.status),'SOURCE_COPY_DENIAL_UNVERIFIED');
}
async function mustDenyDrive(url,headers,fetchImpl=fetch){
  const r=await fetchImpl(url,{headers,redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(20_000)});
  if(r.status===404){await r.body?.cancel().catch(()=>{});return;}
  if(r.status===403){const data=JSON.parse((await readLimited(r,64000)).toString());assert(data?.error?.errors?.some(x=>['appNotAuthorizedToFile','insufficientFilePermissions'].includes(x.reason)),'SOURCE_COPY_PROTECTED_ROOT_UNVERIFIED');return;}
  await r.body?.cancel().catch(()=>{});throw Error('SOURCE_COPY_PROTECTED_ROOT_UNVERIFIED');
}

export async function runSourceCopy({pat,secret,publicKey,config,report,credential,fetchImpl=fetch,onProgress=()=>{}}){
  assert(/^sbp_fc[A-Za-z0-9_-]+$/.test(pat)&&/^sb_secret_[A-Za-z0-9_-]+$/.test(secret)&&/^sb_publishable_[A-Za-z0-9_-]+$/.test(publicKey),'SOURCE_COPY_CREDENTIAL_FORMAT_INVALID');
  const protectedRoots=[config.productionRootId,...(config.backupFolderIds??[])];
  assert(config.environment==='staging'&&config.supabaseStagingRef===REF&&config.projectId==='branchline-hybrid-storage'&&report.environment==='staging'&&report.applicationFoldersVerified===7&&report.protectedRootsDenied===protectedRoots.length&&protectedRoots.length>1&&id(config.myDriveRootId)&&id(report.rootId)&&protectedRoots.every(id)&&new Set([report.rootId,config.myDriveRootId,...protectedRoots]).size===protectedRoots.length+2,'SOURCE_COPY_STAGING_CONFIG_INVALID');
  assert(credential.enrolledScope===OPERATIONAL_SCOPE&&credential.expectedEmail===config.expectedEmail&&credential.clientId?.startsWith(config.projectNumber+'-')&&id(credential.ownerPermissionId),'SOURCE_COPY_DRIVE_CREDENTIAL_INVALID');
  const mgmt='https://api.supabase.com/v1/projects/'+REF;
  const sql=async(query,readOnly=true)=>rows(await jsonRequest(mgmt+'/database/query',{method:'POST',headers:{...JSON_HEADER,Authorization:'Bearer '+pat},body:body({query,read_only:readOnly}),expected:[200,201,204],fetchImpl}),{allowEmpty:!readOnly});
  const project=await jsonRequest(mgmt,{headers:{Authorization:'Bearer '+pat},fetchImpl});
  assert(project.id===REF&&project.name==='Branchline Unified Integration Staging'&&project.status==='ACTIVE_HEALTHY','SOURCE_COPY_PROJECT_NOT_VERIFIED');
  const pre=(await sql("select (select count(*) from storage.buckets where id='flyer-shared-assets' and not public and (allowed_mime_types is null or 'image/png'=any(allowed_mime_types)) and (file_size_limit is null or file_size_limit>=1024)) as private_bucket,(select count(*) from storage.objects where bucket_id='flyer-shared-assets' and name !~ '^hybrid-source-qa/[a-f0-9-]{36}/(source|denied)\\.png$') as other_objects,(select count(*) from pg_policies where schemaname='storage' and tablename='objects') as policies,(select relrowsecurity from pg_class where oid='storage.objects'::regclass) as rls,(select count(*) from pg_trigger where tgrelid='auth.users'::regclass and not tgisinternal) as auth_triggers"))[0];
  assert(Number(pre.private_bucket)===1&&Number(pre.other_objects)===0&&Number(pre.policies)===0&&pre.rls===true&&Number(pre.auth_triggers)===0,'SOURCE_COPY_STAGING_PREFLIGHT_FAILED');
  const token=createOperationalTokenProvider({...credential,fetchImpl});
  const google=async(path,opts={})=>jsonRequest('https://www.googleapis.com'+path,{...opts,headers:{...JSON_HEADER,Authorization:'Bearer '+await token.getAccessToken()},fetchImpl});
  const owner=await google('/drive/v3/about?fields=user(emailAddress,permissionId)');
  assert(owner.user?.permissionId===credential.ownerPermissionId&&owner.user?.emailAddress===config.expectedEmail,'SOURCE_COPY_DRIVE_OWNER_MISMATCH');
  for(const r of protectedRoots)await mustDenyDrive('https://www.googleapis.com/drive/v3/files/'+r+'?fields=id',{Authorization:'Bearer '+await token.getAccessToken()},fetchImpl);
  const appFolder=report.fixtures?.find(x=>x.application==='MegaFlyer Studio')?.folderId;
  assert(id(appFolder)&&![report.rootId,config.myDriveRootId,...protectedRoots].includes(appFolder),'SOURCE_COPY_DRIVE_FOLDER_UNVERIFIED');
  const driveConfig={getAccessToken:token.getAccessToken,ownerPermissionId:credential.ownerPermissionId,operationalRootId:report.rootId,backupFolderIds:protectedRoots,pinnedMyDriveRootId:config.myDriveRootId,fetchImpl};
  await createDriveProvider({...driveConfig,scopeFolderIds:[appFolder]}).verifyFolder(appFolder);
  onProgress('SOURCE_COPY_STAGING_AND_PROTECTED_ROOTS_VERIFIED');

  const run=randomUUID(),scopeId=randomUUID(),planId=randomUUID(),email='hybrid-source-qa-'+run+'@example.invalid';
  const password=randomBytes(32).toString('hex')+'Aa1!',key='hybrid-source-qa/'+run+'/source.png',deniedKey='hybrid-source-qa/'+run+'/denied.png';
  const bytes=syntheticPng(run,'source'),deniedBytes=syntheticPng(run,'denied');
  const hash=sha(bytes),sourceRealm='staging-source-'+run,targetKey='synthetic/'+run;
  const admin=(suffix,method='GET',payload)=>jsonRequest(URL_SB+'/auth/v1/admin'+suffix,{method,headers:{...JSON_HEADER,apikey:secret},body:payload===undefined?undefined:body(payload),expected:[200,201],fetchImpl});
  const upload=async(k,b)=>jsonRequest(URL_SB+'/storage/v1/object/'+BUCKET+'/'+k,{method:'POST',headers:{apikey:secret,'User-Agent':JSON_HEADER['User-Agent'],'Content-Type':MIME,'x-upsert':'false'},body:b,expected:[200,201],fetchImpl});
  const authenticatedObject=k=>URL_SB+'/storage/v1/object/authenticated/'+BUCKET+'/'+k;
  let uid=null,policy=null,login=null,attempted=false,policyTouched=false,done=false,cleanup=true,output=null;
  try{
    attempted=true;
    const u=await admin('/users','POST',{email,password,email_confirm:true,app_metadata:{hybrid_source_copy_run:run}});
    assert(uuid(u.id)&&u.email===email&&u.app_metadata?.hybrid_source_copy_run===run,'SOURCE_COPY_TEMP_USER_UNVERIFIED');uid=u.id;
    // The Auth reader must never have an application profile.
    const profile=(await sql('select count(*) as n from public.user_profiles where id='+sqlUUID(uid)))[0];
    assert(Number(profile.n)===0,'SOURCE_COPY_TEMP_USER_PROFILE_PRESENT');
    await upload(key,bytes);await upload(deniedKey,deniedBytes);
    const fixtures=await sql("select name,metadata->>'size' as size from storage.objects where bucket_id="+sqlText(BUCKET)+' and name in ('+sqlText(key)+','+sqlText(deniedKey)+') and archived_at is null and coalesce(is_delete_marker,false)=false');
    assert(fixtures.length===2&&fixtures.some(r=>r.name===key&&Number(r.size)===bytes.length)&&fixtures.some(r=>r.name===deniedKey&&Number(r.size)===deniedBytes.length),'SOURCE_COPY_FIXTURE_UPLOAD_UNVERIFIED');
    await mustDeny(authenticatedObject(key),{apikey:publicKey},fetchImpl);
    policy=fixturePolicy(run,uid);policyTouched=true;await sql(policy.create,false);
    login=await jsonRequest(URL_SB+'/auth/v1/token?grant_type=password',{method:'POST',headers:{...JSON_HEADER,apikey:publicKey},body:body({email,password}),fetchImpl});
    assert(login.user?.id===uid&&typeof login.access_token==='string','SOURCE_COPY_USER_LOGIN_UNVERIFIED');
    const headers={apikey:publicKey,Authorization:'Bearer '+login.access_token};
    const identity=await jsonRequest(URL_SB+'/auth/v1/user',{headers,fetchImpl});
    assert(identity.id===uid&&identity.email===email&&identity.app_metadata?.hybrid_source_copy_run===run,'SOURCE_COPY_TEMP_USER_UNVERIFIED');
    await mustDeny(authenticatedObject(deniedKey),headers,fetchImpl);
    onProgress('SOURCE_COPY_TEMP_READER_EXACT_PATH_VERIFIED');

    // A uniquely reserved, owner-only folder directly under the verified staging
    // root. The provider rechecks ancestry and ACL before any file write.
    const generated=await google('/drive/v3/files/generateIds?count=1&space=drive&type=files');
    const parent=generated.ids?.[0];
    assert(generated.ids?.length===1&&id(parent)&&![report.rootId,config.myDriveRootId,appFolder,...protectedRoots].includes(parent),'SOURCE_COPY_FOLDER_RESERVATION_FAILED');
    const folder=await google('/drive/v3/files?fields=id',{method:'POST',body:body({id:parent,name:'MegaFlyer synthetic source copy '+run,mimeType:'application/vnd.google-apps.folder',parents:[report.rootId],appProperties:{branchlineSourceCopyRun:run}})});
    assert(folder.id===parent,'SOURCE_COPY_FOLDER_CREATE_FAILED');
    const drive=createDriveProvider({...driveConfig,scopeFolderIds:[parent]});await drive.verifyFolder(parent);
    // Fixed scoped metadata query. The admin SQL connection is used only for
    // staging setup and a ledger receipt; the object bytes use the RLS reader.
    const sourceClient={query:async(query,args)=>{
      assert(query.startsWith('select id::text, version,')&&args.length===2&&args[0]===BUCKET&&args[1]===key,'SOURCE_COPY_SOURCE_SCOPE_DENIED');
      return {rows:await sql("select id::text,version,to_char(updated_at at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') as updated_at,metadata->>'size' as size,metadata->>'mimetype' as mime,metadata->>'eTag' as etag from storage.objects where bucket_id="+sqlText(BUCKET)+' and name='+sqlText(key)+' and archived_at is null and coalesce(is_delete_marker,false)=false')};
    }};
    let manifest;
    const transport=createSupabaseVersionTransport({projectRef:REF,allowedBuckets:[BUCKET],authorizeSource:a=>manifest.authorizeSource(a),getReadSession:async()=>({publishableKey:publicKey,accessToken:login.access_token}),fetchImpl,enabled:true});
    const source=createSupabaseStorageSource({client:sourceClient,downloadExactVersion:transport});
    const snapshot=await source.snapshot({bucket:BUCKET,key});
    assert(snapshot.sizeBytes===bytes.length&&snapshot.mimeType===MIME,'SOURCE_COPY_FIXTURE_METADATA_MISMATCH');
    await sql('insert into branchline_files.scopes(id,app,authority_realm,access_scope,subject_key) values('+sqlUUID(scopeId)+",'megaflyer',"+sqlText(REALM)+",'company',"+sqlText(run)+')',false);
    const entry={projectRef:REF,sourceRealm,bucket:BUCKET,key,versionId:snapshot.versionId,revision:snapshot.revision,sizeBytes:bytes.length,mimeType:MIME,scopeId,app:'megaflyer',scopeType:'company',visibility:'legacy-shared-asset-access',authorityRealm:REALM,subjectKey:run,targetKey,parentId:parent,referenceId:run,reviewed:true,uniformVisibility:true};
    manifest=createMigrationManifest({entries:[entry],operationalRootId:report.rootId,protectedRootIds:protectedRoots,enabled:true,
      verifyScope:async s=>{
        if(s!==scopeId)return null;
        const r=(await sql('select id::text,app,authority_realm as realm,access_scope as "scopeType",subject_key as "subjectKey" from branchline_files.scopes where id='+sqlUUID(scopeId)))[0];
        return r?{...r,uniformVisibility:r.app==='megaflyer'&&r.realm===REALM&&r.subjectKey===run}:null;
      },
      verifyReference:async e=>{
        if(e.referenceId!==run||e.key!==key||e.bucket!==BUCKET||e.projectRef!==REF)return false;
        const now=await source.snapshot({bucket:BUCKET,key});return now.revision===snapshot.revision&&now.versionId===snapshot.versionId;
      }});
    const sourceBytes=await source.read({bucket:BUCKET,key,snapshot});
    assert(sourceBytes.equals(bytes),'SOURCE_COPY_SOURCE_HASH_MISMATCH');
    onProgress('SOURCE_COPY_EXACT_VERSION_SOURCE_READ_VERIFIED');
    await sql('insert into branchline_files.migration_copies(id,scope_id,source_realm,source_bucket,source_key,source_revision,expected_size,mime_type,target_key) values('+[sqlUUID(planId),sqlUUID(scopeId),sqlText(sourceRealm),sqlText(BUCKET),sqlText(key),sqlText(snapshot.revision),sqlInt(bytes.length),sqlText(MIME),sqlText(targetKey)].join(',')+')',false);
    const ledger=createPgMigrationLedger({query:async(q,a)=>({rows:await sql(ledgerStatement(q,a,planId),false)})});
    const worker=createShadowCopyWorker({ledger,sources:new Map([[sourceRealm,source]]),drive,authorizePlan:manifest.authorizePlan,parentForScope:manifest.parentForScope,enabled:true});
    const result=await worker.run(planId);
    assert(result.state==='verified'&&result.id===planId&&Number(result.sizeBytes)===bytes.length,result.code&&/^[A-Z_0-9]+$/.test(result.code)?result.code:'SOURCE_COPY_LEDGER_UNVERIFIED');
    const receipt=(await sql('select c.state,c.attempts,c.sha256,o.drive_file_id,o.drive_parent_id,(select count(*) from branchline_files.files where scope_id=c.scope_id) as file_refs,(select count(*) from branchline_files.versions where scope_id=c.scope_id) as versions,(select count(*) from branchline_files.objects where scope_id=c.scope_id) as physical_objects from branchline_files.migration_copies c join branchline_files.objects o on o.id=c.object_id and o.scope_id=c.scope_id where c.id='+sqlUUID(planId)+' and c.scope_id='+sqlUUID(scopeId)))[0];
    assert(receipt?.state==='verified'&&Number(receipt.attempts)===1&&receipt.sha256===hash&&receipt.drive_parent_id===parent&&Number(receipt.file_refs)===0&&Number(receipt.versions)===0&&Number(receipt.physical_objects)===1,'SOURCE_COPY_RECEIPT_MISMATCH');
    const dest=await drive.read({fileId:receipt.drive_file_id,parentId:parent,sha256:hash,sizeBytes:bytes.length,mimeType:MIME});
    assert(dest.equals(bytes)&&(await worker.run(planId)).state==='verified','SOURCE_COPY_REPLAY_UNVERIFIED');
    assert((await source.snapshot({bucket:BUCKET,key})).revision===snapshot.revision,'SOURCE_COPY_SOURCE_CHANGED');
    onProgress('SOURCE_COPY_LEDGER_READBACK_REPLAY_VERIFIED');
    output={result:'STAGING_SOURCE_COPY_PASSED',environment:'staging',run,scopeId,planId,bytes:bytes.length,sha256:hash,sourceRetained:true,sourceVersionVerified:true,destinationVerified:true,receiptVerified:true,replayVerified:true,anonymousDenied:true,otherPathDenied:true,protectedRootsDenied:protectedRoots.length,liveReferencesCreated:0,ledgerContext:'staging-management-test-only'};
    done=true;
  } finally {
    // Remove even a policy whose creation response was lost; confirm absence.
    // No deletion of source files, Drive files or registry audit evidence.
    if(policyTouched){try{
      await sql(policy.drop,false);
      const p=(await sql("select count(*) as n from pg_policies where schemaname='storage' and tablename='objects' and policyname="+sqlText(policy.name)))[0];
      assert(Number(p.n)===0,'SOURCE_COPY_POLICY_CLEANUP_FAILED');
      if(login?.access_token)await mustDeny(authenticatedObject(key),{apikey:publicKey,Authorization:'Bearer '+login.access_token},fetchImpl);
      onProgress('SOURCE_COPY_TEMP_POLICY_REMOVED');
    }catch{cleanup=false;onProgress('SOURCE_COPY_POLICY_CLEANUP_REQUIRED');}}
    if(attempted){try{
      const matches=await sql("select id::text from auth.users where email="+sqlText(email)+" and raw_app_meta_data->>'hybrid_source_copy_run'="+sqlText(run),false);
      assert(matches.length<=1&&(!uid||matches[0]?.id===uid),'SOURCE_COPY_USER_CLEANUP_FAILED');
      if(matches.length===1){
        const userId=matches[0].id;assert(uuid(userId),'SOURCE_COPY_USER_CLEANUP_FAILED');
        const u=await admin('/users/'+userId);assert(u.id===userId&&u.email===email&&u.app_metadata?.hybrid_source_copy_run===run,'SOURCE_COPY_USER_CLEANUP_FAILED');
        await revokeFixtureSession({
          signOut:login?.access_token?()=>jsonRequest(URL_SB+'/auth/v1/logout?scope=local',{method:'POST',headers:{apikey:publicKey,Authorization:'Bearer '+login.access_token},expected:[200,204],fetchImpl}):null,
          disable:async()=>{
            await admin('/users/'+userId,'PUT',{ban_duration:'8760h'});
            const after=await admin('/users/'+userId);
            assert(after.id===userId&&Date.parse(after.banned_until)>Date.now(),'SOURCE_COPY_USER_CLEANUP_FAILED');
          },
          verifyNoSessions:async()=>{
            const c=(await sql("select (select count(*) from auth.sessions where user_id="+sqlUUID(userId)+") as sessions,(select count(*) from auth.refresh_tokens where user_id="+sqlText(userId)+" and coalesce(revoked,false)=false) as unrevoked_refresh",false))[0];
            return Number(c?.sessions)===0&&Number(c?.unrevoked_refresh)===0;
          }
        });
        onProgress('SOURCE_COPY_TEMP_USER_DISABLED');
        onProgress('SOURCE_COPY_TEMP_SESSIONS_REVOKED');
      }
    }catch{cleanup=false;onProgress('SOURCE_COPY_USER_CLEANUP_REQUIRED');}}
    if(!cleanup)throw Error('SOURCE_COPY_CLEANUP_REQUIRED');
  }
  assert(done&&cleanup,'SOURCE_COPY_NOT_VERIFIED');
  return {...output,temporaryPolicyRemoved:true,temporaryUserDisabled:true,temporarySessionsRevoked:true,verifiedAt:new Date().toISOString()};
}

const unprotect=String.raw`
$ErrorActionPreference='Stop'
$p=Join-Path $env:LOCALAPPDATA 'BranchlineHybridStorage\staging\oauth.dpapi'
$secure=ConvertTo-SecureString -String ([IO.File]::ReadAllText($p))
$ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try{[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);[Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr))}
finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr);$secure.Dispose()}
`;
async function readCredential(){
  return new Promise((resolve,reject)=>{
    const p=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',unprotect],{windowsHide:true,stdio:['ignore','pipe','ignore']});
    const chunks=[];let n=0;
    p.stdout.on('data',b=>{n+=b.length;if(n>64000){p.kill();reject(Error('SOURCE_COPY_CREDENTIAL_UNAVAILABLE'));}else chunks.push(b);});
    p.once('error',()=>reject(Error('SOURCE_COPY_CREDENTIAL_UNAVAILABLE')));
    p.once('close',c=>{try{assert(c===0,'SOURCE_COPY_CREDENTIAL_UNAVAILABLE');resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{reject(Error('SOURCE_COPY_CREDENTIAL_UNAVAILABLE'));}finally{for(const b of chunks)b.fill(0);}});
  });
}
async function main(){
  assert(process.platform==='win32'&&process.env.LOCALAPPDATA&&process.argv.length===2&&!process.stdin.isTTY,'SOURCE_COPY_LOCAL_OWNER_RUN_REQUIRED');
  const pieces=[];let length=0;for await(const chunk of process.stdin){length+=chunk.length;assert(length<=16000,'SOURCE_COPY_INPUT_INVALID');pieces.push(chunk);}
  let env;try{env=JSON.parse(Buffer.concat(pieces).toString('utf8').replace(/^\uFEFF/,''));}finally{for(const b of pieces)b.fill(0);}
  const dir=join(process.env.LOCALAPPDATA,'BranchlineHybridStorage','staging');
  const parse=async p=>JSON.parse((await readFile(p,'utf8')).replace(/^\uFEFF/,''));
  const config=await parse(new URL('./staging-probe.private.json',import.meta.url));
  const {publishableKey:publicKey}=await parse(new URL('./staging-acceptance-public.private.json',import.meta.url));
  const reports=(await readdir(dir)).filter(n=>/^synthetic-probe-report-[0-9TZ-]+\.json$/.test(n)).sort();
  assert(reports.length>0,'SOURCE_COPY_PRIOR_DRIVE_REPORT_MISSING');
  const report=await parse(join(dir,reports.at(-1)));
  const result=await runSourceCopy({...env,publicKey,config,report,credential:await readCredential(),onProgress:console.log});
  await writeFile(join(dir,'source-copy-acceptance-'+result.run+'.json'),JSON.stringify(result,null,2),{flag:'wx',mode:0o600});
  console.log('STAGING_SOURCE_COPY_PASSED: one retained synthetic source; exact authenticated read, independent Drive readback, ledger receipt and replay verified; temporary access removed.');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{
  const c=e?.code??e?.message;
  console.error(typeof c==='string'&&/^(SOURCE_COPY|SOURCE|DRIVE|MIGRATION|OAUTH)_[A-Z0-9_]+$/.test(c)?c:'SOURCE_COPY_ACCEPTANCE_FAILED');
  process.exitCode=1;
});

