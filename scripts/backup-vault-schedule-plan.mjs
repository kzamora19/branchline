// Free-plan schedule and retention planner. Input is the measured full and
// database captures; output is a plan, never an activation.
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {dirname,join} from "node:path";
import {SOURCES} from "./backup-vault-run.mjs";
import {DEFAULT_BUDGET_BYTES as DRIVE_BUDGET_BYTES,DIRECT_DRIVE_BUDGET_BYTES,DRIVE_RETENTION} from "./backup-vault-drive.mjs";

const assert=(ok,message)=>{if(!ok)throw Error(message);};
export const FREE_PLAN=Object.freeze({vaultLimitBytes:700000000,monthlyEgressBytes:5*1024**3,egressBudgetShare:0.6,capacityBudgetShare:0.8});
// Ordered from most to least protective; the first option that fits is used.
export const RETENTION_OPTIONS=Object.freeze([
 {daily_days:7,weekly_weeks:4,monthly_months:3,protected_latest:2},
 {daily_days:7,weekly_weeks:4,monthly_months:0,protected_latest:2},
 {daily_days:7,weekly_weeks:2,monthly_months:0,protected_latest:2},
 {daily_days:3,weekly_weeks:2,monthly_months:0,protected_latest:2},
 // Secondary-only Vault window: history lives on Google Drive (primary).
 {daily_days:1,weekly_weeks:0,monthly_months:0,protected_latest:2},
]);
// Retained full sets, one in-flight new set, and one protected pre-release set.
const retainedBytes=(option,fullSet,databaseSet)=>Math.ceil((Math.max(option.weekly_weeks+option.monthly_months,option.protected_latest)+2)*fullSet+(option.daily_days+1)*databaseSet);
const DAYS_PER_MONTH=31,WEEKS_PER_MONTH=5;
const LEGACY_BUDGET=FREE_PLAN.monthlyEgressBytes*FREE_PLAN.egressBudgetShare;
// Provider quota is 5 GB; use decimal 60% as a conservative per-org ceiling.
// These are backup-only estimates, NOT provider billing usage.
export const ORG_BACKUP_CAP=3000000000;
const SOURCE_ORGS=Object.freeze({productionA:Object.freeze(["sales","ptg"]),productionB:Object.freeze(["megaframe","flyer"])});
export function sourceBudgetScopes(budgets){
 if(budgets===undefined)return [{name:"combined",groups:Object.keys(SOURCES),budgetBytes:LEGACY_BUDGET}];
 assert(budgets&&typeof budgets==="object"&&!Array.isArray(budgets)&&Object.keys(budgets).length===2,"Expected both production organization backup budgets");
 return Object.entries(SOURCE_ORGS).map(([name,groups])=>{
  const budgetBytes=budgets[name];
  assert(Number.isSafeInteger(budgetBytes)&&budgetBytes>0&&budgetBytes<=ORG_BACKUP_CAP,"Invalid organization backup budget: "+name);
  return {name,groups,budgetBytes};
 });
}
// Optional local policy; absent means the existing combined guard is unchanged.
// Never silently accept invalid configuration or raise limits based on preview.
export async function readSourceBudgetPolicy(measurementFile){
 const path=join(dirname(dirname(measurementFile)),"config","source-egress-policy.json");
 let raw;try{raw=await readFile(path,"utf8");}catch(e){if(e.code==="ENOENT")return undefined;throw e;}
 const policy=JSON.parse(raw.replace(/^\uFEFF/,""));
 assert(policy?.format==="branchline-source-egress-policy-v1"&&policy.approval==="OWNER_REVIEWED_ORGANIZATION_USAGE","Unapproved organization egress policy");
 sourceBudgetScopes(policy.budgets);
 return policy.budgets;
}

export function parseMeasurements(text){
 return text.split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line.replace(/^\uFEFF/,"")));
}

