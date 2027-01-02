import test from 'node:test';
import assert from 'node:assert/strict';
import {createMegaFrameScopedSourceClient} from './megaframe-scoped-source-client.mjs';
import {createMegaFrameArtworkSource,decodeMegaFrameArtwork,MEGAFRAME_ARTWORK_QUERIES as Q} from './megaframe-artwork-copy.mjs';
const id='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',other='00000000-0000-4000-8000-000000000003';
const rev='00000000-0000-4000-8000-000000000004',scope='00000000-0000-4000-8000-000000000005';
const art='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPkQAAAAASUVORK5CYII=';
const base={id,owner_id:actor,revision:rev,updated_at:'2026-12-01 00:00:00.000000+00'};
function fixture({role='branchline_megaframe_source_staging',readOnly='on',rls='on',respond=()=>({rows:[base]}),failConnect=false}={}){
 const calls=[],released=[];let count=0;
 const pool={async connect(){count++;if(failConnect)throw Error('private connection detail');return {async query(sql,args){calls.push([sql,args]);
   if(sql.startsWith('select current_user'))return {rows:[{role,read_only:readOnly,row_security:rls}]};
   if(['begin read only','commit','rollback'].includes(sql)||sql.startsWith('select set_config'))return {rows:[]};
   return respond(sql,args);},release(discard){released.push(discard);}};}};
 return {pool,calls,released,get count(){return count;}};
}
const client=(f,opts={})=>createMegaFrameScopedSourceClient({environment:'staging',enabled:true,pool:f.pool,collection:'private',resourceId:id,actor,authorizeContext:async()=>true,...opts});
test('default-off, staging-only, exact actor/resource/collection validation',async()=>{
 const f=fixture();for(const opts of [{environment:'production'},{collection:'unknown'},{actor:'invalid'},{resourceId:'invalid'}])assert.throws(()=>client(f,opts),/FRAME_SOURCE_CONTEXT_DENIED/);
 await assert.rejects(client(f,{enabled:false}).query(Q.private.metadata,[id]),/FRAME_SOURCE_CONTEXT_DENIED/);
 assert.equal(f.count,0);
});
test('arbitrary SQL, wrong resource, other collection, extra parameters and denied identity never connect',async()=>{
 const f=fixture(),c=client(f);
 for(const [q,a] of [[Q.private.data,[other]],[Q.shared.metadata,[id]],[Q.private.metadata,[id,id]],['select * from auth.users',[]]])await assert.rejects(c.query(q,a),/FRAME_SOURCE_CONTEXT_DENIED/);
 await assert.rejects(client(f,{authorizeContext:async()=>false}).query(Q.private.data,[id]),/FRAME_SOURCE_CONTEXT_DENIED/);assert.equal(f.count,0);
});
test('only exact role, read-only transaction and enabled RLS permit source query',async()=>{
 for(const opts of [{role:'postgres'},{readOnly:'off'},{rls:'off'}]){
  const f=fixture(opts);await assert.rejects(client(f).query(Q.private.metadata,[id]),/FRAME_SOURCE_QUERY_UNAVAILABLE/);
  assert.equal(f.calls.at(-1)[0],'rollback');assert.deepEqual(f.released,[true]);assert.ok(!f.calls.some(([q])=>q===Q.private.metadata));
 }
});
test('context is transaction-local and rechecked before/after query and commit',async()=>{
 const f=fixture(),seen=[];const result=await client(f,{authorizeContext:async x=>{seen.push(x);return true;}}).query(Q.private.metadata,[id]);
 assert.deepEqual(result,{rows:[base]});assert.equal(seen.length,3);assert.ok(seen.every(x=>Object.isFrozen(x)&&x.actor===actor&&x.resourceId===id));
 assert.deepEqual(f.calls.find(([q])=>q.startsWith('select set_config'))[1],['private',id,actor]);assert.equal(f.calls.at(-1)[0],'commit');assert.deepEqual(f.released,[false]);
});
test('row response leaks, multiple rows, provider exceptions and revocation fail closed',async()=>{
 for(const rows of [[{...base,id:other}],[{...base,owner_id:other}],[base,base]]){
  const f=fixture({respond:()=>({rows})});await assert.rejects(client(f).query(Q.private.data,[id]),{message:'FRAME_SOURCE_QUERY_UNAVAILABLE'});assert.deepEqual(f.released,[true]);
 }
 const f=fixture({respond:()=>{throw Error('private response');}});await assert.rejects(client(f).query(Q.private.data,[id]),{message:'FRAME_SOURCE_QUERY_UNAVAILABLE'});
 await assert.rejects(client(fixture({failConnect:true})).query(Q.private.data,[id]),{message:'FRAME_SOURCE_QUERY_UNAVAILABLE'});
 for(const until of [1,2]){let n=0;const f=fixture();await assert.rejects(client(f,{authorizeContext:async()=>++n<=until}).query(Q.private.data,[id]),{message:'FRAME_SOURCE_QUERY_UNAVAILABLE'});assert.deepEqual(f.released,[true]);}
});
test('composes with actual artwork source and exact shared/private binary readback',async()=>{
 for(const collection of ['shared','private']){
  const own=collection==='private',row={...base,owner_id:own?actor:null};const b=decodeMegaFrameArtwork(art);
  const f=fixture({respond:q=>({rows:[q===Q[collection].data?{...row,artwork:art}:{...row,canonical:true,mime_type:b.mimeType,size_bytes:String(b.sizeBytes),sha256:b.sha256,source_text_sha256:b.sourceTextSha256}]})});
  const source=createMegaFrameArtworkSource({environment:'staging',enabled:true,client:client(f,{collection}),authorize:async()=>({allowed:true,app:'megaframe',scopeId:scope,realm:'stage',actor,subjectKey:own?actor:'published-templates',scopeType:own?'owner':'company',visibility:own?'legacy-owner-only':'legacy-published-template',uniformVisibility:true})});
  const plan=await source.describe({collection,id});const result=await source.read(plan);
  assert.deepEqual(result.bytes,b.bytes);assert.equal(result.actor,actor);assert.equal(plan.sha256,b.sha256);assert.equal(f.calls.filter(([q])=>q===Q[collection].data).length,1);
 }
});
