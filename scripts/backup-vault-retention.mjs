// Vault retention for the private runner. Runs only after a successful capture
// run. Deletes expired recovery sets so scheduled captures stay inside the
// free-plan vault, and never removes:
//  - the latest `protected_latest` usable full and database sets per project,
//  - the latest restore-verified set, pre-release sets still protected,
//  - the full set that a retained database set relies on for Storage files and
//    skipped static tables,
//  - any set whose recovery key is unknown.
// Nothing is removed until the project has restored a current-key full set,
// and a Vault set is removed only while Google Drive holds a checksum-verified copy.
import {execFileSync} from "node:child_process";
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {SOURCES,checkedDbConnection,childEnvironment} from "./backup-vault-run.mjs";
import {deleteRecoverySet} from "./backup-vault-transport.mjs";

const assert=(ok,message)=>{if(!ok)throw Error(message);};
const VAULT="ebzyhdmramgrinmoimna";
const DAY=86400000,MANILA=8*3600000;
const OK=new Set(["checksum_verified","restore_verified"]);
const MAX_PRUNE_PER_RUN=40;

const manilaWeek=t=>{const d=new Date(t+MANILA);const monday=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate())-((d.getUTCDay()+6)%7)*DAY;return monday;};
const manilaMonth=t=>{const d=new Date(t+MANILA);return d.getUTCFullYear()*12+d.getUTCMonth();};

export function validateRetention(r){
 assert(r&&["daily_days","weekly_weeks","monthly_months","protected_latest"].every(k=>Number.isSafeInteger(r[k])&&r[k]>=0)&&r.protected_latest>=1,"Invalid retention policy");
 return r;
}

// Pure decision. `sets` are registry rows that are not retired.
export function selectRetention(sets,retention,{now=new Date(),currentKey}){
 validateRetention(retention);
 assert(/^[a-f0-9]{64}$/.test(currentKey??""),"Current recovery key fingerprint required");
 const nowMs=now.getTime(),keep=new Map(),prune=[];
 const mark=(set,reason)=>{if(set){if(!keep.has(set.id))keep.set(set.id,[]);keep.get(set.id).push(reason);}};
 for(const group of Object.keys(SOURCES)){
  const rows=sets.filter(s=>s.source_group===group).map(s=>({...s,t:Date.parse(s.capture_finished_at)}));
  assert(rows.every(s=>Number.isFinite(s.t)&&["full","database"].includes(s.capture_kind)),"Invalid registry row");
  const usable=rows.filter(s=>OK.has(s.verification)&&s.recipient_key_sha256===currentKey).sort((a,b)=>b.t-a.t);
  const fulls=usable.filter(s=>s.capture_kind==="full"),dbs=usable.filter(s=>s.capture_kind==="database");
  const verifiedFull=fulls.find(s=>s.verification==="restore_verified");
  if(!verifiedFull){for(const s of rows)mark(s,"no current-key restore-verified full set");continue;}
  for(const s of rows){
   if(!s.recipient_key_sha256)mark(s,"unknown recovery key");
   else if(!OK.has(s.verification))mark(s,"unverified; review manually");
   if(s.protected_until&&Date.parse(s.protected_until)>nowMs)mark(s,"pre-release protection");
  }
  fulls.slice(0,retention.protected_latest).forEach(s=>mark(s,"latest full"));
  dbs.slice(0,retention.protected_latest).forEach(s=>mark(s,"latest database"));
  mark(usable.find(s=>s.verification==="restore_verified"),"latest restore-verified");
  mark(verifiedFull,"latest restore-verified full");
  dbs.filter(s=>s.t>=nowMs-retention.daily_days*DAY).forEach(s=>mark(s,"daily window"));
  const thisWeek=manilaWeek(nowMs),thisMonth=manilaMonth(nowMs),seenWeeks=new Set(),seenMonths=new Set();
  for(const s of fulls){
   const w=manilaWeek(s.t),m=manilaMonth(s.t);
   if(w>thisWeek-retention.weekly_weeks*7*DAY&&!seenWeeks.has(w)){seenWeeks.add(w);mark(s,"weekly window");}
   if(m>thisMonth-retention.monthly_months&&!seenMonths.has(m)){seenMonths.add(m);mark(s,"monthly window");}
  }
  // Keep bases even for database sets selected for deletion: a capped or
  // interrupted pass can leave those dependents present after the run.
  const allFulls=rows.filter(s=>s.capture_kind==="full");
  for(const s of rows.filter(s=>s.capture_kind==="database")){
   const matches=/^[a-f0-9]{64}$/.test(s.base_manifest_sha256??"")?allFulls.filter(f=>f.manifest_sha256===s.base_manifest_sha256&&f.recipient_key_sha256===s.recipient_key_sha256&&f.t<=s.t&&OK.has(f.verification)):[];
   if(matches.length===1)mark(matches[0],"exact base of database set");
   else {
    mark(s,"database dependency unresolved");
    for(const full of allFulls)mark(full,"database dependency unresolved");
   }
  }
  for(const s of rows){
   if(keep.has(s.id))continue;
   prune.push({...s,reason:s.recipient_key_sha256===currentKey?"retention":"retired_recovery_key"});
  }
 }
 prune.sort((a,b)=>a.t-b.t);
 return {keep:[...keep].map(([id,reasons])=>({id,reasons})),prune:prune.slice(0,MAX_PRUNE_PER_RUN).map(({t,...s})=>s)};
}

