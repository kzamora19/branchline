import test from 'node:test';
import assert from 'node:assert/strict';
import {createMigrationManifest} from './migration-manifest.mjs';

const scopeId='11111111-1111-1111-1111-111111111111',owner='22222222-2222-2222-2222-222222222222',versionId='33333333-3333-3333-3333-333333333333';
const entry={projectRef:'abcdefghijklmnopqrst',sourceRealm:'flyer',bucket:'flyer-studio-private',key:'fixture/photo.png',versionId,revision:'a'.repeat(64),sizeBytes:15,mimeType:'image/png',scopeId,app:'megaflyer',authorityRealm:'flyer-auth',scopeType:'owner',subjectKey:owner,visibility:'legacy-owner-only',targetKey:'photo/fixture',parentId:'parent-folder-1',referenceId:'synthetic-ref',reviewed:true,uniformVisibility:true};
const registry={id:scopeId,app:'megaflyer',realm:'flyer-auth',scopeType:'owner',subjectKey:owner,uniformVisibility:true};
const plan={sourceRealm:entry.sourceRealm,bucket:entry.bucket,key:entry.key,revision:entry.revision,scopeId,sizeBytes:'15',mimeType:entry.mimeType,targetKey:entry.targetKey};
const source={projectRef:entry.projectRef,bucket:entry.bucket,key:entry.key,versionId,maxBytes:15};
function fixture({entries=[entry],enabled=true,scope=registry,reference=true}={}){
  const seen=[];const m=createMigrationManifest({entries,enabled,operationalRootId:'operational-root',protectedRootIds:['backup-root'],verifyScope:async id=>{seen.push(['scope',id]);return scope;},verifyReference:async e=>{seen.push(['reference',e.referenceId]);return reference;}});return {m,seen};
}
test('disabled manifest does not query or authorize',async()=>{const {m,seen}=fixture({enabled:false});assert.equal(await m.authorizePlan(plan),false);assert.equal(await m.authorizeSource(source),false);assert.equal(await m.parentForScope(scopeId),null);assert.deepEqual(seen,[]);});
test('exact approved plan, version and private scope require live reference and scope validation',async()=>{const {m,seen}=fixture();assert.equal(await m.authorizePlan(plan),true);assert.equal(await m.authorizeSource(source),true);assert.equal(await m.parentForScope(scopeId),entry.parentId);assert.equal(seen.filter(x=>x[0]==='reference').length,2);});
for(const patch of [{scopeId:owner},{revision:'b'.repeat(64)},{targetKey:'other'},{mimeType:'image/jpeg'},{sizeBytes:'16'},{key:'other'},{sourceRealm:'other'}])test('plan substitution denied '+Object.keys(patch)[0],async()=>{const {m}=fixture();assert.equal(await m.authorizePlan({...plan,...patch}),false);});
for(const patch of [{projectRef:'zzzzzzzzzzzzzzzzzzzz'},{versionId:owner},{maxBytes:16},{key:'other'}])test('source substitution denied '+Object.keys(patch)[0],async()=>{const {m}=fixture();assert.equal(await m.authorizeSource({...source,...patch}),false);});
test('removed reference or changed actual scope fails closed',async()=>{for(const f of [fixture({reference:false}),fixture({scope:{...registry,subjectKey:scopeId}})]){assert.equal(await f.m.authorizePlan(plan),false);assert.equal(await f.m.authorizeSource(source),false);}});
for(const patch of [{bucket:'branchline-recovery'},{bucket:'flyer-editor-release'},{reviewed:false},{uniformVisibility:false},{scopeType:'company'},{visibility:'legacy-shared-asset-access'},{parentId:'backup-root'},{parentId:'operational-root'},{referenceId:''}])test('unsafe manifest entry rejected '+Object.keys(patch)[0],()=>{assert.throws(()=>fixture({entries:[{...entry,...patch}]}),{code:'MIGRATION_MANIFEST_INVALID'});});
test('duplicate physical versions, destination aliases, and cross-scope parent reuse rejected',()=>{
  assert.throws(()=>fixture({entries:[entry,{...entry,revision:'b'.repeat(64)}]}),{code:'MIGRATION_MANIFEST_INVALID'});
  assert.throws(()=>fixture({entries:[entry,{...entry,key:'new/file',versionId:scopeId,revision:'b'.repeat(64)}]}),{code:'MIGRATION_MANIFEST_INVALID'});
  assert.throws(()=>fixture({entries:[entry,{...entry,key:'new/file',versionId:scopeId,revision:'b'.repeat(64),scopeId:owner,targetKey:'other'}]}),{code:'MIGRATION_MANIFEST_INVALID'});
});
test('reviewed manifest is not modified by caller after creation',async()=>{const mutable={...entry};const {m}=fixture({entries:[mutable]});mutable.parentId='backup-root';assert.equal(await m.authorizePlan(plan),true);assert.equal(await m.parentForScope(scopeId),entry.parentId);});

