import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';

const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(x);
const text=x=>typeof x==='string'&&x.length>0&&x.length<=160&&!/[\x00-\x1f\x7f]/.test(x);
const revision=x=>Number.isSafeInteger(x)&&x>=1&&x<=2147483647;
const sha=x=>createHash('sha256').update(x).digest('hex');
const denied=()=>Error('MEGAPOST_TEMPLATE_ACCESS_DENIED');
const roles=new Set(['SYSTEM_ADMIN','BRANCH_ADMIN','BRANCH_USER']);
const identityFields=['actor','authSessionId','appSessionId','role','legacyRole','branch','realm','resourceId','scope','scopeId','subjectKey','visibility'];

function artwork(row,t){
  if(!row||row.id!==t.resourceId||row.scope!==t.scope||!revision(row.revision)||
     row.document?.version!==1||!row.document.design||typeof row.document.design!=='object'||Array.isArray(row.document.design))throw Error('INVALID_LEGACY_TEMPLATE');
  if(!Object.hasOwn(row.document.design,'backgroundArtwork'))return null;
  const value=row.document.design.backgroundArtwork;
  if(typeof value!=='string'||value.length>2800000)throw Error('INVALID_LEGACY_ARTWORK');
  const match=/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if(!match)throw Error('INVALID_LEGACY_ARTWORK');
  const bytes=Buffer.from(match[2],'base64');
  if(!bytes.length||bytes.toString('base64')!==match[2])throw Error('NONCANONICAL_LEGACY_ARTWORK');
  return Object.freeze({legacyRevision:row.revision,mimeType:match[1],sha256:sha(bytes),sizeBytes:bytes.length,textSha256:sha(Buffer.from(value,'utf8'))});
}

// Request-scoped, server-only seam after the existing ptg-products session and
// release gates. The caller must bind the exact branch and template GET RPC,
// verify the live Auth and app sessions, approved registry scope and existing
// megapost.member authorization. No client or workspace claims are authority.
// Only shared-template backgroundArtwork is eligible. Personal IndexedDB,
// local exports, projects, photo catalog, template CRUD and legacy response
// shape are untouched. No upload, delete, publication or route mount.
export function bindMegaPostTemplateShadowRead({environment,enabled=false,trustedContext,recheck,legacyRead,
  readCurrent,lookupVerifiedMapping,readShadow,report=async()=>{}}={}){
  const t=Object.freeze({...trustedContext});
  if(environment!=='staging'||!uuid(t.actor)||!uuid(t.authSessionId)||!uuid(t.appSessionId)||
     !uuid(t.resourceId)||!uuid(t.scopeId)||!text(t.realm)||!text(t.branch)||t.branch.length>40||
     !text(t.subjectKey)||!roles.has(t.role)||typeof t.legacyRole!=='string'||
     (t.role==='BRANCH_USER'&&t.legacyRole.trim().toUpperCase()!=='TEAM LEADER')||
     !['company','branch'].includes(t.scope)||t.visibility!==(t.scope==='company'?'legacy-company-template':'legacy-branch-template')||
     (t.scope==='branch'&&t.subjectKey!==t.branch)||
     [recheck,legacyRead,readCurrent,lookupVerifiedMapping,readShadow,report].some(x=>typeof x!=='function'))throw denied();
  let used=false;
  async function authorize(){
    let a;try{a=await recheck(t);}catch{throw denied();}
    if(!a||a.app!=='megapost'||a.authSessionVerified!==true||a.appSessionVerified!==true||a.active!==true||
       a.mustChangePassword!==false||a.releaseEnabled!==true||a.branchAuthorized!==true||
       a.legacyReadAllowed!==true||a.scopeApproved!==true||identityFields.some(k=>a[k]!==t[k]))throw denied();
  }
  const request=Object.freeze({resourceId:t.resourceId,branch:t.branch,scope:t.scope,scopeId:t.scopeId,
    realm:t.realm,subjectKey:t.subjectKey,visibility:t.visibility});
  async function read(){
    if(used)throw denied();used=true;
    await authorize();
    const legacy=await legacyRead(request);
    // Legacy and shadow dependencies must be independent. The original
    // authorized RPC response is the only content that is returned.
    if(!legacy||legacy.id!==t.resourceId||legacy.scope!==t.scope||!revision(legacy.revision))throw denied();
    let outcome='disabled';
    if(enabled===true){
      try{
        const pinned=artwork(legacy,t);
        if(!pinned)outcome='no-artwork';
        else{
          const stable=async()=>{
            await authorize();
            const observed=artwork(await readCurrent({...request,legacyRevision:pinned.legacyRevision}),t);
            if(!observed||Object.keys(pinned).some(k=>observed[k]!==pinned[k]))throw Error('SOURCE_CHANGED');
          };
          await stable();
          const m=await lookupVerifiedMapping({...request,...pinned});
          if(!m)outcome='mapping-missing';
          else if(m.state!=='verified'||m.app!=='megapost'||Object.keys(request).some(k=>m[k]!==request[k])||
             Object.keys(pinned).some(k=>m[k]!==pinned[k])||typeof m.shadowRevision!=='string'||!/^\d{1,30}$/.test(m.shadowRevision))outcome='mapping-mismatch';
          else{
            const shadow=await readShadow(Object.freeze({...request,...pinned,shadowRevision:m.shadowRevision}));
            if(!shadow||shadow.resourceId!==t.resourceId||shadow.scopeId!==t.scopeId||shadow.revision!==m.shadowRevision||
                shadow.mimeType!==pinned.mimeType||!Buffer.isBuffer(shadow.bytes)||shadow.bytes.length!==pinned.sizeBytes||
                sha(shadow.bytes)!==pinned.sha256||
                sha(Buffer.from('data:'+pinned.mimeType+';base64,'+shadow.bytes.toString('base64'),'utf8'))!==pinned.textSha256)
              outcome='checksum-mismatch';
            else{await stable();outcome='match';}
          }
        }
      }catch{outcome='shadow-unavailable';}
    }
    // Categorical only: never emit IDs, URLs, filenames or payload.
    await authorize();
    try{await report({app:'megapost',outcome});}catch{}
    await authorize();
    return legacy;
  }
  return Object.freeze({read});
}
