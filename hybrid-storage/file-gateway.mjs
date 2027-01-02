import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {StorageError,MAX_FILE_BYTES} from './drive-provider.mjs';

const APPS=new Set(['branchline','sales-tracker','megaframe','megaflyer','megapost','data-desk','workspace']);
const KINDS=new Set(['import-source','product-photo','marketing-asset','template','overlay','project','generated','archive','branding']);
const ACTIONS=new Set(['write','read','list','usage','soft-delete','restore']);
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const text=(x,max)=>typeof x==='string'&&x.length>=1&&x.length<=max&&!/[\x00-\x1f\x7f]/.test(x);
const keyValid=x=>text(x,512)&&!x.startsWith('/')&&!x.includes('\\')&&!x.split('/').some(p=>!p||p==='.'||p==='..');
const fileName=x=>text(x,255)&&!/[\/\\]/.test(x)&&x!=='.'&&x!=='..';
const revision=x=>typeof x==='string'&&/^(0|[1-9]\d{0,18})$/.test(x)&&BigInt(x)<=9223372036854775806n;
const digest=x=>createHash('sha256').update(x).digest('hex');
const fail=(code,status=400,retryable=false)=>{throw new StorageError(code,status,retryable);};
const mime=x=>text(x,128)&&/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(x)&&!x.startsWith('application/vnd.google-apps.');
const DB_ERRORS=new Set(['REVISION_CONFLICT','LEASE_INVALID','PARENT_CHANGED','OBJECT_MISMATCH','OBJECT_UNRESERVED']);

/** Trusted core, not a public route. The mount chooses app (not the caller).
 * authorize MUST validate the current app session, resolve its exact resource
 * permissions and return a uniform-visibility scope. Existing app-specific
 * policy adapters are mandatory before any route can be mounted.
 */
