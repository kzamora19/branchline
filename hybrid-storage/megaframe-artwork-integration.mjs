import {createMegaFrameScopedSourceClient} from './megaframe-scoped-source-client.mjs';
import {createMegaFrameArtworkSource,createMegaFrameArtworkCopy} from './megaframe-artwork-copy.mjs';

const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x);
const label=x=>typeof x==='string'&&x.length>0&&x.length<=128&&!/[\x00-\x1f\x7f]/.test(x);
const deny=()=>Error('FRAME_INTEGRATION_DENIED');
const allowedRoles=new Set(['admin','editor','viewer','staff']);
const scopeFields=['scopeId','realm','scopeType','subjectKey','visibility'];

/** Server-only request binding for the staging inline-artwork migration slice.
 * trustedContext comes from an already verified authoritative MegaFrame session,
 * not caller JSON. recheck must freshly verify the session, nonanonymous login,
 * membership AND exact legacy resource RLS read, and resolve the approved
 * registry scope. The shared public delivery route is intentionally untouched.
 * approvePlan and bindGateway are separate trusted server-side capabilities;
 * neither is inferred from browser claims or the existing source reader.
 */
export function bindMegaFrameArtworkIntegration({environment,enabled=false,pool,trustedContext,recheck,approvePlan,bindGateway}={}){
  const t=Object.freeze({...trustedContext});
  if(environment!=='staging'||enabled!==true||!uuid(t.actor)||!uuid(t.sessionId)||!uuid(t.resourceId)||
     !['shared','private'].includes(t.collection)||!uuid(t.scopeId)||!label(t.realm)||!label(t.subjectKey)||
     t.scopeType!==(t.collection==='private'?'owner':'company')||
     t.visibility!==(t.collection==='private'?'legacy-owner-only':'legacy-published-template')||
     (t.collection==='private'&&t.subjectKey!==t.actor)||typeof recheck!=='function'||typeof approvePlan!=='function'||typeof bindGateway!=='function')throw deny();
  const address=Object.freeze({collection:t.collection,id:t.resourceId});
  async function current(){
    let a;try{a=await recheck(t);}catch{throw deny();}
    if(!a||a.authenticated!==true||a.active!==true||a.anonymous!==false||a.legacyReadAllowed!==true||a.allowed!==true||
      a.app!=='megaframe'||a.uniformVisibility!==true||!allowedRoles.has(a.role)||
      (t.collection==='shared'&&!['admin','editor'].includes(a.role))||
      a.actor!==t.actor||a.sessionId!==t.sessionId||a.collection!==t.collection||a.resourceId!==t.resourceId||
      scopeFields.some(k=>a[k]!==t[k]))throw deny();
    return Object.freeze({allowed:true,app:'megaframe',actor:t.actor,uniformVisibility:true,
      ...Object.fromEntries(scopeFields.map(k=>[k,t[k]]))});
  }
  const client=createMegaFrameScopedSourceClient({environment,enabled,pool,collection:t.collection,resourceId:t.resourceId,actor:t.actor,
    authorizeContext:async context=>context.collection===t.collection&&context.resourceId===t.resourceId&&context.actor===t.actor&&!!await current()});
  const source=createMegaFrameArtworkSource({environment,enabled,client,authorize:async a=>{
    if(a.collection!==address.collection||a.id!==address.id)throw deny();return current();
  }});
  const copy=createMegaFrameArtworkCopy({environment,enabled,source,approvePlan:async plan=>{
    await current();return await approvePlan(plan,t)===true;
  },bindGateway:async plan=>{await current();return bindGateway(plan,t);}});
  return Object.freeze({describe:()=>source.describe(address),async copyApproved(plan){
    if(!plan||plan.collection!==address.collection||plan.id!==address.id||scopeFields.some(k=>plan[k]!==t[k]))throw deny();
    await current();return copy.run(plan);
  }});
}
