import {createHash} from 'node:crypto';
import {MAX_FILE_BYTES, StorageError} from './drive-provider.mjs';

const allowedBuckets=new Set(['ptg-branding','flyer-product-photos','flyer-shared-assets','flyer-studio-private']);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const changed=()=>new StorageError('SOURCE_CHANGED',409);
const blocked=()=>new StorageError('MIGRATION_SCOPE_DENIED',403);
const normalizeETag=value=>{
  if(typeof value!=='string'||!value||value.startsWith('W/')||/[\r\n]/.test(value)) throw changed();
  return value.replace(/^"([^"]+)"$/,'$1');
};
function sizeOf(value) {
  if(typeof value!=='number'&&!(typeof value==='string'&&/^\d+$/.test(value))) throw changed();
  const n=Number(value); if(!Number.isSafeInteger(n)||n<0||n>MAX_FILE_BYTES) throw changed(); return n;
}
function scopeAllowed(bucket) { if(!allowedBuckets.has(bucket)) throw blocked(); }

export const STORAGE_SNAPSHOT_SQL=`select id::text, version,
       to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as updated_at, metadata->>'size' as size,
       metadata->>'mimetype' as mime, metadata->>'eTag' as etag from storage.objects
       where bucket_id=$1 and name=$2 and archived_at is null and coalesce(is_delete_marker,false)=false`;

/** Server-only source, with a separate read-only SQL client and exact-version
 * download transport. The transport must return its actual version and ETag;
 * it must not echo request parameters as verification evidence. No mutation
 * or storage-admin method is accepted. The same snapshot() is used by a planner.
 */
export function createSupabaseStorageSource({client,downloadExactVersion}) {
  if(typeof client?.query!=='function'||typeof downloadExactVersion!=='function') throw new TypeError('Read-only source required');
  async function snapshot({bucket,key}) {
    scopeAllowed(bucket);
    let rows;
    try { ({rows}=await client.query(STORAGE_SNAPSHOT_SQL,[bucket,key])); }
    catch { throw new StorageError('SOURCE_METADATA_UNAVAILABLE',503,true); }
    if(rows.length!==1) throw changed();
    const r=rows[0];
    if(typeof r.id!=='string'||!r.id||typeof r.version!=='string'||!r.version||
       typeof r.updated_at!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(r.updated_at)||
       typeof r.mime!=='string'||!r.mime) throw changed();
    const etag=normalizeETag(r.etag), sizeBytes=sizeOf(r.size);
    const revision=hash(JSON.stringify([r.id,r.version,r.updated_at,etag,sizeBytes,r.mime]));
    return Object.freeze({revision,versionId:r.version,etag,sizeBytes,mimeType:r.mime});
  }
  async function read({bucket,key,snapshot:expected}) {
    scopeAllowed(bucket);
    let result;
    try { result=await downloadExactVersion({bucket,key,versionId:expected.versionId,maxBytes:expected.sizeBytes}); }
    catch(e) { if(e instanceof StorageError) throw e; throw new StorageError('SOURCE_READ_UNAVAILABLE',503,true); }
    if(result?.versionId!==expected.versionId||normalizeETag(result?.etag)!==expected.etag||
       !Buffer.isBuffer(result.bytes)||result.bytes.length!==expected.sizeBytes) throw changed();
    return result.bytes;
  }
  return Object.freeze({snapshot,read});
}

/** The private ledger adapter accepts a dedicated least-privilege backend
 * query client, never a browser client. No method inserts plans or live refs. */
export function createPgMigrationLedger(client) {
  if(typeof client?.query!=='function') throw new TypeError('Private ledger client required');
  const call=async(name,args)=>{
    const {rows}=await client.query(`select branchline_files.${name}(${args.map((_,i)=>`$${i+1}`).join(',')}) as value`,args);
    if(rows[0]?.value==null) throw new StorageError('MIGRATION_LEDGER_EMPTY',503,true);
    return rows[0].value;
  };
  return Object.freeze({
    claim: id=>call('claim_migration_copy',[id]),
    reserve: ({id,lease,sha256,parentId,candidateId})=>call('reserve_migration_object',[id,lease,sha256,parentId,candidateId]),
    commit: ({id,lease,sha256,parentId,fileId,revision})=>call('commit_migration_copy',[id,lease,sha256,parentId,fileId,revision]),
    fail: ({id,lease,code,retryable})=>call('fail_migration_copy',[id,lease,code,retryable])
  });
}

/** Copy-only shadow worker. Disabled by default. Scope mapping must come from
 * a reviewed, trusted server manifest, never a request or filename heuristic.
 * No application references or source/backup files are modified or deleted.
 */
export function createShadowCopyWorker({ledger,sources,drive,authorizePlan,parentForScope,enabled=false}={}) {
  if(typeof authorizePlan!=='function'||typeof parentForScope!=='function'||!(sources instanceof Map)||
     !['claim','reserve','commit','fail'].every(k=>typeof ledger?.[k]==='function')||
     !['allocateId','put','read'].every(k=>typeof drive?.[k]==='function')) throw new TypeError('Trusted migration dependencies required');
  async function run(id) {
    if(enabled!==true) return {state:'disabled'};
    const plan=await ledger.claim(id);
    if(plan.state!=='claimed') return {state:plan.state};
    const lease=plan.lease;
    try {
      scopeAllowed(plan.bucket);
      if(plan.id!==id||!lease||await authorizePlan(Object.freeze({...plan}))!==true) throw blocked();
      const source=sources.get(plan.sourceRealm);
      if(!source) throw blocked();
      const parentId=await parentForScope(plan.scopeId);
      if(!parentId) throw blocked();
      const address={bucket:plan.bucket,key:plan.key};
      const confirm=async()=>{
        const now=await source.snapshot(address);
        if(now.revision!==plan.revision||now.sizeBytes!==sizeOf(plan.sizeBytes)||now.mimeType!==plan.mimeType) throw changed();
        return now;
      };
      const initial=await confirm();
      const bytes=await source.read({...address,snapshot:initial});
      if(!Buffer.isBuffer(bytes)||bytes.length!==initial.sizeBytes) throw changed();
      const sha256=hash(bytes);
      await confirm();
      const reserved=await ledger.reserve({id,lease,sha256,parentId,candidateId:await drive.allocateId()});
      const spec={fileId:reserved.fileId,parentId,sha256,sizeBytes:bytes.length,mimeType:plan.mimeType};
      if(!reserved.existing) await drive.put({...spec,bytes});
      // Always obtain and hash independent readback, including dedup/replayed uploads.
      const readback=await drive.read(spec);
      if(!Buffer.isBuffer(readback)||readback.length!==bytes.length||hash(readback)!==sha256)
        throw new StorageError('DRIVE_INTEGRITY_MISMATCH');
      const final=await confirm();
      return await ledger.commit({id,lease,sha256,parentId,fileId:reserved.fileId,revision:final.revision});
    } catch(e) {
      const known=e instanceof StorageError;
      const code=known&&/^[A-Z0-9_]{1,64}$/.test(e.code)?e.code:'MIGRATION_TRANSIENT';
      // Conditional fail is a no-op if a commit succeeded but its response was lost.
      // Never abandon the allocated ID or remove a possibly committed object.
      const accepted=await ledger.fail({id,lease,code,retryable:known?e.retryable===true:true});
      return {state:accepted?'not-verified':'recheck-ledger',code};
    }
  }
  return Object.freeze({run});
}