function measured(results,kind){
 const rows=results.filter(r=>r.captureKind===kind&&r.verification==="checksum_verified");
 for(const r of rows)if(r.functionSourceBytes!==undefined)assert(Number.isSafeInteger(r.functionSourceBytes)&&r.functionSourceBytes>=0,"Invalid function source measurement for "+r.group);
 const groups=Object.keys(SOURCES);
 assert(groups.every(g=>rows.some(r=>r.group===g)),"A verified "+kind+" capture is required for every project before scheduling");
 const newest=list=>list.sort((a,b)=>Date.parse(b.finished)-Date.parse(a.finished))[0];
 const latest=groups.map(g=>{
  const own=rows.filter(r=>r.group===g);
  if(kind!=="database")return newest(own);
  // A daily set taken soon after its full set skips almost every table; wait at
  // least 20 hours after its base to measure a representative day of change.
  const representative=newest(own.filter(r=>Number.isSafeInteger(r.baseAgeMs)&&r.baseAgeMs>=REPRESENTATIVE_BASE_AGE_MS));
  if(representative)return {...representative,representative:true};
  const r=newest(own);
  return {...r,representative:false,databaseExportBytes:Number.isSafeInteger(r.databaseExportBytes)?r.databaseExportBytes+(r.skippedTableBytes??0):r.databaseExportBytes};
 });
 for(const r of latest)for(const k of ["vaultBytes","archiveBytes","durationMs","sourceStorageBytes","databaseExportBytes"])assert(Number.isSafeInteger(r[k])&&r[k]>=0,"Missing measurement "+k+" for "+r.group+" "+kind+"; run one capture with the current runner");
 return latest;
}
const REPRESENTATIVE_BASE_AGE_MS=20*3600000;
const sum=(rows,key)=>rows.reduce((t,r)=>t+(r[key]??0),0);
// Daily Storage change allowance: the larger of the measured delta and 10% of
// the project's Storage, so a quiet measurement day does not understate egress.
const DAILY_STORAGE_CHANGE_SHARE=0.1;

// Next local run at hour:00 Asia/Manila (UTC+08:00, no daylight saving).
export function nextManilaRun(now,hour,weekday){
 const manila=new Date(now.getTime()+8*3600000);
 const candidate=new Date(Date.UTC(manila.getUTCFullYear(),manila.getUTCMonth(),manila.getUTCDate(),hour)-8*3600000);
 let next=candidate<=now?new Date(candidate.getTime()+86400000):candidate;
 if(weekday!==undefined)while(new Date(next.getTime()+8*3600000).getUTCDay()!==weekday)next=new Date(next.getTime()+86400000);
 return next;
}
export function nextDailyExceptSunday(now){
 const next=nextManilaRun(now,1);
 return new Date(next.getTime()+8*3600000).getUTCDay()===0?new Date(next.getTime()+86400000):next;
}
export function nextMonthlyManila(now,day,hour){
 const manila=new Date(now.getTime()+8*3600000);
 let next=new Date(Date.UTC(manila.getUTCFullYear(),manila.getUTCMonth(),day,hour)-8*3600000);
 if(next<=now)next=new Date(Date.UTC(manila.getUTCFullYear(),manila.getUTCMonth()+1,day,hour)-8*3600000);
 return next;
}

