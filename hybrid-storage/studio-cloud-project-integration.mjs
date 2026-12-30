import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {bindProvenStudioOwner} from './studio-owner-authority.mjs';
import {createStudioShadowRead} from './studio-shadow-read.mjs';

const role='branchline_studio_project_source_staging';
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x);
const validKey=(studio,key)=>studio==='megaframe'?typeof key==='string'&&/^project_[A-Za-z0-9_-]{2,100}$/.test(key):studio==='flyer'&&key==='p:current';
const validVersion=v=>Number.isInteger(v)&&v>0&&v<=2_000_000_000;
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const deny=()=>Error('STUDIO_PROJECT_CONTEXT_DENIED');
const unavailable=()=>Error('STUDIO_PROJECT_DIGEST_UNAVAILABLE');
const hash=x=>createHash('sha256').update(x).digest('hex');
function envelope(record){
  if(!record||!validVersion(record.version)||typeof record.iv!=='string'||!/^[A-Za-z0-9_-]{16}$/.test(record.iv)||
    typeof record.encrypted!=='string'||!/^[A-Za-z0-9_-]{24,1200000}$/.test(record.encrypted))throw unavailable();
  const bytes=Buffer.from(JSON.stringify({iv:record.iv,encrypted:record.encrypted}));
  return Object.freeze({version:record.version,sha256:hash(bytes),sizeBytes:bytes.length});
}

// Fixed query against the actual PTG protected-studio cloud-backup schema.
// The IV and encrypted value are base64url by schema constraint; their canonical
// JSON envelope has exactly the same bytes as the application's JS encoding.
// Only a digest and byte length leave the source DB; no ciphertext or key.
const envelopeSql=`convert_to('{"iv":"'||iv||'","encrypted":"'||encrypted||'"}','UTF8')`;
export const STUDIO_PROJECT_DIGEST_SQL=`select studio_id,owner_ptg_id::text,record_key,version,
  encode(sha256(${envelopeSql}),'hex') as sha256,octet_length(${envelopeSql}) as size_bytes
  from public.ptg_studio_cloud_backups
  where studio_id=$1 and owner_ptg_id=$2::uuid and record_key=$3 and version=$4::integer`;

/** Staging-only, request-bound digest reader. Pool must set the reviewed
 * dedicated NOLOGIN role; no database owner, browser, or API secret pool.
 * Current authoritative existing one-use proof + app session must be checked
 * independently by the trusted backend. The caller cannot supply SQL or read
 * the underlying envelope. No query occurs when disabled. */
export function createStudioProjectDigestReader({environment,enabled=false,pool,studio,actor,recordKey,authorizeContext}={}){
  if(environment!=='staging'||!uuid(actor)||!validKey(studio,recordKey)||typeof pool?.connect!=='function'||typeof authorizeContext!=='function')throw deny();
  const context=Object.freeze({studio,actor,recordKey});
  async function authorize(){try{if(await authorizeContext(context)===true)return;}catch{}throw deny();}
  async function read(version){
    if(enabled!==true||!validVersion(version))throw deny();
    await authorize();let c;try{c=await pool.connect();}catch{throw unavailable();}
    let opened=false,discard=false;
    try{
      await c.query('begin read only');opened=true;
      const check=await c.query("select current_user as role,current_setting('transaction_read_only') as read_only,current_setting('row_security') as row_security");
      if(check.rows?.length!==1||check.rows[0].role!==role||check.rows[0].read_only!=='on'||check.rows[0].row_security!=='on')throw unavailable();
      await c.query("select set_config('branchline_studio.studio',$1,true),set_config('branchline_studio.actor',$2,true),set_config('branchline_studio.record_key',$3,true),set_config('branchline_studio.version',$4,true),set_config('statement_timeout','5000',true)",[studio,actor,recordKey,String(version)]);
      const result=await c.query(STUDIO_PROJECT_DIGEST_SQL,[studio,actor,recordKey,version]);
      if(!Array.isArray(result?.rows)||result.rows.length>1)throw unavailable();
      const row=result.rows[0];
      if(row&&(row.studio_id!==studio||row.owner_ptg_id!==actor||row.record_key!==recordKey||row.version!==version||!hex(row.sha256)||
        !Number.isSafeInteger(row.size_bytes)||row.size_bytes<60||row.size_bytes>1_201_000))throw unavailable();
      await authorize();await c.query('commit');opened=false;await authorize();
      return row?Object.freeze({version,sha256:row.sha256,sizeBytes:row.size_bytes}):null;
    }catch{discard=true;if(opened)try{await c.query('rollback');}catch{}throw unavailable();}
    finally{c.release(discard);}
  }
  return Object.freeze({read});
}

