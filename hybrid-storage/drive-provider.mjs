import {createHash, randomUUID} from 'node:crypto';
import {Buffer} from 'node:buffer';

const API = 'https://www.googleapis.com';
const FOLDER = 'application/vnd.google-apps.folder';
export const MAX_MULTIPART_BYTES = 5_000_000;
export const MAX_FILE_BYTES = 64_000_000;
const CHUNK_BYTES = 4*1024*1024;
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,200}$/.test(value);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const binaryMime = value => typeof value === 'string' && /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(value) && !value.toLowerCase().startsWith('application/vnd.google-apps.');

export class StorageError extends Error {
  constructor(code, status = 502, retryable = false) {
    super(code); this.code=code; this.status=status; this.retryable=retryable;
  }
}

/** Server only; never expose token provider or raw Drive identifiers to clients.
 * This adapter deliberately supports owner-only My Drive (not shared drives).
 * No update, sharing, move, trash or delete API is implemented.
 */
export function createDriveProvider({getAccessToken, ownerPermissionId, operationalRootId,
  scopeFolderIds, backupFolderIds, pinnedMyDriveRootId, fetchImpl = fetch, delay = ms => new Promise(r=>setTimeout(r,ms)),
  maxAttempts = 3, timeoutMs = 15_000} = {}) {
  const invalid = () => { throw new StorageError('DRIVE_CONFIG_INVALID',503); };
  if(typeof getAccessToken!=='function'||!id(ownerPermissionId)||!id(operationalRootId)||
      !Array.isArray(scopeFolderIds)||!scopeFolderIds.length||!scopeFolderIds.every(id)||
      !Array.isArray(backupFolderIds)||!backupFolderIds.length||!backupFolderIds.every(id)||
      (pinnedMyDriveRootId!==undefined&&!id(pinnedMyDriveRootId))||
      !Number.isInteger(maxAttempts)||maxAttempts<1||maxAttempts>5||
      !Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>60_000) invalid();
  const allowed=new Set(scopeFolderIds), excluded=new Set(backupFolderIds);
  if(allowed.has(operationalRootId)||excluded.has(operationalRootId)||[...allowed].some(x=>excluded.has(x))) invalid();
  if(pinnedMyDriveRootId!==undefined&&(pinnedMyDriveRootId===operationalRootId||allowed.has(pinnedMyDriveRootId)||excluded.has(pinnedMyDriveRootId)))invalid();

  async function request(path, {method='GET',body,headers={},allowConflict=false,allowMissing=false,allowIncomplete=false,singleAttempt=false}={}) {
    // Paths only originate from this module; no redirects, URLs or credentials from requests.
    const attempts=singleAttempt?1:maxAttempts;
    for(let attempt=0;attempt<attempts;attempt++) {
      let response;
      try {
        const token=await getAccessToken();
        if(typeof token!=='string'||!token||/[\r\n]/.test(token)) throw new StorageError('DRIVE_AUTH_UNAVAILABLE',503);
        response=await fetchImpl(API+path,{method,body,headers:{...headers,Authorization:`Bearer ${token}`},
          redirect:'error',cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(timeoutMs)});
      } catch(e) {
        if(e instanceof StorageError) throw e;
        if(attempt===attempts-1) throw new StorageError('DRIVE_TRANSIENT',503,true);
        await delay(100*2**attempt+Math.floor(Math.random()*100)); continue;
      }
      if(response.ok||(allowConflict&&response.status===409)||(allowMissing&&response.status===404)||(allowIncomplete&&response.status===308)) return response;
      // Rate-limit 403 is possible. Only read a bounded error body; never log it.
      let quota=false;
      if(response.status===403) {
        try {
          const error=await readLimited(response,64_000);
          const reasons=JSON.parse(error.toString()).error?.errors?.map(x=>x.reason)??[];
          quota=reasons.some(x=>['rateLimitExceeded','userRateLimitExceeded'].includes(x));
        } catch { /* unknown 403 remains forbidden */ }
      }
      const retryable=response.status===429||response.status>=500||quota;
      if(!retryable) throw new StorageError(response.status===401||response.status===403?'DRIVE_ACCESS_DENIED':'DRIVE_REQUEST_FAILED',502);
      if(attempt===attempts-1) throw new StorageError('DRIVE_TRANSIENT',503,true);
      const seconds=Number(response.headers.get('retry-after'));
      await response.body?.cancel().catch(()=>{});
      await delay(Math.min(10_000,Math.max(100*2**attempt+Math.floor(Math.random()*100),Number.isFinite(seconds)?seconds*1000:0)));
    }
    throw new StorageError('DRIVE_TRANSIENT',503,true);
  }
  async function json(path, options) {
    try { return JSON.parse((await readLimited(await request(path,options),256_000)).toString()); }
    catch(e) { if(e instanceof StorageError)throw e; throw new StorageError('DRIVE_INVALID_RESPONSE'); }
  }
  async function metadata(fileId) {
    if(!id(fileId))throw new StorageError('DRIVE_ID_INVALID');
    return json(`/drive/v3/files/${fileId}?fields=id,mimeType,parents,trashed,shared,size,sha256Checksum,owners(permissionId),driveId`);
  }
  async function verifyOwnerOnly(item) {
    if(!id(item.id)||item.trashed!==false||item.shared!==false||item.driveId||
       item.owners?.length!==1||item.owners[0].permissionId!==ownerPermissionId) throw new StorageError('DRIVE_VISIBILITY_UNVERIFIED');
    const perms=await json(`/drive/v3/files/${item.id}/permissions?fields=nextPageToken,permissions(id,type,role,deleted)&pageSize=100`);
    if(perms.nextPageToken||!Array.isArray(perms.permissions)||perms.permissions.length!==1||
       perms.permissions[0].id!==ownerPermissionId||perms.permissions[0].type!=='user'||
       perms.permissions[0].role!=='owner'||perms.permissions[0].deleted===true) throw new StorageError('DRIVE_VISIBILITY_UNVERIFIED');
  }
  async function verifyFolder(parentId) {
    if(!allowed.has(parentId)||excluded.has(parentId)) throw new StorageError('DRIVE_PARENT_DENIED',403);
    const account=await json('/drive/v3/about?fields=user(permissionId)');
    if(account.user?.permissionId!==ownerPermissionId) throw new StorageError('DRIVE_OWNER_MISMATCH');
    let folder=await metadata(parentId);
    if(folder.id!==parentId||folder.mimeType!==FOLDER||folder.parents?.length!==1||folder.parents[0]!==operationalRootId) throw new StorageError('DRIVE_PARENT_DENIED');
    await verifyOwnerOnly(folder);
    let cursor=operationalRootId;
    // A narrow drive.file token may not be authorized to read My Drive itself.
    // A separately verified, server-pinned root ID is an explicit trust anchor;
    // never infer it from an arbitrary folder or a client-supplied name/ID.
    const root=pinnedMyDriveRootId===undefined?await json('/drive/v3/files/root?fields=id'):{id:pinnedMyDriveRootId};
    if(!id(root.id)) throw new StorageError('DRIVE_ROOT_UNVERIFIED');
    const seen=new Set([parentId]);
    for(let depth=0;depth<12;depth++) {
      if(!id(cursor)||excluded.has(cursor)||seen.has(cursor)) throw new StorageError('DRIVE_PARENT_DENIED');
      if(cursor===root.id) return;
      seen.add(cursor); folder=await metadata(cursor);
      if(folder.id!==cursor||folder.mimeType!==FOLDER||folder.parents?.length!==1) throw new StorageError('DRIVE_ROOT_UNVERIFIED');
      await verifyOwnerOnly(folder); cursor=folder.parents[0];
    }
    throw new StorageError('DRIVE_ROOT_UNVERIFIED');
  }
  async function allocateId() {
    const result=await json('/drive/v3/files/generateIds?count=1&space=drive&type=files');
    if(result.ids?.length!==1||!id(result.ids[0])) throw new StorageError('DRIVE_INVALID_RESPONSE');
    return result.ids[0];
  }
  async function verifyBytes({fileId,parentId,sha256,sizeBytes,mimeType}) {
    if(!id(fileId)||!Number.isSafeInteger(sizeBytes)||sizeBytes<0||sizeBytes>MAX_FILE_BYTES||
       !/^[0-9a-f]{64}$/.test(sha256)||!binaryMime(mimeType)) throw new StorageError('DRIVE_INTEGRITY_INPUT');
    await verifyFolder(parentId);
    const check = async () => {
      const m=await metadata(fileId);
      if(m.id!==fileId||m.parents?.length!==1||m.parents[0]!==parentId||m.mimeType!==mimeType||
         String(sizeBytes)!==m.size||m.sha256Checksum!==sha256) throw new StorageError('DRIVE_INTEGRITY_MISMATCH');
      await verifyOwnerOnly(m);
    };
    await check();
    const bytes=await readLimited(await request(`/drive/v3/files/${fileId}?alt=media`),sizeBytes);
    if(bytes.length!==sizeBytes||digest(bytes)!==sha256) throw new StorageError('DRIVE_INTEGRITY_MISMATCH');
    // Detect provider-side permission or content changes during readback.
    await check();
    return bytes;
  }
  function resumablePath(location) {
    // Treat even provider-returned URLs as untrusted. Never forward a token to another host.
    let u; try { u=new URL(location); } catch { throw new StorageError('DRIVE_SESSION_INVALID'); }
    if(u.origin!==API||u.username||u.password||u.hash||u.pathname!=='/upload/drive/v3/files'||
       !u.searchParams.get('upload_id')||u.searchParams.getAll('upload_id').length!==1||
       [...u.searchParams.keys()].some(key=>!['upload_id','uploadType'].includes(key))) throw new StorageError('DRIVE_SESSION_INVALID');
    return u.pathname+u.search;
  }
  async function resumable({meta,bytes,mimeType}) {
    const initiate=()=>request('/upload/drive/v3/files?uploadType=resumable&fields=id',{method:'POST',
      body:JSON.stringify(meta),headers:{'Content-Type':'application/json; charset=UTF-8',
        'X-Upload-Content-Type':mimeType,'X-Upload-Content-Length':String(bytes.length)},allowConflict:true});
    let restarts=0;
    while(restarts++<maxAttempts) {
      const init=await initiate();
      if(init.status===409){await init.body?.cancel().catch(()=>{});return;}
      const path=resumablePath(init.headers.get('location')); await init.body?.cancel().catch(()=>{});
      let offset=0,failures=0,expired=false;
      while(offset<bytes.length&&failures<maxAttempts) {
        const end=Math.min(offset+CHUNK_BYTES,bytes.length);
        let response;
        try {
          response=await request(path,{method:'PUT',body:bytes.subarray(offset,end),headers:{'Content-Type':mimeType,
            'Content-Length':String(end-offset),'Content-Range':`bytes ${offset}-${end-1}/${bytes.length}`},
            allowIncomplete:true,allowMissing:true,allowConflict:true,singleAttempt:true});
        } catch(e) {
          if(!(e instanceof StorageError)||!e.retryable)throw e;
          failures++; await delay(100*2**(failures-1));
          // Probe the acknowledged offset rather than blindly replaying a chunk.
          response=await request(path,{method:'PUT',body:Buffer.alloc(0),headers:{'Content-Length':'0',
            'Content-Range':`bytes */${bytes.length}`},allowIncomplete:true,allowMissing:true,allowConflict:true});
        }
        if(response.status===404){expired=true;await response.body?.cancel().catch(()=>{});break;}
        if(response.ok||response.status===409){await response.body?.cancel().catch(()=>{});return;}
        const range=response.headers.get('range'); await response.body?.cancel().catch(()=>{});
        const match=range===null?null:/^bytes=0-(\d+)$/.exec(range);
        if(range!==null&&!match)throw new StorageError('DRIVE_SESSION_INVALID');
        const next=match?Number(match[1])+1:0;
        if(!Number.isSafeInteger(next)||next<offset||next>=bytes.length||next>end)throw new StorageError('DRIVE_SESSION_INVALID');
        if(next===offset)failures++;else offset=next;
      }
      if(!expired)throw new StorageError('DRIVE_TRANSIENT',503,true);
      // Expired sessions restart with the same reserved Drive ID, never a new ID.
    }
    throw new StorageError('DRIVE_TRANSIENT',503,true);
  }
  async function put({fileId,parentId,bytes,mimeType,sha256}) {
    if(!id(fileId)||!Buffer.isBuffer(bytes)||!binaryMime(mimeType)||digest(bytes)!==sha256) throw new StorageError('DRIVE_INTEGRITY_INPUT');
    if(bytes.length>MAX_FILE_BYTES) throw new StorageError('FILE_LIMIT',413);
    await verifyFolder(parentId);
    const boundary=`branchline_${randomUUID().replaceAll('-','')}`;
    // Only opaque names; personal file names remain in authorized DB metadata.
    const meta={id:fileId,name:`branchline-${fileId}`,parents:[parentId],mimeType};
    if(bytes.length>MAX_MULTIPART_BYTES) await resumable({meta,bytes,mimeType});
    else {
      const multipart=Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`),bytes,Buffer.from(`\r\n--${boundary}--\r\n`)]);
      // A generated ID is persisted before put. A lost create response can only retry that ID.
      const response=await request('/upload/drive/v3/files?uploadType=multipart&fields=id',{method:'POST',body:multipart,
        headers:{'Content-Type':`multipart/related; boundary=${boundary}`},allowConflict:true});
      await response.body?.cancel().catch(()=>{});
    }
    await verifyBytes({fileId,parentId,sha256,sizeBytes:bytes.length,mimeType});
    return {fileId,parentId,sha256,sizeBytes:bytes.length,mimeType};
  }
  return Object.freeze({allocateId,put,read:verifyBytes,verifyFolder});
}

export async function readLimited(response,maxBytes) {
  const header=response.headers.get('content-length');
  if(header!==null&&(!/^\d+$/.test(header)||Number(header)>maxBytes)) {
    await response.body?.cancel().catch(()=>{}); throw new StorageError('BODY_LIMIT',413);
  }
  if(!response.body) return Buffer.alloc(0);
  const reader=response.body.getReader(); let total=0; const chunks=[];
  try {
    for(;;) {
      const {done,value}=await reader.read(); if(done) break;
      total+=value.byteLength;
      if(total>maxBytes) { await reader.cancel(); throw new StorageError('BODY_LIMIT',413); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks,total);
}
