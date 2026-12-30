import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {StorageError} from './drive-provider.mjs';

const APP='megaframe';
const COLLECTION=Object.freeze({
  shared:Object.freeze({table:'megaframe_templates',scopeType:'company',visibility:'legacy-published-template'}),
  private:Object.freeze({table:'megaframe_private_templates',scopeType:'owner',visibility:'legacy-owner-only'})
});
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x);
const label=x=>typeof x==='string'&&x.length>0&&x.length<=128&&!/[\x00-\x1f\x7f]/.test(x);
const digest=x=>createHash('sha256').update(x).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const denied=()=>new StorageError('FRAME_ARTWORK_SCOPE_DENIED',403);
const invalid=()=>new StorageError('FRAME_ARTWORK_INVALID',409);
const changed=()=>new StorageError('FRAME_ARTWORK_SOURCE_CHANGED',409);
const unavailable=()=>new StorageError('FRAME_ARTWORK_UNAVAILABLE',503,true);
// Matches the existing DB constraint (12 MiB text, not 12 MiB binary).
const MAX_TEXT=12*1024*1024;
const ext=Object.freeze({'image/png':'png','image/jpeg':'jpg','image/webp':'webp'});

function formatMatches(mime,b){
  if(mime==='image/png')return b.length>=8&&b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
  if(mime==='image/jpeg')return b.length>=4&&b[0]===255&&b[1]===216&&b.at(-2)===255&&b.at(-1)===217;
  return b.length>=12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'&&b.readUInt32LE(4)===b.length-8;
}

/** Decode only canonical legacy artwork. Exact source text can be restored
 * from bytes without changing padding, MIME or text representation. Noncanonical
 * or malformed records must remain on the legacy path for manual review.
 * This checks file signatures, not full image decoding or content safety.
 */
export function decodeMegaFrameArtwork(artwork){
  if(typeof artwork!=='string'||artwork.length>MAX_TEXT)throw invalid();
  const m=/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(artwork);
  if(!m||m[2].length%4!==0)throw invalid();
  const bytes=Buffer.from(m[2],'base64');
  if(bytes.toString('base64')!==m[2]||!formatMatches(m[1],bytes))throw invalid();
  return Object.freeze({bytes,mimeType:m[1],sizeBytes:bytes.length,sha256:digest(bytes),sourceTextSha256:digest(artwork)});
}
export function reconstructMegaFrameArtwork({bytes,mimeType,sourceTextSha256}={}){
  if(!Buffer.isBuffer(bytes)||!Object.hasOwn(ext,mimeType)||!hex(sourceTextSha256)||!formatMatches(mimeType,bytes)||
     bytes.length>MAX_TEXT*3/4)throw invalid();
  const text='data:'+mimeType+';base64,'+bytes.toString('base64');
  if(text.length>MAX_TEXT||digest(text)!==sourceTextSha256)throw invalid();
  return text;
}

const fields=['app','collection','table','id','legacyRevision','updatedAt','sourceTextSha256','sha256','sizeBytes','mimeType',
  'scopeId','realm','scopeType','subjectKey','visibility','targetKey'];
const same=(a,b)=>fields.every(k=>a?.[k]===b?.[k]);
const keyFor=(c,id,revision,sha)=>'shadow/megaframe-artwork/'+c+'/'+id+'/'+revision+'/'+sha;
const validAccess=(a,p)=>a?.allowed===true&&a.app===APP&&uuid(a.scopeId)&&label(a.realm)&&uuid(a.actor)&&
  a.scopeType===p.scopeType&&a.visibility===p.visibility&&label(a.subjectKey)&&a.uniformVisibility===true&&
  (p.scopeType!=='owner'||a.subjectKey===a.actor);

