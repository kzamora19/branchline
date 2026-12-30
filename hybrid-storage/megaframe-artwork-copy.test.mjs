import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {createFileGateway} from './file-gateway.mjs';
import {decodeMegaFrameArtwork,reconstructMegaFrameArtwork,createMegaFrameArtworkSource,createMegaFrameArtworkCopy,MEGAFRAME_ARTWORK_QUERIES} from './megaframe-artwork-copy.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPkQAAAAASUVORK5CYII=','base64');
const original='data:image/png;base64,'+png.toString('base64');
const hash=b=>createHash('sha256').update(b).digest('hex');
const id='00000000-0000-4000-8000-000000000001';
const actor='00000000-0000-4000-8000-000000000002';
const scope='00000000-0000-4000-8000-000000000003';
const revision='00000000-0000-4000-8000-000000000004';
const other='00000000-0000-4000-8000-000000000005';
const requestId='00000000-0000-4000-8000-000000000006';
const updated_at='2026-12-01 00:00:00.123456+00';

function setup({collection='shared',disabled=false,environment='staging'}={}){
  const isPrivate=collection==='private';
  const state={access:{allowed:true,app:'megaframe',scopeId:scope,realm:'stage',actor,subjectKey:isPrivate?actor:'published-templates',
    scopeType:isPrivate?'owner':'company',visibility:isPrivate?'legacy-owner-only':'legacy-published-template',uniformVisibility:true},
    row:{id,revision,updated_at,owner_id:isPrivate?actor:null,artwork:original},calls:[],deny:false};
  const client={async query(sql,args){
    state.calls.push(sql);
    assert.deepEqual(args,[id]);
    if(sql===MEGAFRAME_ARTWORK_QUERIES[collection].data)return {rows:[{...state.row}]};
    assert.equal(sql,MEGAFRAME_ARTWORK_QUERIES[collection].metadata);
    const b=decodeMegaFrameArtwork(state.row.artwork);
    return {rows:[{...state.row,artwork:undefined,mime_type:b.mimeType,size_bytes:String(b.sizeBytes),sha256:b.sha256,
      source_text_sha256:b.sourceTextSha256,canonical:true}]};
  }};
  const source=createMegaFrameArtworkSource({environment,enabled:!disabled,client,authorize:async()=>state.deny?null:{...state.access}});
  return {source,state,address:{collection,id}};
}
function gatewayFixture(s,{corrupt=false,onWrite=()=>{}}={}){
  let object,receipt,stored;
  const actions=[],lease=randomUUID(),fileId='synthetic_artwork_id',parentId='synthetic_stage_parent';
  const registry={
    scope:async()=>({id:scope}),reserve:async()=>receipt?{state:'committed',result:receipt}:{state:'reserved',lease},
    reserveObject:async()=>({existing:false,fileId}),
    commitWrite:async a=>{object={key:a.key,revision:'1',name:a.name,mimeType:a.mimeType,sizeBytes:a.sizeBytes,parentId:a.parentId,fileId:a.fileId,sha256:a.sha256};
      return receipt={key:a.key,revision:'1',deleted:false};},
    lookup:async({key})=>object?.key===key?object:null,fail:async()=>true,audit:async()=>{}
  };
  const drive={verifyFolder:async()=>{},allocateId:async()=>fileId,put:async({bytes})=>{actions.push('put');stored=Buffer.from(bytes);onWrite();},
    read:async()=>{actions.push('read');return corrupt?Buffer.from(stored).fill(0):Buffer.from(stored);}};
  const gateway=createFileGateway({app:'megaframe',enabled:true,registry,drive,parentForScope:async()=>parentId,
    authorize:async ({session})=>!s.state.deny&&session==='bound-stage-session'?{...s.state.access}:null});
  return {actions,binding:{...s.state.access,session:'bound-stage-session',gateway}};
}
function copier(s,g,opts={}){
  return createMegaFrameArtworkCopy({environment:'staging',enabled:true,source:s.source,approvePlan:async()=>true,bindGateway:async()=>g.binding,...opts});
}
const planFor=async s=>({...await s.source.describe(s.address),requestId});
const code=(want)=>e=>e.code===want;

