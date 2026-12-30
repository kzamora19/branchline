import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudioCloudProofContext} from './studio-cloud-proof-context.mjs';

const id=n=>`${n.repeat(8)}-${n.repeat(4)}-${n.repeat(4)}-${n.repeat(4)}-${n.repeat(12)}`;
const now=Date.parse('2026-12-30T00:00:00Z'),expiry=new Date(now+600000).toISOString();
function fixture(studio='megaframe'){
  const actor=id('1'),proofId=id('2'),app=id('3'),auth=id('4'),branch=id('5'),recordKey=studio==='flyer'?'p:current':'project_fixture';
  const consumed={ok:true,sessionId:proofId,actorId:actor,expiresAt:expiry,branchCode:'TEST',roleKey:'BRANCH_USER',challenge:'fixture-not-returned'};
  const proof={id:proofId,studio_id:studio,user_id:actor,app_session_id:app,expires_at:expiry,revoked_at:null,challenge_hash:'fixture-not-returned'};
  const active={branchCode:'TEST',row:{id:app,user_id:actor,auth_session_id:auth,branch_id:branch,session_version:7,remember_device:false,expires_at:expiry,last_activity_at:new Date(now-1000).toISOString(),revoked_at:null},
    profile:{id:actor,role_key:'BRANCH_USER',legacy_role:'TEAM LEADER',is_active:true,must_change_password:false,session_version:7}};
  const calls=[];const config={environment:'staging',studio,recordKey,consumed,now:()=>now,
    loadProof:async a=>{calls.push(['proof',a]);assert.deepEqual(a,{studio,proofSessionId:proofId});return proof;},
    loadSourceSession:async a=>{calls.push(['app',a]);return active;},
    verifyAuthSession:async a=>{calls.push(['auth',a]);return a.actorId===actor&&a.authSessionId===auth;},
    legacyReadAllowed:async a=>{calls.push(['resource',a]);return a.studio===studio&&a.actorId===actor&&a.recordKey===recordKey&&a.appSessionId===app;}};
  return {config,proof,active,consumed,calls,request:{studio,proofSessionId:proofId},create:()=>createStudioCloudProofContext(config)};
}
for(const s of ['megaframe','flyer'])test('consumed '+s+' proof resolves exact live Auth and application session without exposing challenge',async()=>{
  const f=fixture(s),context=await f.create();const state=await context.recheck(f.request);assert.equal(state.authSessionVerified,true);assert.equal(state.legacyReadAllowed,true);assert.equal(context.proven.appSessionId,f.active.row.id);assert.equal(context.proven.authSessionId,f.active.row.auth_session_id);assert.equal(context.proven.proofConsumed,true);
  assert.ok(!JSON.stringify({proven:context.proven,state}).includes('fixture-not-returned'));assert.deepEqual(f.calls.map(c=>c[0]),['proof','app','auth','resource','proof','app','auth','resource']);
});
test('nonstaging, wrong studio key, invalid or expired consumed result never reads a backend',async()=>{
  for(const patch of [{environment:'production'},{recordKey:'p:current'},{consumed:{ok:false}},{consumed:{...fixture().consumed,expiresAt:new Date(now-1).toISOString()}}]){const f=fixture();Object.assign(f.config,patch);await assert.rejects(f.create(),/STUDIO_PROOF_CONTEXT_DENIED/);assert.equal(f.calls.length,0);}
});
test('mismatched proof actor, proof studio, proof session or revoked/expired proof fail closed',async()=>{
  for(const patch of [{user_id:id('9')},{studio_id:'flyer'},{id:id('9')},{revoked_at:expiry},{expires_at:new Date(now-1).toISOString()}]){const f=fixture();Object.assign(f.proof,patch);await assert.rejects(f.create(),/STUDIO_PROOF_CONTEXT_DENIED/);assert.equal(f.calls.length,1);}
});
test('cross-session, role, branch, inactive, idle or password-reset state denied',async()=>{
  for(const mutate of [a=>a.row.id=id('9'),a=>a.row.auth_session_id=id('9'),a=>a.profile.role_key='BRANCH_ADMIN',a=>a.branchCode='OTHER',a=>a.profile.is_active=false,a=>a.profile.must_change_password=true,a=>a.row.last_activity_at=new Date(now-31*60000).toISOString(),a=>a.row.session_version=8]){const f=fixture();mutate(f.active);await assert.rejects(f.create(),/STUDIO_PROOF_CONTEXT_DENIED/);}
});
test('no verified Auth session or exact existing resource access means no binding',async()=>{
  for(const callback of ['verifyAuthSession','legacyReadAllowed']){const f=fixture();f.config[callback]=async()=>false;await assert.rejects(f.create(),/STUDIO_PROOF_CONTEXT_DENIED/);}
});
test('rechecks only the original immutable identity, and detects revocation thereafter',async()=>{
  const f=fixture(),context=await f.create();assert.equal(await context.recheck({...f.request,proofSessionId:id('9')}),null);assert.equal(await context.recheck({...f.request,studio:'flyer'}),null);
  f.active.row.branch_id=id('9');assert.equal(await context.recheck(f.request),null);f.active.row.branch_id=id('5');f.proof.revoked_at=expiry;assert.equal(await context.recheck(f.request),null);
});
test('callback exceptions are sanitized, never returned as raw provider details',async()=>{const f=fixture();f.config.loadProof=async()=>{throw Error('provider detail');};await assert.rejects(f.create(),/STUDIO_PROOF_CONTEXT_DENIED/);});
