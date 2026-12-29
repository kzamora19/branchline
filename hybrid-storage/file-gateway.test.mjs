import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createFileGateway} from './file-gateway.mjs';
import {StorageError} from './drive-provider.mjs';

const scopeId=randomUUID(), otherScope=randomUUID(), parentId='synthetic_parent_a', fileId='synthetic_drive_a';
const base={session:'synthetic_session',action:'write',key:'projects/one',requestId:randomUUID(),expectedRevision:'0',name:'frame.json',kind:'project',mimeType:'application/json',bytes:Buffer.from('{}')};
function setup(options={}) {
  const calls=[]; const lease=randomUUID(); let authCount=0;
  const registry={
    scope:async arg=>{calls.push(['scope',arg]);return {id:scopeId};},
    reserve:async arg=>{calls.push(['reserve',arg]);return options.reserve??{state:'reserved',lease};},
    reserveObject:async arg=>{calls.push(['reserveObject',arg]);return {existing:!!options.existing,fileId};},
    commitWrite:async arg=>{calls.push(['commitWrite',arg]);if(options.stale)throw Error('REVISION_CONFLICT');return {key:arg.key,revision:'1',deleted:false};},
    commitVisibility:async arg=>{calls.push(['commitVisibility',arg]);return {key:arg.key,revision:'2',deleted:!arg.restore};},
    fail:async arg=>{calls.push(['fail',arg]);return true;},
    lookup:async arg=>{calls.push(['lookup',arg]);return options.notFound?null:{key:arg.key,name:'frame.json',revision:'1',mimeType:'application/json',sizeBytes:'2',sha256:'a'.repeat(64),fileId,parentId:options.badParent?'wrong_parent':parentId};},
    list:async arg=>{calls.push(['list',arg]);return [{key:'a',name:'one',fileId:'hidden'},{key:'b',name:'two'}];},
    usage:async arg=>{calls.push(['usage',arg]);return {objects:'1',verifiedBytes:'2'};},
    audit:async arg=>calls.push(['audit',arg]),
  };
  const drive={verifyFolder:async arg=>calls.push(['verifyFolder',arg]),allocateId:async()=>{calls.push(['allocate']);return 'candidate_id';},
    read:async arg=>{calls.push(['read',arg]);return Buffer.from('{}');},
    put:async arg=>{calls.push(['put',arg]);if(options.providerFailure)throw new StorageError('DRIVE_TRANSIENT',503,true);return arg;}};
  const authorize=async arg=>{calls.push(['auth',arg]);authCount++;
    if(options.deny||options.revoke&&authCount>1)return null;
    return {allowed:true,app:'megaframe',realm:'synthetic',actor:'actor-a',scopeType:'owner',subjectKey:'actor-a',uniformVisibility:!options.nonUniform};};
  return {gateway:createFileGateway({app:'megaframe',authorize,registry,drive,parentForScope:async()=>parentId,enabled:options.disabled!==true}),calls};
}
const count=(s,name)=>s.calls.filter(x=>x[0]===name).length;
test('disabled gateway rejects before auth',async()=>{const s=setup({disabled:true});await assert.rejects(s.gateway.execute(base),/GATEWAY_DISABLED/);assert.equal(s.calls.length,0);});
test('unauthorized and nonuniform scope reject before storage',async()=>{for(const opt of [{deny:true},{nonUniform:true}]){const s=setup(opt);await assert.rejects(s.gateway.execute(base),/ACCESS_DENIED/);assert.equal(count(s,'reserve'),0);}});
test('caller scope and Drive ID cannot override trusted bindings',async()=>{const s=setup();const result=await s.gateway.execute({...base,scopeId:otherScope,parentId:'vault_id',fileId:'attacker_id',actor:'attacker'});assert.equal(result.revision,'1');const p=s.calls.find(x=>x[0]==='put')[1],c=s.calls.find(x=>x[0]==='commitWrite')[1];assert.equal(p.fileId,fileId);assert.equal(p.parentId,parentId);assert.equal(c.scopeId,scopeId);assert.equal(c.actor,'actor-a');assert.equal(count(s,'auth'),2);});
test('changed payload replay conflicts without upload',async()=>{const s=setup({reserve:{state:'conflict'}});await assert.rejects(s.gateway.execute(base),/IDEMPOTENCY_CONFLICT/);assert.equal(count(s,'put'),0);});
test('committed replay returns only metadata without another upload',async()=>{const s=setup({reserve:{state:'committed',result:{revision:'1',key:base.key,deleted:false}}});assert.equal((await s.gateway.execute(base)).revision,'1');assert.equal(count(s,'put'),0);});
test('in-flight replay does not perform Drive work',async()=>{const s=setup({reserve:{state:'busy'}});await assert.rejects(s.gateway.execute(base),/OPERATION_BUSY/);assert.equal(count(s,'allocate'),0);});
test('same-scope dedup independently reads before linking',async()=>{const s=setup({existing:true});await s.gateway.execute(base);assert.equal(count(s,'read'),1);assert.equal(count(s,'put'),0);assert.equal(count(s,'commitWrite'),1);});
test('revoked session after upload never publishes reference',async()=>{const s=setup({revoke:true});await assert.rejects(s.gateway.execute(base),/ACCESS_DENIED/);assert.equal(count(s,'put'),1);assert.equal(count(s,'commitWrite'),0);assert.equal(count(s,'fail'),1);});
test('retryable provider failure marks pending operation retryable',async()=>{const s=setup({providerFailure:true});await assert.rejects(s.gateway.execute(base),/DRIVE_TRANSIENT/);assert.equal(s.calls.find(x=>x[0]==='fail')[1].retryable,true);assert.equal(count(s,'commitWrite'),0);});
test('revision conflict does not retry permanent failure',async()=>{const s=setup({stale:true});await assert.rejects(s.gateway.execute(base),/REVISION_CONFLICT/);assert.equal(s.calls.find(x=>x[0]==='fail')[1].retryable,false);});
test('invalid names, traversal, backup kind and bad revision rejected',async()=>{for(const change of [{name:'../bad'},{key:'a/../b'},{kind:'encrypted-system-backup'},{expectedRevision:'-1'}]){const s=setup();await assert.rejects(s.gateway.execute({...base,...change}));assert.equal(count(s,'reserve'),0);}});
test('read requires expected parent and rechecks authorization',async()=>{let s=setup({badParent:true});await assert.rejects(s.gateway.execute({...base,action:'read'}),/PARENT_CHANGED/);assert.equal(count(s,'read'),0);s=setup({revoke:true});await assert.rejects(s.gateway.execute({...base,action:'read'}),/ACCESS_DENIED/);assert.equal(count(s,'read'),1);});
test('list page returns safe metadata only, bound to authoritative scope',async()=>{let s=setup();let result=await s.gateway.execute({...base,action:'list',limit:1});assert.equal(result.next,'a');assert.equal(result.items.length,1);assert.equal('fileId'in result.items[0],false);assert.equal(s.calls.find(x=>x[0]==='list')[1].scopeId,scopeId);});
test('revocation before list or usage response prevents metadata disclosure',async()=>{for(const action of ['list','usage']){const s=setup({revoke:true});await assert.rejects(s.gateway.execute({...base,action}),/ACCESS_DENIED/);assert.equal(count(s,action),1);assert.equal(count(s,'audit'),0);}});
test('revocation before committed replay prevents metadata disclosure',async()=>{const s=setup({revoke:true,reserve:{state:'committed',result:{revision:'1',key:base.key,deleted:false}}});await assert.rejects(s.gateway.execute(base),/ACCESS_DENIED/);assert.equal(count(s,'put'),0);assert.equal(count(s,'fail'),0);});
test('soft delete leaves provider object alone; restore reads it before committing',async()=>{let s=setup();await s.gateway.execute({...base,action:'soft-delete',expectedRevision:'1'});assert.equal(count(s,'read'),0);assert.equal(count(s,'put'),0);s=setup();await s.gateway.execute({...base,action:'restore',expectedRevision:'1'});assert.equal(count(s,'read'),1);assert.equal(s.calls.find(x=>x[0]==='commitVisibility')[1].restore,true);});
