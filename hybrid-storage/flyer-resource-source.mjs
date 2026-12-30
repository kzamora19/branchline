import {createHash} from 'node:crypto';
import {StorageError,MAX_FILE_BYTES} from './drive-provider.mjs';

const APP='megaflyer';
const PHOTOS='flyer-product-photos', ASSETS='flyer-shared-assets';
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const label=x=>typeof x==='string'&&x.length>0&&x.length<=128&&!/[\x00-\x1f\x7f]/.test(x);
const driveId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{8,200}$/.test(x);
const mimeExt=Object.freeze({'image/png':'png','image/jpeg':'jpg','image/webp':'webp'});
const hash=x=>createHash('sha256').update(x).digest('hex');
const changed=()=>new StorageError('FLYER_REFERENCE_CHANGED',409);
const denied=()=>new StorageError('FLYER_REFERENCE_DENIED',403);
const unavailable=()=>new StorageError('FLYER_REFERENCE_UNAVAILABLE',503,true);
const size=x=>{
  if(typeof x!=='number'&&!(typeof x==='string'&&/^[0-9]+$/.test(x)))throw changed();
  const n=Number(x);
  if(!Number.isSafeInteger(n)||n<1||n>MAX_FILE_BYTES)throw changed();
  return n;
};
const freezeScope=(s,visibility)=>{
  if(!s||!uuid(s.scopeId)||!label(s.authorityRealm)||!label(s.subjectKey)||!driveId(s.parentId))throw denied();
  return Object.freeze({scopeId:s.scopeId,authorityRealm:s.authorityRealm,subjectKey:s.subjectKey,parentId:s.parentId,visibility});
};

// These are actual legacy tables, not guesses from storage object names.
// All SQL is parameterized and read-only. The caller must use a dedicated
// SELECT-only identity, never a browser/secret/service-role credential.
export const photoQuery=`select id::text, 'original' as variant, storage_path as path, sha256 as expected_sha,
 mime_type, byte_size::text, exists(select 1 from public.flyer_product_photos p
 where p.blob_id=b.id and p.deleted_at is null) as active
 from public.flyer_product_photo_blobs b where storage_path=$1
 union all
 select id::text, 'thumbnail', thumbnail_path, null::text,
 'image/webp', thumbnail_bytes::text, exists(select 1 from public.flyer_product_photos p
 where p.blob_id=b.id and p.deleted_at is null)
 from public.flyer_product_photo_blobs b where thumbnail_path=$1`;
export const assetQuery=`select id::text, storage_path as path, mime_type, byte_size::text,
 to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as reference_version
 from public.flyer_shared_assets where storage_path=$1`;
const time=x=>typeof x==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(x);

/**
 * Staging-only, read-only source for the actual MegaFlyer shared-photo and
 * shared-asset schemas. A legacy read requires the existing PTG Team Leader,
 * Branch Admin or System Admin authority; this module grants no user access.
 * The separate company scopes represent different legacy resource policies,
 * not generic company-wide permission. Neither owner_id nor uploader is used
 * as a visibility grant. The approved manifest still must validate registry
 * scopes and the migration worker still independently verifies Drive content.
 *
 * source is the existing exact-version transport-backed StorageSource.
 * Pass this adapter (not its underlying source) into the copy worker and use
 * verifyReference as migration-manifest's trusted reference callback.
 * It cannot construct routes, publish references, copy, or mutate a source.
 */
