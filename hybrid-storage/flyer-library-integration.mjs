import {createFlyerScopedSourceClient} from './flyer-scoped-source-client.mjs';
import {createFlyerResourceSource} from './flyer-resource-source.mjs';
import {createFlyerLibraryParity,createFlyerScopedReceiptClient,originalQuery,thumbQuery,assetQuery} from './flyer-library-parity.mjs';
import {createSupabaseStorageSource} from './shadow-copy-worker.mjs';
import {createSupabaseVersionTransport} from './supabase-source-transport.mjs';

const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x);
const kinds=Object.freeze({'photo-original':originalQuery,'photo-thumbnail':thumbQuery,'shared-asset':assetQuery});
const identity=['actorId','sessionId','roleKey','legacyRole','branchCode'];
const deny=()=>Error('FLYER_INTEGRATION_DENIED');

/** Server-only, request-bound shadow read. All context comes from the verified
 * legacy session, never caller JSON. The real legacy read must already be
 * permitted, and recheck must independently verify live session, resource and
 * role/branch on each call. The dedicated pools and RLS-limited source session
 * are supplied by the trusted staging runtime. This does not install a route,
 * issue a signed URL, write any file, or replace the authorized legacy result. */
export function bindFlyerLibraryIntegration({environment,enabled=false,sourcePool,receiptPool,trustedContext,
  projectRef,sourceRealm,scopes,drive,recheck,getReadSession,fetchImpl=fetch}={}){
  const t=Object.freeze({...trustedContext});
  if(environment!=='staging'||enabled!==true||!Object.hasOwn(kinds,t.kind)||!uuid(t.resourceId)||
     !uuid(t.actorId)||!uuid(t.sessionId)||typeof recheck!=='function'||typeof getReadSession!=='function')throw deny();
  const s=Object.freeze({photos:Object.freeze({...scopes?.photos}),assets:Object.freeze({...scopes?.assets})});
  const assigned=t.kind==='shared-asset'?s.assets:s.photos;
  const bucket=t.kind==='shared-asset'?'flyer-shared-assets':'flyer-product-photos';
  if(!uuid(assigned.scopeId)||t.scopeId!==assigned.scopeId)throw deny();
  const binding=Object.freeze({kind:t.kind,resourceId:t.resourceId});
  async function current(){
    let a;try{a=await recheck(t);}catch{throw deny();}
    if(!a||a.authenticated!==true||a.active!==true||a.mustChangePassword!==false||a.legacyReadAllowed!==true||
       a.app!=='megaflyer'||a.kind!==t.kind||a.resourceId!==t.resourceId||a.scopeId!==t.scopeId||
       identity.some(k=>a[k]!==t[k])||!(a.roleKey==='SYSTEM_ADMIN'||(typeof a.branchCode==='string'&&a.branchCode.length>0&&
       (a.roleKey==='BRANCH_ADMIN'||(a.roleKey==='BRANCH_USER'&&a.legacyRole==='TEAM LEADER')))))throw deny();
    return Object.freeze({authenticated:true,active:true,mustChangePassword:false,...Object.fromEntries(identity.map(k=>[k,a[k]]))});
  }
  const client=createFlyerScopedSourceClient({environment,enabled,pool:sourcePool,...binding,
    authorizeContext:async a=>a.kind===t.kind&&a.resourceId===t.resourceId&&!!await current()});
  let raw;
  const downloadExactVersion=createSupabaseVersionTransport({projectRef,allowedBuckets:[bucket],enabled,fetchImpl,
    getReadSession:async()=>{await current();return getReadSession(t);},
    authorizeSource:async a=>{
      await current();
      const {rows}=await client.query(kinds[t.kind],[t.resourceId]);
      if(rows.length!==1||rows[0].resource_id!==t.resourceId||rows[0].path!==a.key||a.bucket!==bucket)return false;
      const exact=await raw.snapshot({bucket,key:a.key});
      return exact.versionId===a.versionId&&exact.sizeBytes===a.maxBytes&&!!await current();
    }});
  raw=createSupabaseStorageSource({client,downloadExactVersion});
  const source=createFlyerResourceSource({environment,enabled,client,source:raw,projectRef,sourceRealm,scopes:s});
  const receipt=createFlyerScopedReceiptClient({pool:receiptPool});
  const registryClient=Object.freeze({async query(sql,args){await current();const result=await receipt.query(sql,args);await current();return result;}});
  const parity=createFlyerLibraryParity({environment,enabled,sourceClient:client,registryClient,source,drive,
    authorize:async a=>{if(a.kind!==t.kind||a.resourceId!==t.resourceId)throw deny();return current();}});
  return Object.freeze({check:()=>parity.check(binding)});
}
