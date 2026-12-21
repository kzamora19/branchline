// Google Drive primary storage for already-encrypted Backup Vault sets.
// Drive only ever receives ciphertext produced on the private runner; the
// Supabase Backup Vault stays the secondary copy and recovery registry.
//  sync      upload verified local sets not yet on Drive (oldest first), check
//            size+MD5 against the local copy, record per-file SHA-256 in the ledger
//  status    usage against the budget, synced/pending counts (no network writes)
//  fetch     download one set for an isolated restore, verify every SHA-256 and
//            write a checksum handoff the existing restore tools accept
//  verified  record a successful isolated restore of a Drive copy (restore-verification.json)
//  retention remove expired Drive sets only above 80% of the budget and never a
//            latest, protected, base-of-retained or last restore-verified set
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {createReadStream,readFileSync} from "node:fs";
import {mkdir,readdir,readFile,rename,stat,writeFile} from "node:fs/promises";
import {dirname,join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {SOURCES,checkedDbConnection,childEnvironment,sanitizeDiagnostic} from "./backup-vault-run.mjs";
import {selectRetention} from "./backup-vault-retention.mjs";

const assert=(ok,message)=>{if(!ok)throw Error(message);};
const VAULT="ebzyhdmramgrinmoimna";
export const DRIVE_REMOTE="branchline-gdrive";
export const DRIVE_ROOT="Branchline Backup Vault";
export const DEFAULT_BUDGET_BYTES=10*1024**3;
export const DIRECT_DRIVE_BUDGET_BYTES=80_000_000_000;
export const DRIVE_RETENTION=Object.freeze({daily_days:14,weekly_weeks:8,monthly_months:12,protected_latest:3});
const PRUNE_ABOVE=0.8;
const SET_ID=/^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}$/,SHA=/^[a-f0-9]{64}$/;
const OK=new Set(["checksum_verified","restore_verified"]);

const hashFile=path=>new Promise((ok,fail)=>{const h=createHash("sha256");createReadStream(path).on("error",fail).on("data",d=>h.update(d)).on("end",()=>ok(h.digest("hex")));});
export function budgetBytes(env=process.env){
 const v=env.BRANCHLINE_DRIVE_BUDGET_BYTES?Number(env.BRANCHLINE_DRIVE_BUDGET_BYTES):env.BRANCHLINE_BACKUP_DESTINATION==="google-drive"?DIRECT_DRIVE_BUDGET_BYTES:DEFAULT_BUDGET_BYTES;
 assert(Number.isSafeInteger(v)&&v>=1024**3&&v<=100*1024**3,"Drive budget must be between 1 GB and 100 GB");
 return v;
}
function rcloneEnv(env){
 assert(env.RCLONE_CONFIG&&env.RCLONE_CONFIG_PASS,"Google Drive is not enrolled on this runner");
 return {...childEnvironment(env),RCLONE_CONFIG:env.RCLONE_CONFIG,RCLONE_CONFIG_PASS:env.RCLONE_CONFIG_PASS,RCLONE_ASK_PASSWORD:"false"};
}
// Opt in on the private runner only. Pin the EXISTING vault folder, not a new
// empty folder, so moving the vault does not invalidate the recovery ledger.
// Without a pin the legacy name-based route is unchanged.
export function driveCommandArgs(args,env=process.env){
 const id=env.BRANCHLINE_DRIVE_ROOT_FOLDER_ID;
 if(!id)return args;
 assert(/^[A-Za-z0-9_-]{10,200}$/.test(id),"Invalid Drive vault folder ID");
 const prefix=DRIVE_REMOTE+":"+DRIVE_ROOT;
 return [...args.map(arg=>arg===prefix?DRIVE_REMOTE+":":arg.startsWith(prefix+"/")?DRIVE_REMOTE+":"+arg.slice(prefix.length+1):arg),"--drive-root-folder-id",id];
}
// A local sidecar beside the encrypted rclone config is shared by scheduled,
// manual, retention and restore commands. Never store the actual ID in Git.
export function resolveDriveRouting(env=process.env){
 let pin;
 if(env.RCLONE_CONFIG){
  try{pin=readFileSync(join(dirname(env.RCLONE_CONFIG),"drive-root-folder-id.txt"),"utf8").replace(/^\uFEFF/,"").trim();}
  catch(e){if(e.code!=="ENOENT")throw e;}
  if(pin!==undefined)assert(/^[A-Za-z0-9_-]{10,200}$/.test(pin),"Invalid Drive vault folder ID sidecar");
 }
 if(pin&&env.BRANCHLINE_DRIVE_ROOT_FOLDER_ID)assert(pin===env.BRANCHLINE_DRIVE_ROOT_FOLDER_ID,"Conflicting Drive vault folder IDs");
 return {...env,...(pin?{BRANCHLINE_DRIVE_ROOT_FOLDER_ID:pin}:{})};
}
export function makeRclone(env=process.env){
 const routing=resolveDriveRouting(env),childEnv=rcloneEnv(env);
 return args=>{
  try{return execFileSync("rclone",driveCommandArgs(args,routing),{env:childEnv,encoding:"utf8",stdio:["ignore","pipe","pipe"],maxBuffer:32*1024*1024,timeout:60*60*1000});}
  catch(error){throw Error("Google Drive transfer failed at rclone "+args[0]+" ("+(error?.status!=null?"exit "+error.status:"did not complete")+"): "+sanitizeDiagnostic(error?.stderr));}
 };
}
const remote=(...parts)=>DRIVE_REMOTE+":"+[DRIVE_ROOT,...parts].join("/");

