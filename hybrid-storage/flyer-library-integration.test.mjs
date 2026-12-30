import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {bindFlyerLibraryIntegration} from './flyer-library-integration.mjs';
import {STORAGE_SNAPSHOT_SQL} from './shadow-copy-worker.mjs';

const id=n=>`${n.repeat(8)}-${n.repeat(4)}-${n.repeat(4)}-${n.repeat(4)}-${n.repeat(12)}`;
const hash=x=>createHash('sha256').update(x).digest('hex');
function fixture(kind='photo-original'){
  const actorId=id('1'),sessionId=id('2'),resourceId=id('3'),blobId=id('4'),versionId=id('5'),objectId=id('6');
  const bytes=Buffer.from('synthetic image'),sha=hash(bytes),asset=kind==='shared-asset',thumb=kind==='photo-thumbnail';
  const bucket=asset?'flyer-shared-assets':'flyer-product-photos',mimeType=thumb?'image/webp':'image/png',etag='exact-test-tag';
  const key=asset?`${actorId}/${resourceId}.png`:`${thumb?'thumbs':'images'}/${sha.slice(0,2)}/${sha}.${thumb?'webp':'png'}`;
  const updated='2026-12-30T00:00:00.000000Z',scope={scopeId:id('7'),authorityRealm:'test',subjectKey:'photo-policy',parentId:'test-photo-folder'};
  const other={scopeId:id('8'),authorityRealm:'test',subjectKey:'asset-policy',parentId:'test-asset-folder'};
  const assigned=asset?other:scope,ref=asset?resourceId:blobId,variant=asset?'asset':thumb?'thumbnail':'original';
  const referenceId=asset?ref:`${ref}:${variant}`,targetKey=asset?`shared-assets/${ref}`:`product-photos/${ref}/${variant}`;
  const base=hash(JSON.stringify([objectId,versionId,updated,etag,bytes.length,mimeType]));
  const revision=hash(JSON.stringify([base,referenceId,targetKey,asset?updated:sha,bucket,key,mimeType,bytes.length,asset?null:sha]));
  const ctx={kind,resourceId,actorId,sessionId,scopeId:assigned.scopeId,roleKey:'BRANCH_USER',legacyRole:'TEAM LEADER',branchCode:'TEST'};
  const live={...ctx,app:'megaflyer',authenticated:true,active:true,mustChangePassword:false,legacyReadAllowed:true};
  let dbReads=0,receiptReads=0,requests=0,driveReads=0,sourceRole='branchline_flyer_source_staging',receiptRole='branchline_flyer_parity_staging',revoked=false;
  function pool(role,query){return {async connect(){return {async query(sql,args){
    if(['begin read only','commit','rollback'].includes(sql)||sql.startsWith('select set_config'))return {rows:[]};
    if(sql.startsWith('select current_user'))return {rows:[{role:role(),read_only:'on'}]};
    return query(sql,args);
  },release(){}};}};}
  const config={environment:'staging',enabled:true,trustedContext:ctx,projectRef:'abcdefghijklmnopqrst',sourceRealm:'test-source',scopes:{photos:scope,assets:other},
    sourcePool:pool(()=>sourceRole,(sql,args)=>{dbReads++;
      if(sql.includes('as resource_id')){assert.deepEqual(args,[resourceId]);return {rows:[{resource_id:resourceId,reference_id:ref,path:key}]};}
      if(sql===STORAGE_SNAPSHOT_SQL){assert.deepEqual(args,[bucket,key]);return {rows:[{id:objectId,version:versionId,updated_at:updated,size:String(bytes.length),mime:mimeType,etag}]};}
      assert.deepEqual(args,[key]);return {rows:[{id:ref,variant,path:key,mime_type:mimeType,byte_size:String(bytes.length),expected_sha:sha,reference_version:updated,active:true}]};
    }),receiptPool:pool(()=>receiptRole,(sql,args)=>{receiptReads++;assert.deepEqual(args,[assigned.scopeId,'test-source',bucket,key,revision,targetKey,bytes.length,mimeType,assigned.authorityRealm,assigned.subjectKey,assigned.parentId]);
      return {rows:[{...assigned,sourceRealm:'test-source',bucket,key,revision,targetKey,sizeBytes:String(bytes.length),mimeType,sha256:sha,fileId:'test-drive-file-id',app:'megaflyer',scopeType:'company'}]};}),
    recheck:async()=>({...live,legacyReadAllowed:!revoked&&live.legacyReadAllowed}),
    getReadSession:async()=>({publishableKey:'sb_publishable_mock',accessToken:`e30.${Buffer.from(JSON.stringify({role:'authenticated',sub:id('9')})).toString('base64url')}.mock`}),
    fetchImpl:async(url,opts)=>{requests++;assert.equal(opts.method,'GET');assert.ok(url.includes(encodeURIComponent(versionId)));assert.ok(url.includes(key));
      if(url.includes('/object/info/'))return Response.json({id:objectId,name:key,bucket_id:bucket,version:versionId,size:bytes.length,etag:`"${etag}"`,archived_at:null,is_delete_marker:false},{headers:{etag:`"${etag}"`}});
      assert.equal(opts.headers['If-Match'],`"${etag}"`);return new Response(bytes,{headers:{etag:`"${etag}"`}});},
    drive:{async read(a){driveReads++;assert.deepEqual(a,{fileId:'test-drive-file-id',parentId:assigned.parentId,sha256:sha,sizeBytes:bytes.length,mimeType});return bytes;}}};
  return {config,live,run:()=>bindFlyerLibraryIntegration(config).check(),counts:()=>({dbReads,receiptReads,requests,driveReads}),setRole:v=>sourceRole=v,setReceiptRole:v=>receiptRole=v,revoke:()=>revoked=true};
}
for(const kind of ['photo-original','photo-thumbnail','shared-asset'])test('request binding checks exact '+kind+' through both dedicated roles and exact version transport',async()=>{
  const f=fixture(kind);assert.deepEqual(await f.run(),{state:'match'});assert.equal(f.counts().requests,3);assert.equal(f.counts().driveReads,1);assert.equal(f.counts().receiptReads,1);
});
test('wrong scope or production/disabled binding never reaches either provider',()=>{
  for(const patch of [{environment:'production'},{enabled:false},{trustedContext:{...fixture().config.trustedContext,scopeId:id('9')}}]){
    const f=fixture();assert.throws(()=>bindFlyerLibraryIntegration({...f.config,...patch}),/FLYER_INTEGRATION_DENIED/);assert.deepEqual(f.counts(),{dbReads:0,receiptReads:0,requests:0,driveReads:0});}
});
test('wrong actor, stale legacy access, or lower role fails before reads',async()=>{
  for(const patch of [{actorId:id('9')},{legacyReadAllowed:false},{legacyRole:'PS'}]){const f=fixture();Object.assign(f.live,patch);assert.deepEqual(await f.run(),{state:'access-denied'});assert.equal(f.counts().dbReads,0);}
});
test('wrong effective role fails closed',async()=>{
  const f=fixture();f.setRole('postgres');assert.deepEqual(await f.run(),{state:'unavailable'});assert.equal(f.counts().requests,0);
  const g=fixture();g.setReceiptRole('postgres');assert.deepEqual(await g.run(),{state:'unavailable'});assert.equal(g.counts().requests,0);
});
test('revocation while checking provider version stops before returning parity',async()=>{
  const f=fixture(),fetch=f.config.fetchImpl;f.config.fetchImpl=async(...a)=>{const r=await fetch(...a);f.revoke();return r;};
  assert.deepEqual(await f.run(),{state:'unavailable'});assert.equal(f.counts().requests,1);assert.equal(f.counts().driveReads,0);
});
