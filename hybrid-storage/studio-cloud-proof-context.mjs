const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x);
const keyAllowed=(studio,key)=>studio==='megaframe'?typeof key==='string'&&/^project_[A-Za-z0-9_-]{2,100}$/.test(key):studio==='flyer'&&key==='p:current';
const deny=()=>Error('STUDIO_PROOF_CONTEXT_DENIED');
const liveTime=(x,now)=>Number.isFinite(Date.parse(x))&&Date.parse(x)>now();

/** Server-only adapter for the deployed PTG Studio cloud read seam. `consumed`
 * is the success result of the existing server prove() CAS operation, NOT an
 * HTTP request body or an independent proof validator. Callbacks are trusted
 * exact-row server reads and a separately verified Auth-session check. No
 * challenge, token, key or ciphertext is returned in the integration context.
 * Does not create users, change sessions, consume another proof or mount a route. */
export async function createStudioCloudProofContext({environment,studio,recordKey,consumed,loadProof,loadSourceSession,verifyAuthSession,
  legacyReadAllowed,now=Date.now}={}){
  const c=Object.freeze({ok:consumed?.ok,sessionId:consumed?.sessionId,actorId:consumed?.actorId,expiresAt:consumed?.expiresAt,branchCode:consumed?.branchCode,roleKey:consumed?.roleKey});
  if(environment!=='staging'||!keyAllowed(studio,recordKey)||c.ok!==true||!uuid(c.sessionId)||!uuid(c.actorId)||!liveTime(c.expiresAt,now)||
    typeof c.branchCode!=='string'||typeof c.roleKey!=='string'||![loadProof,loadSourceSession,verifyAuthSession,legacyReadAllowed].every(x=>typeof x==='function'))throw deny();
  let pin;
  async function current(){
    const proof=await loadProof({studio,proofSessionId:c.sessionId});
    if(!proof||proof.id!==c.sessionId||proof.studio_id!==studio||proof.user_id!==c.actorId||!uuid(proof.app_session_id)||
      proof.revoked_at||!liveTime(proof.expires_at,now)||!liveTime(c.expiresAt,now))return null;
    const active=await loadSourceSession({actorId:c.actorId,appSessionId:proof.app_session_id});
    const row=active?.row,profile=active?.profile;
    if(!row||!profile||row.id!==proof.app_session_id||row.user_id!==c.actorId||profile.id!==c.actorId||!uuid(row.auth_session_id)||
      !(row.branch_id===null||uuid(row.branch_id))||row.revoked_at||!liveTime(row.expires_at,now)||profile.is_active!==true||profile.must_change_password!==false||
      row.session_version==null||profile.session_version==null||String(row.session_version)!==String(profile.session_version)||
      active.branchCode!==c.branchCode||profile.role_key!==c.roleKey||
      !(profile.role_key==='SYSTEM_ADMIN'||profile.role_key==='BRANCH_ADMIN'||profile.role_key==='BRANCH_USER'&&String(profile.legacy_role??'').trim().toUpperCase()==='TEAM LEADER'))return null;
    const last=Date.parse(row.last_activity_at),time=now(),idle=row.remember_device===true?7*86400000:30*60000;
    if(!Number.isFinite(last)||last>time||time-last>idle)return null;
    const identity=Object.freeze({appSessionId:row.id,authSessionId:row.auth_session_id,branchId:row.branch_id,roleKey:profile.role_key,legacyRole:profile.legacy_role});
    if(pin&&Object.keys(identity).some(k=>identity[k]!==pin[k]))return null;
    if(await verifyAuthSession({actorId:c.actorId,authSessionId:identity.authSessionId})!==true||
      await legacyReadAllowed({studio,actorId:c.actorId,recordKey,appSessionId:identity.appSessionId})!==true)return null;
    // The callback results are limited to the fields consumed by the existing
    // owner authority adapter. In particular, no challenge / JWK / token.
    const state={studioId:studio,proofSessionId:c.sessionId,proofAppSessionId:identity.appSessionId,proofExpiresAt:proof.expires_at,proofRevokedAt:null,
      authSessionVerified:true,legacyReadAllowed:true,recordKey,branchCode:c.branchCode,
      row:Object.freeze(Object.fromEntries(['id','user_id','auth_session_id','branch_id','session_version','remember_device','expires_at','last_activity_at','revoked_at'].map(k=>[k,row[k]]))),
      profile:Object.freeze(Object.fromEntries(['id','is_active','must_change_password','role_key','legacy_role','session_version'].map(k=>[k,profile[k]])))};
    pin=identity;return Object.freeze(state);
  }
  let first;try{first=await current();}catch{throw deny();}if(!first)throw deny();
  const proven=Object.freeze({ok:true,proofConsumed:true,actorId:c.actorId,sessionId:c.sessionId,expiresAt:c.expiresAt,branchCode:c.branchCode,
    appSessionId:pin.appSessionId,authSessionId:pin.authSessionId,branchId:pin.branchId});
  async function recheck(request){
    if(request?.studio!==studio||request.proofSessionId!==c.sessionId)return null;
    try{return await current();}catch{return null;}
  }
  return Object.freeze({proven,recheck});
}
