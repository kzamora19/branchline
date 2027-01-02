import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createFlyerScopedSourceClient} from './flyer-scoped-source-client.mjs';
import {createFlyerResourceSource,photoQuery,assetQuery as assetReferenceQuery} from './flyer-resource-source.mjs';
import {originalQuery,thumbQuery,assetQuery as assetResolveQuery} from './flyer-library-parity.mjs';
import {createSupabaseStorageSource,STORAGE_SNAPSHOT_SQL} from './shadow-copy-worker.mjs';

const id='00000000-0000-4000-8000-000000000001';
const blob='00000000-0000-4000-8000-000000000002';
const version='00000000-0000-4000-8000-000000000003';
const another='00000000-0000-4000-8000-000000000004';
const bytes=Buffer.from('synthetic source metadata and byte fixture');
const digest=createHash('sha256').update(bytes).digest('hex');
const original='images/'+digest.slice(0,2)+'/'+digest+'.png';
const thumbnail='thumbs/'+digest.slice(0,2)+'/'+digest+'.webp';
const asset=id+'/'+blob+'.png';
const ts='2026-01-01T00:00:00.000000Z';
function fake({role='branchline_flyer_source_staging',readOnly='on',respond=()=>({rows:[]}),connectFails=false}={}){
  const calls=[], releases=[];
  let connections=0;
  const pool={async connect(){
    connections++;
    if(connectFails)throw Error('private provider error');
    return {async query(sql,args){
      calls.push([sql,args]);
      if(sql.startsWith('select current_user'))return {rows:[{role,read_only:readOnly}]};
      if(sql==='begin read only'||sql==='commit'||sql==='rollback'||sql.startsWith('select set_config'))return {rows:[]};
      return respond(sql,args);
    },release(discard){releases.push(discard);}};
  }};
  return {pool,calls,releases,get connections(){return connections;}};
}
function client(f,overrides={}){
  return createFlyerScopedSourceClient({environment:'staging',enabled:true,pool:f.pool,kind:'photo-original',resourceId:id,authorizeContext:async()=>true,...overrides});
}

