import {MAX_FILE_BYTES,readLimited,StorageError} from './drive-provider.mjs';

const buckets=new Set(['ptg-branding','flyer-product-photos','flyer-shared-assets','flyer-studio-private']);
const ref=x=>typeof x==='string'&&/^[a-z0-9]{20}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x);
const safeKey=x=>typeof x==='string'&&x.length>0&&x.length<=1024&&!/[\\\x00-\x1f\x7f]/.test(x)&&x.split('/').every(p=>p&&p!=='.'&&p!=='..');
const changed=()=>new StorageError('SOURCE_CHANGED',409);
const denied=()=>new StorageError('MIGRATION_SCOPE_DENIED',403);
const strongTag=x=>typeof x==='string'&&/^"[!#-~]+"$/.test(x)&&!x.slice(1,-1).includes('"')?x:null;
const transient=()=>new StorageError('SOURCE_READ_UNAVAILABLE',503,true);

/** A server-side, read-only REST transport for a reviewed source manifest.
 * Supabase's documented versionId is used on both metadata and byte requests.
 * GET returns ETag, not necessarily the version ID; separately fetch the
 * actual returned version metadata before AND after a conditional byte read.
 * Never synthesize version evidence from request parameters or S3 current-object
 * URLs. The parent worker independently compares its DB revision before/after.
 * The read session must belong to a dedicated RLS-limited source identity.
 * No service-role/secret key, mutation, signed URL, or redirect is supported.
 */
export function createSupabaseVersionTransport({projectRef,allowedBuckets,authorizeSource,getReadSession,fetchImpl=fetch,timeoutMs=30_000,enabled=false}={}){
  if(!ref(projectRef)||!Array.isArray(allowedBuckets)||!allowedBuckets.length||allowedBuckets.some(b=>!buckets.has(b))||
    typeof authorizeSource!=='function'||typeof getReadSession!=='function'||typeof fetchImpl!=='function'||
    !Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>60_000)throw new TypeError('Trusted read-only source configuration required');
  const allowed=new Set(allowedBuckets),origin=`https://${projectRef}.supabase.co`;
  async function request(path,headers){
    let response;
    try{response=await fetchImpl(origin+path,{method:'GET',headers,redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(timeoutMs)});}
    catch{throw transient();}
    if(response.redirected||(response.url&&new URL(response.url).origin!==origin)){await response.body?.cancel().catch(()=>{});throw denied();}
    if(response.status===200)return response;
    await response.body?.cancel().catch(()=>{});
    if([400,404,409,412].includes(response.status))throw changed();
    if([401,403].includes(response.status))throw denied();
    if(response.status===429||response.status>=500)throw transient();
    throw new StorageError('SOURCE_RESPONSE_UNVERIFIED',502);
  }
  return async function downloadExactVersion({bucket,key,versionId,maxBytes}={}){
    if(enabled!==true||!allowed.has(bucket)||!safeKey(key)||!uuid(versionId)||!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>MAX_FILE_BYTES)throw denied();
    const address=Object.freeze({projectRef,bucket,key,versionId,maxBytes});
    const authorize=async()=>{if(await authorizeSource(address)!==true)throw denied();};
    await authorize();
    const session=await getReadSession();
    if(!session||!/^sb_publishable_[A-Za-z0-9_-]+$/.test(session.publishableKey)||
      typeof session.accessToken!=='string'||session.accessToken.length>8192||!(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/).test(session.accessToken))throw denied();
    // Unverified JWT contents are used only to REJECT misconfigured elevated
    // credentials. Supabase, not this parser, validates the token and applies RLS.
    try{const claims=JSON.parse(Buffer.from(session.accessToken.split('.')[1],'base64url').toString('utf8'));
      if(claims?.role!=='authenticated'||!uuid(claims.sub))throw denied();}catch{throw denied();}
    const headers={apikey:session.publishableKey,Authorization:`Bearer ${session.accessToken}`,'Cache-Control':'no-cache','Accept-Encoding':'identity'};
    const suffix=`${bucket}/${key.split('/').map(encodeURIComponent).join('/')}?versionId=${encodeURIComponent(versionId)}`;
    const infoPath=`/storage/v1/object/info/authenticated/${suffix}`;
    const objectPath=`/storage/v1/object/authenticated/${suffix}`;
    async function info(){
      await authorize();
      let data;
      const response=await request(infoPath,{...headers,Accept:'application/json'});
      try{data=JSON.parse((await readLimited(response,64_000)).toString('utf8'));}catch(e){if(e instanceof StorageError)throw e;throw changed();}
      const tag=strongTag(data?.etag);
      if(!uuid(data?.id)||data.name!==key||data.bucket_id!==bucket||data.version!==versionId||data.size!==maxBytes||
        data.archived_at!==null||data.is_delete_marker!==false||!tag||strongTag(response.headers.get('etag'))!==tag||
        (data.content_encoding!=null&&data.content_encoding!=='identity'))throw changed();
      return {id:data.id,version:data.version,tag};
    }
    const before=await info();
    await authorize();
    const response=await request(objectPath,{...headers,'If-Match':before.tag,Accept:'application/octet-stream'});
    const tag=strongTag(response.headers.get('etag'));
    if(tag!==before.tag||response.headers.has('content-range')||
      (response.headers.has('content-encoding')&&response.headers.get('content-encoding')!=='identity')||response.headers.has('x-stored-content-encoding')){
      await response.body?.cancel().catch(()=>{});throw changed();
    }
    let bytes;
    try{bytes=await readLimited(response,maxBytes);}catch(e){if(e instanceof StorageError)throw e;throw transient();}
    if(bytes.length!==maxBytes)throw changed();
    const after=await info();
    if(after.id!==before.id||after.version!==before.version||after.tag!==tag)throw changed();
    await authorize();
    return Object.freeze({bytes,versionId:after.version,etag:tag});
  };
}

