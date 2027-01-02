import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';

const APP='megaflyer';
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const driveId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{8,200}$/.test(x);
const label=x=>typeof x==='string'&&x.length>0&&x.length<=128&&!/[\x00-\x1f\x7f]/.test(x);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const sameFields=(a,b,keys)=>keys.every(k=>a[k]===b[k]);
const PHOTO='flyer-product-photos',ASSET='flyer-shared-assets';
const policies=Object.freeze({
  'photo-original':{bucket:PHOTO,variant:'original',visibility:'legacy-product-photo-access',max:2*1024*1024},
  'photo-thumbnail':{bucket:PHOTO,variant:'thumbnail',visibility:'legacy-product-photo-access',max:256*1024},
  'shared-asset':{bucket:ASSET,variant:'asset',visibility:'legacy-shared-asset-access',max:10*1024*1024}
});
const mimes=new Set(['image/png','image/jpeg','image/webp']);

export const originalQuery=`select p.id::text as resource_id,b.id::text as reference_id,b.storage_path as path
 from public.flyer_product_photos p join public.flyer_product_photo_blobs b on b.id=p.blob_id
 where p.id=$1::uuid and p.deleted_at is null`;
export const thumbQuery=`select p.id::text as resource_id,b.id::text as reference_id,b.thumbnail_path as path
 from public.flyer_product_photos p join public.flyer_product_photo_blobs b on b.id=p.blob_id
 where p.id=$1::uuid and p.deleted_at is null`;
export const assetQuery=`select id::text as resource_id,id::text as reference_id,storage_path as path
 from public.flyer_shared_assets where id=$1::uuid`;

// Exact verified receipt, object, scope, source revision and logical destination.
// No application references or arbitrary provider identifiers are consulted.
const receiptQuery=`select m.scope_id::text as "scopeId",m.source_realm as "sourceRealm",
 m.source_bucket as bucket,m.source_key as key,m.source_revision as revision,
 m.target_key as "targetKey",m.expected_size::text as "sizeBytes",m.mime_type as "mimeType",
 m.sha256,o.drive_file_id as "fileId",o.drive_parent_id as "parentId",
 s.app,s.authority_realm as "authorityRealm",s.access_scope as "scopeType",s.subject_key as "subjectKey"
 from branchline_files.migration_copies m
 join branchline_files.objects o on o.id=m.object_id and o.scope_id=m.scope_id
 join branchline_files.scopes s on s.id=m.scope_id
 where m.scope_id=$1::uuid and m.source_realm=$2 and m.source_bucket=$3 and m.source_key=$4
 and m.source_revision=$5 and m.target_key=$6 and m.expected_size=$7::bigint and m.mime_type=$8
 and s.app='megaflyer' and s.authority_realm=$9 and s.access_scope='company' and s.subject_key=$10
 and m.state='verified' and m.verified_at is not null and o.verified_at is not null
 and o.sha256=m.sha256 and o.size_bytes=m.expected_size and o.mime_type=m.mime_type
 and o.drive_parent_id=$11`;

/** Transaction-local, exact-receipt DB adapter. Pool must authenticate as
 * the dedicated staging reader, never the API service role or DB owner.
 * Each invocation releases or discards the connection; no context survives.
 * The SQL argument is accepted only for the fixed query above.
 */
