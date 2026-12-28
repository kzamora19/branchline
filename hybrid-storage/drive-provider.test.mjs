import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createDriveProvider,MAX_MULTIPART_BYTES,MAX_FILE_BYTES} from './drive-provider.mjs';

const owner='owner_permission',middle='operational_root',parent='scope_folder_a',root='my_drive_root',fileId='reserved_file_id',vault='backup_vault_id';
const bytes=Buffer.from('synthetic private file'),sha256=createHash('sha256').update(bytes).digest('hex');
function setup(opts={}) {
  const requests=[]; let stored=false,createCount=0,transient=opts.transient??0;
  const meta=(id,extra={})=>({id,mimeType:'application/vnd.google-apps.folder',trashed:false,shared:false,owners:[{permissionId:owner}],...extra});
  const files={
    [parent]:meta(parent,{parents:[middle]}),[middle]:meta(middle,{parents:[opts.rootUnderVault?vault:root]}),
    [fileId]:meta(fileId,{mimeType:'application/json',parents:[opts.wrongFileParent?vault:parent],size:String(bytes.length),sha256Checksum:sha256}),
  };
  const j=(v,status=200)=>Response.json(v,{status});
  async function fetchImpl(url,init) {
    const u=new URL(url); assert.equal(u.origin,'https://www.googleapis.com'); assert.equal(init.redirect,'error');
    assert.equal(init.headers.Authorization,'Bearer synthetic-token'); requests.push([init.method,u.pathname]);
    if(u.pathname==='/drive/v3/about')return j({user:{permissionId:opts.wrongOwner?'wrong_owner':owner}});
    if(u.pathname==='/drive/v3/files/root')return opts.rootDenied?j({},404):j({id:root});
    if(u.pathname.endsWith('/generateIds'))return j({ids:[fileId]});
    if(u.pathname==='/upload/drive/v3/files') {
      createCount++;
      assert.match(init.body.toString(),new RegExp(`"id":"${fileId}"`));
      if(stored)return j({},409);
      stored=true;
      if(opts.lostResponse)throw Error('network response lost');
      if(transient-->0)return j({},503);
      return j({id:fileId});
    }
    const match=u.pathname.match(/^\/drive\/v3\/files\/([^/]+)(\/permissions)?$/);
    assert.ok(match); const [,requested,perms]=match;
    if(perms)return j({permissions:[{id:owner,type:'user',role:'owner'},...(opts.publicFile&&requested===fileId?[{id:'public_id',type:'anyone',role:'reader'}]:[])],...(opts.paginatedPerms?{nextPageToken:'unread'}:{})});
    if(u.searchParams.get('alt')==='media')return new Response(opts.tamper?Buffer.from('x'.repeat(bytes.length)):bytes);
    return j(files[requested]??{});
  }
  const provider=createDriveProvider({getAccessToken:async()=> 'synthetic-token',ownerPermissionId:owner,operationalRootId:middle,
    scopeFolderIds:[parent],backupFolderIds:[vault],pinnedMyDriveRootId:opts.pinnedRoot,fetchImpl,delay:async()=>{}});
  return {provider,requests,count:()=>createCount};
}
const data={fileId,parentId:parent,bytes,mimeType:'application/json',sha256};
test('private upload and independent readback',async()=>{let a=setup(); assert.equal(await a.provider.allocateId(),fileId);assert.equal((await a.provider.put(data)).sha256,sha256);assert.equal(a.count(),1);});
test('lost successful response reuses exactly the same file ID',async()=>{let a=setup({lostResponse:true});await a.provider.put(data);assert.equal(a.count(),2);});
test('503 retry reconciles same preallocated ID',async()=>{let a=setup({transient:1});await a.provider.put(data);assert.equal(a.count(),2);});
test('wrong account denied before mutation',async()=>{let a=setup({wrongOwner:true});await assert.rejects(a.provider.put(data),/DRIVE_OWNER_MISMATCH/);assert.equal(a.count(),0);});
test('backup ancestor denied before mutation',async()=>{let a=setup({rootUnderVault:true});await assert.rejects(a.provider.put(data),/DRIVE_PARENT_DENIED/);assert.equal(a.count(),0);});
test('independently pinned root avoids unavailable root alias while checking ancestry',async()=>{const a=setup({rootDenied:true,pinnedRoot:root});await a.provider.put(data);assert.equal(a.count(),1);assert.ok(!a.requests.some(([,p])=>p==='/drive/v3/files/root'));});
test('pinned root cannot be a backup folder and cannot hide a backup ancestor',async()=>{assert.throws(()=>setup({pinnedRoot:vault}),/DRIVE_CONFIG_INVALID/);const a=setup({rootDenied:true,pinnedRoot:root,rootUnderVault:true});await assert.rejects(a.provider.put(data),/DRIVE_PARENT_DENIED/);assert.equal(a.count(),0);});
test('arbitrary parent rejected before network',async()=>{let a=setup();await assert.rejects(a.provider.put({...data,parentId:vault}),/DRIVE_PARENT_DENIED/);assert.equal(a.requests.length,0);});
test('wrong metadata parent blocked',async()=>{let a=setup({wrongFileParent:true});await assert.rejects(a.provider.put(data),/DRIVE_INTEGRITY_MISMATCH/);});
test('public permission blocked',async()=>{let a=setup({publicFile:true});await assert.rejects(a.provider.put(data),/DRIVE_VISIBILITY_UNVERIFIED/);});
test('unread permission page fails closed',async()=>{let a=setup({paginatedPerms:true});await assert.rejects(a.provider.put(data),/DRIVE_VISIBILITY_UNVERIFIED/);assert.equal(a.count(),0);});
test('tampered bytes blocked despite matching provider metadata',async()=>{let a=setup({tamper:true});await assert.rejects(a.provider.put(data),/DRIVE_INTEGRITY_MISMATCH/);});
test('no Google-native conversion',async()=>{let a=setup();await assert.rejects(a.provider.put({...data,mimeType:'application/vnd.google-apps.document'}),/DRIVE_INTEGRITY_INPUT/);});
test('file limit fails before any provider request',async()=>{let a=setup(),large=Buffer.alloc(MAX_FILE_BYTES+1);await assert.rejects(a.provider.put({...data,bytes:large,sha256:createHash('sha256').update(large).digest('hex')}),/FILE_LIMIT/);assert.equal(a.requests.length,0);});

