import test from 'node:test';
import assert from 'node:assert/strict';
import {createSupabaseVersionTransport} from './supabase-source-transport.mjs';
import {createSupabaseStorageSource} from './shadow-copy-worker.mjs';

const projectRef='abcdefghijklmnopqrst',bucket='flyer-shared-assets',key='synthetic/one #?.png';
const versionId='12345678-1111-2222-3333-444444444444',id='87654321-1111-2222-3333-444444444444';
const bytes=Buffer.from('fixture-one'),etag='"strong-etag"';
const token=(role='authenticated')=>`e30.${Buffer.from(JSON.stringify({role,sub:id})).toString('base64url')}.mock`;
const request={bucket,key,versionId,maxBytes:bytes.length};
function fixture({enabled=true,auth=()=>true,infoPatch={},afterPatch={},readPatch={},readStatus=200,credential={publishableKey:'sb_publishable_mock',accessToken:token()},fetchError=false,redirect=false}={}){
  const calls=[];let infos=0;
  const transport=createSupabaseVersionTransport({projectRef,allowedBuckets:[bucket],authorizeSource:async a=>{calls.push({auth:a});return auth(a);},
    getReadSession:async()=>{calls.push({session:true});return credential;},enabled,
    fetchImpl:async(url,opts)=>{
      calls.push({url,opts});if(fetchError)throw new Error('simulated private raw error');
      if(redirect){const r=new Response(bytes);Object.defineProperty(r,'redirected',{value:true});return r;}
      const isInfo=url.includes('/object/info/');
      if(isInfo){const d={id,name:key,bucket_id:bucket,version:versionId,size:bytes.length,etag,archived_at:null,is_delete_marker:false,content_encoding:null,...infoPatch,...(++infos===2?afterPatch:{})};return Response.json(d,{headers:{etag:d.etag??''}});}
      return new Response(readPatch.bytes??bytes,{status:readStatus,headers:{etag:readPatch.etag??etag,...readPatch.headers}});
    }});
  return {transport,calls};
}
test('disabled transport performs no I/O',async()=>{const f=fixture({enabled:false});await assert.rejects(f.transport(request),{code:'MIGRATION_SCOPE_DENIED'});assert.deepEqual(f.calls,[]);});
test('exact REST version metadata before and after, conditional raw GET, no redirects or mutations',async()=>{
  const f=fixture();const r=await f.transport(request);assert.deepEqual(r,{bytes,versionId,etag});
  const calls=f.calls.filter(c=>c.url);assert.equal(calls.length,3);
  assert.deepEqual(calls.map(c=>new URL(c.url).searchParams.get('versionId')),[versionId,versionId,versionId]);
  assert.ok(calls.every(c=>new URL(c.url).origin===`https://${projectRef}.supabase.co`&&c.url.includes('one%20%23%3F.png')&&c.opts.method==='GET'&&c.opts.redirect==='error'&&c.opts.cache==='no-store'));
  assert.ok(calls[0].url.includes('/object/info/authenticated/'));assert.ok(calls[1].url.includes('/object/authenticated/'));assert.equal(calls[1].opts.headers['If-Match'],etag);
  assert.ok(calls[2].url.includes('/object/info/authenticated/'));
});
for(const patch of [{bucket:'branchline-recovery'},{bucket:'flyer-editor-release'},{key:'../private'},{key:'folder//a'},{key:'folder\\a'},{versionId:'other'},{maxBytes:64_000_001}])test('reject invalid source address before credentials '+Object.keys(patch)[0],async()=>{let f=fixture();await assert.rejects(f.transport({...request,...patch}),{code:'MIGRATION_SCOPE_DENIED'});assert.equal(f.calls.length,0);});
test('unreviewed source never reaches credential or network',async()=>{const f=fixture({auth:()=>false});await assert.rejects(f.transport(request),{code:'MIGRATION_SCOPE_DENIED'});assert.equal(f.calls.length,1);});
test('a redirected response is refused even if a custom transport followed it',async()=>{const f=fixture({redirect:true});await assert.rejects(f.transport(request),{code:'MIGRATION_SCOPE_DENIED'});assert.equal(f.calls.filter(c=>c.url).length,1);});
test('changed reference authorization interrupts read before the byte request',async()=>{let n=0;const f=fixture({auth:()=>++n<3});await assert.rejects(f.transport(request),{code:'MIGRATION_SCOPE_DENIED'});assert.equal(f.calls.filter(c=>c.url).length,1);});
for(const credential of [{publishableKey:'sb_secret_mock',accessToken:token()},{publishableKey:'sb_publishable_mock',accessToken:token('service_role')},{publishableKey:'sb_publishable_mock',accessToken:'not-a-token'}])test('misconfigured elevated credentials rejected',async()=>{const f=fixture({credential});await assert.rejects(f.transport(request),{code:'MIGRATION_SCOPE_DENIED'});assert.ok(!f.calls.some(c=>c.url));});
for(const infoPatch of [{version:'other'},{bucket_id:'other'},{name:'elsewhere'},{size:9},{archived_at:'yesterday'},{is_delete_marker:true},{etag:'W/"weak"'},{content_encoding:'gzip'}])test('provider metadata must prove exact version '+Object.keys(infoPatch)[0],async()=>{const f=fixture({infoPatch});await assert.rejects(f.transport(request),{code:'SOURCE_CHANGED'});assert.equal(f.calls.filter(c=>c.url).length,1);});
for(const afterPatch of [{version:'other'},{etag:'"changed"'},{id:'11111111-1111-1111-1111-111111111111'}])test('metadata changes during download cannot certify bytes '+Object.keys(afterPatch)[0],async()=>{const f=fixture({afterPatch});await assert.rejects(f.transport(request),{code:'SOURCE_CHANGED'});});
for(const readPatch of [{etag:'"other"'},{bytes:Buffer.alloc(0)},{headers:{'content-encoding':'gzip'}},{headers:{'content-range':'bytes 0-3/11'}}])test('invalid binary response '+Object.keys(readPatch)[0],async()=>{const f=fixture({readPatch});await assert.rejects(f.transport(request),{code:'SOURCE_CHANGED'});});
test('bounded bytes and upstream retry classifications',async()=>{
  for(const [readStatus,code] of [[412,'SOURCE_CHANGED'],[403,'MIGRATION_SCOPE_DENIED'],[429,'SOURCE_READ_UNAVAILABLE'],[503,'SOURCE_READ_UNAVAILABLE']]){const f=fixture({readStatus});await assert.rejects(f.transport(request),{code});}
  await assert.rejects(fixture({readPatch:{bytes:Buffer.alloc(bytes.length+1)}}).transport(request),{code:'BODY_LIMIT'});
  await assert.rejects(fixture({fetchError:true}).transport(request),{code:'SOURCE_READ_UNAVAILABLE'});
});
test('actual worker adapter checks independently observed metadata and ETag',async()=>{
  const f=fixture();const source=createSupabaseStorageSource({client:{query:async()=>({rows:[{id,version:versionId,updated_at:'2026-12-29T01:00:00.000001Z',size:String(bytes.length),mime:'image/png',etag}]})},downloadExactVersion:f.transport});
  const snapshot=await source.snapshot({bucket,key});assert.deepEqual(await source.read({bucket,key,snapshot}),bytes);
});

