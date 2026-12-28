import test from 'node:test';
import assert from 'node:assert/strict';
import {createOperationalTokenProvider,OPERATIONAL_SCOPE} from './google-oauth-provider.mjs';

const config={clientId:'synthetic-client',clientSecret:'synthetic-secret',refreshToken:'synthetic-refresh',enrolledScope:OPERATIONAL_SCOPE};
test('refreshes once for concurrent requests and caches until expiry',async()=>{let calls=0,clock=0;
  const p=createOperationalTokenProvider({...config,now:()=>clock,fetchImpl:async(url,req)=>{calls++;assert.equal(url,'https://oauth2.googleapis.com/token');assert.equal(req.redirect,'error');assert.equal(req.body.get('grant_type'),'refresh_token');return Response.json({access_token:`token-${calls}`,expires_in:3600,token_type:'Bearer',scope:OPERATIONAL_SCOPE});}});
  assert.deepEqual(await Promise.all([p.getAccessToken(),p.getAccessToken(),p.getAccessToken()]),['token-1','token-1','token-1']);assert.equal(calls,1);clock=3_600_000;assert.equal(await p.getAccessToken(),'token-2');});
test('broad or unspecified enrollment scope rejected',()=>{for(const enrolledScope of ['https://www.googleapis.com/auth/drive',undefined])assert.throws(()=>createOperationalTokenProvider({...config,enrolledScope}),/OAUTH_CONFIG_INVALID/);});
test('returned broader scope refused',async()=>{let p=createOperationalTokenProvider({...config,fetchImpl:async()=>Response.json({access_token:'token',expires_in:3600,token_type:'Bearer',scope:'https://www.googleapis.com/auth/drive'})});await assert.rejects(p.getAccessToken(),/OAUTH_SCOPE_MISMATCH/);});
test('failed refresh never returns provider error containing secrets',async()=>{let p=createOperationalTokenProvider({...config,fetchImpl:async()=>Response.json({error:'synthetic-secret'}, {status:400})});await assert.rejects(p.getAccessToken(),e=>e.message==='OAUTH_REFRESH_FAILED'&&!String(e).includes('synthetic-secret'));});
test('invalid token and expiration fail closed',async()=>{for(const data of [{access_token:'bad\nheader',expires_in:3600,token_type:'Bearer'},{access_token:'token',expires_in:0,token_type:'Bearer'}]){let p=createOperationalTokenProvider({...config,fetchImpl:async()=>Response.json(data)});await assert.rejects(p.getAccessToken(),/OAUTH_RESPONSE_INVALID/);}});
