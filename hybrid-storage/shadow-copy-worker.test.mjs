import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {StorageError} from './drive-provider.mjs';
import {createShadowCopyWorker,createSupabaseStorageSource,createPgMigrationLedger} from './shadow-copy-worker.mjs';

const id='copy-test', bytes=Buffer.from('fixture');
const sha256=createHash('sha256').update(bytes).digest('hex');
function fixture({enabled=true,planPatch={},existing=false,authorize=true,staleAt=0,tamper=false,transient=false,claimed=true,failAccepted=true}={}) {
  const calls=[], snapshot={revision:'rev-1',versionId:'v1',etag:'etag',sizeBytes:bytes.length,mimeType:'image/png'};
  const plan={state:'claimed',id,lease:'lease',scopeId:'scope',sourceRealm:'ptg',bucket:'ptg-branding',key:'fixture.png',
    revision:snapshot.revision,sizeBytes:String(bytes.length),mimeType:snapshot.mimeType,targetKey:'test',...planPatch};
  let reads=0;
  const source={
    snapshot:async a=>{calls.push(['snapshot',a]); return {...snapshot,revision:++reads===staleAt?'rev-2':snapshot.revision};},
    read:async a=>{calls.push(['source-read',a]);return bytes;}
  };
  const ledger={
    claim:async r=>{calls.push(['claim',r]);return claimed?plan:{state:'verified'};},
    reserve:async a=>{calls.push(['reserve',a]);return {fileId:'reserved-id',existing};},
    commit:async a=>{calls.push(['commit',a]);return {state:'verified',id};},
    fail:async a=>{calls.push(['fail',a]);return failAccepted;}
  };
  const drive={
    allocateId:async()=>{calls.push(['allocate']);return 'candidate-id';},
    put:async a=>{calls.push(['put',a]);if(transient)throw new StorageError('DRIVE_TRANSIENT',503,true);},
    read:async a=>{calls.push(['drive-read',a]);return tamper?Buffer.from('modified'):bytes;}
  };
  const worker=createShadowCopyWorker({ledger,sources:new Map([['ptg',source]]),drive,
    authorizePlan:async a=>{calls.push(['authorize',a]);return authorize;},
    parentForScope:async a=>{calls.push(['parent',a]);return 'parent-id';},enabled});
  return {worker,calls};
}
test('copy-only defaults off and performs no I/O',async()=>{
  const {worker,calls}=fixture({enabled:false});assert.deepEqual(await worker.run(id),{state:'disabled'});assert.deepEqual(calls,[]);
});
test('verified shadow copy pins revision, reserves durable ID and independently hashes readback',async()=>{
  const {worker,calls}=fixture(); assert.equal((await worker.run(id)).state,'verified');
  assert.deepEqual(calls.map(c=>c[0]),['claim','authorize','parent','snapshot','source-read','snapshot','allocate','reserve','put','drive-read','snapshot','commit']);
  assert.equal(calls.find(c=>c[0]==='source-read')[1].snapshot.versionId,'v1');
  assert.equal(calls.find(c=>c[0]==='put')[1].fileId,'reserved-id');
  assert.deepEqual(calls.at(-1)[1],{id,lease:'lease',sha256,parentId:'parent-id',fileId:'reserved-id',revision:'rev-1'});
});
test('same-scope existing object must be verified before receipt, no upload',async()=>{
  const {worker,calls}=fixture({existing:true});assert.equal((await worker.run(id)).state,'verified');
  assert.equal(calls.some(c=>c[0]==='put'),false);assert.equal(calls.some(c=>c[0]==='drive-read'),true);
});
for(const staleAt of [1,2,3]) test('source changed at checkpoint '+staleAt+' is not certified',async()=>{
  const {worker,calls}=fixture({staleAt});assert.deepEqual(await worker.run(id),{state:'not-verified',code:'SOURCE_CHANGED'});
  assert.equal(calls.some(c=>c[0]==='commit'),false);assert.equal(calls.at(-1)[1].retryable,false);
});
for(const bucket of ['backup-vault','ptg-releases','flyer-studio-installers']) test('excluded bucket '+bucket+' never reaches source or Drive',async()=>{
  const {worker,calls}=fixture({planPatch:{bucket}});
  assert.equal((await worker.run(id)).code,'MIGRATION_SCOPE_DENIED');assert.deepEqual(calls.map(c=>c[0]),['claim','fail']);
});
test('unreviewed scope fails closed',async()=>{
  const {worker,calls}=fixture({authorize:false});assert.equal((await worker.run(id)).code,'MIGRATION_SCOPE_DENIED');
  assert.deepEqual(calls.map(c=>c[0]),['claim','authorize','fail']);
});
test('corrupt readback cannot yield a verified receipt',async()=>{
  const {worker,calls}=fixture({tamper:true});assert.equal((await worker.run(id)).code,'DRIVE_INTEGRITY_MISMATCH');
  assert.equal(calls.some(c=>c[0]==='commit'),false);
});
test('transient failure remains retryable with reserved object ID',async()=>{
  const {worker,calls}=fixture({transient:true});assert.equal((await worker.run(id)).code,'DRIVE_TRANSIENT');
  assert.equal(calls.at(-1)[1].retryable,true);assert.equal(calls.some(c=>c[0]==='commit'),false);
});
test('verified ledger replay does not touch source or Drive',async()=>{
  const {worker,calls}=fixture({claimed:false});assert.deepEqual(await worker.run(id),{state:'verified'});assert.deepEqual(calls,[['claim',id]]);
});
test('lost lease or already committed receipt returns ledger recheck, never deletes',async()=>{
  const {worker,calls}=fixture({transient:true,failAccepted:false});assert.equal((await worker.run(id)).state,'recheck-ledger');
  assert.deepEqual(calls.map(c=>c[0]).filter(x=>x.includes('delete')),[]);
});
function sourceFixture({rows,downloadPatch={}}={}) {
  const row={id:'storage-id',version:'storage-version',updated_at:'2026-12-28T00:00:00.123456Z',size:String(bytes.length),mime:'image/png',etag:'"etag-1"'};
  const queries=[],downloads=[];
  const source=createSupabaseStorageSource({client:{query:async(q,args)=>{queries.push({q,args});return {rows:rows??[row]};}},
    downloadExactVersion:async a=>{downloads.push(a);return {bytes,versionId:row.version,etag:'"etag-1"',...downloadPatch};}});
  return {source,queries,downloads,row};
}
const address={bucket:'ptg-branding',key:'test/fixture.png'};
test('source metadata is parameterized and deterministic and exact-version transport returns actual version evidence',async()=>{
  const {source,queries,downloads}=sourceFixture();
  const snapshot=await source.snapshot(address);
  assert.equal(snapshot.revision,(await source.snapshot(address)).revision);assert.equal(snapshot.etag,'etag-1');
  assert.deepEqual(queries[0].args,['ptg-branding','test/fixture.png']);
  assert.match(queries[0].q,/archived_at is null/);assert.deepEqual(await source.read({...address,snapshot}),bytes);
  assert.deepEqual(downloads[0],{...address,versionId:'storage-version',maxBytes:bytes.length});
});
for(const downloadPatch of [{versionId:'wrong'},{etag:'wrong'},{bytes:Buffer.alloc(0)},{versionId:undefined}])
  test('version, ETag or byte-length mismatch rejects source read '+Object.keys(downloadPatch)[0],async()=>{
    const {source}=sourceFixture({downloadPatch});const snapshot=await source.snapshot(address);
    await assert.rejects(source.read({...address,snapshot}),{code:'SOURCE_CHANGED'});
  });
