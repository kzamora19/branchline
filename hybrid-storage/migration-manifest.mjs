import {MAX_FILE_BYTES,StorageError} from './drive-provider.mjs';

const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const safe=(x,n)=>typeof x==='string'&&x.length>0&&x.length<=n&&!/[\x00-\x1f\x7f]/.test(x);
const path=(x,n)=>safe(x,n)&&!x.includes('\\')&&x.split('/').every(p=>p&&p!=='.'&&p!=='..');
const ref=x=>typeof x==='string'&&/^[a-z0-9]{20}$/.test(x);
const rev=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const driveId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{8,200}$/.test(x);
const bytes=x=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=MAX_FILE_BYTES;
const mime=x=>safe(x,128)&&/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(x)&&!x.startsWith('application/vnd.google-apps.');
const policy=Object.freeze({
  'ptg-branding':{app:'branchline',scopeType:'company',visibility:'legacy-public-branding'},
  'flyer-product-photos':{app:'megaflyer',scopeType:'company',visibility:'legacy-product-photo-access'},
  'flyer-shared-assets':{app:'megaflyer',scopeType:'company',visibility:'legacy-shared-asset-access'},
  'flyer-studio-private':{app:'megaflyer',scopeType:'owner',visibility:'legacy-owner-only'}
});
const invalid=()=>new StorageError('MIGRATION_MANIFEST_INVALID',503);
const address=e=>JSON.stringify([e.sourceRealm,e.bucket,e.key,e.revision]);
const physical=e=>JSON.stringify([e.projectRef,e.bucket,e.key,e.versionId]);

/** Server-only manifest built from actual, reviewed source references, not
 * names, URL prefixes, bucket guesses or client-provided scope IDs. A shared
 * bucket is never by itself evidence of uniform application visibility.
 * verifyReference must recheck the exact authoritative resource and its
 * current legacy visibility; verifyScope must read the actual registry scope.
 * Copy permission is NOT authorization to publish a reference or change ACLs.
 */
export function createMigrationManifest({entries,verifyReference,verifyScope,operationalRootId,protectedRootIds,enabled=false}={}){
  if(!Array.isArray(entries)||entries.length>10_000||typeof verifyReference!=='function'||typeof verifyScope!=='function'||
     !driveId(operationalRootId)||!Array.isArray(protectedRootIds)||!protectedRootIds.length||!protectedRootIds.every(driveId)||protectedRootIds.includes(operationalRootId))throw invalid();
  const byPlan=new Map(),bySource=new Map(),byScope=new Map(),folderOwner=new Map(),targetKeys=new Set(),realms=new Map();
  for(const item of entries){
    const e=Object.freeze({...item});const p=Object.hasOwn(policy,e.bucket)?policy[e.bucket]:null;
    if(!p||!ref(e.projectRef)||!safe(e.sourceRealm,128)||!path(e.key,1024)||!uuid(e.versionId)||!rev(e.revision)||!bytes(e.sizeBytes)||!mime(e.mimeType)||
      !uuid(e.scopeId)||e.app!==p.app||e.scopeType!==p.scopeType||e.visibility!==p.visibility||!safe(e.authorityRealm,128)||!safe(e.subjectKey,128)||
      (e.scopeType==='owner'&&!uuid(e.subjectKey))||!path(e.targetKey,512)||!driveId(e.parentId)||e.parentId===operationalRootId||protectedRootIds.includes(e.parentId)||
      !safe(e.referenceId,128)||e.reviewed!==true||e.uniformVisibility!==true)throw invalid();
    const src=physical(e),plan=address(e),target=JSON.stringify([e.scopeId,e.targetKey]);
    if(bySource.has(src)||byPlan.has(plan)||targetKeys.has(target)||
      (realms.has(e.sourceRealm)&&realms.get(e.sourceRealm)!==e.projectRef)||
      (folderOwner.has(e.parentId)&&folderOwner.get(e.parentId)!==e.scopeId))throw invalid();
    const scopeIdentity=JSON.stringify([e.app,e.authorityRealm,e.scopeType,e.subjectKey,e.visibility,e.parentId]);
    if(byScope.has(e.scopeId)&&byScope.get(e.scopeId).scopeIdentity!==scopeIdentity)throw invalid();
    byScope.set(e.scopeId,{entry:e,scopeIdentity});folderOwner.set(e.parentId,e.scopeId);targetKeys.add(target);realms.set(e.sourceRealm,e.projectRef);byPlan.set(plan,e);bySource.set(src,e);
  }
  async function validateScope(e){
    if(enabled!==true||!e)return false;
    const s=await verifyScope(e.scopeId);
    return !!s&&s.id===e.scopeId&&s.app===e.app&&s.realm===e.authorityRealm&&s.scopeType===e.scopeType&&s.subjectKey===e.subjectKey&&s.uniformVisibility===true;
  }
  async function validate(e){
    return await validateScope(e)&&await verifyReference(e)===true;
  }
  return Object.freeze({
    async authorizePlan(plan){
      if(!plan||enabled!==true)return false;
      const e=byPlan.get(address(plan));
      return !!e&&plan.scopeId===e.scopeId&&String(plan.sizeBytes)===String(e.sizeBytes)&&plan.mimeType===e.mimeType&&plan.targetKey===e.targetKey&&await validate(e);
    },
    async authorizeSource(source){
      if(!source||enabled!==true)return false;
      const e=bySource.get(physical(source));
      return !!e&&source.maxBytes===e.sizeBytes&&await validate(e);
    },
    async parentForScope(scopeId){
      const e=byScope.get(scopeId)?.entry;
      return await validateScope(e)?e.parentId:null;
    }
  });
}

