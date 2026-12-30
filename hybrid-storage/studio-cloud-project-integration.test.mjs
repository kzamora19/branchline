import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {bindStudioCloudProjectIntegration,createStudioProjectDigestReader,STUDIO_PROJECT_DIGEST_SQL} from './studio-cloud-project-integration.mjs';
import {createStudioCloudProofContext} from './studio-cloud-proof-context.mjs';

const id=n=>`${n.repeat(8)}-${n.repeat(4)}-${n.repeat(4)}-${n.repeat(4)}-${n.repeat(12)}`;
const actor=id('1'),proof=id('2'),appSessionId=id('3'),authSessionId=id('4'),branchId=id('5');
const time=Date.parse('2026-12-30T00:00:00Z'),expiresAt=new Date(time+600000).toISOString();
function fixture({studio='megaframe',enabled=true}={}){
  const app=studio==='megaframe'?'megaframe':'megaflyer',recordKey=studio==='megaframe'?'project_fixture':'p:current';
  const legacy={version:4,iv:'abcdefghijklmnop',encrypted:'abcdefghijklmnopqrstuvwxyz',updated_at:'fixture'};
  const bytes=Buffer.from(JSON.stringify({iv:legacy.iv,encrypted:legacy.encrypted})),sha256=createHash('sha256').update(bytes).digest('hex');
  const proven={ok:true,proofConsumed:true,actorId:actor,sessionId:proof,appSessionId,authSessionId,branchId,branchCode:'TEST',expiresAt};
  const live={studioId:studio,proofSessionId:proof,proofAppSessionId:appSessionId,proofExpiresAt:expiresAt,proofRevokedAt:null,
    authSessionVerified:true,legacyReadAllowed:true,recordKey,branchCode:'TEST',profile:{id:actor,is_active:true,must_change_password:false,role_key:'BRANCH_USER',legacy_role:'TEAM LEADER',session_version:'7'},
    row:{id:appSessionId,auth_session_id:authSessionId,branch_id:branchId,user_id:actor,revoked_at:null,session_version:'7',expires_at:expiresAt,last_activity_at:new Date(time-1000).toISOString(),remember_device:false}};
  let dbRole='branchline_studio_project_source_staging',security='on',dbReads=0,legacyReads=0,shadowReads=0,mappingReads=0,sourceRow={studio_id:studio,owner_ptg_id:actor,record_key:recordKey,version:4,sha256,size_bytes:bytes.length};
  let mapping={state:'verified',app,realm:'ptg-staging',actor,key:recordKey,legacyVersion:4,revision:'1',sourceSha256:sha256,sourceSizeBytes:bytes.length};
  const releases=[],reports=[],calls=[];
  const config={environment:'staging',enabled,studio,realm:'ptg-staging',proven,recordKey,now:()=>time,
    pool:{async connect(){return {async query(sql,args){calls.push(sql);if(['begin read only','commit','rollback'].includes(sql))return {rows:[]};
      if(sql.startsWith('select current_user'))return {rows:[{role:dbRole,read_only:'on',row_security:security}]};
      if(sql.includes('set_config')){assert.deepEqual(args,[studio,actor,recordKey,'4']);return {rows:[]};}
      assert.equal(sql,STUDIO_PROJECT_DIGEST_SQL);assert.deepEqual(args,[studio,actor,recordKey,4]);dbReads++;return {rows:sourceRow?[{...sourceRow}]:[]};},release(discard){releases.push(discard);}};}},
    recheck:async()=>live,legacyRead:async a=>{legacyReads++;assert.deepEqual(a,{recordKey,actor});return legacy;},
    lookupVerifiedMapping:async a=>{mappingReads++;assert.deepEqual(a,{app,realm:'ptg-staging',actor,recordKey,legacyVersion:4});return mapping;},
    readShadow:async a=>{shadowReads++;assert.equal(a.key,recordKey);return {key:recordKey,revision:'1',mimeType:'application/json',bytes};},report:async v=>reports.push(v)};
  return {config,live,legacy,releases,reports,calls,run:()=>bindStudioCloudProjectIntegration(config).read(),counts:()=>({dbReads,legacyReads,shadowReads,mappingReads}),
    role:v=>dbRole=v,rls:v=>security=v,source:v=>sourceRow=v,sourcePatch:v=>Object.assign(sourceRow,v),mappingPatch:v=>Object.assign(mapping,v)};
}
for(const studio of ['megaframe','flyer'])test('exact encrypted '+studio+' project digest and verified copy parity preserves legacy result',async()=>{
  const f=fixture({studio});assert.equal(await f.run(),f.legacy);assert.deepEqual(f.reports,[{app:studio==='flyer'?'megaflyer':studio,outcome:'match'}]);
  assert.equal(f.counts().dbReads,3);assert.equal(f.counts().shadowReads,1);assert.ok(f.releases.every(x=>x===false));
});
test('default-off preserves legacy and never reaches source or shadow',async()=>{
  const f=fixture({enabled:undefined});delete f.config.enabled;assert.equal(await f.run(),f.legacy);assert.deepEqual(f.counts(),{dbReads:0,legacyReads:1,shadowReads:0,mappingReads:0});assert.deepEqual(f.reports,[]);
});
test('production, unconsumed proof and wrong studio key cannot bind',()=>{
  for(const patch of [{environment:'production'},{recordKey:'p:current'},{proven:{...fixture().config.proven,proofConsumed:false}}]){
    const f=fixture();assert.throws(()=>bindStudioCloudProjectIntegration({...f.config,...patch}),/STUDIO_PROJECT_CONTEXT_DENIED/);assert.equal(f.counts().legacyReads,0);}
});
test('invalid real Auth session, different app session, branch, record and proof binding denied before legacy or DB',async()=>{
  for(const mutate of [l=>l.authSessionVerified=false,l=>l.row.auth_session_id=id('9'),l=>l.row.id=id('9'),l=>l.row.branch_id=id('9'),l=>l.proofAppSessionId=id('9'),l=>l.recordKey='project_other',l=>l.legacyReadAllowed=false,l=>l.profile.legacy_role='PS']){
    const f=fixture();mutate(f.live);await assert.rejects(f.run(),{code:'ACCESS_DENIED'});assert.equal(f.counts().legacyReads,0);assert.equal(f.counts().dbReads,0);}
});
test('incorrect database role and RLS-off never query the legacy table, old delivery survives',async()=>{
  for(const mutate of [f=>f.role('postgres'),f=>f.rls('off')]){const f=fixture();mutate(f);assert.equal(await f.run(),f.legacy);assert.equal(f.counts().dbReads,0);assert.equal(f.counts().shadowReads,0);assert.deepEqual(f.releases,[true]);assert.equal(f.reports[0].outcome,'shadow-unavailable');}
});
test('exact source tuple and digest checked before verified mapping or shadow read',async()=>{
  for(const patch of [{owner_ptg_id:id('9')},{studio_id:'flyer'},{record_key:'project_other'},{version:5},{sha256:'a'.repeat(64)},{size_bytes:200}]){const f=fixture();f.sourcePatch(patch);assert.equal(await f.run(),f.legacy);assert.equal(f.counts().mappingReads,0);assert.equal(f.counts().shadowReads,0);assert.equal(f.reports[0].outcome,'shadow-unavailable');}
});
test('missing current exact version cannot be certified',async()=>{const f=fixture();f.source(null);assert.equal(await f.run(),f.legacy);assert.equal(f.counts().shadowReads,0);assert.equal(f.reports[0].outcome,'shadow-unavailable');});
test('mapping must bind exact source digest, version and owner',async()=>{
  for(const patch of [{sourceSha256:'b'.repeat(64)},{sourceSizeBytes:1},{legacyVersion:5},{actor:id('9')},{state:'planned'}]){const f=fixture();f.mappingPatch(patch);assert.equal(await f.run(),f.legacy);assert.equal(f.counts().shadowReads,0);assert.notEqual(f.reports[0].outcome,'match');}
});
test('change to legacy version during shadow read prevents a match',async()=>{const f=fixture(),original=f.config.readShadow;f.config.readShadow=async a=>{const r=await original(a);f.sourcePatch({version:5});return r;};assert.equal(await f.run(),f.legacy);assert.equal(f.reports[0].outcome,'shadow-unavailable');});
test('different raw ciphertext bytes (including noncanonical serialization) do not match',async()=>{const f=fixture();f.config.readShadow=async a=>({key:a.key,revision:'1',mimeType:'application/json',bytes:Buffer.from(JSON.stringify({encrypted:f.legacy.encrypted,iv:f.legacy.iv}))});assert.equal(await f.run(),f.legacy);assert.equal(f.reports[0].outcome,'shadow-unavailable');});
test('revoked Auth session or changed valid role during shadow check cannot return even legacy response',async()=>{
  for(const mutate of [l=>l.authSessionVerified=false,l=>l.profile.role_key='BRANCH_ADMIN']){const f=fixture(),original=f.config.readShadow;f.config.readShadow=async a=>{const r=await original(a);mutate(f.live);return r;};await assert.rejects(f.run(),{code:'ACCESS_CHANGED'});assert.notEqual(f.reports[0].outcome,'match');}
});
test('single request cannot be reused and invalid reader version cannot reach DB',async()=>{
  const f=fixture();const b=bindStudioCloudProjectIntegration(f.config);await b.read();await assert.rejects(b.read(),/STUDIO_PROJECT_CONTEXT_DENIED/);
  const reader=createStudioProjectDigestReader({environment:'staging',enabled:true,pool:f.config.pool,studio:'megaframe',actor,recordKey:'project_fixture',authorizeContext:async()=>true});await assert.rejects(reader.read(0),/STUDIO_PROJECT_CONTEXT_DENIED/);
});
test('actual protected cloud seam composes consumed proof context and scoped project digest parity',async()=>{
  const f=fixture({studio:'flyer'}),l=f.live;const context=await createStudioCloudProofContext({environment:'staging',studio:'flyer',recordKey:'p:current',now:()=>time,
    consumed:{ok:true,sessionId:proof,actorId:actor,expiresAt,roleKey:l.profile.role_key,branchCode:l.branchCode},
    loadProof:async()=>({id:proof,studio_id:'flyer',user_id:actor,app_session_id:appSessionId,expires_at:expiresAt,revoked_at:null}),
    loadSourceSession:async()=>({row:l.row,profile:l.profile,branchCode:l.branchCode}),verifyAuthSession:async a=>a.actorId===actor&&a.authSessionId===authSessionId,
    legacyReadAllowed:async a=>a.studio==='flyer'&&a.actorId===actor&&a.appSessionId===appSessionId&&a.recordKey==='p:current'});
  assert.equal(await bindStudioCloudProjectIntegration({...f.config,...context}).read(),f.legacy);assert.deepEqual(f.reports,[{app:'megaflyer',outcome:'match'}]);
});