test('canonical MegaFrame artwork round-trips byte-for-byte and retains exact text fingerprint',()=>{
  const d=decodeMegaFrameArtwork(original);
  assert.deepEqual(d.bytes,png);assert.equal(d.sha256,hash(png));assert.equal(d.sourceTextSha256,hash(original));
  assert.equal(reconstructMegaFrameArtwork(d),original);
  assert.throws(()=>reconstructMegaFrameArtwork({...d,sourceTextSha256:'0'.repeat(64)}),code('FRAME_ARTWORK_INVALID'));
});
test('noncanonical padding, mismatched signatures, malformed input and oversize data fail closed',()=>{
  for(const text of ['data:image/png;base64,iVBORw0KGgp=','data:image/png;base64,AAAA','data:image/jpeg;base64,'+png.toString('base64'),
    original.replace('base64,','base64,\n'),original.slice(0,-1),'data:image/svg+xml;base64,AAAA','data:image/png;base64,'+'A'.repeat(12*1024*1024)])
    assert.throws(()=>decodeMegaFrameArtwork(text),code('FRAME_ARTWORK_INVALID'));
});
test('staging-only source uses separate exact metadata queries for shared and owner-only artwork',async()=>{
  for(const collection of ['shared','private']){
    const s=setup({collection}),p=await planFor(s);
    assert.equal(p.table,collection==='shared'?'megaframe_templates':'megaframe_private_templates');
    assert.equal(p.scopeType,collection==='shared'?'company':'owner');
    assert.equal(p.legacyRevision,revision);
    assert.equal(p.sha256,hash(png));
    assert.deepEqual(s.state.calls,[MEGAFRAME_ARTWORK_QUERIES[collection].metadata]);
    const data=await s.source.read(p);
    assert.deepEqual(data.bytes,png);assert.equal(data.actor,actor);
  }
});
test('unauthorized, wrong owner, wrong kind and production source are denied',async()=>{
  assert.throws(()=>setup({environment:'production'}),code('FRAME_ARTWORK_SCOPE_DENIED'));
  let s=setup({disabled:true});await assert.rejects(s.source.describe(s.address),code('FRAME_ARTWORK_SCOPE_DENIED'));assert.equal(s.state.calls.length,0);
  s=setup();s.state.deny=true;await assert.rejects(s.source.describe(s.address),code('FRAME_ARTWORK_SCOPE_DENIED'));assert.equal(s.state.calls.length,0);
  s=setup({collection:'private'});s.state.row.owner_id=other;await assert.rejects(s.source.describe(s.address),code('FRAME_ARTWORK_SOURCE_CHANGED'));
  s=setup();await assert.rejects(s.source.describe({collection:'backup',id}),code('FRAME_ARTWORK_SCOPE_DENIED'));
});
test('revision, text digest or owner change makes an old plan invalid',async()=>{
  const s=setup({collection:'private'}),p=await planFor(s);
  for(const changed of [{revision:other},{owner_id:other},{artwork:'data:image/png;base64,iVBORw0KGgo='}]){
    const prior={...s.state.row};Object.assign(s.state.row,changed);
    await assert.rejects(s.source.read(p),code('FRAME_ARTWORK_SOURCE_CHANGED'));
    s.state.row=prior;
  }
});
test('real common gateway copy and same-request replay preserve exact artwork without changing the source',async()=>{
  const s=setup(),g=gatewayFixture(s),p=await planFor(s),legacy={...s.state.row};
  const c=copier(s,g);
  const evidence=await c.run(p);
  assert.deepEqual(evidence,{state:'verified-keep-source',legacyRevision:revision,shadowRevision:'1',sha256:hash(png),sizeBytes:png.length,sourceTextSha256:hash(original)});
  assert.deepEqual(await c.run(p),evidence);assert.deepEqual(g.actions,['put','read','read']);assert.deepEqual(s.state.row,legacy);
  assert.equal(s.state.calls.filter(q=>q===MEGAFRAME_ARTWORK_QUERIES.shared.data).length,2);
});
test('unapproved or wrong-scope shadow plans do not reach the common gateway',async()=>{
  for(const failure of ['approval','binding','target']){
    const s=setup(),g=gatewayFixture(s),p=await planFor(s);
    if(failure==='binding')g.binding.scopeId=other;
    if(failure==='target')p.targetKey='other/asset';
    await assert.rejects(copier(s,g,failure==='approval'?{approvePlan:async()=>false}:{}).run(p));
    assert.deepEqual(g.actions,[]);
  }
});
test('changed source after upload or corrupt independent readback never yields a verified receipt',async()=>{
  let s=setup(),g=gatewayFixture(s,{onWrite:()=>{s.state.row.revision=other;}}),p=await planFor(s);
  await assert.rejects(copier(s,g).run(p),code('FRAME_ARTWORK_SOURCE_CHANGED'));assert.deepEqual(g.actions,['put']);
  s=setup();g=gatewayFixture(s,{corrupt:true});p=await planFor(s);
  await assert.rejects(copier(s,g).run(p),code('FRAME_ARTWORK_INVALID'));assert.deepEqual(g.actions,['put','read']);
});
test('revocation after upload blocks gateway commit and source verification',async()=>{
  const s=setup(),g=gatewayFixture(s,{onWrite:()=>{s.state.deny=true;}}),p=await planFor(s);
  await assert.rejects(copier(s,g).run(p),code('ACCESS_DENIED'));assert.deepEqual(g.actions,['put']);
});
