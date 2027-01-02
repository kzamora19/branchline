import {MAX_FILE_BYTES,StorageError} from './drive-provider.mjs';

const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const size=x=>{if(typeof x==='string'&&!/^\d+$/.test(x))return NaN;if(!['string','number'].includes(typeof x))return NaN;const n=Number(x);return Number.isSafeInteger(n)&&n>=0&&n<=MAX_FILE_BYTES?n:NaN;};

/** Read-only query of due, explicitly approved copy IDs. The durable ledger,
 * not an in-memory retry queue, owns leases, backoff, attempts, and receipts.
 */
export function createPgDueCopyReader(client,approvedCopyIds){
  if(typeof client?.query!=='function'||!Array.isArray(approvedCopyIds)||approvedCopyIds.length>10_000||!approvedCopyIds.every(uuid)||new Set(approvedCopyIds).size!==approvedCopyIds.length)throw new TypeError('Approved copy IDs required');
  const ids=Object.freeze([...approvedCopyIds]);
  return async limit=>{
    if(!Number.isInteger(limit)||limit<1||limit>100)throw new TypeError('Invalid scheduler limit');
    if(!ids.length)return [];
    const result=await client.query(`select id::text,expected_size::text as "sizeBytes" from branchline_files.migration_copies
      where id=any($1::uuid[]) and state in ('planned','retryable','copying') and attempts<5
        and (lease_until is null or lease_until<=clock_timestamp()) and (next_retry_at is null or next_retry_at<=clock_timestamp())
      order by coalesce(next_retry_at,created_at),id limit $2`,[ids,limit]);
    if(!Array.isArray(result?.rows)||result.rows.length>limit||result.rows.some(r=>!ids.includes(r.id)||!Number.isFinite(size(r.sizeBytes))))throw new StorageError('MIGRATION_SCHEDULER_INVALID',503);
    return result.rows;
  };
}

/** Bounded, externally scheduled single tick. Disabled unless configured by a
 * trusted runner. Sequential processing protects Drive quotas and the memory
 * budget; the ledger additionally prevents duplicate concurrent claims across
 * runners. No destructive action, infinite retries or production routing.
 */
export function createMigrationScheduler({listDue,worker,enabled=false,maxPerTick=10,maxSourceBytesPerTick=32_000_000}={}){
  if(typeof listDue!=='function'||typeof worker?.run!=='function'||!Number.isInteger(maxPerTick)||maxPerTick<1||maxPerTick>100||
    !Number.isSafeInteger(maxSourceBytesPerTick)||maxSourceBytesPerTick<1||maxSourceBytesPerTick>512_000_000)throw new TypeError('Trusted bounded scheduler required');
  let running=false;
  return Object.freeze({async tick(){
    if(enabled!==true)return {state:'disabled'};
    if(running)return {state:'busy'};
    running=true;
    try{
      const due=await listDue(maxPerTick);
      if(!Array.isArray(due)||due.length>maxPerTick||due.some(r=>!uuid(r.id)||!Number.isFinite(size(r.sizeBytes)))||new Set(due.map(r=>r.id)).size!==due.length)throw new StorageError('MIGRATION_SCHEDULER_INVALID',503);
      const counts={state:'complete',attempted:0,verified:0,deferred:0,notVerified:0,recheck:0,sourceBytesBudgeted:0};
      for(const row of due){
        const n=size(row.sizeBytes);
        if(counts.sourceBytesBudgeted+n>maxSourceBytesPerTick){counts.deferred++;continue;}
        counts.sourceBytesBudgeted+=n;counts.attempted++;
        let result;
        try{result=await worker.run(row.id);}catch{counts.recheck++;break;}
        if(result?.state==='verified')counts.verified++;
        else if(['not-verified','failed','missing'].includes(result?.state))counts.notVerified++;
        else if(result?.state==='busy')counts.recheck++;
        else {counts.recheck++;break;}
      }
      return Object.freeze(counts);
    }finally{running=false;}
  }});
}