export async function readLedger(file){
 try{const l=JSON.parse((await readFile(file,"utf8")).replace(/^\uFEFF/,""));assert(l.format==="branchline-drive-ledger-v1"&&l.sets&&typeof l.sets==="object","Invalid Drive ledger");return l;}
 catch(e){if(e?.code==="ENOENT")return {format:"branchline-drive-ledger-v1",sets:{}};throw e;}
}
async function writeLedger(file,ledger){
 const temp=file+".tmp";await writeFile(temp,JSON.stringify(ledger,null,1),{mode:0o600});await rename(temp,file);
}

// Local encrypted sets that have a trusted registry row.
export async function localSets(outputRoot,registry){
 const byObject=new Map(registry.map(r=>[r.manifest_object,r])),sets=[];
 for(const group of Object.keys(SOURCES)){
  let ids=[];try{ids=(await readdir(join(outputRoot,group),{withFileTypes:true})).filter(d=>d.isDirectory()&&SET_ID.test(d.name)).map(d=>d.name);}catch{continue;}
  for(const id of ids){
   const row=byObject.get(group+"/"+id+"/manifest.bin");
   if(!row||!OK.has(row.verification)||!SHA.test(row.manifest_sha256||""))continue;
   sets.push({group,id,dir:join(outputRoot,group,id),row});
  }
 }
 return sets.sort((a,b)=>Date.parse(a.row.capture_finished_at)-Date.parse(b.row.capture_finished_at));
}
async function describeSet(dir){
 const names=(await readdir(dir)).filter(n=>n==="manifest.bin"||/^[0-9]{6}\.bin$/.test(n)).sort();
 assert(names.includes("manifest.bin")&&names.length>=2,"Local encrypted set is incomplete");
 const files=[];for(const name of names)files.push({name,bytes:(await stat(join(dir,name))).size,sha256:await hashFile(join(dir,name))});
 return files;
}
export function driveUsedBytes(rclone){
 const out=rclone(["size",remote(),"--json"]);
 const n=Number(JSON.parse(out).bytes);assert(Number.isSafeInteger(n)&&n>=0,"Drive usage cannot be measured");
 return n;
}