// Fixed, parameterized read queries for dedicated legacy backend clients.
// The trusted adapter executes the branch-specific query under the existing
// RLS identity; it must not acquire a broad service-role or DB-owner session.
// Compute digests on the DB server so repeated version checks do not transfer
// complete artwork strings. Legacy data must be read exactly once for copy.
const sourceSql=(table,owner)=>Object.freeze({
  metadata:"with source as (select id::text,revision::text,updated_at::text,"+owner+" as owner_id,artwork from public."+table+
    " where id=$1::uuid), decoded as (select *,substring(artwork from position(',' in artwork)+1) as encoded,split_part(split_part(artwork,';',1),':',2) as mime_type from source),"+
    " decoded_bytes as (select *,case when artwork~'^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$' and octet_length(artwork)<=12582912"+
    " and length(encoded)%4=0 then decode(encoded,'base64') else null end as bytes from decoded)"+
    " select id,revision,updated_at,owner_id,mime_type,octet_length(bytes)::text as size_bytes,"+
    " encode(sha256(bytes),'hex') as sha256,encode(sha256(convert_to(artwork,'UTF8')),'hex') as source_text_sha256,"+
    " (bytes is not null and replace(encode(bytes,'base64'),chr(10),'')=encoded) as canonical from decoded_bytes",
  data:"select id::text,revision::text,updated_at::text,"+owner+" as owner_id,artwork from public."+table+" where id=$1::uuid"
});
export const MEGAFRAME_ARTWORK_QUERIES=Object.freeze({
  shared:sourceSql('megaframe_templates','null::text'),
  private:sourceSql('megaframe_private_templates','owner_id::text')
});
const rowIdentity=(row,address,access)=>{
  if(!row||row.id!==address.id||!uuid(row.revision)||typeof row.updated_at!=='string'||
    !Number.isFinite(Date.parse(row.updated_at))||row.updated_at.length>40||
    (address.collection==='private'&&row.owner_id!==access.actor)||
    (address.collection==='shared'&&row.owner_id!=null))throw changed();
};
const artMetadata=row=>{
  const size=typeof row.size_bytes==='string'&&/^[0-9]+$/.test(row.size_bytes)?Number(row.size_bytes):row.size_bytes;
  if(row.canonical!==true||!Object.hasOwn(ext,row.mime_type)||!Number.isSafeInteger(size)||size<1||size>MAX_TEXT*3/4||
    !hex(row.sha256)||!hex(row.source_text_sha256))throw invalid();
  return {mimeType:row.mime_type,sizeBytes:size,sha256:row.sha256,sourceTextSha256:row.source_text_sha256};
};

/** Isolated staging adapter for inline artwork, not a Storage-bucket source.
 * client must execute these exact queries with the actual authoritative legacy
 * RLS identity. authorize independently verifies the server-side migration
 * or owner context, including scope and session. Shared legacy templates
 * have public access: this adapter never grants anonymous Drive access.
 * No template metadata, settings, version, legacy reference or client route
 * is changed. Do not pass browser-selected scopes, roles or credentials.
 */
export function createMegaFrameArtworkSource({environment,enabled=false,authorize,client}={}){
  if(environment!=='staging'||typeof authorize!=='function'||typeof client?.query!=='function')throw denied();
  async function authorizeAddress(address){
    if(enabled!==true||!Object.hasOwn(COLLECTION,address?.collection)||!uuid(address.id))throw denied();
    const context=Object.freeze({collection:address.collection,id:address.id}),p=COLLECTION[context.collection];
    const access=await authorize(context);
    if(!validAccess(access,p))throw denied();
    return {context,p,access};
  }
  async function query(context,kind){
    let result;
    try{result=await client.query(MEGAFRAME_ARTWORK_QUERIES[context.collection][kind],[context.id]);}
    catch{throw unavailable();}
    if(!Array.isArray(result?.rows)||result.rows.length!==1)throw changed();
    return result.rows[0];
  }
  async function recheck(context,p,access){
    const after=await authorize(context);
    if(!validAccess(after,p)||['actor','scopeId','realm','subjectKey','visibility','scopeType'].some(k=>after[k]!==access[k]))throw denied();
  }
  function descriptor(context,p,access,row,art){
    return Object.freeze({app:APP,collection:context.collection,table:p.table,id:row.id,legacyRevision:row.revision,
      updatedAt:row.updated_at,sourceTextSha256:art.sourceTextSha256,sha256:art.sha256,sizeBytes:art.sizeBytes,mimeType:art.mimeType,
      scopeId:access.scopeId,realm:access.realm,scopeType:p.scopeType,subjectKey:access.subjectKey,visibility:p.visibility,
      targetKey:keyFor(context.collection,row.id,row.revision,art.sha256)});
  }
  async function describe(address){
    const {context,p,access}=await authorizeAddress(address);
    const row=await query(context,'metadata');
    rowIdentity(row,context,access);
    const d=descriptor(context,p,access,row,artMetadata(row));
    await recheck(context,p,access);
    return d;
  }
  async function read(plan){
    const {context,p,access}=await authorizeAddress(plan);
    const row=await query(context,'data');
    rowIdentity(row,context,access);
    const artwork=decodeMegaFrameArtwork(row.artwork);
    if(!same(descriptor(context,p,access,row,artwork),plan))throw changed();
    await recheck(context,p,access);
    if(!same(await describe(context),plan))throw changed();
    return {bytes:Buffer.from(artwork.bytes),actor:access.actor};
  }
  return Object.freeze({describe,read});
}

