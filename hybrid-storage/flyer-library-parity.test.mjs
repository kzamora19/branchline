import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createFlyerLibraryParity,createFlyerScopedReceiptClient} from './flyer-library-parity.mjs';
import {createFlyerResourceSource} from './flyer-resource-source.mjs';

const actorId='11111111-1111-4111-8111-111111111111';
const sessionId='22222222-2222-4222-8222-222222222222';
const resourceId='33333333-3333-4333-8333-333333333333';
const blobId='44444444-4444-4444-8444-444444444444';
const scopeId='55555555-5555-4555-8555-555555555555';
const versionId='66666666-6666-4666-8666-666666666666';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function fixture({kind='photo-original',enabled=true,environment='staging',roleKey='BRANCH_USER',legacyRole='TEAM LEADER',useScoped=false,dbRole='branchline_flyer_parity_staging',receiptError=false}={}){
  const bytes=Buffer.from('synthetic staged image bytes');
  const asset=kind==='shared-asset',thumb=kind==='photo-thumbnail';
  const mimeType=thumb?'image/webp':'image/png',digest=sha(bytes);
  const variant=asset?'asset':thumb?'thumbnail':'original';
  const key=asset?actorId+'/'+resourceId+'.png':(thumb?'thumbs':'images')+'/'+digest.slice(0,2)+'/'+digest+(thumb?'.webp':'.png');
  const refId=asset?resourceId:blobId;
  const address={bucket:asset?'flyer-shared-assets':'flyer-product-photos',key};
  const identity={authenticated:true,active:true,mustChangePassword:false,actorId,sessionId,roleKey,legacyRole,branchCode:'TEST'};
  let resource={resource_id:resourceId,reference_id:refId,path:key},resourceRows=null;
  const row={id:refId,path:key,variant,expected_sha:digest,mime_type:mimeType,byte_size:String(bytes.length),active:true,
    reference_version:'2026-01-01T00:00:00.000123Z'};
  const base={revision:'a'.repeat(64),versionId,etag:'fixture-tag',sizeBytes:bytes.length,mimeType};
  let authCalls=0,sourceQueries=0,registryQueries=0,sourceReads=0,shadowReads=0;
  let readBytes=bytes,shadowBytes=bytes,receiptPatch={},receiptCount=1,authHook=()=>{},sourceHook=()=>{},shadowHook=()=>{};
  const sourceClient={async query(sql,args){
    sourceQueries++;
    if(sql.includes('as resource_id')){
      assert.deepEqual(args,[resourceId]);assert.match(sql,/where .*id=\$1::uuid/);
      if(!asset)assert.match(sql,/p\.deleted_at is null/);
      if(thumb)assert.match(sql,/thumbnail_path/);
      return {rows:resourceRows??(resource?[{...resource}]:[])};
    }
    assert.deepEqual(args,[key]);return {rows:[{...row}]};
  }};
  const rawSource={async snapshot(a){assert.deepEqual(a,address);return {...base}},async read(a){
    sourceReads++;assert.deepEqual(a,{...address,snapshot:base});sourceHook();return readBytes;
  }};
  const scope={scopeId,authorityRealm:'test-authority',subjectKey:asset?'asset-policy':'photo-policy',parentId:'test-private-folder-id'};
  const other={scopeId:'77777777-7777-4777-8777-777777777777',authorityRealm:'test-authority',subjectKey:'other-policy',parentId:'other-private-folder-id'};
  const source=createFlyerResourceSource({environment:'staging',enabled:true,client:sourceClient,source:rawSource,
    projectRef:'abcdefghijklmnopqrst',sourceRealm:'test-source',scopes:asset?{photos:other,assets:scope}:{photos:scope,assets:other}});
  const registryClient={async query(sql,args){
    registryQueries++;assert.match(sql,/m\.state='verified'/);assert.match(sql,/o\.sha256=m\.sha256/);
    assert.match(sql,/o\.drive_parent_id=\$11/);const d=await source.describeReference(address);
    assert.deepEqual(args,[d.scopeId,d.sourceRealm,d.bucket,d.key,d.revision,d.targetKey,d.sizeBytes,d.mimeType,d.authorityRealm,d.subjectKey,d.parentId]);
    const r={...d,sizeBytes:String(d.sizeBytes),sha256:digest,fileId:'test-drive-file-id',...receiptPatch};
    return {rows:Array.from({length:receiptCount},()=>({...r}))};
  }};
  const drive={async read(spec){
    shadowReads++;assert.deepEqual(spec,{fileId:'test-drive-file-id',parentId:scope.parentId,sha256:digest,sizeBytes:bytes.length,mimeType});shadowHook();return shadowBytes;
  }};
  const authorize=async a=>{authCalls++;assert.deepEqual(a,{kind,resourceId});authHook(authCalls);return {...identity}};
  const transactionLog=[];
  const pool={async connect(){transactionLog.push('connect');return {
    async query(sql,args){
      if(sql==='begin read only'||sql==='commit'||sql==='rollback'){transactionLog.push(sql);return {rows:[]};}
      if(sql.startsWith('select current_user')){transactionLog.push('check-role');return {rows:[{role:dbRole,read_only:'on'}]};}
      if(sql.includes("set_config('branchline_flyer.scope_id'")){
        transactionLog.push('set-local-context');
        assert.equal(args.length,9);assert.equal(args[0],scopeId);assert.equal(args.at(-1),scope.parentId);
        assert.equal(args[1],'test-source');assert.equal(args[2],address.bucket);assert.equal(args[3],key);
        return {rows:[]};
      }
      transactionLog.push('read-receipt');if(receiptError)throw Error('mock private DB error');
      return registryClient.query(sql,args);
    },
    release(discard){transactionLog.push(discard?'discard':'release');}
  }}};
  const parity=createFlyerLibraryParity({environment,enabled,sourceClient,registryClient:useScoped?createFlyerScopedReceiptClient({pool}):registryClient,source,drive,authorize});
  return {parity,identity,row,base,run:()=>parity.check({kind,resourceId}),setResource:v=>resource=v,setResourceRows:v=>resourceRows=v,
    setReceiptCount:v=>receiptCount=v,setReceiptPatch:v=>receiptPatch=v,setReadBytes:v=>readBytes=v,setShadowBytes:v=>shadowBytes=v,
    setAuthHook:f=>authHook=f,setSourceHook:f=>sourceHook=f,setShadowHook:f=>shadowHook=f,
    counters:()=>({authCalls,sourceQueries,registryQueries,sourceReads,shadowReads}),bytes,resource,transactionLog};
}
test('parity refuses production and is disabled by default',async()=>{
  assert.throws(()=>fixture({environment:'production'}),/STAGING_PARITY_CONFIGURATION_INVALID/);
  const f=fixture({enabled:false});assert.deepEqual(await f.run(),{state:'disabled'});
  assert.deepEqual(f.counters(),{authCalls:0,sourceQueries:0,registryQueries:0,sourceReads:0,shadowReads:0});
});
for(const kind of ['photo-original','photo-thumbnail','shared-asset']){
  test('matches authorized exact '+kind+' using actual source adapter and verified receipt',async()=>{
    const f=fixture({kind});assert.deepEqual(await f.run(),{state:'match'});
    const c=f.counters();assert.equal(c.sourceReads,1);assert.equal(c.shadowReads,1);
    assert.equal(c.registryQueries,1);assert.ok(c.authCalls>=5);
  });
}
test('permits legacy manager roles but denies lower role, inactive account or forced password change',async()=>{
  for(const r of ['SYSTEM_ADMIN','BRANCH_ADMIN']){
    const f=fixture({roleKey:r,legacyRole:''});assert.deepEqual(await f.run(),{state:'match'});
  }
  for(const patch of [{roleKey:'BRANCH_USER',legacyRole:'PS'},{active:false},{mustChangePassword:true},{authenticated:false},{sessionId:'invalid'},{branchCode:null}]){
    const f=fixture();Object.assign(f.identity,patch);assert.deepEqual(await f.run(),{state:'access-denied'});
    assert.equal(f.counters().sourceQueries,0);assert.equal(f.counters().shadowReads,0);
  }
});
test('rejects arbitrary resource paths and non-pilot operations before authentication',async()=>{
  const f=fixture();
  for(const a of [{kind:'delete',resourceId},{kind:'photo-original',resourceId:'../any'},{kind:'constructor',resourceId}]){
    assert.deepEqual(await f.parity.check(a),{state:'invalid-resource'});
  }
  assert.equal(f.counters().authCalls,0);
});
test('rejects missing or ambiguous association without source read or Drive access',async()=>{
  for(const rows of [[],[{resource_id:resourceId,reference_id:blobId,path:'x'},{resource_id:resourceId,reference_id:blobId,path:'x'}]]){
    const f=fixture();f.setResourceRows(rows);assert.deepEqual(await f.run(),{state:'reference-missing'});
    assert.equal(f.counters().sourceReads,0);assert.equal(f.counters().registryQueries,0);
  }
});
test('missing or ambiguous verified copy receipt never reaches Drive',async()=>{
  for(const n of [0,2]){
    const f=fixture();f.setReceiptCount(n);assert.deepEqual(await f.run(),{state:'receipt-missing'});assert.equal(f.counters().shadowReads,0);
  }
});
test('wrong receipt scope, source version, logical destination or parent is denied',async()=>{
  for(const patch of [{scopeId:blobId},{revision:'b'.repeat(64)},{targetKey:'unrelated'},{parentId:'wrong-parent-id'},{authorityRealm:'wrong-realm'},{mimeType:'image/jpeg'},{sizeBytes:'1'},{fileId:'short'}]){
    const f=fixture();f.setReceiptPatch(patch);assert.deepEqual(await f.run(),{state:'receipt-mismatch'});
    assert.equal(f.counters().sourceReads,0);assert.equal(f.counters().shadowReads,0);
  }
});
test('detects mismatching receipt checksum before Drive read',async()=>{
  const f=fixture();f.setReceiptPatch({sha256:'b'.repeat(64)});
  assert.deepEqual(await f.run(),{state:'source-integrity-mismatch'});assert.equal(f.counters().shadowReads,0);
});
test('detects altered Drive bytes despite same size',async()=>{
  const f=fixture();f.setShadowBytes(Buffer.alloc(f.bytes.length,7));
  assert.deepEqual(await f.run(),{state:'shadow-integrity-mismatch'});
});
test('detects revocation or identity change before Drive read',async()=>{
  const f=fixture();f.setSourceHook(()=>{f.identity.active=false});
  assert.deepEqual(await f.run(),{state:'access-changed'});assert.equal(f.counters().shadowReads,0);
  const g=fixture();g.setAuthHook(n=>{if(n===2)g.identity.branchCode='OTHER'});
  assert.deepEqual(await g.run(),{state:'access-changed'});assert.equal(g.counters().sourceReads,0);
});
test('detects changed role or session during Drive read',async()=>{
  for(const patch of [{roleKey:'BRANCH_ADMIN'},{sessionId:blobId}]){
    const f=fixture();f.setShadowHook(()=>Object.assign(f.identity,patch));
    assert.deepEqual(await f.run(),{state:'access-changed'});
  }
});
test('association removal or replacement during Drive read invalidates receipt',async()=>{
  const f=fixture();f.setShadowHook(()=>f.setResource(null));
  assert.deepEqual(await f.run(),{state:'source-changed'});
  const g=fixture();g.setShadowHook(()=>g.setResource({...g.resource,reference_id:scopeId}));
  assert.deepEqual(await g.run(),{state:'source-changed'});
});
test('shared asset metadata changes during read invalidate parity',async()=>{
  const f=fixture({kind:'shared-asset'});f.setShadowHook(()=>{f.row.reference_version='2026-01-01T00:00:00.000124Z'});
  assert.deepEqual(await f.run(),{state:'source-changed'});
});
test('provider exceptions cannot expose credentials or raw provider responses',async()=>{
  const f=fixture();f.setShadowHook(()=>{throw Error('private provider error text')});
  assert.deepEqual(await f.run(),{state:'unavailable'});
});

