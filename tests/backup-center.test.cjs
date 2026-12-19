const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizeBackupCenter } = require("../backup-center.js");

const iso = date => new Date(date).toISOString();
const verified = group => ({ source_group: group, status: "VERIFIED_WITHIN_POLICY", last_verified_capture_at: iso("2026-12-02T17:00:00Z"), last_restore_verified_at: iso("2026-11-20T00:00:00Z"), last_ciphertext_bytes: 5 * 1048576, last_duration_seconds: 125 });
const format = date => date.toISOString();

test("healthy only when every project is verified within policy and the latest run did not fail", () => {
  const healthy = summarizeBackupCenter({ sources: ["sales", "ptg", "megaframe", "flyer"].map(verified), runs: [{ kind: "daily_database", outcome: "succeeded", started_at: iso("2026-12-02T17:00:00Z") }, { kind: "daily_database", outcome: "failed", failure_code: "VAULT_UPLOAD_FAILED", started_at: iso("2026-12-01T17:00:00Z") }] }, format);
  assert.equal(healthy.healthSignal, "verified");
  assert.equal(healthy.sources[0].size, "5.0 MiB");
  assert.equal(healthy.sources[0].duration, "2 min");
  assert.equal(healthy.failures.length, 1);
  const latestFailed = summarizeBackupCenter({ sources: ["sales", "ptg", "megaframe", "flyer"].map(verified), runs: [{ kind: "daily_database", outcome: "failed", failure_code: "BITLOCKER_NOT_READY" }] }, format);
  assert.equal(latestFailed.healthSignal, "partial");
  const restoreMissing = summarizeBackupCenter({ sources: [{ ...verified("sales"), status: "RESTORE_NOT_VERIFIED" }, { source_group: "ptg", status: "NO_BACKUP" }] }, format);
  assert.equal(restoreMissing.healthSignal, "partial");
  assert.equal(restoreMissing.sources[1].lastCapture, "Never");
  const databaseOnly = summarizeBackupCenter({ sources: [{ ...verified("sales"), status: "NO_FULL_BACKUP", last_full_capture_at: null }] }, format);
  assert.equal(databaseOnly.healthSignal, "partial");
  assert.equal(databaseOnly.sources[0].lastFullCapture, "Never");
  assert.match(databaseOnly.sources[0].status, /no complete set/);
  assert.equal(summarizeBackupCenter({ sources: [{ source_group: "sales", status: "NO_BACKUP" }] }, format).healthSignal, "unavailable");
  assert.equal(summarizeBackupCenter(null, format).healthSignal, "unavailable");
});

test("unexpected fields and free-text failures never reach the interface", () => {
  const summary = summarizeBackupCenter({
    sources: [{ ...verified("sales"), manifest_object: "backups/sales/secret.manifest", manifest_sha256: "a".repeat(64) }],
    runs: [{ kind: "manual", outcome: "failed", failure_code: "password=hunter2 at postgres://x" }, { kind: "manual", outcome: "failed", failure_code: "PG_DUMP_FAILED" }],
    request: { state: "claimed", reason: "private reason" },
  }, format);
  const text = JSON.stringify(summary);
  for (const secret of ["backups/sales", "aaaaaaaa", "hunter2", "postgres://", "private reason"]) assert.ok(!text.includes(secret), secret);
  assert.deepEqual(summary.runs.map(run => run.failure), ["", "PG_DUMP_FAILED"]);
  assert.equal(summary.activeRequest, "Backup Now is running");
});

test("capacity, retention and next run come from reported metadata", () => {
  const summary = summarizeBackupCenter({
    capacity: { used_bytes: 850 * 1048576, limit_bytes: 1024 * 1048576 },
    retention: { daily_days: 7, weekly_weeks: 4, monthly_months: 3, protected_latest: 2 },
    schedule: [{ kind: "weekly_full", next_run_at: iso("2026-12-06T17:00:00Z") }, { kind: "daily_database", next_run_at: iso("2026-12-02T17:00:00Z") }, { kind: "unknown", next_run_at: iso("2026-12-01T00:00:00Z") }],
    request: { state: "succeeded" },
  }, format);
  assert.equal(summary.capacity, "850 MiB of 1.0 GiB (83%)");
  assert.equal(summary.capacityWarning, true);
  assert.equal(summary.retention, "7 daily, 4 weekly, 3 monthly, latest 2 verified sets protected");
  assert.equal(summary.nextRun, "Daily database · 2026-12-02T17:00:00.000Z");
  assert.equal(summary.activeRequest, "");
  assert.equal(summarizeBackupCenter({}, format).capacity, "Not measured");
});

