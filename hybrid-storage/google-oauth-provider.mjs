import {StorageError,readLimited} from './drive-provider.mjs';

export const OPERATIONAL_SCOPE='https://www.googleapis.com/auth/drive.file';
/** Server-side refresh-token adapter. Construct from a dedicated enrollment via
 * the backend secret store, never environment variables embedded in a client.
 * Tokens are cached in memory only and never returned to an application route.
 */
export function createOperationalTokenProvider({clientId,clientSecret,refreshToken,
  enrolledScope,fetchImpl=fetch,now=Date.now}={}) {
  if(typeof clientId!=='string'||!clientId||typeof clientSecret!=='string'||!clientSecret||
     typeof refreshToken!=='string'||!refreshToken||enrolledScope!==OPERATIONAL_SCOPE)
    throw new StorageError('OAUTH_CONFIG_INVALID',503);
  let cached=null,inFlight=null;
  async function refresh() {
    try {
      const form=new URLSearchParams({client_id:clientId,client_secret:clientSecret,refresh_token:refreshToken,grant_type:'refresh_token'});
      const response=await fetchImpl('https://oauth2.googleapis.com/token',{method:'POST',
        body:form,headers:{'Content-Type':'application/x-www-form-urlencoded'},redirect:'error',cache:'no-store',
        credentials:'omit',signal:AbortSignal.timeout(10_000)});
      if(!response.ok){await response.body?.cancel().catch(()=>{});throw new StorageError('OAUTH_REFRESH_FAILED',503,response.status===429||response.status>=500);}
      const data=JSON.parse((await readLimited(response,64_000)).toString());
      // Google may omit scope on refresh; require separately verified enrollment
      // scope above and reject any differing scope explicitly returned here.
      if(data.scope!==undefined&&data.scope!==OPERATIONAL_SCOPE)throw new StorageError('OAUTH_SCOPE_MISMATCH',503);
      if(typeof data.access_token!=='string'||!data.access_token||/[\r\n]/.test(data.access_token)||
         String(data.token_type).toLowerCase()!=='bearer'||!Number.isSafeInteger(data.expires_in)||data.expires_in<=60||data.expires_in>86400)
        throw new StorageError('OAUTH_RESPONSE_INVALID',503);
      cached={token:data.access_token,expiry:now()+data.expires_in*1000-60_000};
      return cached.token;
    } catch(e) {
      cached=null;
      // Do not propagate response bodies, refresh credentials, or network URLs.
      if(e instanceof StorageError)throw e;
      throw new StorageError('OAUTH_REFRESH_UNAVAILABLE',503,true);
    }
  }
  const getAccessToken=async()=>{
    if(cached&&cached.expiry>now())return cached.token;
    if(!inFlight)inFlight=refresh().finally(()=>{inFlight=null;});
    return inFlight;
  };
  return Object.freeze({getAccessToken});
}