export function createFlyerResourceSource({environment,enabled=false,client,source,projectRef,sourceRealm,scopes}={}){
  if(environment!=='staging'||typeof client?.query!=='function'||
     typeof source?.snapshot!=='function'||typeof source?.read!=='function'||
     typeof projectRef!=='string'||! /^[a-z0-9]{20}$/.test(projectRef)||!label(sourceRealm))throw denied();
  const photoScope=freezeScope(scopes?.photos,'legacy-product-photo-access');
  const assetScope=freezeScope(scopes?.assets,'legacy-shared-asset-access');
  if(photoScope.scopeId===assetScope.scopeId||photoScope.parentId===assetScope.parentId||
     (photoScope.authorityRealm===assetScope.authorityRealm&&photoScope.subjectKey===assetScope.subjectKey))throw denied();

  async function describe({bucket,key}={}){
    if(enabled!==true||![PHOTOS,ASSETS].includes(bucket)||typeof key!=='string'||key.length>256||
       /[\x00-\x1f\x7f\\]/.test(key)||key.split('/').some(p=>!p||p==='.'||p==='..'))throw denied();
    let rows;
    try{({rows}=await client.query(bucket===PHOTOS?photoQuery:assetQuery,[key]));}catch{throw unavailable();}
    if(!Array.isArray(rows)||rows.length!==1)throw changed();
    const r=rows[0];
    if(!uuid(r.id)||r.path!==key||!Object.hasOwn(mimeExt,r.mime_type))throw changed();
    const sizeBytes=size(r.byte_size);
    const scope=bucket===PHOTOS?photoScope:assetScope;
    let referenceId,targetKey,referenceVersion,expectedSha;
    if(bucket===PHOTOS){
      if(r.active!==true||!['original','thumbnail'].includes(r.variant))throw changed();
      const m=key.match(/^(images|thumbs)\/([a-f0-9]{2})\/([a-f0-9]{64})\.(png|jpg|webp)$/);
      if(!m||m[1]!== (r.variant==='original'?'images':'thumbs')||m[2]!==m[3].slice(0,2)||m[4]!==mimeExt[r.mime_type]||
         (r.variant==='original'&&(!hex(r.expected_sha)||r.expected_sha!==m[3]))||
         (r.variant==='thumbnail'&&r.mime_type!=='image/webp'))throw changed();
      expectedSha=m[3];
      referenceId=r.id+':'+r.variant;
      targetKey='product-photos/'+r.id+'/'+r.variant;
      referenceVersion=expectedSha;
    }else{
      const m=key.match(/^([a-f0-9-]{36})\/([a-f0-9-]{36})\.(png|jpg|webp)$/i);
      if(!m||!uuid(m[1])||!uuid(m[2])||m[3]!==mimeExt[r.mime_type]||!time(r.reference_version))throw changed();
      expectedSha=null;
      referenceId=r.id;
      targetKey='shared-assets/'+r.id;
      referenceVersion=r.reference_version;
    }
    const base=await source.snapshot({bucket,key});
    if(!base||!hex(base.revision)||!uuid(base.versionId)||typeof base.etag!=='string'||!base.etag||
       base.mimeType!==r.mime_type||base.sizeBytes!==sizeBytes)throw changed();
    const revision=hash(JSON.stringify([base.revision,referenceId,targetKey,referenceVersion,bucket,key,r.mime_type,sizeBytes,expectedSha]));
    const descriptor=Object.freeze({projectRef,sourceRealm,bucket,key,referenceId,targetKey,
      versionId:base.versionId,revision,sizeBytes,mimeType:r.mime_type,expectedSha,
      app:APP,scopeType:'company',...scope});
    return Object.freeze({descriptor,base:Object.freeze({...base})});
  }
  // Internal server planner/parity descriptor, never return it to a browser.
  async function describeReference(address){return (await describe(address)).descriptor;}
  async function snapshot(address){
    const {descriptor:d,base}=await describe(address);
    return Object.freeze({revision:d.revision,versionId:d.versionId,etag:base.etag,sizeBytes:d.sizeBytes,mimeType:d.mimeType});
  }
  async function verifyReference(entry){
    try{
      const {descriptor:d}=await describe(entry);
      return ['projectRef','sourceRealm','bucket','key','referenceId','targetKey','versionId','revision','sizeBytes','mimeType',
        'app','scopeType','scopeId','authorityRealm','subjectKey','parentId','visibility'].every(k=>entry[k]===d[k]);
    }catch{return false;}
  }
  async function read({bucket,key,snapshot:expected}={}){
    const {descriptor:d,base}=await describe({bucket,key});
    if(!expected||expected.revision!==d.revision||expected.versionId!==d.versionId||
       expected.sizeBytes!==d.sizeBytes||expected.mimeType!==d.mimeType||expected.etag!==base.etag)throw changed();
    const actual=await source.read({bucket,key,snapshot:base});
    if(!Buffer.isBuffer(actual)||actual.length!==d.sizeBytes)throw changed();
    const bytes=Buffer.from(actual);
    if(d.expectedSha!==null&&hash(bytes)!==d.expectedSha)throw new StorageError('FLYER_CONTENT_HASH_MISMATCH',409);
    const current=await describe({bucket,key});
    if(current.descriptor.revision!==d.revision||current.descriptor.versionId!==d.versionId||current.base.etag!==base.etag)throw changed();
    return bytes;
  }
  return Object.freeze({snapshot,read,verifyReference,describeReference});
}
