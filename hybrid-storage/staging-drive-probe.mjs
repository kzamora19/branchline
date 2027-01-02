import {createHash} from 'node:crypto';
import {createDriveProvider,readLimited,StorageError} from './drive-provider.mjs';
import {createOperationalTokenProvider,OPERATIONAL_SCOPE} from './google-oauth-provider.mjs';

const API='https://www.googleapis.com';
const FOLDER='application/vnd.google-apps.folder';
export const APPS=Object.freeze(['Branchline','Sales Tracker','MegaFrame Studio','MegaFlyer Studio','MegaPost Studio','Data Desk','Branchline Workspace']);
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{8,200}$/.test(x);
const stop=code=>{throw new StorageError(code,503);};
const allUnique=xs=>new Set(xs).size===xs.length;

/** Live synthetic staging-only probe. The caller supplies private, pinned folder
 * IDs and an exclusive, persistent reservation journal. No production content,
 * permissions changes, deletions, or broad-scope credentials are used. */
export async function runStagingProbe({credential,expectedEmail,config,journal,fetchImpl=fetch}) {
  if(credential?.enrolledScope!==OPERATIONAL_SCOPE||!validId(credential.ownerPermissionId)||
     typeof credential.expectedEmail!=='string'||credential.expectedEmail.toLowerCase()!==expectedEmail.toLowerCase())stop('PROBE_CREDENTIAL_MISMATCH');
  if(!config||!validId(config.myDriveRootId)||!validId(config.stagingRootId)||!validId(config.productionRootId)||
     !Array.isArray(config.backupFolderIds)||!config.backupFolderIds.length||
     !config.backupFolderIds.every(validId)||!config.stagingFolders||
     Object.keys(config.stagingFolders).length!==APPS.length||!APPS.every(a=>validId(config.stagingFolders[a]))||
     !allUnique([config.myDriveRootId,config.stagingRootId,config.productionRootId,...config.backupFolderIds,...APPS.map(a=>config.stagingFolders[a])])||
     typeof journal?.load!=='function'||typeof journal?.saveNew!=='function')stop('PROBE_CONFIG_INVALID');
  const excluded=[config.productionRootId,...config.backupFolderIds];
  const tokenProvider=createOperationalTokenProvider({...credential,fetchImpl});
  async function request(path,{method='GET',body}={}) {
    const accessToken=await tokenProvider.getAccessToken();
    let response;
    try {response=await fetchImpl(API+path,{method,body:body===undefined?undefined:JSON.stringify(body),headers:{Authorization:`Bearer ${accessToken}`,...(body===undefined?{}:{'Content-Type':'application/json'})},redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(15000)});}
    catch{stop('PROBE_NETWORK_UNAVAILABLE');}
    const data=JSON.parse((await readLimited(response,256000)).toString());
    if(response.ok)return {data,denied:false};
    const reasons=data?.error?.errors?.map(x=>x.reason)??[];
    if(response.status===404||(response.status===403&&reasons.some(r=>['appNotAuthorizedToFile','insufficientFilePermissions'].includes(r))))return {denied:true};
    stop('PROBE_PROVIDER_REQUEST_FAILED');
  }
  const owner=await request('/drive/v3/about?fields=user(emailAddress,permissionId)');
  if(owner.denied||owner.data.user?.permissionId!==credential.ownerPermissionId||owner.data.user?.emailAddress?.toLowerCase()!==expectedEmail.toLowerCase())stop('PROBE_OWNER_MISMATCH');
  const metadata=async id=>request(`/drive/v3/files/${id}?fields=id,mimeType,parents,trashed,shared,owners(permissionId),appProperties`);
  // Demonstrate credential-level isolation using only metadata on pre-pinned IDs.
  // 401, network failures and rate limits are not counted as a security pass.
  for(const id of excluded)if(!(await metadata(id)).denied)stop('PROBE_PROTECTED_ROOT_ACCESSIBLE');
  const myRoot=await request('/drive/v3/files/root?fields=id');
  // The owner's root is verified independently via the authorized connector
  // and pinned in private runtime configuration. Under drive.file the root
  // alias can be unavailable; do not widen OAuth or infer a root from a file.
  if(!myRoot.denied&&myRoot.data.id!==config.myDriveRootId)stop('PROBE_MY_DRIVE_ROOT_UNVERIFIED');
  const myDriveRootId=config.myDriveRootId;
  const original=[config.stagingRootId,...APPS.map(a=>config.stagingFolders[a])];
  const visible=[];
  for(const id of original)visible.push(!(await metadata(id)).denied);
  if(visible.some(Boolean)&&!visible.every(Boolean))stop('PROBE_PARTIAL_EXISTING_FOLDER_ACCESS');
  const managed=!visible.every(Boolean); // Required for drive.file when another client created the prepared folders.
  const size=managed?15:7; // managed root + 7 app folders + 7 fixtures
  const old=await journal.load();
  let reservation=old;
  if(!reservation){
    const ids=await request(`/drive/v3/files/generateIds?count=${size}&space=drive&type=files`);
    if(ids.denied||!Array.isArray(ids.data.ids)||ids.data.ids.length!==size)stop('PROBE_RESERVATION_FAILED');
    reservation={version:1,mode:managed?'managed':'existing',ids:ids.data.ids};
  }
  if(reservation.version!==1||reservation.mode!==(managed?'managed':'existing')||!Array.isArray(reservation.ids)||reservation.ids.length!==size||
     !reservation.ids.every(validId)||!allUnique([...reservation.ids,...original,...excluded,myDriveRootId]))stop('PROBE_RESERVATION_INVALID');
  if(!old)await journal.saveNew(reservation); // Persist all IDs before any write; retry same IDs, never allocate duplicates.
  const rootId=managed?reservation.ids[0]:config.stagingRootId;
  const folders=managed?APPS.map((_,i)=>reservation.ids[i+1]):APPS.map(a=>config.stagingFolders[a]);
  const fixtureIds=reservation.ids.slice(-7);
  async function ensureFolder(id,name,parent,key){
    const prior=await metadata(id);
    if(prior.denied){
      // Omit parents for a new top-level folder; Google defaults to My Drive.
      // The observed parent must still match the independently pinned ID.
      const result=await request('/drive/v3/files?fields=id',{method:'POST',body:{id,name,mimeType:FOLDER,...(key==='root-v1'?{}:{parents:[parent]}),appProperties:{branchlineStagingProbe:key}}});
      if(result.denied||result.data.id!==id)stop('PROBE_FOLDER_CREATE_FAILED');
    }
    const found=await metadata(id),f=found.data;
    if(found.denied||f.id!==id||f.mimeType!==FOLDER||f.trashed!==false||f.shared!==false||
      f.owners?.length!==1||f.owners[0].permissionId!==credential.ownerPermissionId||
      f.parents?.length!==1||f.parents[0]!==parent||f.appProperties?.branchlineStagingProbe!==key)stop('PROBE_MANAGED_FOLDER_UNVERIFIED');
    const perms=await request(`/drive/v3/files/${id}/permissions?fields=nextPageToken,permissions(id,type,role,deleted)&pageSize=100`);
    const p=perms.data?.permissions;
    if(perms.denied||perms.data.nextPageToken||p?.length!==1||p[0].id!==credential.ownerPermissionId||p[0].type!=='user'||p[0].role!=='owner'||p[0].deleted===true)stop('PROBE_MANAGED_FOLDER_UNVERIFIED');
  }
  if(managed){
    await ensureFolder(rootId,'Branchline Staging - App Managed',myDriveRootId,'root-v1');
    for(let i=0;i<APPS.length;i++)await ensureFolder(folders[i],APPS[i],rootId,`app-${i}-v1`);
  }
  const drive=createDriveProvider({getAccessToken:tokenProvider.getAccessToken,ownerPermissionId:credential.ownerPermissionId,operationalRootId:rootId,scopeFolderIds:folders,backupFolderIds:excluded,pinnedMyDriveRootId:myDriveRootId,fetchImpl});
  for(const folder of folders)await drive.verifyFolder(folder);
  const report=[];
  for(let i=0;i<APPS.length;i++){
    const bytes=Buffer.from(JSON.stringify({synthetic:true,environment:'staging',application:APPS[i],revision:1}));
    const sha256=createHash('sha256').update(bytes).digest('hex');
    const item={fileId:fixtureIds[i],parentId:folders[i],bytes,mimeType:'application/json',sha256};
    // createDriveProvider verifies the actual byte download and permission set.
    await drive.put(item);
    const reread=await drive.read({...item,sizeBytes:bytes.length});
    if(!reread.equals(bytes))stop('PROBE_READBACK_MISMATCH');
    // Successful replay of the exact ID checks idempotency, not just metadata.
    await drive.put(item);
    report.push({application:APPS[i],folderId:folders[i],fixtureId:fixtureIds[i],sizeBytes:bytes.length,sha256,uploadVerified:true,readbackVerified:true,replayVerified:true});
  }
  return {environment:'staging',mode:reservation.mode,rootId,protectedRootsDenied:excluded.length,applicationFoldersVerified:folders.length,fixtures:report};
}
