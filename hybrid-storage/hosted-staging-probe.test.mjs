import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createHostedStagingProbe} from './hosted-staging-probe.mjs';
import {OPERATIONAL_SCOPE} from './google-oauth-provider.mjs';

function setup(opts={}){
  const now=()=>100000,expectedStagingUrl='https://abcdefghijklmnopqrst.supabase.co',key='a'.repeat(64),owner='owner_permission',email='test@example.test',root='my_drive_root',stage='staging_root_id';
  const apps=['Branchline','Sales Tracker','MegaFrame Studio','MegaFlyer Studio','MegaPost Studio','Data Desk','Branchline Workspace'];
  const config={environment:'staging',expectedEmail:email,myDriveRootId:root,rootId:stage,productionRootId:'production_root',backupFolderIds:['backup_root_id'],fixtures:[]};
  const files=new Map(),content=new Map();let requests=0;
  const folder=(id,parent)=>({id,parents:[parent],mimeType:'application/vnd.google-apps.folder',trashed:false,shared:false,owners:[{permissionId:owner}]});
  files.set(stage,folder(stage,root));
  for(let i=0;i<apps.length;i++){
    const application=apps[i],folderId=`folder_id_${i}`,fixtureId=`fixture_id_${i}`,b=Buffer.from(JSON.stringify({synthetic:true,environment:'staging',application,revision:1})),sha256=createHash('sha256').update(b).digest('hex');
    config.fixtures.push({application,folderId,fixtureId,sizeBytes:b.length,sha256});files.set(folderId,folder(folderId,stage));files.set(fixtureId,{...folder(fixtureId,folderId),mimeType:'application/json',sha256Checksum:sha256,size:String(b.length)});content.set(fixtureId,b);
  }
  if(opts.wrongHash)config.fixtures[0].sha256='0'.repeat(64);
  if(opts.protectedVisible)files.set(config.productionRootId,folder(config.productionRootId,root));
  const j=(value,status=200)=>Response.json(value,{status});
  async function fetchImpl(url,init){
    requests++;const u=new URL(url);assert.equal(init.redirect,'error');
    if(u.origin==='https://oauth2.googleapis.com'){assert.equal(init.method,'POST');return j({access_token:'synthetic-token',token_type:'Bearer',expires_in:3600,scope:OPERATIONAL_SCOPE});}
    assert.equal(u.origin,'https://www.googleapis.com');assert.equal(init.method,'GET');assert.equal(init.headers.Authorization,'Bearer synthetic-token');
    if(u.pathname==='/drive/v3/about')return j({user:{emailAddress:email,permissionId:owner}});
    const m=u.pathname.match(/^\/drive\/v3\/files\/([^/]+)(\/permissions)?$/);assert.ok(m);const [,id,p]=m;
    if(!files.has(id))return opts.quota?j({error:{errors:[{reason:'rateLimitExceeded'}]}},403):j({},404);
    if(p)return j({permissions:[{id:owner,type:'user',role:'owner'},...(opts.public&&id==='fixture_id_0'?[{id:'public',type:'anyone',role:'reader'}]:[])]});
    if(u.searchParams.get('alt')==='media')return new Response(opts.tamper?Buffer.alloc(content.get(id).length,1):content.get(id));
    return j(files.get(id));
  }
  const handler=createHostedStagingProbe({runtimeUrl:opts.wrongRuntime?'https://wrong.example':expectedStagingUrl,expectedStagingUrl,config,credential:{clientId:'synthetic-client',clientSecret:'synthetic-secret',refreshToken:'synthetic-refresh',ownerPermissionId:owner,expectedEmail:email,enrolledScope:OPERATIONAL_SCOPE},operator:{key,expiresAt:opts.expired?0:now()+120000},fetchImpl,now});
  return {handler,requests:()=>requests,req:(token=key,extra={})=>new Request(expectedStagingUrl+'/functions/v1/probe',{method:'POST',headers:{Authorization:`Bearer ${token}`},...extra})};
}
test('hosted endpoint reads seven fixed synthetic fixtures and returns only aggregate evidence',async()=>{const a=setup(),r=await a.handler(a.req());assert.equal(r.status,200);assert.deepEqual(await r.json(),{result:'HOSTED_STAGING_READBACK_PASSED',fixturesVerified:7,bytesVerified:603,protectedRootsDenied:2});});
test('gateway-normalized empty POST stream is valid but any nonzero payload is rejected',async()=>{const a=setup(),request=a.req(undefined,{body:''});assert.notEqual(request.body,null);assert.equal((await a.handler(request)).status,200);const b=setup();assert.equal((await b.handler(b.req(undefined,{body:' '}))).status,400);assert.equal(b.requests(),0);});
test('declared nonempty content fails closed even with an empty stream',async()=>{const a=setup();assert.equal((await a.handler(a.req(undefined,{body:'',headers:{Authorization:`Bearer ${'a'.repeat(64)}`,'Content-Length':'1'}}))).status,400);assert.equal(a.requests(),0);});
test('missing or wrong operator token is denied before network',async()=>{const a=setup();assert.equal((await a.handler(a.req('b'.repeat(64)))).status,401);assert.equal(a.requests(),0);});
test('expired operator is denied before network',async()=>{const a=setup({expired:true});assert.equal((await a.handler(a.req())).status,401);assert.equal(a.requests(),0);});
test('wrong project URL denied before network',async()=>{const a=setup({wrongRuntime:true});assert.equal((await a.handler(a.req())).status,401);assert.equal(a.requests(),0);});
test('arbitrary payload rejected before network',async()=>{const a=setup();assert.equal((await a.handler(a.req(undefined,{body:'{"fileId":"something"}'}))).status,400);assert.equal(a.requests(),0);});
test('non-synthetic configured hash fails closed',()=>assert.throws(()=>setup({wrongHash:true}),/HOSTED_NOT_SYNTHETIC/));
test('protected root access or quota is not a pass',async()=>{for(const opts of [{protectedVisible:true},{quota:true}]){const a=setup(opts);const r=await a.handler(a.req());assert.equal(r.status,503);assert.deepEqual(await r.json(),{error:'STAGING_READBACK_FAILED'});}});
test('tampered or public fixture fails with categorical error',async()=>{for(const opts of [{tamper:true},{public:true}]){const a=setup(opts);assert.equal((await a.handler(a.req())).status,503);}});
