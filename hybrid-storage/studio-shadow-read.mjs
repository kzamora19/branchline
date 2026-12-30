import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {StorageError} from './drive-provider.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const envelopeBytes=value=>Buffer.from(JSON.stringify({iv:value.iv,encrypted:value.encrypted}));
const validEnvelope=value=>typeof value?.iv==='string'&&/^[A-Za-z0-9_-]{16}$/.test(value.iv)&&
  typeof value?.encrypted==='string'&&/^[A-Za-z0-9_-]{24,1200000}$/.test(value.encrypted);
const version=value=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
const identity=x=>x?.allowed===true&&x.scopeType==='owner'&&x.actor===x.subjectKey;

/** Staging-only compatibility wrapper after the existing PTG one-use proof
 * is consumed. Legacy remains the sole response source; the candidate shadow
 * reader can only compare an explicitly mapped version and encrypted bytes.
 * No save, restore, publish, delete or migration is performed here.
 * The legacy callback must enforce the existing authorization independently.
 */
export function createStudioShadowRead({authority,legacyRead,lookupVerifiedMapping,readShadow,report=async()=>{},enabled=false}={}) {
  if(typeof authority?.authorize!=='function'||typeof legacyRead!=='function'||
     typeof lookupVerifiedMapping!=='function'||typeof readShadow!=='function'||typeof report!=='function')
    throw new TypeError('Trusted studio request context required');
  const session=authority.internalSession,app=authority.app;
  async function read(recordKey) {
    const authorize=()=>authority.authorize({app,session,action:'read',key:recordKey});
    const access=await authorize();
    if(!identity(access)) throw new StorageError('ACCESS_DENIED',403);
    const legacy=await legacyRead({recordKey,actor:access.actor});
    let outcome='disabled';
    if(enabled===true&&legacy!=null) {
      outcome='unverified';
      try {
        // Never permit a mapping simply because the record name or version matches.
        // The trusted lookup must bind exact app, owner, realm, record, legacy revision.
        if(!version(legacy.version)||!validEnvelope(legacy)) throw new StorageError('LEGACY_INVALID');
        const mapping=await lookupVerifiedMapping({app,realm:access.realm,actor:access.actor,recordKey,legacyVersion:legacy.version});
        if(!mapping) outcome='mapping-missing';
        else if(mapping.state!=='verified'||mapping.app!==app||mapping.realm!==access.realm||mapping.actor!==access.actor||
                mapping.key!==recordKey||mapping.legacyVersion!==legacy.version||
                typeof mapping.revision!=='string'||!/^\d+$/.test(mapping.revision)) outcome='mapping-mismatch';
        else {
          const shadow=await readShadow({session,action:'read',key:recordKey});
          if(shadow.key!==recordKey||shadow.revision!==mapping.revision||shadow.mimeType!=='application/json'||
             !Buffer.isBuffer(shadow.bytes)||shadow.bytes.length>1_201_000) outcome='version-mismatch';
          else {
            // Decode only the existing encrypted envelope, never its plaintext.
            const encrypted=JSON.parse(shadow.bytes.toString('utf8'));
            outcome=validEnvelope(encrypted)&&sha(envelopeBytes(encrypted))===sha(envelopeBytes(legacy))?'match':'checksum-mismatch';
          }
        }
      } catch { outcome='shadow-unavailable'; }
      // Only safe categorical telemetry. Never report record/owner IDs or ciphertext.
      try { await report({app,outcome}); } catch { /* no change to legacy behavior */ }
    }
    // A revoked or changed identity is never masked by a legacy fallback.
    const current=await authorize();
    if(!identity(current)||current.actor!==access.actor||current.realm!==access.realm||current.app!==access.app)
      throw new StorageError('ACCESS_CHANGED',403);
    return legacy;
  }
  return Object.freeze({read});
}
