import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {makeEnrollment,finishEnrollment,enrollViaLoopback} from './operational-enrollment.mjs';
import {OPERATIONAL_SCOPE} from './google-oauth-provider.mjs';

const clientId='test-client.apps.googleusercontent.com',clientSecret='synthetic-secret',
  expectedEmail='test@example.invalid',redirectUri='http://127.0.0.1:12345/callback';
const grant={code:'synthetic-code',verifier:'synthetic-verifier',redirectUri};
const tokens={scope:OPERATIONAL_SCOPE,token_type:'Bearer',access_token:'synthetic-access',refresh_token:'synthetic-refresh'};
function fixture({tokenPatch={},ownerPatch={},status=200,storeFailure=false}={}) {
  const calls=[],saved=[];
  const fetchImpl=async(url,options)=>{
    calls.push({url,options});
    if(url==='https://oauth2.googleapis.com/token')return new Response(JSON.stringify({...tokens,...tokenPatch}),{status});
    return Response.json({user:{emailAddress:expectedEmail,permissionId:'owner-test-id',...ownerPatch}});
  };
  return {calls,saved,fetchImpl,storeSecrets:async item=>{if(storeFailure)throw Error('secret sink failure');saved.push(item);}};
}
test('authorization URL uses only file scope, offline consent, selected owner and S256 PKCE',()=>{
  const result=makeEnrollment({clientId,expectedEmail,redirectUri});
  const u=new URL(result.authorizationUrl);
  assert.equal(u.origin,'https://accounts.google.com');assert.equal(u.searchParams.get('scope'),OPERATIONAL_SCOPE);
  assert.equal(u.searchParams.get('access_type'),'offline');assert.equal(u.searchParams.get('include_granted_scopes'),'false');
  assert.equal(u.searchParams.get('login_hint'),expectedEmail);assert.equal(u.searchParams.get('code_challenge_method'),'S256');
  assert.equal(u.searchParams.has('client_secret'),false);
  const g=result.consumeCallback('/callback?state='+u.searchParams.get('state')+'&code=fixture','127.0.0.1:12345');
  assert.equal(createHash('sha256').update(g.verifier).digest('base64url'),u.searchParams.get('code_challenge'));
  assert.throws(()=>result.consumeCallback('/callback?state='+u.searchParams.get('state')+'&code=fixture','127.0.0.1:12345'),{code:'ENROLLMENT_CALLBACK_DENIED'});
});
test('callback state/host/path and duplicate state or code are rejected',()=>{
  const o=makeEnrollment({clientId,expectedEmail,redirectUri}),state=new URL(o.authorizationUrl).searchParams.get('state');
  for(const [path,host] of [
    ['/callback?state=wrong&code=fixture','127.0.0.1:12345'],
    ['/callback?state='+state+'&code=fixture','external.invalid'],
    ['/wrong?state='+state+'&code=fixture','127.0.0.1:12345'],
    ['/callback?state='+state+'&state='+state+'&code=x','127.0.0.1:12345']
  ]) assert.throws(()=>o.consumeCallback(path,host),{code:'ENROLLMENT_CALLBACK_DENIED'});
  assert.throws(()=>o.consumeCallback('/callback?state='+state+'&code=x&code=y','127.0.0.1:12345'),{code:'ENROLLMENT_CONSENT_DENIED'});
});
test('non-loopback or arbitrary callback denied',()=>{
  for(const url of ['https://example.invalid/callback','http://0.0.0.0:12345/callback','http://127.0.0.1:12345/other'])
    assert.throws(()=>makeEnrollment({clientId,expectedEmail,redirectUri:url}),{code:'ENROLLMENT_CONFIG_INVALID'});
});
test('verified owner and exact scope stored only in private credential sink',async()=>{
  const f=fixture();const result=await finishEnrollment({clientId,clientSecret,grant,expectedEmail,...f});
  assert.deepEqual(result,{state:'enrolled',scope:OPERATIONAL_SCOPE,ownerVerified:true});
  assert.equal(f.saved.length,1);assert.equal(f.saved[0].refreshToken,tokens.refresh_token);assert.equal(f.saved[0].ownerPermissionId,'owner-test-id');
  assert.equal(f.saved[0].accessToken,undefined);assert.equal(f.calls[0].options.redirect,'error');
  assert.equal(f.calls[1].options.headers.Authorization,'Bearer '+tokens.access_token);
});
for(const tokenPatch of [{scope:'https://www.googleapis.com/auth/drive'},{scope:undefined},{scope:OPERATIONAL_SCOPE+' extra'},{refresh_token:undefined}])
  test('scope and refresh token restrictions: '+JSON.stringify(tokenPatch),async()=>{
    const f=fixture({tokenPatch});await assert.rejects(finishEnrollment({clientId,clientSecret,grant,expectedEmail,...f}),{code:'ENROLLMENT_SCOPE_OR_TOKEN_INVALID'});
    assert.equal(f.saved.length,0);assert.equal(f.calls.length,1);
  });
test('owner mismatch never stores credentials',async()=>{
  const f=fixture({ownerPatch:{emailAddress:'other@example.invalid'}});
  await assert.rejects(finishEnrollment({clientId,clientSecret,grant,expectedEmail,...f}),{code:'ENROLLMENT_OWNER_MISMATCH'});
  assert.equal(f.saved.length,0);
});
test('provider rejection or credential sink failure contains no secret details',async()=>{
  for(const [options,code] of [[{status:403},'ENROLLMENT_TOKEN_REJECTED'],[{storeFailure:true},'ENROLLMENT_UNAVAILABLE']]){
    const f=fixture(options);await assert.rejects(finishEnrollment({clientId,clientSecret,grant,expectedEmail,...f}),{code});
  }
});
test('loopback integration binds 127.0.0.1 and exchanges a single proof',async()=>{
  const f=fixture();
  const result=await enrollViaLoopback({clientId,clientSecret,expectedEmail,...f,timeoutMs:5000,
    showAuthorizationUrl:async url=>{
      const params=new URL(url).searchParams;
      const redirect=new URL(params.get('redirect_uri'));assert.equal(redirect.hostname,'127.0.0.1');
      redirect.searchParams.set('state',params.get('state'));redirect.searchParams.set('code','fixture');
      const res=await fetch(redirect);assert.equal(res.status,200);assert.match(await res.text(),/Return to the enrollment terminal/);
    }});
  assert.equal(result.ownerVerified,true);assert.equal(f.saved.length,1);
});