test('scoped metadata client rejects production, unknown kind, invalid resource and disabled runner',async()=>{
  const f=fake();
  for(const overrides of [{environment:'production'},{kind:'unknown'},{resourceId:'not-a-uuid'}])assert.throws(()=>client(f,overrides),/FLYER_SOURCE_CONTEXT_DENIED/);
  await assert.rejects(client(f,{enabled:undefined}).query(originalQuery,[id]),/FLYER_SOURCE_CONTEXT_DENIED/);
  assert.equal(f.connections,0);
});
test('source metadata exact query allowlist rejects unrelated IDs, variants, paths, buckets, SQL and unauthenticated context before connecting',async()=>{
  const f=fake(),c=client(f);
  for(const [q,a] of [[originalQuery,[another]],[thumbQuery,[id]],[assetResolveQuery,[id]],[photoQuery,[thumbnail]],[photoQuery,['images/'+(digest.startsWith('00')?'ff':'00')+'/'+digest+'.png']],[photoQuery,['../secret']],[STORAGE_SNAPSHOT_SQL,['flyer-shared-assets',original]],[STORAGE_SNAPSHOT_SQL,['backup-vault',original]],[STORAGE_SNAPSHOT_SQL,['flyer-product-photos',thumbnail]],['select * from storage.objects',[]],[originalQuery,[id,'extra']]])await assert.rejects(c.query(q,a),/FLYER_SOURCE_CONTEXT_DENIED/);
  await assert.rejects(client(f,{authorizeContext:async()=>false}).query(originalQuery,[id]),/FLYER_SOURCE_CONTEXT_DENIED/);
  assert.equal(f.connections,0);
});
test('photo original, thumbnail and shared asset queries use transaction-local context and distinct paths',async()=>{
  for(const [kind,q,ref,key,bucket] of [
    ['photo-original',originalQuery,photoQuery,original,'flyer-product-photos'],
    ['photo-thumbnail',thumbQuery,photoQuery,thumbnail,'flyer-product-photos'],
    ['shared-asset',assetResolveQuery,assetReferenceQuery,asset,'flyer-shared-assets']
  ]){
    const f=fake({respond:()=>({rows:[{ok:true}]} )}),contexts=[];
    const c=client(f,{kind,authorizeContext:async ctx=>{contexts.push(ctx);return true;}});
    for(const [sql,args] of [[q,[id]],[ref,[key]],[STORAGE_SNAPSHOT_SQL,[bucket,key]]]){
      assert.deepEqual(await c.query(sql,args),{rows:[{ok:true}]});
    }
    assert.equal(f.connections,3);
    assert.deepEqual(f.releases,[false,false,false]);
    assert.equal(contexts.length,9);
    assert.ok(contexts.every(ctx=>Object.isFrozen(ctx)&&ctx.kind===kind&&ctx.resourceId===id));
    assert.deepEqual(f.calls.filter(([sql])=>sql.startsWith('select set_config')).map(([,args])=>args),Array(3).fill([kind,id]));
    assert.equal(f.calls.filter(([sql])=>sql==='commit').length,3);
  }
});
test('wrong effective database role or read-write transaction fails closed and discards connection',async()=>{
  for(const config of [{role:'postgres'},{readOnly:'off'}]){
    const f=fake(config);
    await assert.rejects(client(f).query(originalQuery,[id]),/FLYER_SOURCE_QUERY_UNAVAILABLE/);
    assert.ok(!f.calls.some(([sql])=>sql===originalQuery));
    assert.equal(f.calls.at(-1)[0],'rollback');
    assert.deepEqual(f.releases,[true]);
  }
});
test('provider errors and authorization revocation are sanitized and never return data',async()=>{
  const e=fake({respond:()=>{throw Error('private provider error');}});
  await assert.rejects(client(e).query(originalQuery,[id]),{message:'FLYER_SOURCE_QUERY_UNAVAILABLE'});
  assert.deepEqual(e.releases,[true]);
  assert.equal(e.calls.at(-1)[0],'rollback');
  const x=fake({connectFails:true});
  await assert.rejects(client(x).query(originalQuery,[id]),{message:'FLYER_SOURCE_QUERY_UNAVAILABLE'});
  for(const revokeAfter of [1,2]){
    const f=fake({respond:()=>({rows:[{secret:'synthetic'}]})});
    let n=0;
    await assert.rejects(client(f,{authorizeContext:async()=>++n<=revokeAfter}).query(originalQuery,[id]),{message:'FLYER_SOURCE_QUERY_UNAVAILABLE'});
    assert.deepEqual(f.releases,[true]);
    assert.equal(f.calls.at(-1)[0],revokeAfter===1?'rollback':'commit');
  }
});
test('scoped metadata reader composes with the real exact-version and Flyer reference adapters',async()=>{
  const f=fake({respond:(sql,args)=>{
    if(sql===originalQuery)return {rows:[{resource_id:id,reference_id:blob,path:original}]};
    if(sql===photoQuery)return {rows:[{id:blob,variant:'original',path:original,expected_sha:digest,mime_type:'image/png',byte_size:String(bytes.length),active:true}]};
    if(sql===STORAGE_SNAPSHOT_SQL)return {rows:[{id:another,version,updated_at:ts,size:String(bytes.length),mime:'image/png',etag:'"fixture-etag"'}]};
    throw Error('unexpected query');
  }});
  const c=client(f);
  const legacy=createSupabaseStorageSource({client:c,downloadExactVersion:async request=>{
    assert.deepEqual(request,{bucket:'flyer-product-photos',key:original,versionId:version,maxBytes:bytes.length});
    return {versionId:version,etag:'"fixture-etag"',bytes};
  }});
  const source=createFlyerResourceSource({environment:'staging',enabled:true,client:c,source:legacy,projectRef:'abcdefghijklmnopqrst',sourceRealm:'synthetic-stage',scopes:{
    photos:{scopeId:id,authorityRealm:'stage',subjectKey:'photos',parentId:'fixturePhotos'},
    assets:{scopeId:another,authorityRealm:'stage',subjectKey:'assets',parentId:'fixtureAssets'}
  }});
  const address={bucket:'flyer-product-photos',key:original};
  assert.deepEqual((await c.query(originalQuery,[id])).rows,[{resource_id:id,reference_id:blob,path:original}]);
  const d=await source.describeReference(address);
  assert.equal(d.referenceId,blob+':original');
  assert.equal(d.expectedSha,digest);
  assert.equal(await source.verifyReference(d),true);
  const snapshot=await source.snapshot(address);
  assert.deepEqual(await source.read({...address,snapshot}),bytes);
  await assert.rejects(source.describeReference({bucket:'flyer-product-photos',key:thumbnail}),e=>e.code==='FLYER_REFERENCE_UNAVAILABLE');
});
