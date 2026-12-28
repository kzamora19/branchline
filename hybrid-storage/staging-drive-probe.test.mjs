import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {APPS,runStagingProbe} from './staging-drive-probe.mjs';
import {OPERATIONAL_SCOPE} from './google-oauth-provider.mjs';

function setup(opts={}){
  const owner='test_owner_id',root='my_drive_root',expectedEmail='synthetic@example.test';
  const credential={clientId:'synthetic-client',clientSecret:'synthetic-secret',refreshToken:'synthetic-refresh',ownerPermissionId:owner,expectedEmail,enrolledScope:OPERATIONAL_SCOPE};
  const config={myDriveRootId:root,stagingRootId:'existing_staging_root',productionRootId:'production_root',backupFolderIds:['backup_vault_root'],stagingFolders:Object.fromEntries(APPS.map((a,i)=>[a,`existing_folder_${i}`]))};
  const files=new Map(), contents=new Map();let journalValue=opts.reservation??null,allocations=0,writes=0,uploads=0;
  const folder=(id,parent,extra={})=>({id,mimeType:'application/vnd.google-apps.folder',parents:[parent],trashed:false,shared:false,owners:[{permissionId:owner}],...extra});
  if(!opts.managed) {
    files.set(config.stagingRootId,folder(config.stagingRootId,root));
    for(const id of Object.values(config.stagingFolders))files.set(id,folder(id,config.stagingRootId));
  }
  if(opts.partial)files.delete(config.stagingFolders.Branchline);
  if(opts.protected)files.set(config.productionRootId,folder(config.productionRootId,root));
  const j=(value,status=200)=>Response.json(value,{status});
  async function fetchImpl(url,init){
    const u=new URL(url);assert.equal(init.redirect,'error');
    if(u.origin==='https://oauth2.googleapis.com')return j({access_token:'synthetic-token',token_type:'Bearer',expires_in:3600,scope:OPERATIONAL_SCOPE});
    assert.equal(u.origin,'https://www.googleapis.com');assert.equal(init.headers.Authorization,'Bearer synthetic-token');
    if(u.pathname==='/drive/v3/about')return j({user:{permissionId:owner,emailAddress:opts.wrongOwner?'another@example.test':expectedEmail}});
    if(u.pathname==='/drive/v3/files/root')return opts.rootDenied?j({error:{errors:[{reason:'notFound'}]}},404):j({id:opts.rootMismatch?'different_root_id':root});
    if(u.pathname.endsWith('/generateIds')){allocations++;return j({ids:Array.from({length:Number(u.searchParams.get('count'))},(_,i)=>`reserved_probe_${i}`)});}
    if(u.pathname==='/drive/v3/files'&&init.method==='POST'){
      assert.ok(journalValue,'reservation persisted before mutation');writes++;
      const f=JSON.parse(init.body);assert.ok(!files.has(f.id));
      if(f.appProperties?.branchlineStagingProbe==='root-v1')assert.equal(f.parents,undefined);
      files.set(f.id,folder(f.id,f.parents?.[0]??(opts.wrongDefaultParent?'unexpected_parent':root),{appProperties:f.appProperties}));return j({id:f.id});
    }
    if(u.pathname==='/upload/drive/v3/files'){
      assert.ok(journalValue,'reservation persisted before upload');uploads++;
      const body=init.body.toString(),parts=body.split('\r\n\r\n'),meta=JSON.parse(parts[1].split('\r\n')[0]);
      if(files.has(meta.id))return j({},409);
      const bytes=Buffer.from(parts[2].split('\r\n')[0]);contents.set(meta.id,bytes);
      files.set(meta.id,{...folder(meta.id,meta.parents[0]),mimeType:meta.mimeType,size:String(bytes.length),sha256Checksum:createHash('sha256').update(bytes).digest('hex')});
      return j({id:meta.id});
    }
    const m=u.pathname.match(/^\/drive\/v3\/files\/([^/]+)(\/permissions)?$/);assert.ok(m);
    const [,id,perms]=m;
    if(!files.has(id))return opts.quota&&id===config.productionRootId?j({error:{errors:[{reason:'rateLimitExceeded'}]}},403):j({error:{errors:[{reason:'notFound'}]}},404);
    if(perms)return j({permissions:[{id:owner,type:'user',role:'owner'},...(opts.publicFolder&&id==='reserved_probe_0'?[{id:'anyone',type:'anyone',role:'reader'}]:[])]});
    if(u.searchParams.get('alt')==='media')return new Response(opts.tamper?Buffer.alloc(contents.get(id).length,1):contents.get(id));
    return j(files.get(id));
  }
  const journal={load:async()=>journalValue,saveNew:async v=>{assert.equal(journalValue,null);journalValue=v;}};
  return {run:()=>runStagingProbe({credential,expectedEmail,config,journal,fetchImpl}),stats:()=>({allocations,writes,uploads,files:files.size})};
}
test('existing seven folders: private upload, readback and replay without new folders',async()=>{
  const a=setup(),r=await a.run();assert.equal(r.mode,'existing');assert.equal(r.fixtures.length,7);assert.equal(r.protectedRootsDenied,2);assert.equal(a.stats().uploads,14);assert.equal(a.stats().writes,0);
  await a.run();assert.equal(a.stats().allocations,1);assert.equal(a.stats().files,15);
});
test('restricted scope cannot see prepared folders: app-created tree and idempotent repeat',async()=>{
  const a=setup({managed:true}),r=await a.run();assert.equal(r.mode,'managed');assert.equal(r.applicationFoldersVerified,7);assert.equal(a.stats().writes,8);assert.equal(a.stats().files,15);
  await a.run();assert.equal(a.stats().writes,8);assert.equal(a.stats().allocations,1);assert.equal(a.stats().files,15);
});
test('accessible production root blocks all mutation',async()=>{const a=setup({protected:true});await assert.rejects(a.run(),/PROBE_PROTECTED_ROOT_ACCESSIBLE/);assert.equal(a.stats().writes+a.stats().uploads,0);});
test('partial staging access blocks provisioning',async()=>{const a=setup({partial:true});await assert.rejects(a.run(),/PROBE_PARTIAL_EXISTING_FOLDER_ACCESS/);assert.equal(a.stats().allocations,0);});
test('quota errors never count as protected-root denial',async()=>{const a=setup({quota:true});await assert.rejects(a.run(),/PROBE_PROVIDER_REQUEST_FAILED/);assert.equal(a.stats().uploads,0);});
test('wrong owner fails before mutation',async()=>{const a=setup({wrongOwner:true});await assert.rejects(a.run(),/PROBE_OWNER_MISMATCH/);assert.equal(a.stats().allocations,0);});
test('unexpected public managed root stops before child creation',async()=>{const a=setup({managed:true,publicFolder:true});await assert.rejects(a.run(),/PROBE_MANAGED_FOLDER_UNVERIFIED/);assert.equal(a.stats().writes,1);assert.equal(a.stats().uploads,0);});
test('changed bytes are not accepted as verified',async()=>{const a=setup({tamper:true});await assert.rejects(a.run(),/DRIVE_INTEGRITY_MISMATCH/);});
test('drive.file denied root alias: pinned root and default My Drive parent work',async()=>{const a=setup({managed:true,rootDenied:true}),r=await a.run();assert.equal(r.fixtures.length,7);assert.equal(r.mode,'managed');assert.equal(a.stats().writes,8);});
test('visible root conflicts with independently pinned root: no writes',async()=>{const a=setup({rootMismatch:true});await assert.rejects(a.run(),/PROBE_MY_DRIVE_ROOT_UNVERIFIED/);assert.equal(a.stats().allocations,0);});
test('default folder parent differs from independently pinned root: no child uploads',async()=>{const a=setup({managed:true,rootDenied:true,wrongDefaultParent:true});await assert.rejects(a.run(),/PROBE_MANAGED_FOLDER_UNVERIFIED/);assert.equal(a.stats().writes,1);assert.equal(a.stats().uploads,0);});