export async function syncToDrive({outputRoot,ledgerFile,registry,rclone,budget,now=()=>new Date().toISOString()}){
 const ledger=await readLedger(ledgerFile),uploaded=[],skipped=[];
 let used=driveUsedBytes(rclone);
 for(const set of await localSets(outputRoot,registry)){
  const sha=set.row.manifest_sha256,existing=ledger.sets[sha];
  // Duplicate prevention: a set already uploaded, or deliberately removed by
  // Drive retention, is never uploaded again.
  if(existing?.verifiedAt||existing?.removedAt){continue;}
  const files=await describeSet(set.dir);
  const manifest=files.find(f=>f.name==="manifest.bin");
  if(manifest.sha256!==sha){skipped.push({group:set.group,id:set.id,reason:"local copy does not match registry checksum"});continue;}
  const bytes=files.reduce((t,f)=>t+f.bytes,0);
  if(used+bytes>budget)throw Error("DRIVE_CAPACITY_GUARD: uploading "+set.group+"/"+set.id+" would exceed the Drive budget; no Drive or vault set was deleted");
  rclone(["copy",set.dir,remote(set.group,set.id),"--immutable","--retries","5","--low-level-retries","20","--retries-sleep","30s","--checkers","4","--transfers","2"]);
  rclone(["check",set.dir,remote(set.group,set.id),"--one-way"]);
  used+=bytes;
  ledger.sets[sha]={group:set.group,id:set.id,registryId:set.row.id,captureKind:set.row.capture_kind,finished:set.row.capture_finished_at,recipientKeySha256:set.row.recipient_key_sha256||null,baseManifestSha256:set.row.base_manifest_sha256||null,protectedUntil:set.row.protected_until||null,registryRetiredAt:set.row.retired_at||null,bytes,files,uploadedAt:existing?.uploadedAt||now(),verifiedAt:now(),verification:existing?.restoreVerifiedAt?"restore_verified":"checksum_verified",...(existing?.restoreVerifiedAt?{restoreVerifiedAt:existing.restoreVerifiedAt}:{})};
  await writeLedger(ledgerFile,ledger);
  uploaded.push({group:set.group,id:set.id,bytes});
 }
 // The ledger copy on Drive keeps the recovery index next to the ciphertext.
 rclone(["copyto",ledgerFile,remote("registry","drive-ledger.json")]);
 return {uploaded,skipped,driveUsedBytes:used,budgetBytes:budget};
}

// Direct-to-Drive captures have no Supabase Storage receipt. The locally
// generated manifest is the trusted identity, and every encrypted byte is
// read back from Drive before the recovery ledger is published.
export async function publishDirectDriveSet({encrypted,ledgerFile,rclone,budget,started,captureKind,recipientKeySha256,baseManifestSha256=null,protectDays,now=()=>new Date().toISOString()}){
 const {manifest,manifestSha256,dir}=encrypted;
 assert(Object.hasOwn(SOURCES,manifest.source)&&SET_ID.test(manifest.id)&&SHA.test(manifestSha256)&&manifest.keyFingerprint===recipientKeySha256,"Invalid direct Drive manifest identity");
 assert(["full","database"].includes(captureKind),"Invalid Drive capture kind");
 assert(captureKind==="full"?!baseManifestSha256:SHA.test(baseManifestSha256||""),"Invalid Drive full baseline reference");
 const ledger=await readLedger(ledgerFile);
 // An interrupted ledger commit must not overwrite an unseen remote set.
 // Existing enrollment and the existing remote recovery index are required.
 const priorRemote=JSON.parse(rclone(["cat",remote("registry","drive-ledger.json")]));
 assert(priorRemote?.format===ledger.format&&priorRemote.sets&&Object.entries(priorRemote.sets).every(([sha,row])=>ledger.sets[sha]?.id===row.id&&ledger.sets[sha]?.group===row.group&&(!row.removedAt||ledger.sets[sha]?.removedAt)),"Drive recovery ledger differs from local index; reconcile before capture");
 if(captureKind==="database"){
  const base=ledger.sets[baseManifestSha256];
  assert(base&&!base.removedAt&&base.group===manifest.source&&base.captureKind==="full"&&base.recipientKeySha256===recipientKeySha256&&OK.has(base.verification),"Drive full baseline unavailable");
 }
 const files=await describeSet(dir);
 assert(files.length===manifest.chunks.length+1&&files.find(f=>f.name==="manifest.bin")?.sha256===manifestSha256,"Local Drive manifest checksum mismatch");
 for(const chunk of manifest.chunks)assert(files.some(f=>f.name===chunk.name&&f.bytes===chunk.bytes&&f.sha256===chunk.sha256),"Local Drive chunk checksum mismatch");
 const bytes=files.reduce((t,f)=>t+f.bytes,0),used=driveUsedBytes(rclone);
 assert(!ledger.sets[manifestSha256],"Drive capture identity already exists; reconcile before retrying");
 if(used+bytes>budget)throw Error("DRIVE_CAPACITY_GUARD: encrypted backup exceeds Drive budget; no recovery sets deleted");
 // A failed or interrupted transfer leaves the encrypted local copy intact.
 rclone(["copy",dir,remote(manifest.source,manifest.id),"--immutable","--retries","5","--low-level-retries","20","--transfers","2"]);
 rclone(["check",dir,remote(manifest.source,manifest.id),"--download"]);
 const finished=now();
 const registryId=manifest.id; // opaque local recovery identifier, not a Vault SQL row
 ledger.sets[manifestSha256]={group:manifest.source,id:manifest.id,registryId,captureKind,finished,recipientKeySha256,baseManifestSha256,protectedUntil:protectDays?new Date(Date.parse(finished)+protectDays*86400000).toISOString():null,bytes,files,uploadedAt:finished,verifiedAt:finished,verification:"checksum_verified",destination:"google-drive",started};
 // Keep both ledger copies; never declare success without remote index read-back.
 const pending=ledgerFile+".direct-pending";
 await writeFile(pending,JSON.stringify(ledger,null,1),{mode:0o600,flag:"wx"});
 rclone(["copyto",pending,remote("registry","drive-ledger.json")]);
 const remoteLedger=JSON.parse(rclone(["cat",remote("registry","drive-ledger.json")]));
 assert(JSON.stringify(remoteLedger)===JSON.stringify(ledger),"Drive recovery ledger read-back mismatch");
 await rename(pending,ledgerFile);
 return {registryId,finished,ciphertextBytes:manifest.ciphertextBytes,manifestSha256,bytes};
}

