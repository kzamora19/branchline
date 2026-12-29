import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixturePolicy,ledgerStatement,runSourceCopy,sqlText} from './staging-source-copy-acceptance.mjs';
const scope='https://www.googleapis.com/auth/drive.file';
const ref='rlfdvmiqkbitetatxkju';
const owner='ownerPermission1',root='stagingRoot1',myRoot='myDriveRoot1',app='megaFlyerApp1',production='productionRoot1';
const backups=['backupRoot1','backupRoot2'];
const email='owner@example.invalid',uid='77e75cdc-5d13-4bca-aa1f-b04a379d00ea';
const json=(x,status=200)=>new Response(JSON.stringify(x),{status,headers:{'content-type':'application/json'}});
const options={
  pat:'sbp_fcSyntheticOnly',secret:'sb_secret_SyntheticOnly',publicKey:'sb_publishable_SyntheticOnly',
  config:{environment:'staging',supabaseStagingRef:ref,projectId:'branchline-hybrid-storage',projectNumber:'1234567890',expectedEmail:email,productionRootId:production,backupFolderIds:backups,myDriveRootId:myRoot},
  report:{environment:'staging',applicationFoldersVerified:7,protectedRootsDenied:3,rootId:root,fixtures:[{application:'MegaFlyer Studio',folderId:app}]},
  credential:{enrolledScope:scope,expectedEmail:email,ownerPermissionId:owner,clientId:'1234567890-test',clientSecret:'synthetic',refreshToken:'synthetic'}
};
test('SQL values never interpolate source text as syntax',()=>{
  const input="x'); drop table storage.objects; --";
  const output=sqlText(input);
  assert.equal(output,"convert_from(decode('"+Buffer.from(input).toString('hex')+"','hex'),'UTF8')");
  assert.throws(()=>sqlText('bad\0value'),/SQL_VALUE_INVALID/);
});
test('ledger call accepts only the exact run plan and four known templates',()=>{
  const plan=randomUUID(),other=randomUUID(),lease=randomUUID();
  assert.match(ledgerStatement('select branchline_files.claim_migration_copy($1) as value',[plan],plan),/::uuid/);
  assert.throws(()=>ledgerStatement('select branchline_files.claim_migration_copy($1) as value',[other],plan),/SCOPE_DENIED/);
  assert.throws(()=>ledgerStatement('select branchline_files.delete_everything($1) as value',[plan],plan),/SCOPE_DENIED/);
  assert.throws(()=>ledgerStatement('select branchline_files.claim_migration_copy($1); select 1',[plan],plan),/SCOPE_DENIED/);
  assert.throws(()=>ledgerStatement('select branchline_files.fail_migration_copy($1,$2,$3,$4) as value',[plan,lease,'ERR','false'],plan),/VALUE_INVALID/);
});
test('temporary policy is SELECT-only, UUID-bound, exact path and expiring',()=>{
  const run=randomUUID(),p=fixturePolicy(run,uid);
  assert.match(p.create,/for select to authenticated using/);
  assert.match(p.create,/auth\.uid\(\)/);
  assert.match(p.create,/auth\.jwt\(\)/);
  assert.match(p.create,/clock_timestamp\(\) </);
  assert.ok(p.create.includes(sqlText('flyer-shared-assets'))&&p.create.includes(sqlText(p.key))&&p.create.includes(sqlText(run)));
  assert.equal(p.key,'hybrid-source-qa/'+run+'/source.json');
  assert.equal(p.drop,'drop policy if exists '+p.name+' on storage.objects');
  assert.throws(()=>fixturePolicy('invalid; drop policy x',uid),/UUID_INVALID/);
});
test('invalid production config is refused before any network I/O',async()=>{
  let calls=0;
  await assert.rejects(runSourceCopy({...options,config:{...options.config,environment:'production'},fetchImpl:async()=>{calls++;}}),/STAGING_CONFIG_INVALID/);
  assert.equal(calls,0);
});
test('incorrect live project is refused before any mutation',async()=>{
  const calls=[];
  await assert.rejects(runSourceCopy({...options,fetchImpl:async(u,o)=>{calls.push([u,o.method]);return json({id:ref,name:'Production',status:'ACTIVE_HEALTHY'});}}),/PROJECT_NOT_VERIFIED/);
  assert.equal(calls.length,1);assert.equal(calls[0][1],'GET');
});
test('existing Storage policies block the exercise before fixture or credential use',async()=>{
  const calls=[];
  await assert.rejects(runSourceCopy({...options,fetchImpl:async(u,o)=>{calls.push([u,o.method]);return u.endsWith('/database/query')?json([{private_bucket:1,other_objects:0,policies:1,rls:true,auth_triggers:0}]):json({id:ref,name:'Branchline Unified Integration Staging',status:'ACTIVE_HEALTHY'});}}),/PREFLIGHT_FAILED/);
  assert.equal(calls.length,2);
});
test('protected root visibility aborts before any Auth user, Storage or Drive mutation',async()=>{
  const calls=[];
  await assert.rejects(runSourceCopy({...options,fetchImpl:async(u,o)=>{
    calls.push([u,o.method]);
    if(u.endsWith('/database/query'))return json([{private_bucket:1,other_objects:0,policies:0,rls:true,auth_triggers:0}]);
    if(u.includes('api.supabase.com'))return json({id:ref,name:'Branchline Unified Integration Staging',status:'ACTIVE_HEALTHY'});
    if(u.includes('oauth2.googleapis.com'))return json({access_token:'fake-token',token_type:'Bearer',expires_in:3600,scope});
    if(u.includes('/about?'))return json({user:{emailAddress:email,permissionId:owner}});
    return json({id:production});
  }}),/PROTECTED_ROOT_UNVERIFIED/);
  assert.ok(!calls.some(([u,m])=>u.includes('.supabase.co/auth/')||u.includes('/storage/v1/')||u.includes('/drive/v3/files?')&&m==='POST'));
});
test('an interrupted synthetic upload still bans the exact marker-bound temporary identity',async()=>{
  let created,disabled=false,uploaded=false;const progress=[];
  const fetchImpl=async(u,o)=>{
    if(u.endsWith('/database/query')){
      const q=JSON.parse(o.body).query;
      if(q.includes('private_bucket'))return json([{private_bucket:1,other_objects:0,policies:0,rls:true,auth_triggers:0}]);
      if(q.includes('public.user_profiles'))return json([{n:0}]);
      if(q.includes('from auth.users'))return json([{id:uid}]);
      throw Error('Unexpected SQL');
    }
    if(u.includes('api.supabase.com'))return json({id:ref,name:'Branchline Unified Integration Staging',status:'ACTIVE_HEALTHY'});
    if(u.includes('oauth2.googleapis.com'))return json({access_token:'fake-token',token_type:'Bearer',expires_in:3600,scope});
    if(u.includes('/about?'))return json({user:{emailAddress:email,permissionId:owner}});
    if(u.includes('/drive/v3/files/')){
      const folder=u.split('/files/')[1].split(/[/?]/)[0];
      if([production,...backups].includes(folder))return json({},404);
      if(u.includes('/permissions?'))return json({permissions:[{id:owner,type:'user',role:'owner',deleted:false}]});
      return json({id:folder,mimeType:'application/vnd.google-apps.folder',parents:[folder===root?myRoot:root],trashed:false,shared:false,owners:[{permissionId:owner}]});
    }
    if(u.endsWith('/auth/v1/admin/users')&&o.method==='POST'){
      const b=JSON.parse(o.body);created={id:uid,email:b.email,app_metadata:b.app_metadata};return json(created,201);
    }
    if(u.endsWith('/auth/v1/admin/users/'+uid)){
      if(o.method==='PUT'){assert.equal(JSON.parse(o.body).ban_duration,'8760h');disabled=true;}
      return json({...created,...(disabled?{banned_until:new Date(Date.now()+86400000).toISOString()}: {})});
    }
    if(u.includes('/storage/v1/object/')){uploaded=true;return json({},503);}
    throw Error('Unexpected network route');
  };
  await assert.rejects(runSourceCopy({...options,fetchImpl,onProgress:x=>progress.push(x)}),/HTTP_503/);
  assert.equal(uploaded,true);assert.equal(disabled,true);
  assert.ok(progress.includes('SOURCE_COPY_TEMP_USER_DISABLED'));
});