export function planSchedule(results,{now=new Date(),growth=1.5,driveOnly=process.env.BRANCHLINE_BACKUP_DESTINATION==="google-drive",driveBudgetBytes=driveOnly?DIRECT_DRIVE_BUDGET_BYTES:DRIVE_BUDGET_BYTES,sourceBudgets}={}){
 assert(Array.isArray(results),"Measurements must be a list of capture results");
 const full=measured(results,"full"),database=measured(results,"database");
 const fullSet=sum(full,"vaultBytes")*growth,databaseSet=sum(database,"vaultBytes")*growth;
 // Two egress pools. Source exports and Storage downloads leave the production
 // projects (conservatively treated as one shared free-plan organization);
 // upload read-back and restore downloads leave the Back Up Account vault.
 const dailyStorage=database.reduce((t,r)=>t+Math.max(r.storageDownloadBytes??0,Math.ceil(r.sourceStorageBytes*DAILY_STORAGE_CHANGE_SHARE)),0);
 const fullSource=(sum(full,"sourceStorageBytes")+sum(full,"databaseExportBytes")+sum(full,"functionSourceBytes"))*growth;
 const databaseSource=(sum(database,"databaseExportBytes")+sum(database,"functionSourceBytes")+dailyStorage)*growth;
 const dailyRuns=DAYS_PER_MONTH-WEEKS_PER_MONTH,fullRuns=WEEKS_PER_MONTH+1; // +1 pre-release set
 const monthlySourceEgress=Math.ceil(dailyRuns*databaseSource+fullRuns*fullSource);
 const sourceOrganizations=sourceBudgetScopes(sourceBudgets).map(scope=>{
  const f=full.filter(r=>scope.groups.includes(r.group)),d=database.filter(r=>scope.groups.includes(r.group));
  const storage=d.reduce((t,r)=>t+Math.max(r.storageDownloadBytes??0,Math.ceil(r.sourceStorageBytes*DAILY_STORAGE_CHANGE_SHARE)),0);
  const projectedMonthlyBytes=Math.ceil(growth*(fullRuns*(sum(f,"sourceStorageBytes")+sum(f,"databaseExportBytes")+sum(f,"functionSourceBytes"))+dailyRuns*(sum(d,"databaseExportBytes")+sum(d,"functionSourceBytes")+storage)));
  return {...scope,projectedMonthlyBytes,withinBudget:projectedMonthlyBytes<=scope.budgetBytes};
 });
 const monthlyVaultEgress=driveOnly?0:Math.ceil(dailyRuns*databaseSet+fullRuns*fullSet+fullSet); // +1 monthly restore verification
 const reasons=[],warnings=[];
 const egressBudget=FREE_PLAN.monthlyEgressBytes*FREE_PLAN.egressBudgetShare;
 const provisional=database.some(r=>!r.representative);
 if(sourceOrganizations.some(scope=>!scope.withinBudget)){
  // Without a day-old daily set the projection assumes every table changes
  // daily. The run-time egress guard still caps actual use at the budget.
  if(provisional)warnings.push("Projected production egress exceeds the budget while daily change is not yet measured; the 30-day egress guard caps actual use and the plan is recomputed after every run");
  else reasons.push("Projected production egress exceeds the free-plan budget; reduce frequency or captured data");
 }
 if(monthlyVaultEgress>egressBudget)reasons.push("Projected vault egress exceeds the free-plan budget; reduce verification downloads");
 const capacityBudget=FREE_PLAN.vaultLimitBytes*FREE_PLAN.capacityBudgetShare;
 let retention=null,projectedVaultBytes=null;
 for(const option of RETENTION_OPTIONS){
  const bytes=retainedBytes(option,fullSet,databaseSet);
  if(bytes<=capacityBudget){retention=option;projectedVaultBytes=bytes;break;}
 }
 if(driveOnly){retention={daily_days:0,weekly_weeks:0,monthly_months:0,protected_latest:0};projectedVaultBytes=0;warnings.push("Legacy Supabase sets are preserved; no new Vault writes or automated pruning in Drive-only mode");}
 else if(!retention)reasons.push("Even the minimum retention does not fit the vault capacity budget");
 else if(retention===RETENTION_OPTIONS.at(-1))warnings.push("Supabase Vault keeps only the latest sets; older history stays on Google Drive, and a Vault set is removed only after its Drive copy is checksum-verified");
 const driveCapacityBudget=Math.floor(driveBudgetBytes*FREE_PLAN.capacityBudgetShare);
 const projectedDriveBytes=retainedBytes(DRIVE_RETENTION,fullSet,databaseSet);
 if(projectedDriveBytes>driveCapacityBudget)reasons.push("Google Drive retention does not fit 80% of the Drive budget");
 const longest=Math.max(...full.map(r=>r.durationMs));
 if(longest*4*3>6*3600000)reasons.push("Measured capture time does not fit the six-hour run limit with retries");
 return {
  ok:reasons.length===0,provisional,reasons,warnings,retention,projectedVaultBytes,capacityBudgetBytes:capacityBudget,
  driveRetention:DRIVE_RETENTION,projectedDriveBytes,driveCapacityBudgetBytes:driveCapacityBudget,
  projectedMonthlySourceEgressBytes:monthlySourceEgress,projectedMonthlyVaultEgressBytes:monthlyVaultEgress,egressBudgetBytes:sourceOrganizations.reduce((t,s)=>t+s.budgetBytes,0),vaultEgressBudgetBytes:egressBudget,sourceOrganizations,sourceEgressMode:sourceBudgets===undefined?"combined":"organization",
  measured:{fullSetBytes:sum(full,"vaultBytes"),databaseSetBytes:sum(database,"vaultBytes"),sourceStorageBytes:sum(full,"sourceStorageBytes"),fullDatabaseExportBytes:sum(full,"databaseExportBytes"),fullFunctionSourceBytes:sum(full,"functionSourceBytes"),dailyDatabaseExportBytes:sum(database,"databaseExportBytes"),dailyFunctionSourceBytes:sum(database,"functionSourceBytes"),dailyStorageAllowanceBytes:dailyStorage,longestFullCaptureMs:longest},
  schedule:[
   {kind:"daily_database",time:"01:00 Asia/Manila",days:"Monday-Saturday",next_run_at:nextDailyExceptSunday(now).toISOString()},
   {kind:"weekly_full",time:"01:00 Asia/Manila",days:"Sunday",next_run_at:nextManilaRun(now,1,0).toISOString()},
   {kind:"restore_verification",time:"10:00 Asia/Manila",days:"1st of month, owner-attended (offline key)",next_run_at:nextMonthlyManila(now,1,10).toISOString()},
  ],
 };
}

