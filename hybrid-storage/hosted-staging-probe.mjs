import {Buffer} from 'node:buffer';
import {createHash,timingSafeEqual} from 'node:crypto';
import {createDriveProvider,readLimited,StorageError} from './drive-provider.mjs';
import {createOperationalTokenProvider,OPERATIONAL_SCOPE} from './google-oauth-provider.mjs';

const APPS=Object.freeze(['Branchline','Sales Tracker','MegaFrame Studio','MegaFlyer Studio','MegaPost Studio','Data Desk','Branchline Workspace']);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{8,200}$/.test(x);
const sha=x=>createHash('sha256').update(x).digest('hex');
const hexKey=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const same=(a,b)=>hexKey(a)&&hexKey(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const result=(status,body)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const fail=code=>{throw new StorageError(code,503);};

/** This endpoint is NOT an application gateway. It can only read the seven
 * fixed synthetic fixture digests from the server-managed staging secret.
 * It accepts no file IDs, scope, role, credentials, body or routing from callers. */
export function createHostedStagingProbe({runtimeUrl,expectedStagingUrl,config,credential,operator,fetchImpl=fetch,now=Date.now}={}){
  // Fail closed when deployment is disabled or the short-lived authorization expired.
  const ready=typeof expectedStagingUrl==='string'&&/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(expectedStagingUrl)&&runtimeUrl===expectedStagingUrl&&
    config?.environment==='staging'&&credential?.enrolledScope===OPERATIONAL_SCOPE&&credential?.expectedEmail===config.expectedEmail&&id(credential.ownerPermissionId)&&
    hexKey(operator?.key)&&Number.isSafeInteger(operator.expiresAt)&&operator.expiresAt>now()&&operator.expiresAt<=now()+3600000;
  let fixtures,denied,drive,token;
  if(ready){
    const {myDriveRootId,rootId,productionRootId,backupFolderIds}=config;
    if(!id(myDriveRootId)||!id(rootId)||!id(productionRootId)||!Array.isArray(backupFolderIds)||!backupFolderIds.length||!backupFolderIds.every(id)||!Array.isArray(config.fixtures)||config.fixtures.length!==APPS.length)fail('HOSTED_CONFIG_INVALID');
    denied=[productionRootId,...backupFolderIds];
    fixtures=config.fixtures.map((f,i)=>{
      const bytes=Buffer.from(JSON.stringify({synthetic:true,environment:'staging',application:APPS[i],revision:1}));
      if(f.application!==APPS[i]||!id(f.folderId)||!id(f.fixtureId)||f.sizeBytes!==bytes.length||f.sha256!==sha(bytes))fail('HOSTED_NOT_SYNTHETIC');
      return Object.freeze({fileId:f.fixtureId,parentId:f.folderId,sizeBytes:bytes.length,sha256:f.sha256,mimeType:'application/json'});
    });
    const unique=[myDriveRootId,rootId,...denied,...fixtures.flatMap(f=>[f.fileId,f.parentId])];
    if(new Set(unique).size!==unique.length)fail('HOSTED_CONFIG_INVALID');
    token=createOperationalTokenProvider({...credential,fetchImpl});
    drive=createDriveProvider({getAccessToken:token.getAccessToken,ownerPermissionId:credential.ownerPermissionId,operationalRootId:rootId,pinnedMyDriveRootId:myDriveRootId,scopeFolderIds:fixtures.map(f=>f.parentId),backupFolderIds:denied,fetchImpl});
  }
  let inFlight=null;
  async function verify(){
    const accessToken=await token.getAccessToken();
    async function get(path){return fetchImpl('https://www.googleapis.com'+path,{method:'GET',headers:{Authorization:`Bearer ${accessToken}`},redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(15000)});}
    const owner=await get('/drive/v3/about?fields=user(emailAddress,permissionId)');
    if(!owner.ok)fail('HOSTED_OWNER_UNVERIFIED');
    const about=JSON.parse((await readLimited(owner,64000)).toString());
    if(about.user?.permissionId!==credential.ownerPermissionId||about.user?.emailAddress!==config.expectedEmail)fail('HOSTED_OWNER_UNVERIFIED');
    for(const root of denied){
      const reply=await get(`/drive/v3/files/${root}?fields=id`);
      if(reply.status===404){await reply.body?.cancel().catch(()=>{});continue;}
      if(reply.status===403){const reasons=JSON.parse((await readLimited(reply,64000)).toString()).error?.errors?.map(e=>e.reason)??[];if(reasons.some(s=>['appNotAuthorizedToFile','insufficientFilePermissions'].includes(s)))continue;}
      await reply.body?.cancel().catch(()=>{});fail('HOSTED_PROTECTED_ROOT_UNVERIFIED');
    }
    let bytes=0;
    for(let i=0;i<fixtures.length;i+=3){const batch=await Promise.all(fixtures.slice(i,i+3).map(f=>drive.read(f)));for(const b of batch)bytes+=b.length;}
    return {result:'HOSTED_STAGING_READBACK_PASSED',fixturesVerified:fixtures.length,bytesVerified:bytes,protectedRootsDenied:denied.length};
  }
  return async request=>{
    // An explicitly authenticated operator endpoint, not a public API or a frontend route.
    // Check authentication before revealing whether any staging config exists.
    const header=request.headers.get('Authorization')??'';
    if(!ready||operator.expiresAt<=now()||!same(header.startsWith('Bearer ')?header.slice(7):'',operator.key))return result(401,{error:'UNAUTHORIZED'});
    if(request.method!=='POST'||new URL(request.url).search)return result(400,{error:'INVALID_REQUEST'});
    // Some gateways expose an empty POST body as a non-null, zero-byte stream.
    // Accept only actual zero-byte content, not a particular transport shape.
    // Bound the read at zero bytes; any payload (including whitespace) is denied.
    try{await readLimited(request,0);}catch{return result(400,{error:'INVALID_REQUEST'});}
    if(inFlight)return result(409,{error:'PROBE_IN_PROGRESS'});
    try{inFlight=verify();return result(200,await inFlight);}
    catch(e){
      // Safe categorical telemetry only. No URLs, IDs, provider bodies, or keys.
      console.warn('HOSTED_STAGING_PROBE_FAILURE',e instanceof StorageError&&/^[A-Z_]{1,64}$/.test(e.code)?e.code:'INTERNAL');
      return result(503,{error:'STAGING_READBACK_FAILED'});
    }
    finally{inFlight=null;}
  };
}