function vaultSql(connection,sql,write=false){
 const env=childEnvironment();env.PGPASSWORD=connection.password;
 if(!write)env.PGOPTIONS="-c default_transaction_read_only=on";
 try{return execFileSync("psql",["-X","-qAt","--no-password","--set","ON_ERROR_STOP=1","--dbname",connection.url],{env,input:sql,encoding:"utf8",stdio:["pipe","pipe","pipe"],timeout:120000}).trim();}
 catch{throw Error("Vault registry query failed");}
}
const sqlString=x=>"'"+String(x).replaceAll("'","''")+"'";

export async function driveCopies(file){
 if(!file)return new Set();
 let ledger;
 try{ledger=JSON.parse((await readFile(file,"utf8")).replace(/^\uFEFF/,""));}
 catch(e){if(e?.code==="ENOENT")return new Set();throw Error("Drive ledger unreadable; Vault retention not applied");}
 assert(ledger?.format==="branchline-drive-ledger-v1"&&ledger.sets&&typeof ledger.sets==="object","Invalid Drive ledger; Vault retention not applied");
 return new Set(Object.entries(ledger.sets).filter(([sha,s])=>/^[a-f0-9]{64}$/.test(sha)&&!s.removedAt&&s.verifiedAt&&OK.has(s.verification)).map(([sha])=>sha));
}
export const requireDriveCopy=(prune,onDrive)=>prune.filter(s=>onDrive.has(s.manifest_sha256));

export async function runRetention(planFile,{apply=false,env=process.env,now=new Date()}={}){
 assert(env.BRANCHLINE_BACKUP_ENABLE==="OWNER_APPROVED_PRIVATE_RUNNER","Retention disabled; requires approved private runner");
 const plan=JSON.parse((await readFile(planFile,"utf8")).replace(/^\uFEFF/,""));
 assert(plan.ok===true&&plan.provisional===false,"Schedule plan is unapproved or provisional; retention not applied");
 const retention=validateRetention(plan.retention);
 const currentKey=env.BRANCHLINE_BACKUP_PUBLIC_KEY_SHA256;
 const connection=checkedDbConnection(env.BRANCHLINE_BACKUP_VAULT_DB_URL,VAULT);
 assert(vaultSql(connection,"select exists(select 1 from information_schema.columns where table_schema='backup_vault' and table_name='recovery_sets' and column_name='protected_until');\n")==="t","Apply scripts/backup-vault-retention.sql before retention");
 const rows=JSON.parse(vaultSql(connection,"select coalesce(jsonb_agg(jsonb_build_object('id',id,'source_group',source_group,'capture_kind',capture_kind,'capture_finished_at',capture_finished_at,'verification',verification,'recipient_key_sha256',recipient_key_sha256,'protected_until',protected_until,'manifest_object',manifest_object,'ciphertext_bytes',ciphertext_bytes,'manifest_sha256',manifest_sha256,'base_manifest_sha256',to_jsonb(r)->>'base_manifest_sha256')),'[]'::jsonb) from backup_vault.recovery_sets r where retired_at is null;\n"));
 const decision=selectRetention(rows,retention,{now,currentKey});
 const eligible=requireDriveCopy(decision.prune,await driveCopies(env.BRANCHLINE_DRIVE_LEDGER));
 const heldUntilDriveCopy=decision.prune.length-eligible.length;
 decision.prune=eligible;
 const pruned=[];
 for(const set of decision.prune){
  const match=/^(sales|ptg|megaframe|flyer)\/([0-9]{8}T[0-9]{6}Z-[a-f0-9]{16})\/manifest\.bin$/.exec(set.manifest_object);
  assert(match&&match[1]===set.source_group,"Unexpected manifest location");
  const names=JSON.parse(vaultSql(connection,"select coalesce(jsonb_agg(substr(name,"+(match[1].length+match[2].length+3)+")),'[]'::jsonb) from storage.objects where bucket_id='branchline-recovery' and name like "+sqlString(match[1]+"/"+match[2]+"/%")+";\n"));
  if(apply){
   if(names.length)await deleteRecoverySet({source:match[1],id:match[2],names:names.includes("manifest.bin")?names:["manifest.bin",...names],serviceKey:env.BRANCHLINE_BACKUP_VAULT_STORAGE_KEY});
   vaultSql(connection,"update backup_vault.recovery_sets set retired_at=now(),retire_reason="+sqlString(set.reason)+" where id="+sqlString(set.id)+"::uuid and retired_at is null;\n",true);
  }
  pruned.push({group:set.source_group,captureKind:set.capture_kind,finished:set.capture_finished_at,reason:set.reason,vaultBytes:Number(set.ciphertext_bytes)});
 }
 const used=Number(vaultSql(connection,"select coalesce(sum((metadata->>'size')::bigint),0) from storage.objects where bucket_id='branchline-recovery';\n"));
 return {applied:apply,kept:decision.keep.length,heldUntilDriveCopy,pruned,vaultUsedBytes:used};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const [mode,planFile]=process.argv.slice(2);
  assert(["plan","apply"].includes(mode)&&planFile,"Use plan|apply <schedule-plan.json>");
  console.log(JSON.stringify(await runRetention(planFile,{apply:mode==="apply"})));
 }catch(e){console.error(e instanceof Error?e.message:"Retention failed");process.exitCode=1;}
}
