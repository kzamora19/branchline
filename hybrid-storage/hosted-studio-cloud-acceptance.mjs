import {createHash,timingSafeEqual} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {createPtgStagingReader} from './ptg-staging-authority.mjs';
import {createStudioProjectDigestReader} from './studio-cloud-project-integration.mjs';
import {readLimited} from './drive-provider.mjs';

export const STAGE_URL='https://rlfdvmiqkbitetatxkju.supabase.co';
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const hash=x=>createHash('sha256').update(x).digest('hex');
const reply=(status,body)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const keyEqual=(a,b)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const same=(a,b)=>a&&b&&['actor','sessionId','role','legacyRole','branchCode'].every(k=>a[k]===b[k]);
const allowed=x=>x.role==='SYSTEM_ADMIN'||x.role==='BRANCH_ADMIN'||x.role==='BRANCH_USER'&&x.legacyRole==='TEAM LEADER';
export function fixtureRecord(runId,actor,studio){
  const iv='abcdefghijklmnop',encrypted=hash(`${runId}:${actor}:${studio}`);
  const bytes=Buffer.from(JSON.stringify({iv,encrypted}));
  return {recordKey:studio==='megaframe'?'project_acceptance_'+runId.replaceAll('-',''):'p:current',iv,encrypted,version:1,sha256:hash(bytes),sizeBytes:bytes.length};
}

/** Isolated hosted acceptance, not a deployed app route or proof emulator.
 * Exercises real Supabase Auth and PTG application sessions, and the exact
 * dedicated source reader for disposable synthetic owner fixtures only. No
 * Drive credentials or writes, no proof creation, no existing file delivery.
 * The operator secret and dormant restricted login are enabled locally by the
 * owner for a short run and removed afterward. */
export function createHostedStudioCloudAcceptance({runtimeUrl,config,pool,publishableKey,fetchImpl=fetch,now=Date.now}={}){
  const rejected=async()=>reply(401,{error:'UNAUTHORIZED'});
  if(runtimeUrl!==STAGE_URL||config?.environment!=='staging'||config?.expectedStagingUrl!==STAGE_URL||!uuid(config.runId)||!hex(config.operator?.key)||
    !Number.isSafeInteger(config.operator?.expiresAt)||config.operator.expiresAt<=now()||config.operator.expiresAt>now()+3600000||
    !Array.isArray(config.actors)||config.actors.length!==3||!config.actors.every(a=>uuid(a.actorId)&&typeof a.role==='string'&&typeof a.legacyRole==='string'&&
      (a.branchCode===null||typeof a.branchCode==='string'&&/^[A-Z0-9_-]{1,64}$/.test(a.branchCode)))||
    new Set(config.actors.map(a=>a.actorId)).size!==3||config.actors.filter(allowed).length!==2||typeof pool?.connect!=='function')return rejected;
  const cfg=Object.freeze({runId:config.runId,key:config.operator.key,expiresAt:config.operator.expiresAt,actors:config.actors.map(a=>Object.freeze({...a}))});
  const reader=createPtgStagingReader({runtimeUrl,expectedStagingUrl:STAGE_URL,publishableKey,fetchImpl});
  return async request=>{
    if(now()>=cfg.expiresAt||!keyEqual(request.headers.get('x-branchline-studio-acceptance-key'),cfg.key))return rejected();
    if(request.method!=='POST'||new URL(request.url).search)return reply(400,{error:'INVALID_REQUEST'});
    let input;try{input=JSON.parse((await readLimited(request,256)).toString());if(!input||Object.keys(input).sort().join(',')!=='phase,studio'||
      !['own','wrong-version','cross-owner'].includes(input.phase)||!['megaframe','flyer'].includes(input.studio))throw Error();}catch{return reply(400,{error:'INVALID_REQUEST'});}
    const headers=Object.freeze({authorization:request.headers.get('Authorization'),appSessionId:request.headers.get('x-ptg-session-id')});
    try{
      const first=await reader(headers),configured=cfg.actors.find(a=>a.actorId===first?.actor);
      if(!first||!configured||!allowed(first)||configured.role!==first.role||configured.legacyRole!==first.legacyRole||configured.branchCode!==first.branchCode)return reply(403,{error:'ACCESS_DENIED'});
      const access=async()=>now()<cfg.expiresAt&&same(first,await reader(headers));
      const expected=fixtureRecord(cfg.runId,first.actor,input.studio);
      const source=createStudioProjectDigestReader({environment:'staging',enabled:true,pool,studio:input.studio,actor:first.actor,recordKey:expected.recordKey,authorizeContext:access});
      if(input.phase==='cross-owner'){
        // Deliberately ask only for the other configured actor, under the
        // original caller's authenticated context. The fixed reader must deny
        // before any query; the DB role exact-context denial is rehearsed separately.
        const other=cfg.actors.find(a=>a.actorId!==first.actor&&allowed(a));
        const disallowed=createStudioProjectDigestReader({environment:'staging',enabled:true,pool,studio:input.studio,actor:other.actorId,
          recordKey:expected.recordKey,authorizeContext:async c=>c.actor===first.actor&&await access()});
        let denied=false;try{await disallowed.read(1);}catch(e){denied=e?.message==='STUDIO_PROJECT_CONTEXT_DENIED';}
        if(!denied||!await access())return reply(403,{error:'ACCESS_DENIED'});
      }else{
        const actual=await source.read(input.phase==='own'?1:2);
        if(input.phase==='own'&&(!actual||actual.version!==1||actual.sha256!==expected.sha256||actual.sizeBytes!==expected.sizeBytes)||
          input.phase==='wrong-version'&&actual!==null)return reply(409,{error:'EXACT_DIGEST_UNVERIFIED'});
      }
      if(!await access())return reply(403,{error:'ACCESS_CHANGED'});
      return reply(200,{result:'STUDIO_SYNTHETIC_SOURCE_ACCEPTANCE_PASSED',phase:input.phase,studio:input.studio,role:first.role});
    }catch{return reply(503,{error:'STUDIO_SOURCE_ACCEPTANCE_UNAVAILABLE'});}
  };
}
