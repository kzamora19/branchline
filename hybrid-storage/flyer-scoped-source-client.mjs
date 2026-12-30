import {photoQuery,assetQuery as assetReferenceQuery} from './flyer-resource-source.mjs';
import {originalQuery,thumbQuery,assetQuery as assetResolveQuery} from './flyer-library-parity.mjs';
import {STORAGE_SNAPSHOT_SQL} from './shadow-copy-worker.mjs';

const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(x);
const policy=Object.freeze({
  'photo-original':Object.freeze({bucket:'flyer-product-photos',resolve:originalQuery,reference:photoQuery}),
  'photo-thumbnail':Object.freeze({bucket:'flyer-product-photos',resolve:thumbQuery,reference:photoQuery}),
  'shared-asset':Object.freeze({bucket:'flyer-shared-assets',resolve:assetResolveQuery,reference:assetReferenceQuery})
});
const canonical=(kind,key)=>{
  if(typeof key!=='string'||key.length>256)return false;
  if(kind==='shared-asset'){
    const m=key.match(/^([a-f0-9-]{36})\/([a-f0-9-]{36})\.(png|jpg|webp)$/);
    return Boolean(m&&uuid(m[1])&&uuid(m[2]));
  }
  const m=key.match(/^(images|thumbs)\/([a-f0-9]{2})\/([a-f0-9]{64})\.(png|jpg|webp)$/);
  return Boolean(m&&m[2]===m[3].slice(0,2)&&
    (kind==='photo-original'?m[1]==='images':m[1]==='thumbs'&&m[4]==='webp'));
};
const denied=()=>Error('FLYER_SOURCE_CONTEXT_DENIED');
const unavailable=()=>Error('FLYER_SOURCE_QUERY_UNAVAILABLE');

/** Staging-only metadata reader, bound to one server-authorized resource.
 * The trusted pool must establish the effective NOLOGIN reader role using a
 * dedicated restricted backend identity, never a DB owner or API secret key.
 * The role is not provisioned by this adapter. The caller independently
 * authorizes the current authenticated actor or reviewed migration manifest.
 * No user-supplied context, arbitrary SQL, mutation or byte access is accepted.
 */
export function createFlyerScopedSourceClient({environment,enabled=false,pool,kind,resourceId,authorizeContext}={}){
  if(environment!=='staging'||!Object.hasOwn(policy,kind)||!uuid(resourceId)||
    typeof pool?.connect!=='function'||typeof authorizeContext!=='function')throw denied();
  const allowed=policy[kind],context=Object.freeze({kind,resourceId});
  async function authorize(){
    try{if(await authorizeContext(context)===true)return;}catch{}
    throw denied();
  }
  async function query(sql,args){
    if(enabled!==true||!Array.isArray(args))throw denied();
    const params=[...args];
    const exact=sql===allowed.resolve&&params.length===1&&params[0]===resourceId;
    const ref=sql===allowed.reference&&params.length===1&&canonical(kind,params[0]);
    const snapshot=sql===STORAGE_SNAPSHOT_SQL&&params.length===2&&params[0]===allowed.bucket&&canonical(kind,params[1]);
    if(!exact&&!ref&&!snapshot)throw denied();
    await authorize();
    let c;
    try{c=await pool.connect();}catch{throw unavailable();}
    let discard=false,opened=false;
    try{
      await c.query('begin read only');opened=true;
      const check=await c.query("select current_user as role,current_setting('transaction_read_only') as read_only");
      if(check.rows?.length!==1||check.rows[0].role!=='branchline_flyer_source_staging'||check.rows[0].read_only!=='on')throw unavailable();
      await c.query("select set_config('branchline_flyer_source.kind',$1,true),set_config('branchline_flyer_source.resource_id',$2,true),set_config('statement_timeout','5000',true)",[kind,resourceId]);
      const result=await c.query(sql,params);
      if(!Array.isArray(result?.rows))throw unavailable();
      await authorize();
      await c.query('commit');opened=false;
      await authorize();
      return {rows:result.rows};
    }catch{
      discard=true;
      if(opened)try{await c.query('rollback');}catch{}
      throw unavailable();
    }finally{c.release(discard);}
  }
  return Object.freeze({query});
}
