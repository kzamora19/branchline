import {randomUUID} from 'node:crypto';

const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const validKey=(studio,key)=>studio==='megaframe'?typeof key==='string'&&/^project_[A-Za-z0-9_-]{2,100}$/.test(key):studio==='flyer'&&key==='p:current';
const mappedApp=studio=>studio==='megaframe'?'megaframe':studio==='flyer'?'megaflyer':null;
const allowedRole=p=>p?.is_active===true&&p.must_change_password!==true&&
  (p.role_key==='SYSTEM_ADMIN'||p.role_key==='BRANCH_ADMIN'||p.role_key==='BRANCH_USER'&&String(p.legacy_role??'').trim().toUpperCase()==='TEAM LEADER');

/** Internal adapter for ONE request, AFTER the existing PTG gateway consumed
 * its one-use P-256 proof. Never accept `proven` from the frontend. This keeps
 * the old owner-only encrypted project scope and does not grant new roles.
 * recheck() must load the proof-session binding and fresh PTG app session/profile
 * through the existing authoritative backend, returning {studioId, proofSessionId,
 * proofExpiresAt, proofRevokedAt, row, profile, branchCode}. It is called again
 * after Drive verification, before publishing the reference or returning bytes.
 */
export function bindProvenStudioOwner({studio,proven,realm,recheck,now=Date.now}={}) {
  const app=mappedApp(studio);
  if(!app||proven?.ok!==true||!uuid(proven.actorId)||!uuid(proven.sessionId)||
      typeof realm!=='string'||!realm||realm.length>128||typeof recheck!=='function'||
      !Number.isFinite(Date.parse(proven.expiresAt))||Date.parse(proven.expiresAt)<=now())
    throw Error('PROOF_AUTHORITY_INVALID');
  // Only this server request receives this nonce; it is not a new public token.
  const internalSession=randomUUID(); const actor=proven.actorId,proofId=proven.sessionId,proofExpiry=Date.parse(proven.expiresAt);
  const originalBranch=proven.branchCode??null;
  async function authorize({app:requestedApp,session,action,key}) {
    if(requestedApp!==app||session!==internalSession||!['list','read','write'].includes(action)||
       (action!=='list'&&!validKey(studio,key))||proofExpiry<=now())return null;
    const live=await recheck({studio,proofSessionId:proofId});
    if(!live||live.studioId!==studio||live.proofSessionId!==proofId||live.proofRevokedAt||
       !Number.isFinite(Date.parse(live.proofExpiresAt))||Date.parse(live.proofExpiresAt)<=now()||
       live.profile?.id!==actor||live.row?.user_id!==actor||live.row.revoked_at||
       (live.branchCode??null)!==originalBranch||!allowedRole(live.profile)||
       live.row.session_version==null||live.profile.session_version==null||
       String(live.row.session_version)!==String(live.profile.session_version)) return null;
    const expires=Date.parse(live.row.expires_at),last=Date.parse(live.row.last_activity_at),time=now();
    const idle=live.row.remember_device===true?7*86400000:30*60000;
    if(!Number.isFinite(expires)||!Number.isFinite(last)||expires<=time||last>time||time-last>idle)return null;
    return {allowed:true,app,realm,actor,scopeType:'owner',subjectKey:actor,uniformVisibility:true};
  }
  function prepareWrite({recordKey,iv,encrypted,expectedVersion,requestId}={}) {
    // Preserve the existing studio cloud ciphertext contract; do not upload plaintext photos.
    const b64=x=>typeof x==='string'&&/^[A-Za-z0-9_-]+$/.test(x);
    if(!validKey(studio,recordKey)||!b64(iv)||iv.length!==16||!b64(encrypted)||encrypted.length<24||encrypted.length>1_200_000||
       !Number.isSafeInteger(expectedVersion)||expectedVersion<0||expectedVersion>2_000_000_000||!uuid(requestId))
      throw Error('INVALID_ENCRYPTED_PROJECT');
    return {session:internalSession,action:'write',key:recordKey,requestId,expectedRevision:String(expectedVersion),
      name:'encrypted-project.json',kind:'project',mimeType:'application/json',bytes:Buffer.from(JSON.stringify({iv,encrypted}))};
  }
  return Object.freeze({app,internalSession,authorize,prepareWrite});
}