function resumableSetup(opts={}) {
  const large=Buffer.alloc(MAX_MULTIPART_BYTES+17,7),hash=createHash('sha256').update(large).digest('hex');
  let offset=0,lost=false,expired=false,sessions=0,probes=0; const chunks=[];
  const j=(v,status=200)=>Response.json(v,{status});
  const folder=(id,parents)=>({id,parents,mimeType:'application/vnd.google-apps.folder',trashed:false,shared:false,owners:[{permissionId:owner}]});
  const progress=()=>new Response(null,{status:308,headers:offset?{Range:`bytes=0-${offset-1}`}:{}});
  async function fetchImpl(url,init) {
    const u=new URL(url); assert.equal(u.origin,'https://www.googleapis.com');
    if(u.pathname==='/drive/v3/about')return j({user:{permissionId:owner}});
    if(u.pathname==='/drive/v3/files/root')return j({id:root});
    if(u.pathname.endsWith('/permissions'))return j({permissions:[{id:owner,type:'user',role:'owner'}]});
    if(u.pathname===`/drive/v3/files/${parent}`)return j(folder(parent,[middle]));
    if(u.pathname===`/drive/v3/files/${middle}`)return j(folder(middle,[root]));
    if(u.pathname===`/drive/v3/files/${fileId}`)return u.searchParams.get('alt')==='media'?new Response(large):j({id:fileId,parents:[parent],mimeType:'application/json',trashed:false,shared:false,owners:[{permissionId:owner}],size:String(large.length),sha256Checksum:hash});
    assert.equal(u.pathname,'/upload/drive/v3/files');
    if(init.method==='POST'){
      sessions++;assert.equal(JSON.parse(init.body).id,fileId);offset=0;
      return new Response(null,{status:200,headers:{location:opts.badLocation?'https://example.com/upload?upload_id=evil':`https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=session${sessions}`}});
    }
    const range=init.headers['Content-Range'];
    if(range.startsWith('bytes */')){probes++;return progress();}
    const match=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(range); assert.ok(match);
    const start=Number(match[1]),end=Number(match[2])+1; chunks.push([start,end]);
    assert.equal(start,offset);assert.equal(Number(match[3]),large.length);assert.equal(init.body.length,end-start);
    if(opts.expiry&&!expired){expired=true;return j({},404);}
    offset=end;
    if(opts.lost&&!lost){lost=true;throw Error('chunk accepted; response lost');}
    return offset===large.length?j({id:fileId}):progress();
  }
  const provider=createDriveProvider({getAccessToken:async()=> 'synthetic-token',ownerPermissionId:owner,operationalRootId:middle,scopeFolderIds:[parent],backupFolderIds:[vault],fetchImpl,delay:async()=>{}});
  return {provider,data:{...data,bytes:large,sha256:hash},chunks,summary:()=>({sessions,probes})};
}
test('large upload uses resumable chunks and verifies full bytes',async()=>{const a=resumableSetup();await a.provider.put(a.data);assert.equal(a.chunks.length,2);assert.equal(a.summary().sessions,1);});
test('resumable lost chunk response probes acknowledged offset',async()=>{const a=resumableSetup({lost:true});await a.provider.put(a.data);assert.equal(a.summary().probes,1);assert.equal(a.chunks.length,2);assert.equal(a.chunks[1][0],a.chunks[0][1]);});
test('expired resumable session restarts with same file id',async()=>{const a=resumableSetup({expiry:true});await a.provider.put(a.data);assert.equal(a.summary().sessions,2);assert.equal(a.chunks[1][0],0);});
test('foreign resumable session URL fails closed',async()=>{const a=resumableSetup({badLocation:true});await assert.rejects(a.provider.put(a.data),/DRIVE_SESSION_INVALID/);assert.equal(a.chunks.length,0);});