test("Google Drive capacity, latest sets, restore dates and sanitized failure steps are summarized",()=>{
  const summary=summarizeBackupCenter({drive:{
    updated_at:iso("2026-12-06T14:00:00Z"),used_bytes:9*1024**3,budget_bytes:10*1024**3,
    latest:{
      sales:{capture_kind:"full",finished_at:iso("2026-12-06T12:00:00Z"),uploaded_at:iso("2026-12-06T13:00:00Z"),bytes:1000,restore_verified_at:iso("2026-12-05T13:00:00Z")},
      ptg:{capture_kind:"database",finished_at:iso("2026-12-06T11:00:00Z"),bytes:500,manifest_sha256:"secret"}
    },
    failure:{step:"sync",code:"DRIVE_TRANSFER_FAILED",at:iso("2026-12-06T14:00:00Z"),message:"token=secret"}
  }},format);
  assert.equal(summary.drive.capacity,"9.0 GiB of 10 GiB (90%)");
  assert.equal(summary.drive.capacityWarning,true);
  assert.equal(summary.drive.sources.length,2);
  assert.equal(summary.drive.sources[0].lastRestore,iso("2026-12-05T13:00:00Z"));
  assert.deepEqual(summary.drive.failure,{step:"sync",code:"DRIVE_TRANSFER_FAILED",at:iso("2026-12-06T14:00:00Z")});
  assert.doesNotMatch(JSON.stringify(summary.drive),/secret|token=/);
  assert.equal(summarizeBackupCenter({},format).drive.capacity,"Not reported");
});

test("incomplete or duplicate source groups cannot produce an all-project verified signal", () => {
  assert.equal(summarizeBackupCenter({ sources: [verified("sales")] }, format).healthSignal, "partial");
  assert.equal(summarizeBackupCenter({ sources: ["sales", "sales", "ptg", "flyer"].map(verified) }, format).healthSignal, "partial");
  assert.equal(summarizeBackupCenter({ sources: ["sales", "ptg", "megaframe", "flyer"].map(verified) }, format).healthSignal, "verified");
});

test("missing measurements are not displayed as zero and expired schedules are not upcoming", () => {
  const source = { ...verified("sales"), last_ciphertext_bytes: null, last_duration_seconds: null };
  const payload = { generated_at: iso("2026-12-08T10:00:00Z"), sources: [source],
    capacity: { used_bytes: null, limit_bytes: 1024 },
    drive: { used_bytes: null, budget_bytes: 1024 },
    schedule: [
      { kind: "daily_database", next_run_at: iso("2026-12-07T17:00:00Z") },
      { kind: "weekly_full", next_run_at: "invalid" },
      { kind: "weekly_full", next_run_at: iso("2026-12-12T17:00:00Z") }
    ] };
  const result = summarizeBackupCenter(payload, format);
  assert.equal(result.sources[0].size, "Not measured");
  assert.equal(result.sources[0].duration, "Not measured");
  assert.equal(result.capacity, "Not measured");
  assert.equal(result.drive.capacity, "Not reported");
  assert.equal(result.nextRun, "Weekly complete set · 2026-12-12T17:00:00.000Z");
  assert.equal(summarizeBackupCenter({ ...payload, schedule: payload.schedule.slice(0, 1) }, format).nextRun, "Schedule report is outdated");
});

test("Backup Now readiness is explicit and unavailable by default", () => {
  assert.equal(summarizeBackupCenter({}, format).requestReady, false);
  assert.equal(summarizeBackupCenter({request_ready: true, last_runner_poll_at: "2026-12-08T09:00:00Z"}, format).requestReady, true);
  assert.equal(summarizeBackupCenter({request_ready: "true"}, format).requestReady, false);
});

test("destination comparison distinguishes verified Vault capture from Drive upload",()=>{
 const sources=["sales","ptg","megaframe","flyer"].map(verified);
 const row=(time)=>({capture_kind:"full",finished_at:iso(time),uploaded_at:iso("2026-12-03T00:00:00Z"),bytes:100});
 const payload={sources,drive:{latest:{sales:row("2026-12-02T17:00:00Z"),ptg:row("2026-12-01T17:00:00Z"),megaframe:row("2026-12-02T18:00:00Z")}}};
 const summary=summarizeBackupCenter(payload,format);
 assert.equal(summary.matchingDestinationCount,1);
 assert.deepEqual(summary.destinations.map(x=>x.drive),["Matching capture reported","Older copy; latest capture not confirmed","Newer verified Drive capture","Not reported"]);
 assert.ok(summary.destinations.every(x=>x.vault==="Checksum verified"));
 assert.equal(summarizeBackupCenter({...payload,sources:[...sources,sources[0]]},format).matchingDestinationCount,0);
 assert.equal(summarizeBackupCenter({sources,drive:{latest:{sales:{...row("2026-12-02T17:00:00Z"),uploaded_at:null}}}},format).matchingDestinationCount,0);
 assert.equal(summarizeBackupCenter({sources:[],drive:payload.drive},format).matchingDestinationCount,0);
});