export async function assertDriveBaseline({ledgerFile,manifestSha256,group,fingerprint,rclone}){
 const base=(await readLedger(ledgerFile)).sets[manifestSha256];
 assert(base&&!base.removedAt&&base.group===group&&base.captureKind==="full"&&base.recipientKeySha256===fingerprint&&OK.has(base.verification),"Drive full baseline unavailable; capture a full set first");
 // Check the remote manifest and complete expected file inventory before
 // allowing a differential capture to depend on this recovery point.
 const raw=rclone(["cat",remote(base.group,base.id,"manifest.bin")]);
 assert(createHash("sha256").update(raw).digest("hex")===manifestSha256,"Drive full baseline manifest checksum mismatch");
 const list=JSON.parse(rclone(["lsjson",remote(base.group,base.id),"--files-only"]));
 assert(Array.isArray(list)&&list.length===base.files.length&&base.files.every(f=>list.some(x=>x.Name===f.name&&x.Size===f.bytes)),"Drive full baseline file inventory mismatch");
 return base;
}

export function driveStatus(ledger,budget,used,now=()=>new Date().toISOString()){
 const live=Object.values(ledger.sets).filter(s=>!s.removedAt);
 const latest={},lastRestore={};
 for(const s of live){
  if(!latest[s.group]||Date.parse(s.finished)>Date.parse(latest[s.group].finished))latest[s.group]=s;
  if(s.restoreVerifiedAt&&(!lastRestore[s.group]||Date.parse(s.restoreVerifiedAt)>Date.parse(lastRestore[s.group].restoreVerifiedAt)))lastRestore[s.group]=s;
 }
 return {updatedAt:now(),budgetBytes:budget,driveUsedBytes:used,sets:live.length,restoreVerified:live.filter(s=>s.restoreVerifiedAt).length,
  latest:Object.fromEntries(Object.entries(latest).map(([g,s])=>[g,{captureKind:s.captureKind,finished:s.finished,uploadedAt:s.uploadedAt||null,bytes:s.bytes,restoreVerifiedAt:lastRestore[g]?.restoreVerifiedAt||null}]))};
}