/** Copy into a distinct staging shadow key through the common file gateway.
 * The reviewed plan has a stable UUID requestId; approvePlan must revalidate
 * the manifest, current source access, exact registry scope and staging folder.
 * bindGateway must bind a trusted backend identity to the exact same scope,
 * not expose a general gateway or accept caller-provided sessions.
 * Receipt is evidence for this exact revision only, never a publication or
 * permission grant. On a race/failure retain the shadow and legacy copies.
 */
export function createMegaFrameArtworkCopy({environment,enabled=false,source,approvePlan,bindGateway}={}){
  if(environment!=='staging'||typeof source?.describe!=='function'||typeof source?.read!=='function'||
    typeof approvePlan!=='function'||typeof bindGateway!=='function')throw denied();
  async function run(input){
    if(enabled!==true||!input||!uuid(input.requestId))throw denied();
    const plan=Object.freeze({...input});
    const verify=async()=>{
      if(!same(await source.describe(plan),plan)||await approvePlan(plan)!==true)throw changed();
    };
    try{
      await verify();
      const {bytes,actor}=await source.read(plan);
      if(!Buffer.isBuffer(bytes)||bytes.length!==plan.sizeBytes||digest(bytes)!==plan.sha256)throw changed();
      const binding=await bindGateway(plan);
      if(!binding||binding.app!==APP||binding.actor!==actor||binding.scopeId!==plan.scopeId||binding.realm!==plan.realm||
        binding.scopeType!==plan.scopeType||binding.subjectKey!==plan.subjectKey||binding.visibility!==plan.visibility||
        typeof binding.session!=='string'||!binding.session||typeof binding.gateway?.execute!=='function')throw denied();
      await verify();
      const key=plan.targetKey, session=binding.session;
      const result=await binding.gateway.execute({session,action:'write',key,kind:'template',name:'artwork.'+ext[plan.mimeType],
        requestId:plan.requestId,expectedRevision:'0',mimeType:plan.mimeType,bytes});
      // Gateway returns a committed revision. Independently read through the
      // same scope and compare the exact binary and reconstructed legacy text.
      if(result?.key!==key||typeof result.revision!=='string'||!(/^[1-9]\d{0,18}$/).test(result.revision))throw unavailable();
      await verify();
      const readback=await binding.gateway.execute({session,action:'read',key});
      if(readback?.key!==key||readback.revision!==result.revision||readback.mimeType!==plan.mimeType||
        !Buffer.isBuffer(readback.bytes)||readback.bytes.length!==plan.sizeBytes||digest(readback.bytes)!==plan.sha256)throw invalid();
      reconstructMegaFrameArtwork({bytes:readback.bytes,mimeType:plan.mimeType,sourceTextSha256:plan.sourceTextSha256});
      await verify();
      return Object.freeze({state:'verified-keep-source',legacyRevision:plan.legacyRevision,shadowRevision:result.revision,
        sha256:plan.sha256,sizeBytes:plan.sizeBytes,sourceTextSha256:plan.sourceTextSha256});
    }catch(e){
      if(e instanceof StorageError)throw e;
      throw unavailable();
    }
  }
  return Object.freeze({run});
}
