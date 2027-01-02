import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudioShadowRead} from './studio-shadow-read.mjs';

const recordKey='project_fixture';
const legacy={version:4,iv:'abcdefghijklmnop',encrypted:'abcdefghijklmnopqrstuvwxyz',updated_at:'fixture'};
function fixture({enabled=true,denied=false,revoked=false,missing=false,mappingPatch={},shadowPatch={},shadowError=false}={}) {
  const calls=[],reports=[];let authCalls=0;
  const access={allowed:true,app:'megaframe',realm:'ptg-test',actor:'owner-test',scopeType:'owner',subjectKey:'owner-test'};
  const mapping={state:'verified',app:access.app,realm:access.realm,actor:access.actor,key:recordKey,legacyVersion:4,revision:'1',...mappingPatch};
  const authority={app:access.app,internalSession:'internal-only',
    authorize:async x=>{calls.push(['auth',x]);authCalls++;return denied||revoked&&authCalls>1?null:access;}};
  const bridge=createStudioShadowRead({authority,enabled,
    legacyRead:async x=>{calls.push(['legacy',x]);return legacy;},
    lookupVerifiedMapping:async x=>{calls.push(['mapping',x]);return missing?null:mapping;},
    readShadow:async x=>{calls.push(['shadow',x]);if(shadowError)throw Error('provider secret');
      return {key:recordKey,revision:'1',mimeType:'application/json',bytes:Buffer.from(JSON.stringify({iv:legacy.iv,encrypted:legacy.encrypted})),...shadowPatch};},
    report:async x=>{reports.push(x);}
  });
  return {bridge,calls,reports};
}
test('legacy response unchanged when shadow is disabled',async()=>{
  const {bridge,calls,reports}=fixture({enabled:false});
  assert.equal(await bridge.read(recordKey),legacy);assert.deepEqual(calls.map(c=>c[0]),['auth','legacy','auth']);assert.deepEqual(reports,[]);
});
test('staging exact mapping and encrypted parity never replace legacy response',async()=>{
  const {bridge,calls,reports}=fixture();
  assert.equal(await bridge.read(recordKey),legacy);assert.deepEqual(reports,[{app:'megaframe',outcome:'match'}]);
  assert.deepEqual(calls.find(c=>c[0]==='mapping')[1],{app:'megaframe',realm:'ptg-test',actor:'owner-test',recordKey,legacyVersion:4});
  assert.deepEqual(calls.find(c=>c[0]==='shadow')[1],{session:'internal-only',action:'read',key:recordKey});
});
test('unauthorized user never reaches legacy or shadow',async()=>{
  const {bridge,calls}=fixture({denied:true});await assert.rejects(bridge.read(recordKey),{code:'ACCESS_DENIED'});
  assert.deepEqual(calls.map(c=>c[0]),['auth']);
});
test('revocation after comparison cannot return legacy response',async()=>{
  const {bridge}=fixture({revoked:true});await assert.rejects(bridge.read(recordKey),{code:'ACCESS_CHANGED'});
});
for(const opts of [{missing:true},{mappingPatch:{actor:'other'}},{mappingPatch:{realm:'other'}},{mappingPatch:{legacyVersion:3}},{mappingPatch:{state:'planned'}}])
  test('unverified mapping never reaches shadow '+JSON.stringify(opts),async()=>{
    const {bridge,calls}=fixture(opts);assert.equal(await bridge.read(recordKey),legacy);
    assert.equal(calls.some(c=>c[0]==='shadow'),false);
  });
test('provider error is hidden from legacy response and safe telemetry only',async()=>{
  const {bridge,reports}=fixture({shadowError:true});
  assert.equal(await bridge.read(recordKey),legacy);assert.deepEqual(reports,[{app:'megaframe',outcome:'shadow-unavailable'}]);
});
test('mismatched legacy version cannot be certified',async()=>{
  const {bridge,reports}=fixture({shadowPatch:{revision:'2'}});
  assert.equal(await bridge.read(recordKey),legacy);assert.equal(reports[0].outcome,'version-mismatch');
});
test('modified ciphertext cannot be certified',async()=>{
  const {bridge,reports}=fixture({shadowPatch:{bytes:Buffer.from(JSON.stringify({iv:legacy.iv,encrypted:legacy.encrypted+'x'}))}});
  assert.equal(await bridge.read(recordKey),legacy);assert.equal(reports[0].outcome,'checksum-mismatch');
});