export async function fetchFromDrive({ledgerFile,manifestSha256,destination,rclone}){
 assert(SHA.test(manifestSha256),"Choose a set by its manifest SHA-256");
 const set=(await readLedger(ledgerFile)).sets[manifestSha256];
 assert(set&&!set.removedAt,"That set is not on Google Drive");
 const root=resolve(destination),dir=join(root,set.group,set.id);
 await mkdir(dir,{recursive:true,mode:0o700});
 assert((await readdir(dir)).length===0,"Restore download folder must be empty");
 rclone(["copy",remote(set.group,set.id),dir,"--retries","5","--low-level-retries","20"]);
 const names=(await readdir(dir)).sort();
 assert(JSON.stringify(names)===JSON.stringify(set.files.map(f=>f.name).sort()),"Drive copy has missing or unexpected files");
 for(const f of set.files){
  assert((await stat(join(dir,f.name))).size===f.bytes&&await hashFile(join(dir,f.name))===f.sha256,"Drive copy failed SHA-256 verification: "+f.name);
 }
 const handoff={format:"branchline-backup-vault-manifest-checksums-v1",generatedAt:new Date().toISOString(),keyFingerprint:set.recipientKeySha256,origin:"google-drive",
  records:[{source:set.group,captureKind:set.captureKind,registryId:set.registryId,manifestSha256,ciphertextBytes:set.bytes,finished:set.finished}]};
 const handoffFile=join(root,"branchline-manifest-checksums-drive-"+set.group+".json");
 await writeFile(handoffFile,JSON.stringify(handoff,null,1),{mode:0o600,flag:"wx"});
 return {group:set.group,id:set.id,captureKind:set.captureKind,directory:root,handoffFile,files:set.files.length,bytes:set.bytes};
}

export async function markRestoreVerified({ledgerFile,manifestSha256,report,now=()=>new Date().toISOString(),rclone,direct=false}){
 const ledger=await readLedger(ledgerFile),set=ledger.sets[manifestSha256];
 assert(set&&!set.removedAt,"That set is not on Google Drive");
 assert(report?.manifestSha256===manifestSha256&&report?.status==="DATABASE_AUTH_STORAGE_MATCH","A passing restore-verification.json for this exact set is required");
 if(direct){
  assert(typeof rclone==="function","Drive connection required for direct ledger update");
  assert(report.source===set.group&&report.captureId===set.id&&report.databaseRestoreVerified===true&&Number.isFinite(Date.parse(report.verifiedAt||""))&&Date.parse(report.verifiedAt)<=Date.parse(now()),"Invalid restore report identity or verification time");
  const remoteLedger=JSON.parse(rclone(["cat",remote("registry","drive-ledger.json")]));
  assert(JSON.stringify(remoteLedger)===JSON.stringify(ledger),"Drive recovery ledger differs from local index; reconcile before updating restore status");
  set.restoreVerifiedAt=report.verifiedAt;set.verification="restore_verified";
  const pending=ledgerFile+".direct-pending";
  await writeFile(pending,JSON.stringify(ledger,null,1),{mode:0o600,flag:"wx"});
  rclone(["copyto",pending,remote("registry","drive-ledger.json")]);
  assert(JSON.stringify(JSON.parse(rclone(["cat",remote("registry","drive-ledger.json")])))===JSON.stringify(ledger),"Drive recovery ledger read-back mismatch");
  await rename(pending,ledgerFile);
 }else{
  set.restoreVerifiedAt=now();set.verification="restore_verified";
  await writeLedger(ledgerFile,ledger);
 }
 return {group:set.group,id:set.id,restoreVerifiedAt:set.restoreVerifiedAt};
}

