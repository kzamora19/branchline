import test from 'node:test';
import assert from 'node:assert/strict';
import {bindMegaFrameArtworkIntegration} from './megaframe-artwork-integration.mjs';
import {decodeMegaFrameArtwork,MEGAFRAME_ARTWORK_QUERIES as Q} from './megaframe-artwork-copy.mjs';
import {createFileGateway} from './file-gateway.mjs';
const uid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const artwork='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPkQAAAAASUVORK5CYII=';
const decoded=decodeMegaFrameArtwork(artwork);
function setup(collection='private',opts={}){
 const t={actor:uid(1),sessionId:uid(2),resourceId:uid(3),scopeId:uid(4),realm:'stage',collection,
  scopeType:collection==='private'?'owner':'company',subjectKey:collection==='private'?uid(1):'published-templates',visibility:collection==='private'?'legacy-owner-only':'legacy-published-template'};
 const state={access:{...t,authenticated:true,active:true,anonymous:false,legacyReadAllowed:true,allowed:true,app:'megaframe',uniformVisibility:true,role:'editor'},approved:true,reads:0,puts:0,connections:0};
 const row={id:t.resourceId,revision:uid(5),updated_at:'2026-12-01 00:00:00.123456+00',owner_id:collection==='private'?t.actor:null};
 const pool={async connect(){state.connections++;return {async query(sql){
  if(sql.startsWith('select current_user'))return {rows:[{role:'branchline_megaframe_source_staging',read_only:'on',row_security:'on'}]};
  if(['begin read only','commit','rollback'].includes(sql)||sql.startsWith('select set_config'))return {rows:[]};
  if(sql===Q[collection].data)return {rows:[{...row,artwork}]};
  if(sql===Q[collection].metadata)return {rows:[{...row,canonical:true,mime_type:decoded.mimeType,size_bytes:String(decoded.sizeBytes),sha256:decoded.sha256,source_text_sha256:decoded.sourceTextSha256}]};
  throw Error('unexpected SQL');},release(){}};}};
 let stored,object,receipt;
 const parentId='synthetic_stage_parent',fileId='synthetic_frame_file';
 const registry={scope:async()=>({id:t.scopeId}),reserve:async()=>receipt?{state:'committed',result:receipt}:{state:'reserved',lease:uid(6)},reserveObject:async()=>({existing:false,fileId}),
  commitWrite:async a=>{object={key:a.key,revision:'1',name:a.name,mimeType:a.mimeType,sizeBytes:a.sizeBytes,parentId:a.parentId,fileId:a.fileId,sha256:a.sha256};return receipt={key:a.key,revision:'1',deleted:false};},lookup:async({key})=>object?.key===key?object:null,fail:async()=>true,audit:async()=>{}};
 const drive={verifyFolder:async()=>{},allocateId:async()=>fileId,put:async({bytes})=>{state.puts++;stored=Buffer.from(bytes);},read:async()=>{state.reads++;return Buffer.from(stored);}};
 const gateway=createFileGateway({app:'megaframe',enabled:true,registry,drive,parentForScope:async()=>parentId,authorize:async ({session})=>session==='internal-stage-session'?{...state.access}:null});
 const integration=bindMegaFrameArtworkIntegration({environment:'staging',enabled:true,pool,trustedContext:t,recheck:async()=>({...state.access}),approvePlan:async()=>state.approved,
   bindGateway:async()=>({...t,app:'megaframe',session:'internal-stage-session',gateway}),...opts});
 return {integration,state,t};
}
test('complete server-side composition: exact scoped read, registry write, Drive readback, replay for both collections',async()=>{
 for(const collection of ['private','shared']){
  const {integration,state}=setup(collection),plan={...await integration.describe(),requestId:uid(7)};
  const first=await integration.copyApproved(plan);assert.equal(first.state,'verified-keep-source');assert.equal(first.sha256,decoded.sha256);
  assert.deepEqual(await integration.copyApproved(plan),first);assert.equal(state.puts,1);assert.equal(state.reads,2);
 }
});
test('authenticated legacy resource authority required, including membership and nonanonymous session',async()=>{
 for(const patch of [{authenticated:false},{active:false},{anonymous:true},{legacyReadAllowed:false},{actor:uid(9)},{sessionId:uid(9)},{role:'unknown'},{resourceId:uid(9)},{scopeId:uid(9)}]){
  const {integration,state}=setup();Object.assign(state.access,patch);await assert.rejects(integration.describe());assert.equal(state.connections,0);assert.equal(state.puts,0);
 }
 const {integration,state}=setup('shared');state.access.role='viewer';await assert.rejects(integration.describe());assert.equal(state.connections,0);
});
test('wrong plan and revocation after description never reach provider write',async()=>{
 const {integration,state}=setup();const plan={...await integration.describe(),requestId:uid(7)};
 await assert.rejects(integration.copyApproved({...plan,scopeId:uid(9)}));await assert.rejects(integration.copyApproved({...plan,id:uid(9)}));
 state.approved=false;await assert.rejects(integration.copyApproved(plan));state.approved=true;state.access.active=false;await assert.rejects(integration.copyApproved(plan));assert.equal(state.puts,0);
});
test('feature cannot bind outside isolated staging or when disabled',()=>{
 assert.throws(()=>setup('private',{environment:'production'}),/FRAME_INTEGRATION_DENIED/);assert.throws(()=>setup('private',{enabled:false}),/FRAME_INTEGRATION_DENIED/);
});