test('scoped receipt reader uses an exact read-only transaction and releases context',async()=>{
  const f=fixture({useScoped:true});assert.deepEqual(await f.run(),{state:'match'});
  assert.deepEqual(f.transactionLog,['connect','begin read only','check-role','set-local-context','read-receipt','commit','release']);
});
test('scoped receipt reader refuses privileged or wrong database roles',async()=>{
  const f=fixture({useScoped:true,dbRole:'postgres'});assert.deepEqual(await f.run(),{state:'unavailable'});
  assert.deepEqual(f.transactionLog,['connect','begin read only','check-role','rollback','discard']);
  assert.equal(f.counters().registryQueries,0);assert.equal(f.counters().shadowReads,0);
});
test('scoped receipt reader rolls back and discards failed connection',async()=>{
  const f=fixture({useScoped:true,receiptError:true});assert.deepEqual(await f.run(),{state:'unavailable'});
  assert.deepEqual(f.transactionLog,['connect','begin read only','check-role','set-local-context','read-receipt','rollback','discard']);
  assert.equal(f.counters().shadowReads,0);
});
test('scoped receipt reader rejects arbitrary SQL before opening a connection',async()=>{
  const reader=createFlyerScopedReceiptClient({pool:{async connect(){assert.fail('unexpected DB connection')}}});
  await assert.rejects(reader.query('select * from private_table',[]),/PARITY_QUERY_DENIED/);
});
