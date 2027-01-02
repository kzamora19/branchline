import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {bindProvenStudioOwner} from './studio-owner-authority.mjs';

const time=Date.parse('2026-12-28T00:00:00Z'),actor=randomUUID(),proofId=randomUUID(),expiresAt=new Date(time+600000).toISOString();
function setup({studio='megaframe',role='BRANCH_USER',legacy='TEAM LEADER',overrides={},profile={},row={},branchCode='SANTIAGO'}={}) {
  const live={studioId:studio,proofSessionId:proofId,proofExpiresAt:expiresAt,proofRevokedAt:null,branchCode,
    profile:{id:actor,is_active:true,must_change_password:false,role_key:role,legacy_role:legacy,session_version:'7',...profile},
    row:{user_id:actor,revoked_at:null,session_version:'7',expires_at:expiresAt,last_activity_at:new Date(time-1000).toISOString(),remember_device:false,...row},...overrides};
  const context=bindProvenStudioOwner({studio,realm:'staging-ptg',proven:{ok:true,actorId:actor,sessionId:proofId,expiresAt,branchCode:'SANTIAGO'},recheck:async()=>live,now:()=>time});
  return {context,live,auth:(change={})=>context.authorize({app:context.app,session:context.internalSession,action:'read',key:studio==='megaframe'?'project_frame':'p:current',...change})};
}
test('existing TL, branch admin and system admin roles retain owner scope',async()=>{for(const role of ['BRANCH_USER','BRANCH_ADMIN','SYSTEM_ADMIN']){const s=setup({role});const a=await s.auth();assert.equal(a.scopeType,'owner');assert.equal(a.subjectKey,actor);assert.equal(a.actor,actor);}});
test('ordinary branch user cannot access protected studios',async()=>assert.equal(await setup({legacy:'PRODUCT SPECIALIST'}).auth(),null));
test('inactive, password reset, revoked and old session versions fail closed',async()=>{for(const opts of [{profile:{is_active:false}},{profile:{must_change_password:true}},{row:{revoked_at:expiresAt}},{row:{session_version:'6'}}])assert.equal(await setup(opts).auth(),null);});
test('actor, branch and proof binding mismatch denied',async()=>{for(const opts of [{profile:{id:randomUUID()}},{row:{user_id:randomUUID()}},{branchCode:'OTHER'},{overrides:{proofSessionId:randomUUID()}},{overrides:{studioId:'flyer'}}])assert.equal(await setup(opts).auth(),null);});
test('expired proof and idle application session denied',async()=>{for(const opts of [{overrides:{proofExpiresAt:new Date(time-1).toISOString()}},{row:{last_activity_at:new Date(time-31*60000).toISOString()}}])assert.equal(await setup(opts).auth(),null);});
test('nonce and permitted record keys bound to exact studio',async()=>{const s=setup();for(const change of [{session:'browser-token'},{app:'megaflyer'},{key:'p:current'},{action:'soft-delete'}])assert.equal(await s.auth(change),null);const f=setup({studio:'flyer'});assert.equal((await f.auth()).app,'megaflyer');assert.equal(await f.auth({key:'project_frame'}),null);});
test('authorization recheck detects revocation after first successful lookup',async()=>{const s=setup();assert.ok(await s.auth());s.live.row.revoked_at=expiresAt;assert.equal(await s.auth(),null);});
test('only validated encrypted project envelope accepted',()=>{const {context}=setup();let input={recordKey:'project_frame',iv:'a'.repeat(16),encrypted:'b'.repeat(24),expectedVersion:0,requestId:randomUUID()};const write=context.prepareWrite(input);assert.equal(write.kind,'project');assert.deepEqual(JSON.parse(write.bytes),{iv:input.iv,encrypted:input.encrypted});for(const opts of [{encrypted:'plaintext with spaces'},{iv:'invalid'},{recordKey:'../customer'},{expectedVersion:-1}])assert.throws(()=>context.prepareWrite({...input,...opts}),/INVALID_ENCRYPTED_PROJECT/);});
