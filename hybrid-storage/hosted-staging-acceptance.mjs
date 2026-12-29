import {Buffer} from 'node:buffer';
import {createHash,timingSafeEqual} from 'node:crypto';
import {createPtgStagingReader,bindPtgStagingAcceptance} from './ptg-staging-authority.mjs';
import {createScopedPgRegistry} from './scoped-pg-registry.mjs';
import {createFileGateway} from './file-gateway.mjs';
import {readLimited,StorageError} from './drive-provider.mjs';

const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{8,200}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const hash=x=>createHash('sha256').update(x).digest('hex');
const sameSecret=(a,b)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const reply=(status,body)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const phases=new Set(['absent','create','replay','read','modify','list','usage','delete','restore','dedup']);
function opId(run,actor,phase){const x=hash(JSON.stringify([run,actor,phase]));return `${x.slice(0,8)}-${x.slice(8,12)}-4${x.slice(13,16)}-8${x.slice(17,20)}-${x.slice(20,32)}`;}

/** Temporary, owner-operated, staging-only endpoint. All files are fixed
 * synthetic bytes. Client cannot choose a file, scope, Drive ID, payload or
 * application. Requires the real PTG session AND a short-lived operator key.
 * Not a public application API or a production authorization policy. */
export function createHostedStagingAcceptance({runtimeUrl,config,pool,drive,publishableKey,fetchImpl=fetch,now=Date.now}={}) {
  const ready=typeof runtimeUrl==='string'&&runtimeUrl===config?.expectedStagingUrl&&config.environment==='staging'&&
    hex(config.operator?.key)&&Number.isSafeInteger(config.operator?.expiresAt)&&config.operator.expiresAt>now()&&config.operator.expiresAt<=now()+3600000&&
    uuid(config.runId)&&Array.isArray(config.scopeFolders)&&config.scopeFolders.length===3&&typeof pool?.connect==='function'&&drive;
  let map,reader;
  if(ready){
    map=new Map(config.scopeFolders.map((s,i)=>[s.scopeId,{parent:s.folderId,ordinal:i+1}]));
    if(map.size!==3||!config.scopeFolders.every(s=>uuid(s.scopeId)&&id(s.folderId))||new Set(config.scopeFolders.map(s=>s.folderId)).size!==3)throw Error('ACCEPTANCE_CONFIG_INVALID');
    reader=createPtgStagingReader({runtimeUrl,expectedStagingUrl:config.expectedStagingUrl,publishableKey,fetchImpl});
  }
  return async request=>{
    if(!ready||config.operator.expiresAt<=now()||!sameSecret(request.headers.get('x-branchline-acceptance-key'),config.operator.key))return reply(401,{error:'UNAUTHORIZED'});
    if(request.method!=='POST'||new URL(request.url).search)return reply(400,{error:'INVALID_REQUEST'});
    let phase;
    try{const body=JSON.parse((await readLimited(request,256)).toString());if(!body||Array.isArray(body)||Object.keys(body).length!==1||!phases.has(body.phase))throw Error();phase=body.phase;}catch{return reply(400,{error:'INVALID_REQUEST'});}
    try{
      const bound=await bindPtgStagingAcceptance({readIdentity:reader,credentials:{authorization:request.headers.get('Authorization'),appSessionId:request.headers.get('x-ptg-session-id')}});
      const registry=createScopedPgRegistry({pool,access:bound.access,environment:'staging'});
      const scope=await registry.scope({app:bound.access.app,realm:bound.access.realm,scopeType:bound.access.scopeType,subjectKey:bound.access.subjectKey});
      const folder=scope&&map.get(scope.id);
      if(!folder)throw new StorageError('SCOPE_NOT_PROVISIONED',403);
      const gateway=createFileGateway({app:'branchline',authorize:bound.authorize,registry,drive,enabled:true,parentForScope:async({scopeId})=>scopeId===scope.id?folder.parent:null});
      const key=`acceptance/${config.runId}/one`, two=`acceptance/${config.runId}/two`;
      const bytes=v=>Buffer.from(JSON.stringify({synthetic:true,revision:v,test:hash(JSON.stringify([config.runId,bound.access.subjectKey]))}));
      const input={session:bound.internalSession,key};
      const result={result:'STAGING_ACCEPTANCE_PASSED',phase,role:bound.role,scopeOrdinal:folder.ordinal};
      if(phase==='create'||phase==='replay'||phase==='modify'||phase==='dedup'){
        const version=phase==='modify'?2:1,action=phase==='replay'?'create':phase;
        const row=await gateway.execute({...input,key:phase==='dedup'?two:key,action:'write',requestId:opId(config.runId,bound.access.actor,action),expectedRevision:String(version-1),name:'synthetic-acceptance.json',kind:'generated',mimeType:'application/json',bytes:bytes(version)});
        if(row.revision!==String(version)||row.deleted!==false)throw Error('ACCEPTANCE_REVISION_MISMATCH');
        return reply(200,{...result,revision:row.revision});
      }
      if(phase==='absent'){
        try{await gateway.execute({...input,action:'read'});}catch(e){if(e instanceof StorageError&&e.code==='FILE_NOT_FOUND')return reply(200,{...result,absent:true});throw e;}
        return reply(409,{error:'EXPECTED_ABSENT'});
      }
      if(phase==='read'){
        const row=await gateway.execute({...input,action:'read'}),v=row.revision==='1'?1:['2','4'].includes(row.revision)?2:0;
        if(!v||!Buffer.from(row.bytes).equals(bytes(v)))throw Error('ACCEPTANCE_BYTES_MISMATCH');
        return reply(200,{...result,revision:row.revision,integrityVerified:true});
      }
      if(phase==='list'){
        const row=await gateway.execute({...input,action:'list',after:`acceptance/${config.runId}`,limit:2});
        if(!row.items.some(x=>x.key===key))throw Error('ACCEPTANCE_LIST_MISMATCH');
        return reply(200,{...result,fixtureVisible:true});
      }
      if(phase==='usage'){
        const row=await gateway.execute({...input,action:'usage'});
        if(!/^\d+$/.test(row?.objects)||!/^\d+$/.test(row?.verifiedBytes)||BigInt(row.objects)<1n)throw Error('ACCEPTANCE_USAGE_MISMATCH');
        return reply(200,{...result,objects:row.objects,verifiedBytes:row.verifiedBytes});
      }
      const restore=phase==='restore',revision=restore?'3':'2';
      const row=await gateway.execute({...input,action:restore?'restore':'soft-delete',requestId:opId(config.runId,bound.access.actor,phase),expectedRevision:revision});
      if(row.revision!==(restore?'4':'3')||row.deleted!==!restore)throw Error('ACCEPTANCE_VISIBILITY_MISMATCH');
      return reply(200,{...result,revision:row.revision,deleted:row.deleted});
    }catch(e){
      const code=e instanceof StorageError&&/^[A-Z_]{1,64}$/.test(e.code)?e.code:'ACCEPTANCE_INTERNAL';
      console.warn('HOSTED_STAGING_ACCEPTANCE_FAILURE',code);
      return reply([400,401,403,404,409,413,503].includes(e?.status)?e.status:503,{error:code});
    }
  };
}
