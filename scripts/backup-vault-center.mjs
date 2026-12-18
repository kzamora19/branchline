// Optional Backup Management Center reporting for the private runner.
// Disabled unless BRANCHLINE_CENTER_ENABLE=OWNER_APPROVED_CENTER_REPORTING.
// Writes metadata only (no paths, digests, keys or contents) to the Sales
// Tracker project through owner-only functions; this is a production write.
import {execFileSync} from "node:child_process";
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {SOURCES,checkedDbConnection,childEnvironment} from "./backup-vault-run.mjs";

const assert=(ok,message)=>{if(!ok)throw Error(message);};
const RUN_KINDS=["daily_database","weekly_full","pre_release","manual","restore_verification"];
const TRIGGERS=["scheduled","backup_now","operator"];
const OUTCOMES=["running","succeeded","failed","skipped_overlap"];
const DRIVE_GROUPS=new Set(Object.keys(SOURCES));
const DRIVE_FAILURES=new Set(["DRIVE_TRANSFER_FAILED","DRIVE_CAPACITY_GUARD","DRIVE_STATUS_FAILED"]);
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const iso=value=>{const d=new Date(value);assert(Number.isFinite(d.getTime()),"Invalid timestamp");return d.toISOString();};
const count=value=>{assert(Number.isSafeInteger(value)&&value>=0,"Invalid measurement");return value;};

export function failureCode(message){
 const text=String(message??"");
 if(/BitLocker/i.test(text))return "BITLOCKER_NOT_READY";
 if(/capacity/i.test(text))return "VAULT_CAPACITY_GUARD";
 if(/inventory changed|size changed|content length changed/i.test(text))return "STORAGE_CHANGED_DURING_CAPTURE";
 if(/storage download/i.test(text))return "SOURCE_STORAGE_DOWNLOAD_FAILED";
 if(/upload|read-?back|manifest/i.test(text))return "VAULT_UPLOAD_FAILED";
 if(/public key/i.test(text))return "RECOVERY_KEY_MISMATCH";
 if(/credential|connection|token/i.test(text))return "CREDENTIAL_REJECTED";
 if(/supabase failed|pg_dump failed|psql failed/i.test(text))return "EXPORT_TOOL_FAILED";
 if(/registry/i.test(text))return "VAULT_REGISTRY_FAILED";
 if(/disabled|approval|approved/i.test(text))return "RUNNER_NOT_APPROVED";
 return "CAPTURE_FAILED";
}

export function parseCenterReport(text){
 return JSON.parse(text.replace(/^\uFEFF/,""));
}