export function createFlyerScopedReceiptClient({pool}={}){
  if(typeof pool?.connect!=='function')throw Error('PARITY_POOL_REQUIRED');
  async function query(sql,args){
    if(sql!==receiptQuery||!Array.isArray(args)||args.length!==11||
      !uuid(args[0])||!label(args[1])||![PHOTO,ASSET].includes(args[2])||
      typeof args[3]!=='string'||args[3].length<1||args[3].length>256||!hex(args[4])||
      typeof args[5]!=='string'||args[5].length<1||args[5].length>128||
      !Number.isSafeInteger(args[6])||args[6]<1||args[6]>10*1024*1024||
      !mimes.has(args[7])||!label(args[8])||!label(args[9])||!driveId(args[10]))throw Error('PARITY_QUERY_DENIED');
    const c=await pool.connect();let discard=false,opened=false;
    try{
      await c.query('begin read only');opened=true;
      const check=await c.query("select current_user as role,current_setting('transaction_read_only') as read_only");
      if(check.rows?.length!==1||check.rows[0].role!=='branchline_flyer_parity_staging'||check.rows[0].read_only!=='on')
        throw Error('PARITY_ROLE_DENIED');
      await c.query(`select set_config('branchline_flyer.scope_id',$1,true),
        set_config('branchline_flyer.source_realm',$2,true),set_config('branchline_flyer.bucket',$3,true),
        set_config('branchline_flyer.source_key',$4,true),set_config('branchline_flyer.revision',$5,true),
        set_config('branchline_flyer.target',$6,true),set_config('branchline_flyer.realm',$7,true),
        set_config('branchline_flyer.subject',$8,true),set_config('branchline_flyer.parent_id',$9,true),
        set_config('statement_timeout','5000',true)`,[...args.slice(0,6),...args.slice(8)]);
      const result=await c.query(receiptQuery,args);
      await c.query('commit');opened=false;
      return result;
    }catch{
      discard=true;
      if(opened)try{await c.query('rollback');}catch{}
      throw Error('PARITY_RECEIPT_UNAVAILABLE');
    }finally{c.release(discard);}
  }
  return Object.freeze({query});
}

function eligible(x){
  return x?.authenticated===true&&x.active===true&&x.mustChangePassword===false&&
    uuid(x.actorId)&&uuid(x.sessionId)&&
    (x.roleKey==='SYSTEM_ADMIN'||(label(x.branchCode)&&
      (x.roleKey==='BRANCH_ADMIN'||(x.roleKey==='BRANCH_USER'&&x.legacyRole==='TEAM LEADER'))));
}
const identityFields=['actorId','sessionId','roleKey','legacyRole','branchCode'];
const descriptorFields=['projectRef','sourceRealm','bucket','key','referenceId','targetKey','revision','versionId','sizeBytes','mimeType','app',
  'scopeType','scopeId','authorityRealm','subjectKey','parentId','visibility'];
const snapshotFields=['revision','versionId','sizeBytes','mimeType'];

/**
 * Staging-only read parity hook for MegaFlyer image and preview operations.
 * Bind a fresh per-request authorize callback to the real existing PTG bearer
 * and application session. It must independently verify both and return the
 * current immutable Auth actor, active account, role, branch, and session.
 * Do not use client-provided role claims, scopes or credentials in this object.
 * Both SQL clients must be dedicated read-only identities. This hook performs
 * no writes, changes no legacy response, returns no bytes, IDs or URLs and
 * must never be exposed as a frontend endpoint. Legacy remains the sole
 * authorized delivery route, including the existing shared-asset signed URL.
 */