export const EGRESS_WINDOW_MS=30*86400000;
const sourceEgress=r=>(r.databaseExportBytes??0)+(r.functionSourceBytes??0)+(r.storageDownloadBytes??(r.captureKind==="full"?r.sourceStorageBytes??0:0));
// Hard cap on production egress: the trailing 30 days of measured exports and
// Storage downloads plus the expected size of the next run must stay within
// the budget. Older measurements without an export size count as the
// project's latest known export of the same kind.
export function egressGuard(results,{now=new Date(),captureKind,groups,sourceBudgets}){
 assert(["full","database"].includes(captureKind),"Choose capture kind full or database");
 assert(Array.isArray(groups)&&groups.length>0&&groups.every(g=>Object.hasOwn(SOURCES,g)),"Invalid backup groups");
 const verified=results.filter(r=>r&&r.verification==="checksum_verified"&&Object.hasOwn(SOURCES,r.group)&&Number.isFinite(Date.parse(r.finished)));
 for(const r of verified)if(r.functionSourceBytes!==undefined)assert(Number.isSafeInteger(r.functionSourceBytes)&&r.functionSourceBytes>=0,"Invalid function source measurement");
 const known=(g,kind)=>verified.filter(r=>r.group===g&&r.captureKind===kind&&Number.isSafeInteger(r.databaseExportBytes)).sort((a,b)=>Date.parse(b.finished)-Date.parse(a.finished))[0];
 const estimate=r=>{
  const latest=known(r.group,r.captureKind),fullLatest=known(r.group,"full");
  return sourceEgress({
   ...r,
   databaseExportBytes:Number.isSafeInteger(r.databaseExportBytes)?r.databaseExportBytes:latest?.databaseExportBytes??r.archiveBytes*8,
   functionSourceBytes:Number.isSafeInteger(r.functionSourceBytes)?r.functionSourceBytes:latest?.functionSourceBytes??fullLatest?.functionSourceBytes??0
  });
 };
 const trailing=verified.filter(r=>now-Date.parse(r.finished)<EGRESS_WINDOW_MS&&Date.parse(r.finished)<=now.getTime());
 const usedBytes=trailing.reduce((t,r)=>t+estimate(r),0);
 const nextForGroup=g=>{
  const last=known(g,captureKind)??known(g,"full");
  if(!last){assert(sourceBudgets===undefined,"Missing backup measurement for "+g);return 0;}
  const storage=captureKind==="full"?last.sourceStorageBytes??0:Math.max(last.storageDownloadBytes??0,Math.ceil((last.sourceStorageBytes??0)*DAILY_STORAGE_CHANGE_SHARE));
  // A database set re-exports every skipped table that changed, so the latest
  // complete export bounds it even when older rows lack skippedTableBytes.
  const database=captureKind==="full"?last.databaseExportBytes:Math.max(last.databaseExportBytes+(last.skippedTableBytes??0),known(g,"full")?.databaseExportBytes??0);
  const functionBytes=last.functionSourceBytes??known(g,"full")?.functionSourceBytes??0;
  return database+functionBytes+storage;
 };
 const nextBytes=groups.reduce((t,g)=>t+nextForGroup(g),0);
 const sourceOrganizations=sourceBudgetScopes(sourceBudgets).map(scope=>{
  const selected=groups.filter(g=>scope.groups.includes(g));
  const usedBytes=trailing.filter(r=>scope.groups.includes(r.group)).reduce((t,r)=>t+estimate(r),0);
  const nextBytes=selected.reduce((t,g)=>t+nextForGroup(g),0);
  return {...scope,usedBytes,nextBytes,allowed:!selected.length||usedBytes+nextBytes<=scope.budgetBytes};
 });
 const budgetBytes=sourceOrganizations.reduce((t,s)=>t+s.budgetBytes,0);
 return {allowed:sourceOrganizations.every(s=>s.allowed),usedBytes,nextBytes,budgetBytes,...(sourceBudgets===undefined?{}:{sourceOrganizations})};
}