export function buildCenterReport({runId,kind,trigger,startedAt,finishedAt,outcome,groups,results=[],attempt=1,failure,requestId,vaultUsedBytes,vaultLimitBytes,retention,schedule}){
 assert(UUID.test(runId),"Invalid run id");
 assert(RUN_KINDS.includes(kind)&&TRIGGERS.includes(trigger)&&OUTCOMES.includes(outcome),"Invalid run classification");
 assert(Array.isArray(groups)&&groups.length>0&&groups.every(g=>Object.hasOwn(SOURCES,g)),"Invalid source groups");
 assert(Number.isInteger(attempt)&&attempt>=1&&attempt<=5,"Invalid attempt");
 const run={id:runId,kind,trigger,started_at:iso(startedAt),outcome,sources:[...new Set(groups)],attempt};
 if(outcome!=="running"){
  run.finished_at=iso(finishedAt??Date.now());
  run.duration_seconds=Math.max(0,Math.round((Date.parse(run.finished_at)-Date.parse(run.started_at))/1000));
  run.ciphertext_bytes=count(results.reduce((sum,r)=>sum+count(r.vaultBytes??r.ciphertextBytes??0),0));
 }
 if(outcome==="failed")run.failure_code=/^[A-Z][A-Z0-9_]{2,63}$/.test(failure??"")?failure:failureCode(failure);
 const report={run};
 // Legacy source fields describe Supabase Vault copies, not direct Drive captures.
 const verified=results.filter(r=>r.verification==="checksum_verified"&&r.backupDestination!=="google-drive"&&Object.hasOwn(SOURCES,r.group));
 if(verified.length)report.sources=verified.map(r=>({source_group:r.group,last_verified_capture_at:iso(r.finished),...(r.captureKind==="full"?{last_full_capture_at:iso(r.finished)}:{}),last_ciphertext_bytes:count(r.vaultBytes??r.ciphertextBytes),last_duration_seconds:Math.round(count(r.durationMs)/1000)}));
 if(vaultUsedBytes!==undefined&&vaultLimitBytes!==undefined)report.capacity={used_bytes:count(vaultUsedBytes),limit_bytes:count(vaultLimitBytes)};
 if(retention){
  const allowed=["daily_days","weekly_weeks","monthly_months","protected_latest"];
  assert(Object.entries(retention).every(([k,v])=>allowed.includes(k)&&Number.isSafeInteger(v)&&v>=0),"Invalid retention");
  report.retention={...retention};
 }
 if(schedule){
  assert(Array.isArray(schedule)&&schedule.every(e=>["daily_database","weekly_full","restore_verification"].includes(e.kind)),"Invalid schedule");
  report.schedule=schedule.map(e=>({kind:e.kind,next_run_at:iso(e.next_run_at)}));
 }
 if(requestId!==undefined&&requestId!==null){assert(UUID.test(requestId),"Invalid request id");report.request_id=requestId;}
 return report;
}

export function buildDriveCenterStatus(status){
 assert(status&&typeof status==="object"&&!Array.isArray(status),"Invalid Drive status");
 assert(Object.keys(status).every(key=>["updatedAt","driveUsedBytes","budgetBytes","sets","restoreVerified","latest","failure"].includes(key)),"Unexpected Drive status fields");
 const updatedAt=iso(status.updatedAt),usedBytes=count(status.driveUsedBytes),budgetBytes=count(status.budgetBytes);
 assert(budgetBytes>0&&Number.isSafeInteger(status.sets)&&status.sets>=0&&Number.isSafeInteger(status.restoreVerified)&&status.restoreVerified>=0,"Invalid Drive capacity or set count");
 assert(status.latest&&typeof status.latest==="object"&&!Array.isArray(status.latest)
  &&Object.keys(status.latest).every(group=>DRIVE_GROUPS.has(group)),"Invalid Drive project status");
 const latest=Object.fromEntries(Object.entries(status.latest).map(([source,row])=>{
  assert(row&&typeof row==="object"&&!Array.isArray(row)
   &&Object.keys(row).every(key=>["captureKind","finished","uploadedAt","bytes","restoreVerifiedAt"].includes(key))
   &&["full","database"].includes(row.captureKind),"Invalid Drive project status");
  return [source,{capture_kind:row.captureKind,finished_at:iso(row.finished),
   uploaded_at:row.uploadedAt==null?null:iso(row.uploadedAt),bytes:count(row.bytes),
   restore_verified_at:row.restoreVerifiedAt==null?null:iso(row.restoreVerifiedAt)}];
 }));
 const result={updated_at:updatedAt,used_bytes:usedBytes,budget_bytes:budgetBytes,sets:status.sets,
  restore_verified:status.restoreVerified,latest};
 if(status.failure!=null){
  const failure=status.failure;
  assert(failure&&typeof failure==="object"&&!Array.isArray(failure)
   &&Object.keys(failure).every(key=>["step","code","at"].includes(key))
   &&["sync","retention","status"].includes(failure.step)
   &&DRIVE_FAILURES.has(failure.code),"Invalid Drive failure");
  result.failure={step:failure.step,code:failure.code,at:iso(failure.at)};
 }
 return result;
}

