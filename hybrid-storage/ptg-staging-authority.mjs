import {randomUUID} from 'node:crypto';
import {readLimited,StorageError} from './drive-provider.mjs';

export const ACCEPTANCE_REALM='ptg-staging-acceptance-v1';
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const branch=x=>typeof x==='string'&&/^[A-Z0-9_-]{1,64}$/.test(x);
const bearer=x=>typeof x==='string'&&x.length<=8192&&/^Bearer [A-Za-z0-9_.-]+$/.test(x);
const origin='http://127.0.0.1:43187'; // Existing approved local staging origin.
const invalid=()=>new StorageError('STAGING_AUTHORITY_UNAVAILABLE',503,true);

/** Verify BOTH the Supabase Auth user and the existing PTG application session.
 * Do not decode unverified JWT claims or use user metadata. The deployed PTG
 * session endpoint checks revocation, session version, inactivity, branch status
 * and active profile. This adapter is only for the isolated Branchline synthetic
 * acceptance realm; it does not establish other apps' resource permissions. */
export function createPtgStagingReader({runtimeUrl,expectedStagingUrl,publishableKey,fetchImpl=fetch}={}) {
  if(typeof expectedStagingUrl!=='string'||!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(expectedStagingUrl)||runtimeUrl!==expectedStagingUrl||
    typeof publishableKey!=='string'||!publishableKey||/[\r\n]/.test(publishableKey))throw invalid();
  async function json(path,headers,body){
    try{
      const response=await fetchImpl(runtimeUrl+path,{method:body?'POST':'GET',headers:{...headers,apikey:publishableKey,
        ...(body?{'Content-Type':'application/json',Origin:origin}:{})},...(body?{body:JSON.stringify(body)}:{}),
        redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(10000)});
      if([401,403].includes(response.status)){await response.body?.cancel().catch(()=>{});return null;}
      if(!response.ok){await response.body?.cancel().catch(()=>{});throw invalid();}
      return JSON.parse((await readLimited(response,64000)).toString());
    }catch{throw invalid();}
  }
  return async ({authorization,appSessionId}={})=>{
    if(!bearer(authorization)||!uuid(appSessionId))return null;
    const identity=await json('/auth/v1/user',{Authorization:authorization});
    if(!uuid(identity?.id)||identity.is_anonymous===true)return null;
    const reply=await json('/functions/v1/ptg-auth',{Authorization:authorization,'x-ptg-session-id':appSessionId},{action:'session'});
    const account=reply?.account;
    if(reply?.ok!==true||!account||account.mustChangePassword!==false||typeof account.role!=='string'||
      typeof account.legacyRole!=='string'||(account.branchCode!==null&&!branch(account.branchCode)))return null;
    return Object.freeze({actor:identity.id,sessionId:appSessionId,role:account.role,legacyRole:account.legacyRole,branchCode:account.branchCode});
  };
}

function acceptanceScope(identity){
  if(!identity||!uuid(identity.actor)||!uuid(identity.sessionId))return null;
  if(identity.role==='SYSTEM_ADMIN'&&identity.branchCode===null)return {scopeType:'company',subjectKey:'synthetic-admin'};
  if(['BRANCH_ADMIN','BRANCH_USER'].includes(identity.role)&&branch(identity.branchCode))return {scopeType:'branch',subjectKey:identity.branchCode};
  return null;
}
const syntheticKey=x=>typeof x==='string'&&/^acceptance\/[a-f0-9-]{36}\/(one|two)$/.test(x);
const unchanged=(a,b)=>!!b&&['actor','sessionId','role','legacyRole','branchCode'].every(k=>a[k]===b[k]);

/** One authenticated request, with server-bound identity and fresh rechecks.
 * The scope policy here ONLY authorizes synthetic acceptance objects. An actual
 * production adapter must implement the existing app's per-resource rules. */
export async function bindPtgStagingAcceptance({readIdentity,credentials}={}) {
  if(typeof readIdentity!=='function')throw invalid();
  const headers=Object.freeze({authorization:credentials?.authorization,appSessionId:credentials?.appSessionId});
  const initial=await readIdentity(headers),scope=acceptanceScope(initial);
  if(!scope)throw new StorageError('ACCESS_DENIED',403);
  const internalSession=randomUUID();
  const access=Object.freeze({allowed:true,app:'branchline',realm:ACCEPTANCE_REALM,actor:initial.actor,...scope,uniformVisibility:true});
  async function authorize({app,session,action,key}={}){
    if(app!=='branchline'||session!==internalSession||!['read','write','list','usage','soft-delete','restore'].includes(action)||
      (!['list','usage'].includes(action)&&!syntheticKey(key)))return null;
    const current=await readIdentity(headers);
    if(!unchanged(initial,current)||!acceptanceScope(current))return null;
    return access;
  }
  return Object.freeze({internalSession,access,role:initial.role,authorize});
}
