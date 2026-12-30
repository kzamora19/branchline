import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createFlyerResourceSource} from './flyer-resource-source.mjs';

const PHOTO='flyer-product-photos',ASSET='flyer-shared-assets';
const photoId='11111111-1111-4111-8111-111111111111';
const assetId='22222222-2222-4222-8222-222222222222';
const versionId='33333333-3333-4333-8333-333333333333';
const projectRef='abcdefghijklmnopqrst',sourceRealm='test-source';
const scopes={
  photos:{scopeId:'44444444-4444-4444-8444-444444444444',authorityRealm:'synthetic-flyer',subjectKey:'photo-policy',parentId:'synthetic-photo-folder'},
  assets:{scopeId:'55555555-5555-4555-8555-555555555555',authorityRealm:'synthetic-flyer',subjectKey:'asset-policy',parentId:'synthetic-asset-folder'}
};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const err=code=>e=>e.code===code;

function fixture({variant='original',enabled=true,environment='staging',scopeConfig=scopes}={}){
  const bytes=Buffer.from('synthetic image data');
  const sha=digest(bytes),asset=variant==='asset';
  const mimeType=variant==='thumbnail'?'image/webp':'image/png';
  const key=asset?photoId+'/'+assetId+'.png':
    (variant==='thumbnail'?'thumbs':'images')+'/'+sha.slice(0,2)+'/'+sha+(variant==='thumbnail'?'.webp':'.png');
  const bucket=asset?ASSET:PHOTO;
  const address={bucket,key};
  const row={id:asset?assetId:photoId,path:key,variant,expected_sha:sha,mime_type:mimeType,
    byte_size:String(bytes.length),active:true,reference_version:'2026-01-01T00:00:00.000001Z'};
  const base={revision:'a'.repeat(64),versionId,etag:'"synthetic-etag"',sizeBytes:bytes.length,mimeType};
  let rows=[row],reads=0,queries=0,body=bytes,onRead=()=>{};
  const source={
    async snapshot(a){assert.deepEqual(a,address);return {...base}},
    async read(a){reads++;assert.deepEqual(a,{...address,snapshot:base});onRead();return body}
  };
  const client={async query(sql,params){
    queries++;assert.deepEqual(params,[key]);assert.match(sql,asset?/public\.flyer_shared_assets/:/public\.flyer_product_photo_blobs/);
    assert.match(sql,/\$1/);return {rows:rows.map(r=>({...r}))}
  }};
  const adapter=createFlyerResourceSource({environment,enabled,client,source,projectRef,sourceRealm,scopes:scopeConfig});
  async function entry(){
    const s=await adapter.snapshot(address);
    return {projectRef,sourceRealm,...address,referenceId:asset?assetId:photoId+':'+variant,
      targetKey:asset?'shared-assets/'+assetId:'product-photos/'+photoId+'/'+variant,
      versionId:s.versionId,revision:s.revision,sizeBytes:s.sizeBytes,mimeType:s.mimeType,
      app:'megaflyer',scopeType:'company',...scopes[asset?'assets':'photos'],
      visibility:asset?'legacy-shared-asset-access':'legacy-product-photo-access'};
  }
  return {adapter,address,row,base,bytes,entry,setRows:r=>rows=r,setBody:b=>body=b,
    setOnRead:f=>onRead=f,reads:()=>reads,queries:()=>queries};
}
test('rejects non-staging configuration and scope aliasing',()=>{
  assert.throws(()=>fixture({environment:'production'}),err('FLYER_REFERENCE_DENIED'));
  assert.throws(()=>fixture({scopeConfig:{photos:scopes.photos,assets:scopes.photos}}),err('FLYER_REFERENCE_DENIED'));
  assert.throws(()=>fixture({scopeConfig:{photos:scopes.photos,assets:{...scopes.assets,subjectKey:scopes.photos.subjectKey}}}),err('FLYER_REFERENCE_DENIED'));
});
test('disabled adapter fails closed before database or source access',async()=>{
  const f=fixture({enabled:false});
  await assert.rejects(f.adapter.snapshot(f.address),err('FLYER_REFERENCE_DENIED'));
  assert.equal(await f.adapter.verifyReference(f.address),false);
  assert.equal(f.queries(),0);assert.equal(f.reads(),0);
});
for(const variant of ['original','thumbnail','asset']){
  test('binds exact '+variant+' reference, version, scope, and bytes',async()=>{
    const f=fixture({variant});
    const s=await f.adapter.snapshot(f.address);
    assert.notEqual(s.revision,f.base.revision);
    const entry=await f.entry();
    assert.equal(await f.adapter.verifyReference(entry),true);
    for(const field of ['projectRef','sourceRealm','referenceId','targetKey','revision','versionId','scopeId','authorityRealm','subjectKey','parentId','visibility','app','scopeType','mimeType','sizeBytes']){
      assert.equal(await f.adapter.verifyReference({...entry,[field]:'incorrect'}),false,field);
    }
    assert.deepEqual(await f.adapter.read({...f.address,snapshot:s}),f.bytes);
    assert.equal(f.reads(),1);
  });
}
test('source scope cannot overwrite app, path, revision or policy',async()=>{
  const f=fixture({scopeConfig:{...scopes,photos:{...scopes.photos,app:'wrong',key:'wrong',revision:'wrong',visibility:'wrong'}}});
  assert.equal(await f.adapter.verifyReference(await f.entry()),true);
});
test('rejects out-of-scope buckets and invalid keys without querying SQL',async()=>{
  const f=fixture();
  for(const a of [{bucket:'protected-release',key:'any'},{bucket:PHOTO,key:'../file'},{bucket:PHOTO,key:'folder//file'},{bucket:PHOTO,key:'folder\\file'}]){
    await assert.rejects(f.adapter.snapshot(a),err('FLYER_REFERENCE_DENIED'));
  }
  assert.equal(f.queries(),0);
});
test('rejects missing, ambiguous, deleted, inconsistent photo references',async()=>{
  const f=fixture();
  for(const rows of [[],[f.row,f.row],[{...f.row,active:false}],[{...f.row,expected_sha:'b'.repeat(64)}],[{...f.row,byte_size:'-1'}],[{...f.row,mime_type:'image/jpeg'}]]){
    f.setRows(rows);await assert.rejects(f.adapter.snapshot(f.address),err('FLYER_REFERENCE_CHANGED'));
  }
  assert.equal(f.reads(),0);
});
test('rejects actual image bytes inconsistent with the authoritative hash',async()=>{
  const f=fixture();
  const s=await f.adapter.snapshot(f.address);
  f.setBody(Buffer.alloc(f.bytes.length,1));
  await assert.rejects(f.adapter.read({...f.address,snapshot:s}),err('FLYER_CONTENT_HASH_MISMATCH'));
});
test('rejects byte length mismatch and metadata/source size disagreement',async()=>{
  const f=fixture();
  const s=await f.adapter.snapshot(f.address);
  f.setBody(Buffer.alloc(f.bytes.length+1));
  await assert.rejects(f.adapter.read({...f.address,snapshot:s}),err('FLYER_REFERENCE_CHANGED'));
  f.base.sizeBytes++;await assert.rejects(f.adapter.snapshot(f.address),err('FLYER_REFERENCE_CHANGED'));
});
test('rejects stale source version without reading bytes',async()=>{
  const f=fixture();
  const s=await f.adapter.snapshot(f.address);
  f.base.versionId='66666666-6666-4666-8666-666666666666';
  await assert.rejects(f.adapter.read({...f.address,snapshot:s}),err('FLYER_REFERENCE_CHANGED'));
  assert.equal(f.reads(),0);
});
test('detects changed shared asset reference during read',async()=>{
  const f=fixture({variant:'asset'});
  const s=await f.adapter.snapshot(f.address);
  f.setOnRead(()=>{f.row.reference_version='2026-01-01T00:00:00.000002Z'});
  await assert.rejects(f.adapter.read({...f.address,snapshot:s}),err('FLYER_REFERENCE_CHANGED'));
});
test('detects source ETag change during read',async()=>{
  const f=fixture();
  const s=await f.adapter.snapshot(f.address);
  f.setOnRead(()=>{f.base.etag='"new-etag"'});
  await assert.rejects(f.adapter.read({...f.address,snapshot:s}),err('FLYER_REFERENCE_CHANGED'));
});
