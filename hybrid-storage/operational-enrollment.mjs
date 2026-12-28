import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:http';
import {StorageError,readLimited} from './drive-provider.mjs';
import {OPERATIONAL_SCOPE} from './google-oauth-provider.mjs';

const OAUTH_AUTHORIZE='https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH_TOKEN='https://oauth2.googleapis.com/token';
const OAUTH_ABOUT='https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,permissionId)';
const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&
  timingSafeEqual(Buffer.from(a),Buffer.from(b));
const opaque=x=>typeof x==='string'&&x.length>0&&x.length<=4096&&!/[\r\n]/.test(x);

/** Creates a state/PKCE-bound desktop OAuth enrollment for an owner/operator.
 * No application login, Backup Vault credential, broad Drive scope, or token
 * in a frontend bundle. The callback is received on an ephemeral loopback port.
 */
export function makeEnrollment({clientId,redirectUri,expectedEmail,entropy=randomBytes}) {
  if(!opaque(clientId)||!clientId.endsWith('.apps.googleusercontent.com')||
     !/^http:\/\/127\.0\.0\.1:\d{1,5}\/callback$/.test(redirectUri)||!opaque(expectedEmail)||!expectedEmail.includes('@'))
    throw new StorageError('ENROLLMENT_CONFIG_INVALID',400);
  const port=Number(new URL(redirectUri).port);if(port<1||port>65535) throw new StorageError('ENROLLMENT_CONFIG_INVALID',400);
  const state=entropy(32).toString('base64url'), verifier=entropy(48).toString('base64url');
  const challenge=createHash('sha256').update(verifier).digest('base64url');
  const url=new URL(OAUTH_AUTHORIZE);
  for(const [key,value] of Object.entries({client_id:clientId,redirect_uri:redirectUri,response_type:'code',
    scope:OPERATIONAL_SCOPE,access_type:'offline',prompt:'consent',include_granted_scopes:'false',state,
    code_challenge:challenge,code_challenge_method:'S256',login_hint:expectedEmail}))url.searchParams.set(key,value);
  let consumed=false;
  function consumeCallback(requestUrl,host) {
    if(consumed||host!==new URL(redirectUri).host)throw new StorageError('ENROLLMENT_CALLBACK_DENIED',403);
    const callback=new URL(requestUrl,redirectUri);
    if(callback.origin!==new URL(redirectUri).origin||callback.pathname!=='/callback'||
       callback.searchParams.getAll('state').length!==1||!eq(callback.searchParams.get('state'),state))
      throw new StorageError('ENROLLMENT_CALLBACK_DENIED',403);
    consumed=true;
    const code=callback.searchParams.get('code');
    if(callback.searchParams.has('error')||callback.searchParams.getAll('code').length!==1||!opaque(code))
      throw new StorageError('ENROLLMENT_CONSENT_DENIED',403);
    return Object.freeze({code,verifier,redirectUri});
  }
  return Object.freeze({authorizationUrl:url.href,consumeCallback});
}

/** Exchange only against Google's fixed endpoint. Prove account identity
 * from Drive itself and require the exact granted scope, then deliver secrets
 * directly to an approved server-side credential sink (never a result/log).
 */