export function createFlyerLibraryParity({environment,enabled=false,sourceClient,registryClient,source,drive,authorize}={}){
  if(environment!=='staging'||typeof sourceClient?.query!=='function'||typeof registryClient?.query!=='function'||
    !['describeReference','snapshot','read','verifyReference'].every(k=>typeof source?.[k]==='function')||
    typeof drive?.read!=='function'||typeof authorize!=='function')throw Error('STAGING_PARITY_CONFIGURATION_INVALID');
  const state=value=>Object.freeze({state:value});
  async function resolve(kind,resourceId,policy){
    const q=kind==='photo-original'?originalQuery:kind==='photo-thumbnail'?thumbQuery:assetQuery;
    const result=await sourceClient.query(q,[resourceId]);
    if(!Array.isArray(result?.rows)||result.rows.length!==1)return null;
    const r=result.rows[0];
    if(r.resource_id!==resourceId||!uuid(r.reference_id)||typeof r.path!=='string'||!r.path||r.path.length>256||
       (policy.variant==='asset'&&r.reference_id!==resourceId))return null;
    return Object.freeze({bucket:policy.bucket,key:r.path,referenceId:r.reference_id+(policy.variant==='asset'?'':':'+policy.variant),
      targetKey:policy.variant==='asset'?'shared-assets/'+r.reference_id:'product-photos/'+r.reference_id+'/'+policy.variant});
  }
  function validDescriptor(d,a,p){
    return !!d&&d.app===APP&&d.scopeType==='company'&&d.visibility===p.visibility&&
      sameFields(d,a,['bucket','key','referenceId','targetKey'])&&
      typeof d.projectRef==='string'&&/^[a-z0-9]{20}$/.test(d.projectRef)&&label(d.sourceRealm)&&hex(d.revision)&&uuid(d.versionId)&&
      uuid(d.scopeId)&&label(d.authorityRealm)&&label(d.subjectKey)&&driveId(d.parentId)&&
      Number.isSafeInteger(d.sizeBytes)&&d.sizeBytes>0&&d.sizeBytes<=p.max&&mimes.has(d.mimeType)&&
      (p.variant!=='thumbnail'||d.mimeType==='image/webp');
  }
  async function check({kind,resourceId}={}){
    if(enabled!==true)return state('disabled');
    if(typeof kind!=='string'||!Object.hasOwn(policies,kind)||!uuid(resourceId))return state('invalid-resource');
    const p=policies[kind];
    const getIdentity=async()=>{
      try{const x=await authorize({kind,resourceId});return eligible(x)?Object.freeze(Object.fromEntries(identityFields.map(k=>[k,x[k]]))):null;}
      catch{return null;}
    };
    const initial=await getIdentity();
    if(!initial)return state('access-denied');
    const currentIdentity=async()=>{const live=await getIdentity();return !!live&&sameFields(initial,live,identityFields);};
    try{
      const address=await resolve(kind,resourceId,p);
      if(!address)return state('reference-missing');
      const descriptor=await source.describeReference(address);
      if(!validDescriptor(descriptor,address,p)||await source.verifyReference(descriptor)!==true)
        return state('reference-mismatch');
      const d=Object.freeze({...descriptor});
      const exact=await source.snapshot(address);
      if(!exact||!sameFields(d,exact,snapshotFields))return state('source-changed');
      const args=[d.scopeId,d.sourceRealm,d.bucket,d.key,d.revision,d.targetKey,d.sizeBytes,d.mimeType,d.authorityRealm,d.subjectKey,d.parentId];
      const lookup=await registryClient.query(receiptQuery,args);
      if(!Array.isArray(lookup?.rows)||lookup.rows.length!==1)return state('receipt-missing');
      const r=Object.freeze({...lookup.rows[0]});
      if(!sameFields(r,d,['scopeId','sourceRealm','bucket','key','revision','targetKey','mimeType','parentId','app','authorityRealm','scopeType','subjectKey'])||
        String(r.sizeBytes)!==String(d.sizeBytes)||!hex(r.sha256)||!driveId(r.fileId))return state('receipt-mismatch');
      if(!await currentIdentity())return state('access-changed');
      const sourceBytes=await source.read({bucket:address.bucket,key:address.key,snapshot:exact});
      if(!Buffer.isBuffer(sourceBytes)||sourceBytes.length!==d.sizeBytes||hash(sourceBytes)!==r.sha256)
        return state('source-integrity-mismatch');
      if(!await currentIdentity())return state('access-changed');
      const shadow=await drive.read({fileId:r.fileId,parentId:d.parentId,sha256:r.sha256,sizeBytes:d.sizeBytes,mimeType:d.mimeType});
      if(!await currentIdentity())return state('access-changed');
      const finalAddress=await resolve(kind,resourceId,p);
      if(!finalAddress||!sameFields(finalAddress,address,['bucket','key','referenceId','targetKey']))return state('source-changed');
      const final=await source.describeReference(finalAddress);
      if(!final||!sameFields(d,final,descriptorFields)||await source.verifyReference(final)!==true)return state('source-changed');
      if(!await currentIdentity())return state('access-changed');
      return state(Buffer.isBuffer(shadow)&&shadow.length===d.sizeBytes&&hash(shadow)===r.sha256?'match':'shadow-integrity-mismatch');
    }catch{return state('unavailable');}
  }
  return Object.freeze({check});
}