test("live progress uses only verified checkpoints belonging to the current capture time",()=>{
 const started=iso("2026-12-08T14:10:00Z"),generated_at=iso("2026-12-08T14:14:00Z");
 const run={kind:"manual",outcome:"running",started_at:started,sources:["sales","ptg","megaframe","flyer"]};
 const sources=["sales","ptg","megaframe","flyer"].map(verified);
 sources[0].last_verified_capture_at=iso("2026-12-08T14:13:00Z");
 const payload={generated_at,sources,runs:[run]};
 const p=summarizeBackupCenter(payload,format).progress;
 assert.equal(p.completed,1);assert.equal(p.total,4);assert.equal(p.elapsed,"4 min");
 assert.deepEqual(p.projects.map(x=>x.verified),[true,false,false,false]);
 assert.equal(summarizeBackupCenter({...payload,runs:[{...run,outcome:"succeeded"}]},format).progress,null);
 assert.equal(summarizeBackupCenter({...payload,generated_at:iso("2026-12-09T00:00:00Z")},format).progress,null);
 assert.equal(summarizeBackupCenter({...payload,sources:[...sources,sources[0]]},format).progress.completed,0);
});

test("egress monitoring accepts only known scope names and numeric measurements",()=>{
 const a={name:"productionA",budget_bytes:3000000000,projected_bytes:2254251453,logged_bytes:1490566660,next_database_bytes:139460558};
 const b={...a,name:"productionB",projected_bytes:1065716403};
 const egress={mode:"organization",updated_at:iso("2026-12-08T14:20:00Z"),plan_ok:true,provisional:false,scopes:[a,b],vault_projected_bytes:1228202348,vault_budget_bytes:3221225472};
 const e=summarizeBackupCenter({egress},format).egress;
 assert.equal(e.scopes.length,2);assert.equal(e.planOk,true);
 assert.equal(e.scopes[0].name,"Sales Tracker + PTG");
 assert.equal(summarizeBackupCenter({egress:{...egress,scopes:[a,a]}},format).egress,null);
 assert.equal(summarizeBackupCenter({egress:{...egress,scopes:[a,{...b,logged_bytes:"token=secret"}]}},format).egress,null);
 assert.equal(summarizeBackupCenter({},format).egress,null);
});


test("newer direct Drive captures supersede historical Vault display without claiming restoration",()=>{
 const groups=["sales","ptg","megaframe","flyer"];
 const sources=groups.map(group=>({...verified(group),status:"STALE"}));
 const generated_at=iso("2026-12-19T04:00:00Z");
 const drive={latest:Object.fromEntries(groups.map(group=>[group,{capture_kind:"full",finished_at:iso("2026-12-18T08:00:00Z"),uploaded_at:iso("2026-12-18T08:01:00Z"),bytes:8000,restore_verified_at:iso("2026-12-08T15:11:30Z")}]))};
 const data={generated_at,sources,drive,runs:[{kind:"pre_release",outcome:"succeeded",started_at:iso("2026-12-18T07:59:00Z")}]};
 const result=summarizeBackupCenter(data,format);
 assert.equal(result.recentVerifiedCount,4);assert.equal(result.newerDriveCount,4);
 assert.equal(result.matchingDestinationCount,0);
 assert.equal(result.healthSignal,"partial");
 for(const row of result.sources){
  assert.match(row.status,/Drive backup verified; restore of this set not confirmed/);
  assert.equal(row.lastCapture,iso("2026-12-18T08:00:00Z"));
  assert.equal(row.lastFullCapture,row.lastCapture);
  assert.equal(row.duration,"Not reported for Drive");
  assert.equal(row.healthy,false);
 }
 const driveOnly=summarizeBackupCenter({...data,sources:[]},format);
 assert.equal(driveOnly.healthSignal,"partial");assert.equal(driveOnly.recentVerifiedCount,4);
 const future={...drive,latest:{...drive.latest,sales:{...drive.latest.sales,uploaded_at:iso("2026-12-20T00:00:00Z")}}};
 assert.equal(summarizeBackupCenter({...data,drive:future},format).recentVerifiedCount,3);
 const db={...drive,latest:{...drive.latest,sales:{...drive.latest.sales,capture_kind:"database"}}};
 assert.equal(summarizeBackupCenter({...data,drive:db},format).sources[0].lastFullCapture,"Not reported for Drive");
 const stale=summarizeBackupCenter({...data,generated_at:iso("2026-12-22T00:00:00Z")},format);
 assert.equal(stale.recentVerifiedCount,0);assert.match(stale.sources[0].status,/over 48 hours old/);
});