export function selectDriveRetention(ledger,{budget,used,currentKey,now=new Date()}){
 if(used<=budget*PRUNE_ABOVE)return {prune:[],reason:"below "+PRUNE_ABOVE*100+"% of budget; every Drive set kept"};
 const rows=Object.entries(ledger.sets).filter(([,s])=>!s.removedAt).map(([sha,s])=>({id:sha,source_group:s.group,capture_kind:s.captureKind,capture_finished_at:s.finished,verification:s.restoreVerifiedAt?"restore_verified":s.verification,recipient_key_sha256:s.recipientKeySha256,protected_until:s.protectedUntil,manifest_sha256:sha,base_manifest_sha256:s.baseManifestSha256}));
 const decision=selectRetention(rows,DRIVE_RETENTION,{now,currentKey});
 return {prune:decision.prune.map(p=>p.id),reason:"over "+PRUNE_ABOVE*100+"% of budget"};
}
export async function applyDriveRetention({ledgerFile,rclone,budget,currentKey,now=new Date()}){
 const ledger=await readLedger(ledgerFile),used=driveUsedBytes(rclone);
 const {prune,reason}=selectDriveRetention(ledger,{budget,used,currentKey,now});
 const removed=[];
 for(const sha of prune){
  const s=ledger.sets[sha];
  rclone(["purge",remote(s.group,s.id)]);
  s.removedAt=now.toISOString();removed.push({group:s.group,id:s.id,bytes:s.bytes});
  await writeLedger(ledgerFile,ledger);
 }
 return {reason,removed,driveUsedBytes:driveUsedBytes(rclone),budgetBytes:budget};
}

function registryRows(env){
 const connection=checkedDbConnection(env.BRANCHLINE_BACKUP_VAULT_DB_URL,VAULT);
 const e=childEnvironment(env);e.PGPASSWORD=connection.password;e.PGOPTIONS="-c default_transaction_read_only=on";
 let out;
 try{out=execFileSync("psql",["-X","-qAt","--no-password","--set","ON_ERROR_STOP=1","--dbname",connection.url],{env:e,encoding:"utf8",input:"select coalesce(jsonb_agg(jsonb_build_object('id',id,'source_group',source_group,'capture_kind',capture_kind,'capture_finished_at',capture_finished_at,'manifest_object',manifest_object,'manifest_sha256',manifest_sha256,'verification',verification,'recipient_key_sha256',recipient_key_sha256,'protected_until',protected_until,'retired_at',retired_at,'base_manifest_sha256',to_jsonb(r)->>'base_manifest_sha256')),'[]'::jsonb) from backup_vault.recovery_sets r;\n",stdio:["pipe","pipe","pipe"],timeout:120000});}
 catch{throw Error("Vault registry query failed");}
 return JSON.parse(out.trim());
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const env=process.env,[mode,...rest]=process.argv.slice(2);
  assert(env.BRANCHLINE_BACKUP_ENABLE==="OWNER_APPROVED_PRIVATE_RUNNER","Drive transfers require the approved private runner");
  const ledgerFile=env.BRANCHLINE_DRIVE_LEDGER;assert(ledgerFile,"Missing Drive ledger path");
  const budget=budgetBytes(env),rclone=makeRclone(env);
  let result;
  if(mode==="sync")result=await syncToDrive({outputRoot:env.BRANCHLINE_BACKUP_OUTPUT_DIR,ledgerFile,registry:registryRows(env),rclone,budget});
  else if(mode==="status")result=driveStatus(await readLedger(ledgerFile),budget,driveUsedBytes(rclone));
  else if(mode==="fetch")result=await fetchFromDrive({ledgerFile,manifestSha256:rest[0],destination:rest[1],rclone});
  else if(mode==="verified")result=await markRestoreVerified({ledgerFile,manifestSha256:rest[0],report:JSON.parse((await readFile(rest[1],"utf8")).replace(/^\uFEFF/,"")),direct:env.BRANCHLINE_BACKUP_DESTINATION==="google-drive",rclone});
  else if(mode==="retention")result=await applyDriveRetention({ledgerFile,rclone,budget,currentKey:env.BRANCHLINE_BACKUP_PUBLIC_KEY_SHA256});
  else throw Error("Use sync|status|fetch <manifestSha256> <folder>|verified <manifestSha256> <restore-report.json>|retention");
  console.log(JSON.stringify(result));
 }catch(e){console.error(e instanceof Error?e.message:"Drive operation failed");process.exitCode=1;}
}