/** Server-only integration seam for the existing encrypted cloud-project read.
 * Call from the existing protected handler after consuming its one-use proof.
 * proven and recheck are trusted server data, never client claims. recheck must
 * freshly verify Auth session validity AND the proof's exact app session, live
 * role/profile/branch, and authoritative resource access. Legacy response is
 * always authoritative. Dedicated pool performs only a digest check; a reviewed
 * verified mapping and scoped read capability must be provided independently.
 * No deployment, writes, mapping publication, or credential handling here. */
export function bindStudioCloudProjectIntegration({environment,enabled=false,studio,realm,proven,recordKey,pool,recheck,
  legacyRead,lookupVerifiedMapping,readShadow,report,now=Date.now}={}){
  const p=Object.freeze({...proven});
  if(environment!=='staging'||!validKey(studio,recordKey)||p.proofConsumed!==true||!uuid(p.appSessionId)||!uuid(p.authSessionId)||
    !(p.branchId===null||uuid(p.branchId))||typeof recheck!=='function'||typeof legacyRead!=='function'||
    typeof lookupVerifiedMapping!=='function'||typeof readShadow!=='function')throw deny();
  let initialRole=null,used=false;
  const authority=bindProvenStudioOwner({studio,realm,proven:p,now,recheck:async request=>{
    const live=await recheck(request);
    if(!live||live.authSessionVerified!==true||live.legacyReadAllowed!==true||live.recordKey!==recordKey||
      live.proofAppSessionId!==p.appSessionId||live.row?.id!==p.appSessionId||live.row?.auth_session_id!==p.authSessionId||
      live.row?.branch_id!==p.branchId||live.profile?.must_change_password!==false)return null;
    const currentRole=JSON.stringify([live.profile.role_key,live.profile.legacy_role]);
    if(initialRole!==null&&currentRole!==initialRole)return null;initialRole=currentRole;
    return live;
  }});
  const access=async()=>{const a=await authority.authorize({app:authority.app,session:authority.internalSession,action:'read',key:recordKey});
    return a?.allowed===true&&a.actor===p.actorId&&a.subjectKey===p.actorId&&a.scopeType==='owner'&&a.realm===realm;};
  const reader=createStudioProjectDigestReader({environment,enabled,pool,studio,actor:p.actorId,recordKey,authorizeContext:access});
  async function read(){
    if(used)throw deny();used=true;let pinned;
    const verify=async()=>{if(!pinned||!await access())throw unavailable();const current=await reader.read(pinned.version);
      if(!current||current.sha256!==pinned.sha256||current.sizeBytes!==pinned.sizeBytes)throw unavailable();};
    const bridge=createStudioShadowRead({authority,enabled,report,legacyRead:async a=>{
      const result=await legacyRead(a);if(enabled===true&&result!=null)try{pinned=envelope(result);}catch{}
      return result;
    },lookupVerifiedMapping:async a=>{
      await verify();const m=await lookupVerifiedMapping(a);
      if(!m||m.sourceSha256!==pinned.sha256||m.sourceSizeBytes!==pinned.sizeBytes)return null;
      return Object.freeze({...m});
    },readShadow:async a=>{
      await verify();const row=await readShadow(a);
      if(!Buffer.isBuffer(row?.bytes)||row.bytes.length!==pinned.sizeBytes||hash(row.bytes)!==pinned.sha256)throw unavailable();
      await verify();return row;
    }});
    return bridge.read(recordKey);
  }
  return Object.freeze({read});
}