export async function finishEnrollment({clientId,clientSecret,grant,expectedEmail,storeSecrets,fetchImpl=fetch}) {
  if(!opaque(clientSecret)||!opaque(clientId)||!opaque(expectedEmail)||typeof storeSecrets!=='function'||
     !opaque(grant?.code)||!opaque(grant?.verifier)||
     !/^http:\/\/127\.0\.0\.1:\d{1,5}\/callback$/.test(grant.redirectUri))
      throw new StorageError('ENROLLMENT_CONFIG_INVALID',400);
  try {
    const body=new URLSearchParams({client_id:clientId,client_secret:clientSecret,code:grant.code,code_verifier:grant.verifier,
      redirect_uri:grant.redirectUri,grant_type:'authorization_code'});
    const response=await fetchImpl(OAUTH_TOKEN,{method:'POST',body,headers:{'Content-Type':'application/x-www-form-urlencoded'},
      redirect:'error',cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(15000)});
    if(!response.ok){await response.body?.cancel().catch(()=>{});throw new StorageError('ENROLLMENT_TOKEN_REJECTED',503);}
    const data=JSON.parse((await readLimited(response,64000)).toString());
    if(data.scope!==OPERATIONAL_SCOPE||String(data.token_type).toLowerCase()!=='bearer'||
       !opaque(data.access_token)||!opaque(data.refresh_token)) throw new StorageError('ENROLLMENT_SCOPE_OR_TOKEN_INVALID',403);
    const check=await fetchImpl(OAUTH_ABOUT,{method:'GET',headers:{Authorization:`Bearer ${data.access_token}`},
      redirect:'error',cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(15000)});
    if(!check.ok){await check.body?.cancel().catch(()=>{});throw new StorageError('ENROLLMENT_OWNER_UNVERIFIED',403);}
    const about=JSON.parse((await readLimited(check,64000)).toString());
    if(typeof about.user?.emailAddress!=='string'||about.user.emailAddress.toLowerCase()!==expectedEmail.toLowerCase()||
       typeof about.user.permissionId!=='string'||! /^[A-Za-z0-9_-]{8,200}$/.test(about.user.permissionId))
      throw new StorageError('ENROLLMENT_OWNER_MISMATCH',403);
    await storeSecrets(Object.freeze({clientId,clientSecret,refreshToken:data.refresh_token,enrolledScope:OPERATIONAL_SCOPE,
      ownerPermissionId:about.user.permissionId,expectedEmail:about.user.emailAddress}));
    return Object.freeze({state:'enrolled',scope:OPERATIONAL_SCOPE,ownerVerified:true});
  } catch(e) {
    if(e instanceof StorageError)throw e;
    throw new StorageError('ENROLLMENT_UNAVAILABLE',503);
  }
}

/** One-time owner-operated loopback, no credentials in the callback page.
 * Open the returned Google URL in a normal browser; never log callback URLs,
 * consent codes, access tokens, refresh tokens, or the client secret.
 */
export async function enrollViaLoopback({clientId,clientSecret,expectedEmail,showAuthorizationUrl,storeSecrets,fetchImpl=fetch,
  timeoutMs=300000}) {
  if(typeof showAuthorizationUrl!=='function'||typeof storeSecrets!=='function'||
     !Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>900000)throw new StorageError('ENROLLMENT_CONFIG_INVALID',400);
  let enrollment,resolveGrant,rejectGrant;
  const grantPromise=new Promise((resolve,reject)=>{resolveGrant=resolve;rejectGrant=reject;});
  const server=createServer((req,res)=>{
    const reply=(status,message)=>{res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store',
      'Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'",'X-Content-Type-Options':'nosniff'});res.end(message);};
    if(req.method!=='GET'||!enrollment)return reply(404,'Not found.');
    try {const grant=enrollment.consumeCallback(req.url,req.headers.host);reply(200,'Authorization response received. Return to the enrollment terminal.');resolveGrant(grant);}
    catch(e){reply(403,'Authorization not accepted.');if(e.code==='ENROLLMENT_CONSENT_DENIED')rejectGrant(e);}
  });
  let timer;
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const location=server.address();if(typeof location!=='object')throw new StorageError('ENROLLMENT_CONFIG_INVALID');
    const redirectUri=`http://127.0.0.1:${location.port}/callback`;
    enrollment=makeEnrollment({clientId,redirectUri,expectedEmail});
    // The URL contains only the public client ID, scope, account hint, state
    // and PKCE challenge; the verifier and client secret remain server-side.
    await showAuthorizationUrl(enrollment.authorizationUrl);
    timer=setTimeout(()=>rejectGrant(new StorageError('ENROLLMENT_TIMEOUT',408)),timeoutMs);
    return await finishEnrollment({clientId,clientSecret,grant:await grantPromise,expectedEmail,storeSecrets,fetchImpl});
  } catch(e) {if(e instanceof StorageError)throw e;throw new StorageError('ENROLLMENT_UNAVAILABLE',503);}
  finally {clearTimeout(timer);server.closeAllConnections();await new Promise(resolve=>server.close(()=>resolve()));}
}