// Metadata only: logged successful backup transfers, not provider billing usage.
export function buildEgressSnapshot(rows,{now=new Date(),sourceBudgets}={}){
 const plan=planSchedule(rows,{now,sourceBudgets});
 const guard=egressGuard(rows,{now,captureKind:"database",groups:Object.keys(SOURCES),sourceBudgets});
 const scopes=guard.sourceOrganizations??[{name:"combined",usedBytes:guard.usedBytes,nextBytes:guard.nextBytes}];
 return {updated_at:now.toISOString(),mode:plan.sourceEgressMode,plan_ok:plan.ok,provisional:plan.provisional,
  scopes:plan.sourceOrganizations.map(s=>{
   const g=scopes.find(g=>g.name===s.name);
   return {name:s.name,budget_bytes:s.budgetBytes,projected_bytes:s.projectedMonthlyBytes,logged_bytes:g.usedBytes,next_database_bytes:g.nextBytes};
  }),vault_projected_bytes:plan.projectedMonthlyVaultEgressBytes,vault_budget_bytes:plan.vaultEgressBudgetBytes};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  if(process.argv[2]==="guard"){
   const file=process.argv[3];
   const guard=egressGuard(parseMeasurements(await readFile(file,"utf8")),{captureKind:process.argv[4],groups:String(process.argv[5]||"").split(","),sourceBudgets:await readSourceBudgetPolicy(file)});
   console.log(JSON.stringify(guard));
   if(!guard.allowed)process.exitCode=4;
  }else if(process.argv[2]==="center-egress"){
   const file=process.argv[3],rows=parseMeasurements(await readFile(file,"utf8")),sourceBudgets=await readSourceBudgetPolicy(file),now=new Date();
   console.log(JSON.stringify(buildEgressSnapshot(rows,{now,sourceBudgets})));
  }else if(process.argv[2]==="org-preview"){
   const lines=parseMeasurements(await readFile(process.argv[3],"utf8"));
   const budgets={productionA:ORG_BACKUP_CAP,productionB:ORG_BACKUP_CAP};
   console.log(JSON.stringify({previewOnly:true,plan:planSchedule(lines,{sourceBudgets:budgets}),nextFull:egressGuard(lines,{captureKind:"full",groups:Object.keys(SOURCES),sourceBudgets:budgets}),nextDatabase:egressGuard(lines,{captureKind:"database",groups:Object.keys(SOURCES),sourceBudgets:budgets})},null,1));
  }else{
   const file=process.argv[2],lines=parseMeasurements(await readFile(file,"utf8"));
   console.log(JSON.stringify(planSchedule(lines,{sourceBudgets:await readSourceBudgetPolicy(file)}),null,1));
  }
 }catch(e){console.error(e instanceof Error?e.message:"Planning failed");process.exitCode=1;}
}