const sqlString=x=>"'"+String(x).replaceAll("'","''")+"'";
function centerConnection(env=process.env){
 assert(env.BRANCHLINE_CENTER_ENABLE==="OWNER_APPROVED_CENTER_REPORTING","Backup Management Center reporting is disabled");
 return checkedDbConnection(env.BRANCHLINE_SOURCE_SALES_DB_URL,SOURCES.sales);
}
function centerSql(connection,sql){
 const env=childEnvironment();env.PGPASSWORD=connection.password;
 try{return execFileSync("psql",["-X","-qAt","--no-password","--set","ON_ERROR_STOP=1","--dbname",connection.url],{env,input:sql,encoding:"utf8",stdio:["pipe","pipe","pipe"],timeout:60000}).trim();}
 catch{throw Error("Backup Management Center update failed");}
}
export function claimRequest(){
 const out=centerSql(centerConnection(),"select coalesce(branchline_private.backup_runner_claim()::text,'');\n");
 if(!out)return null;
 const claimed=JSON.parse(out);
 assert(UUID.test(claimed.id)&&["manual","pre_release"].includes(claimed.kind),"Unexpected Backup Now request");
 return {id:claimed.id,kind:claimed.kind};
}
export function sendReport(report){
 centerSql(centerConnection(),"select branchline_private.backup_runner_report("+sqlString(JSON.stringify(report))+"::jsonb);\n");
}
export function sendDriveStatus(status){
 centerSql(centerConnection(),"select branchline_private.backup_runner_drive_status("+sqlString(JSON.stringify(status))+"::jsonb);\n");
}

export function buildEgressCenterStatus(input){
 assert(input&&typeof input==="object"&&!Array.isArray(input)&&Object.keys(input).length===7&&Object.keys(input).every(k=>["updated_at","mode","plan_ok","provisional","scopes","vault_projected_bytes","vault_budget_bytes"].includes(k)),"Invalid egress report");
 assert(["combined","organization"].includes(input.mode)&&typeof input.plan_ok==="boolean"&&typeof input.provisional==="boolean"&&Array.isArray(input.scopes),"Invalid egress mode");
 const names=input.mode==="combined"?["combined"]:["productionA","productionB"];
 assert(input.scopes.length===names.length&&names.every(n=>input.scopes.filter(s=>s?.name===n).length===1),"Invalid egress scope mapping");
 const scopes=input.scopes.map(s=>{
  assert(Object.keys(s).length===5&&Object.keys(s).every(k=>["name","budget_bytes","projected_bytes","logged_bytes","next_database_bytes"].includes(k))&&s.budget_bytes>0,"Invalid egress scope");
  return {name:s.name,budget_bytes:count(s.budget_bytes),projected_bytes:count(s.projected_bytes),logged_bytes:count(s.logged_bytes),next_database_bytes:count(s.next_database_bytes)};
 });
 assert(input.vault_budget_bytes>0,"Invalid vault budget");
 return {updated_at:iso(input.updated_at),mode:input.mode,plan_ok:input.plan_ok,provisional:input.provisional,scopes,vault_projected_bytes:count(input.vault_projected_bytes),vault_budget_bytes:count(input.vault_budget_bytes)};
}
export function sendEgressStatus(input){
 centerSql(centerConnection(),"select branchline_private.backup_runner_egress_status("+sqlString(JSON.stringify(buildEgressCenterStatus(input)))+"::jsonb);\n");
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  if(process.argv[2]==="claim")console.log(JSON.stringify(claimRequest()));
  else if(process.argv[2]==="report"){
   const input=parseCenterReport(await readFile(process.argv[3],"utf8"));
   sendReport(buildCenterReport(input));
  }else if(process.argv[2]==="drive-status"){
   const input=parseCenterReport(await readFile(process.argv[3],"utf8"));
   sendDriveStatus(buildDriveCenterStatus(input));
  }else if(process.argv[2]==="egress-status"){
   sendEgressStatus(parseCenterReport(await readFile(process.argv[3],"utf8")));
  }else throw Error("Use claim, report <run.json>, drive-status <status.json> or egress-status <status.json>");
 }catch(e){console.error(e instanceof Error?e.message:"Backup Management Center update failed");process.exitCode=1;}
}