export function createFileGateway({app,authorize,registry,drive,parentForScope,enabled=false}={}) {
  if(!APPS.has(app)||typeof authorize!=='function'||!registry||!drive||typeof parentForScope!=='function')
    throw new TypeError('Trusted gateway configuration required');
  async function auth(session,action,key) {
    if(!text(session,8192)) fail('UNAUTHENTICATED',401);
    const access=await authorize({app,session,action,key});
    if(!access||access.allowed!==true||access.app!==app||access.uniformVisibility!==true||
       !text(access.realm,128)||!text(access.actor,128)||!text(access.subjectKey,128)||
       !['owner','branch','company'].includes(access.scopeType)||
       (access.scopeType==='owner'&&access.subjectKey!==access.actor)) fail('ACCESS_DENIED',403);
    const scope=await registry.scope({app,realm:access.realm,scopeType:access.scopeType,subjectKey:access.subjectKey});
    if(!uuid(scope?.id)) fail('SCOPE_NOT_PROVISIONED',403);
    return {scopeId:scope.id,actor:access.actor};
  }
  const same=(first,second)=>{
    if(first.scopeId!==second.scopeId||first.actor!==second.actor)fail('ACCESS_CHANGED',403);
  };
  async function getObject(scopeId,key,includeDeleted=false) {
    const row=await registry.lookup({scopeId,key,includeDeleted});
    if(!row)fail('FILE_NOT_FOUND',404);
    const parentId=await parentForScope({app,scopeId});
    if(!parentId||row.parentId!==parentId) fail('PARENT_CHANGED',409);
    return {...row,sizeBytes:Number(row.sizeBytes)};
  }
  async function execute(input={}) {
    if(!enabled)fail('GATEWAY_DISABLED',503);
    const {session,action,key}=input;
    if(!ACTIONS.has(action))fail('INVALID_ACTION');
    if(!['list','usage'].includes(action)&&!keyValid(key))fail('INVALID_KEY');
    // Supplied scope, actor, file IDs, parent IDs and permissions are never used.
    const identity=await auth(session,action,key);
    const {scopeId,actor}=identity;
    if(action==='list') {
      const after=input.after??'',limit=input.limit??25;
      if((after!==''&&!keyValid(after))||!Number.isInteger(limit)||limit<1||limit>100)fail('INVALID_PAGE');
      const rows=await registry.list({scopeId,after,limit:limit+1});
      const items=rows.slice(0,limit).map(x=>({key:x.key,name:x.name,kind:x.kind,revision:x.revision,
        mimeType:x.mimeType,sizeBytes:x.sizeBytes,updatedAt:x.updatedAt}));
      same(identity,await auth(session,action,key));
      await registry.audit({scopeId,actor,action,outcome:'completed'});
      return {items,next:rows.length>limit?items.at(-1).key:null};
    }
    if(action==='usage'){
      const usage=await registry.usage({scopeId});
      same(identity,await auth(session,action,key));
      return usage;
    }
    if(action==='read') {
      const object=await getObject(scopeId,key);
      const bytes=await drive.read(object);
      same(identity,await auth(session,action,key));
      await registry.audit({scopeId,actor,action,outcome:'completed'});
      return {key,name:object.name,revision:object.revision,mimeType:object.mimeType,bytes};
    }
    const {requestId,expectedRevision}=input;
    if(!uuid(requestId)||!revision(expectedRevision))fail('INVALID_WRITE_PRECONDITION');
    let hash,bytes,sha256,kind,name,mimeType;
    if(action==='write') {
      ({kind,name,mimeType}=input);
      if(!KINDS.has(kind)||!fileName(name)||!mime(mimeType)||!Buffer.isBuffer(input.bytes))fail('INVALID_FILE');
      if(input.bytes.length>MAX_FILE_BYTES)fail('FILE_LIMIT',413);
      // Copy the caller's buffer to prevent modification while asynchronous writes run.
      bytes=Buffer.from(input.bytes); sha256=digest(bytes);
      hash=digest(JSON.stringify([action,key,expectedRevision,name,kind,mimeType,bytes.length,sha256]));
    } else hash=digest(JSON.stringify([action,key,expectedRevision]));
    const operationAction=action==='write'?(expectedRevision==='0'?'upload':'version'):action;
    const reservation=await registry.reserve({scopeId,actor,requestId,requestHash:hash,action:operationAction});
    if(reservation.state==='committed'){
      same(identity,await auth(session,action,key));
      return reservation.result;
    }
    if(reservation.state==='conflict')fail('IDEMPOTENCY_CONFLICT',409);
    if(reservation.state==='busy')fail('OPERATION_BUSY',409,true);
    if(reservation.state!=='reserved'||!uuid(reservation.lease))fail('OPERATION_UNAVAILABLE',409);
    const lease=reservation.lease,operation={scopeId,actor,requestId,lease};
    try {
      if(action==='write') {
        const parentId=await parentForScope({app,scopeId});
        if(!parentId)fail('PARENT_NOT_PROVISIONED',503);
        await drive.verifyFolder(parentId);
        // The stable object reservation, not a client ID, determines every create/retry.
        const candidateId=await drive.allocateId();
        const metadata={sha256,sizeBytes:bytes.length,mimeType,parentId};
        const object=await registry.reserveObject({...operation,...metadata,candidateId});
        if(object.existing) await drive.read({...metadata,fileId:object.fileId});
        else await drive.put({...metadata,fileId:object.fileId,bytes});
        same(identity,await auth(session,action,key));
        return await registry.commitWrite({...operation,...metadata,fileId:object.fileId,key,expectedRevision,name,kind});
      }
      // A restore is non-destructive and only revives an independently verified existing object.
      if(action==='restore')await drive.read(await getObject(scopeId,key,true));
      same(identity,await auth(session,action,key));
      return await registry.commitVisibility({...operation,key,expectedRevision,restore:action==='restore'});
    } catch(e) {
      const known=e instanceof StorageError?e:DB_ERRORS.has(e?.message)?new StorageError(e.message,409):new StorageError('GATEWAY_OPERATION_FAILED',503,true);
      // The state machine also handles uncertain commit responses: fail() can only change a still-pending matching lease.
      try { await registry.fail({...operation,code:known.code,retryable:known.retryable}); } catch { /* expired lease is recoverable */ }
      throw known;
    }
  }
  return Object.freeze({execute});
}