test('missing source and source without version information fail closed',async()=>{
  const f=sourceFixture({rows:[]});await assert.rejects(f.source.snapshot(address),{code:'SOURCE_CHANGED'});
  const g=sourceFixture({rows:[{id:'test',version:null}]});await assert.rejects(g.source.snapshot(address),{code:'SOURCE_CHANGED'});
});
test('source revision preserves microsecond changes',async()=>{
  const f=sourceFixture(),g=sourceFixture({rows:[{...f.row,updated_at:'2026-12-28T00:00:00.123457Z'}]});
  assert.notEqual((await f.source.snapshot(address)).revision,(await g.source.snapshot(address)).revision);
});
test('ledger adapter calls only private parameterized functions',async()=>{
  const calls=[],ledger=createPgMigrationLedger({query:async(sql,args)=>{calls.push({sql,args});return {rows:[{value:{state:'verified'}}]};}});
  await ledger.claim(id);await ledger.reserve({id,lease:'l',sha256,parentId:'p',candidateId:'c'});
  await ledger.commit({id,lease:'l',sha256,parentId:'p',fileId:'d',revision:'r'});
  await ledger.fail({id,lease:'l',code:'SOURCE_CHANGED',retryable:false});
  assert.deepEqual(calls.map(c=>c.sql.match(/branchline_files\.(\w+)/)[1]),['claim_migration_copy','reserve_migration_object','commit_migration_copy','fail_migration_copy']);
  assert.deepEqual(calls[2].args,[id,'l',sha256,'p','d','r']);
});
