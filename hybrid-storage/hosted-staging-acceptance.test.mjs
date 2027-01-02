import test from 'node:test';
import assert from 'node:assert/strict';
import {createHostedStagingAcceptance} from './hosted-staging-acceptance.mjs';
const url='https://abcdefghijklmnopqrst.supabase.co',runId='11111111-1111-1111-1111-111111111111',actor='22222222-2222-2222-2222-222222222222',session='33333333-3333-3333-3333-333333333333',key='a'.repeat(64);
const folders=[{scopeId:'44444444-4444-4444-4444-444444444444',folderId:'synthetic_a'},{scopeId:'55555555-5555-5555-5555-555555555555',folderId:'synthetic_b'},{scopeId:'66666666-6666-6666-6666-666666666666',folderId:'synthetic_c'}];
const now=()=>12345;
const config={environment:'staging',expectedStagingUrl:url,operator:{key,expiresAt:now()+10000},runId,scopeFolders:folders};
function setup(options={}){
  const calls=[];let authCount=0;
  const pool={connect:async()=>({query:async(sql,args)=>{
    calls.push({sql,args});if(sql.includes('select id from branchline_files.scopes'))return {rows:[{id:options.unmapped?'77777777-7777-7777-7777-777777777777':args[3]==='TEST-B'?folders[1].scopeId:folders[0].scopeId}]};
    if(sql.includes('select f.logical_key as key'))return {rows:[]};
    if(sql.includes('count(*)::text as objects'))return {rows:[{objects:'2',verifiedBytes:'240'}]};
    return {rows:[]};},release:()=>{}})};
  const drive={read:async()=>{throw Error('DRIVE_NOT_EXPECTED');},put:async()=>{throw Error('DRIVE_NOT_EXPECTED');}};
  const fetchImpl=async(path)=>{calls.push({path});if(path.endsWith('/auth/v1/user'))return Response.json({id:actor});authCount++;
    if(options.revoke&&authCount>1)return Response.json({ok:false},{status:401});
    return Response.json({ok:true,account:{role:'BRANCH_USER',legacyRole:'TEAM LEADER',branchCode:options.branch??'TEST-A',mustChangePassword:false}});};
  const handle=createHostedStagingAcceptance({runtimeUrl:url,config:options.config??config,pool,drive,publishableKey:'public-key',fetchImpl,now});
  const invoke=(body,headers={})=>handle(new Request(`${url}/functions/v1/hybrid-storage-staging-acceptance`,{method:'POST',headers:{Authorization:'Bearer fake.jwt.value','x-ptg-session-id':session,'x-branchline-acceptance-key':key,...headers},body:JSON.stringify(body)}));
  return {invoke,calls};
}
test('disabled/anonymous operator gets no DB or auth requests',async()=>{for(const options of [{config:{...config,environment:'production'}},{}]){const s=setup(options),r=await s.invoke({phase:'absent'},{'x-branchline-acceptance-key':'wrong'});assert.equal(r.status,401);assert.equal(s.calls.length,0);}});
test('caller cannot select a folder, scope, arbitrary file or app',async()=>{const s=setup();for(const extra of [{scopeId:folders[1].scopeId},{fileId:'secret'},{app:'megaframe'},{bytes:'confidential'}])assert.equal((await s.invoke({phase:'absent',...extra})).status,400);assert.equal(s.calls.length,0);});
test('operator key alone cannot authorize a user',async()=>{const s=setup();const r=await s.invoke({phase:'absent'},{Authorization:''});assert.equal(r.status,403);assert.equal(s.calls.length,0);});
test('separate signed-in branches bind separate DB scopes without exposing IDs',async()=>{for(const [branch,ordinal] of [['TEST-A',1],['TEST-B',2]]){const s=setup({branch}),r=await s.invoke({phase:'absent'}),body=await r.json();assert.equal(r.status,200);assert.equal(body.scopeOrdinal,ordinal);assert.equal(body.absent,true);assert.equal(JSON.stringify(body).includes(folders[ordinal-1].scopeId),false);const lookup=s.calls.find(x=>x.sql?.includes('select f.logical_key'));assert.equal(lookup.args[0],folders[ordinal-1].scopeId);}});
test('revoked app session and unmapped runtime scope are denied',async()=>{for(const options of [{revoke:true},{unmapped:true}]){const s=setup(options);assert.equal((await s.invoke({phase:'usage'})).status,403);assert.equal(s.calls.some(x=>x.sql?.includes('count(*)::text as objects')),false);}});
test('usage returns aggregate numbers only after recheck',async()=>{const s=setup();const r=await s.invoke({phase:'usage'});assert.equal(r.status,200);assert.deepEqual(await r.json(),{result:'STAGING_ACCEPTANCE_PASSED',phase:'usage',role:'BRANCH_USER',scopeOrdinal:1,objects:'2',verifiedBytes:'240'});});
