import {createPgRegistry} from './pg-registry.mjs';

const APPS=new Set(['branchline','sales-tracker','megaframe','megaflyer','megapost','data-desk','workspace']);
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const text=x=>typeof x==='string'&&x.length>0&&x.length<=128&&!/[\x00-\x1f\x7f]/.test(x);
const ACTOR_METHODS=new Set(['reserve','reserveObject','commitWrite','commitVisibility','fail','audit']);
const METHODS=['reserve','reserveObject','commitWrite','commitVisibility','fail','lookup','list','usage','audit'];

/** For a SINGLE trusted, freshly authorized staging request. Never construct
 * this object from HTTP JSON claims. The caller must perform the existing app
 * session/role/resource check and recheck before returning data or publishing a
 * reference. The future pool login has only SET membership in the NOLOGIN role.
 * Every DB call rebinds the exact immutable scope/actor in its own transaction;
 * context cannot leak across requests on a reused pooled connection. No Drive
 * network operations occur while a DB transaction is held open.
 */
export function createScopedPgRegistry({pool,access,environment}={}) {
  if(environment!=='staging'||typeof pool?.connect!=='function'||access?.allowed!==true||access.uniformVisibility!==true||
    !APPS.has(access.app)||!text(access.realm)||!text(access.actor)||!text(access.subjectKey)||
    !['owner','branch','company'].includes(access.scopeType)||(access.scopeType==='owner'&&access.subjectKey!==access.actor))throw Error('TRUSTED_STAGING_SCOPE_REQUIRED');
  const identity=Object.freeze({app:access.app,realm:access.realm,scopeType:access.scopeType,subjectKey:access.subjectKey,actor:access.actor});
  let boundScope=null;
  async function inScope(scopeId,run){
    const client=await pool.connect();let poisoned=false;
    try{
      await client.query('BEGIN');
      // A server-owned constant; no caller may choose the SQL role.
      await client.query('SET LOCAL ROLE branchline_storage_gateway_staging');
      await client.query(`select set_config('branchline_files.app',$1,true),set_config('branchline_files.realm',$2,true),
        set_config('branchline_files.scope_type',$3,true),set_config('branchline_files.subject_key',$4,true),
        set_config('branchline_files.actor',$5,true),set_config('branchline_files.scope_id',$6,true)`,
      [identity.app,identity.realm,identity.scopeType,identity.subjectKey,identity.actor,scopeId]);
      const value=await run(createPgRegistry(client));
      await client.query('COMMIT');return value;
    }catch(e){
      try{await client.query('ROLLBACK');}catch{poisoned=true;}
      throw e;
    }finally{client.release(poisoned?new Error('REGISTRY_CONNECTION_UNSAFE'):undefined);}
  }
  async function scope(input){
    if(!input||input.app!==identity.app||input.realm!==identity.realm||input.scopeType!==identity.scopeType||input.subjectKey!==identity.subjectKey)throw Error('SCOPE_CONTEXT_MISMATCH');
    // Re-resolve rather than rely on a stale provisioned scope; do not allow a
    // changed DB mapping to retarget an already-bound request.
    const row=await inScope('',registry=>registry.scope(input));
    if(!row)return null;
    if(!uuid(row.id)||(boundScope!==null&&boundScope!==row.id))throw Error('SCOPE_CONTEXT_CHANGED');
    boundScope=row.id;return {id:row.id};
  }
  const api={scope};
  for(const name of METHODS)api[name]=async input=>{
    if(boundScope===null||input?.scopeId!==boundScope||(ACTOR_METHODS.has(name)&&input.actor!==identity.actor))throw Error('SCOPE_CONTEXT_MISMATCH');
    return inScope(boundScope,registry=>registry[name](input));
  };
  return Object.freeze(api);
}
