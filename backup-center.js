(function (root) {
  "use strict";
// Formats Backup Management Center metadata for administrators. The server returns
// only status metadata; this module never handles backup contents or credentials.
const SOURCE_LABELS = Object.freeze({ sales: "Sales Tracker", ptg: "First Megasaver PTG, Data Desk and MegaPost", megaframe: "MegaFrame Studio", flyer: "Flyer Studio" });
const STATUS_LABELS = Object.freeze({
  VERIFIED_WITHIN_POLICY: "Verified within policy",
  RESTORE_REHEARSAL_DUE: "Restore check due",
  RESTORE_NOT_VERIFIED: "Backup verified; restore not yet verified",
  STALE: "Last verified backup is over 48 hours old",
  NO_FULL_BACKUP: "Database backed up; no complete set with Storage files yet",
  FULL_SET_STALE: "Last complete set with Storage files is over 8 days old",
  NO_BACKUP: "No verified backup",
});
const KIND_LABELS = Object.freeze({ daily_database: "Daily database", weekly_full: "Weekly complete set", pre_release: "Pre-release", manual: "Backup Now", restore_verification: "Restore verification" });
const OUTCOME_LABELS = Object.freeze({ running: "Running", succeeded: "Succeeded", failed: "Failed", skipped_overlap: "Skipped (another run active)" });
const DRIVE_KIND_LABELS = Object.freeze({ full: "Complete set", database: "Database set" });
const DRIVE_FAILURE_STEPS = new Set(["sync", "retention", "status"]);

function bytes(value) {
  const n = value == null || value === "" ? NaN : Number(value);
  if (!Number.isFinite(n) || n < 0) return "Not measured";
  if (n < 1024) return n + " B";
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let size = n / 1024, unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit++; }
  return size.toFixed(size >= 10 ? 0 : 1) + " " + units[unit];
}
function when(value, format) {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown" : format(date);
}
function duration(seconds) {
  const n = seconds == null || seconds === "" ? NaN : Number(seconds);
  if (!Number.isFinite(n) || n < 0) return "Not measured";
  return n < 90 ? Math.round(n) + " s" : Math.round(n / 60) + " min";
}

function summarizeBackupCenter(payload, format = date => date.toLocaleString("en-PH", { timeZone: "Asia/Manila" })) {
  let sources = (Array.isArray(payload?.sources) ? payload.sources : []).map(row => ({
    source: SOURCE_LABELS[row.source_group] || "Unknown source",
    status: STATUS_LABELS[row.status] || "Unknown",
    healthy: row.status === "VERIFIED_WITHIN_POLICY",
    lastCapture: when(row.last_verified_capture_at, format),
    lastFullCapture: when(row.last_full_capture_at, format),
    lastRestore: when(row.last_restore_verified_at, format),
    size: bytes(row.last_ciphertext_bytes),
    duration: duration(row.last_duration_seconds),
  }));
  const runs = (Array.isArray(payload?.runs) ? payload.runs : []).map(run => ({
    kind: KIND_LABELS[run.kind] || "Unknown",
    started: when(run.started_at, format),
    outcome: OUTCOME_LABELS[run.outcome] || "Unknown",
    size: bytes(run.ciphertext_bytes),
    duration: duration(run.duration_seconds),
    failure: run.outcome === "failed" && /^[A-Z][A-Z0-9_]{2,63}$/.test(run.failure_code || "") ? run.failure_code : "",
  }));
  const capacity = payload?.capacity || {};
  const used = capacity.used_bytes == null ? NaN : Number(capacity.used_bytes), limit = capacity.limit_bytes == null ? NaN : Number(capacity.limit_bytes);
  const retention = payload?.retention || {};
  const retentionParts = [
    Number.isFinite(retention.daily_days) && retention.daily_days + " daily",
    Number.isFinite(retention.weekly_weeks) && retention.weekly_weeks + " weekly",
    Number.isFinite(retention.monthly_months) && retention.monthly_months + " monthly",
    Number.isFinite(retention.protected_latest) && "latest " + retention.protected_latest + " verified sets protected",
  ].filter(Boolean);
  const generatedAt = new Date(payload?.generated_at || 0).getTime();
  const haveClock = typeof payload?.generated_at === "string" && Number.isFinite(generatedAt);
  const timestamp = v => typeof v === "string" && v ? Date.parse(v) : NaN;
  const schedule = (Array.isArray(payload?.schedule) ? payload.schedule : [])
    .filter(item => KIND_LABELS[item.kind] && item.next_run_at)
    .map(item => ({ kind: KIND_LABELS[item.kind], next: when(item.next_run_at, format), at: new Date(item.next_run_at).getTime() }))
    .filter(item => Number.isFinite(item.at))
    .sort((a, b) => a.at - b.at);
  const nextSchedule = schedule.find(item => !Number.isFinite(generatedAt) || item.at >= generatedAt);
  const failures = runs.filter(run => run.outcome === OUTCOME_LABELS.failed);
  const request = payload?.request && ["pending", "claimed"].includes(payload.request.state) ? payload.request : null;
  const drivePayload = payload?.drive || {};
  const driveUsed = drivePayload.used_bytes == null ? NaN : Number(drivePayload.used_bytes), driveLimit = drivePayload.budget_bytes == null ? NaN : Number(drivePayload.budget_bytes);
  const driveSources = Object.entries(drivePayload.latest || {}).filter(([group, row]) =>
    SOURCE_LABELS[group] && row && DRIVE_KIND_LABELS[row.capture_kind]).map(([group, row]) => ({
    source: SOURCE_LABELS[group],
    kind: DRIVE_KIND_LABELS[row.capture_kind],
    capture: when(row.finished_at, format),
    uploaded: when(row.uploaded_at, format),
    size: bytes(row.bytes),
    lastRestore: when(row.restore_verified_at, format),
  }));
  const driveFailure = drivePayload.failure && DRIVE_FAILURE_STEPS.has(drivePayload.failure.step)
    && /^[A-Z][A-Z0-9_]{2,63}$/.test(drivePayload.failure.code || "")
    ? { step: drivePayload.failure.step, code: drivePayload.failure.code, at: when(drivePayload.failure.at, format) } : null;
  const rawSources = Array.isArray(payload?.sources) ? payload.sources : [];
  // Only reported, chronologically valid Drive receipts count as evidence.
  // A newer Drive receipt may be a direct capture, not a mismatched legacy mirror.
  // The last Drive restore date is historical per project, not proof of this set.
  const validDrive = row => {
    const d=timestamp(row?.finished_at), u=timestamp(row?.uploaded_at);
    return Number.isFinite(d)&&Number.isFinite(u)&&u>=d&&
      (!haveClock||u<=generatedAt)&&Object.hasOwn(DRIVE_KIND_LABELS,row?.capture_kind)&&
      Number.isSafeInteger(row?.bytes)&&row.bytes>0;
  };
  const latestDriveRows = new Map();
  // A capture result and a Drive upload are distinct stages. Compare the
  // reported capture times, never infer that capture success implies upload.
  const destinations = Object.entries(SOURCE_LABELS).map(([group,source])=>{
    const rows=rawSources.filter(row=>row.source_group===group);
    const vault=rows.length===1?rows[0]:null;
    const drive=drivePayload.latest?.[group];
    const v=Date.parse(vault?.last_verified_capture_at||""),d=Date.parse(drive?.finished_at||"");
    const haveVault=Number.isFinite(v)&&vault.status!=="NO_BACKUP"&&Object.hasOwn(STATUS_LABELS,vault.status);
    const haveDrive=validDrive(drive);
    if(haveDrive&&rows.length<=1&&(!haveVault||d>v))latestDriveRows.set(group,drive);
    const matched=haveVault&&haveDrive&&v===d;
    const driveStatus= !haveDrive?"Not reported":!haveVault?"Verified Drive capture reported; no Vault comparison":matched?"Matching capture reported":d<v?"Older copy; latest capture not confirmed":"Newer verified Drive capture";
    return {source,vault:haveVault?"Checksum verified":"Not confirmed",drive:driveStatus,matched,restore:when(drive?.restore_verified_at,format)};
  });
  const reportedGroups = new Set(rawSources.map(row => row.source_group));
  // The source table should show the best known backup, while destination
  // comparison preserves original Vault timestamps. Never infer a restore of
  // a specific Drive set from a later per-project restore timestamp.
  if (latestDriveRows.size) {
    sources=Object.entries(SOURCE_LABELS).map(([group,source])=>{
      const raw=rawSources.filter(r=>r.source_group===group);
      const old=raw.length===1?sources[rawSources.indexOf(raw[0])]:null;
      const drive=latestDriveRows.get(group);
      if(!drive)return old||{source,status:"No verified backup",healthy:false,lastCapture:"Never",lastFullCapture:"Never",lastRestore:"Never",size:"Not measured",duration:"Not measured"};
      const stale=haveClock&&generatedAt-timestamp(drive.finished_at)>48*3600000;
      const restore=timestamp(drive.restore_verified_at);
      return {source,status:stale?"Drive backup verified; over 48 hours old":"Drive backup verified; restore of this set not confirmed",
        healthy:false,lastCapture:when(drive.finished_at,format),
        lastFullCapture:drive.capture_kind==="full"?when(drive.finished_at,format):"Not reported for Drive",
        lastRestore:Number.isFinite(restore)&&(!haveClock||restore<=generatedAt)?when(drive.restore_verified_at,format):"Never",
        size:bytes(drive.bytes),duration:"Not reported for Drive"};
    });
  }
  const recentVerifiedCount=Object.keys(SOURCE_LABELS).filter(group=>{
    const rows=rawSources.filter(row=>row.source_group===group);
    if(rows.length>1)return false;
    const vault=rows[0];
    const drive=drivePayload.latest?.[group];
    const dates=[vault&&Object.hasOwn(STATUS_LABELS,vault.status)&&vault.status!=="NO_BACKUP"?timestamp(vault.last_verified_capture_at):NaN,validDrive(drive)?timestamp(drive.finished_at):NaN];
    return haveClock&&dates.some(d=>Number.isFinite(d)&&d<=generatedAt&&generatedAt-d<=48*3600000);
  }).length;
  const allHealthy = rawSources.length === Object.keys(SOURCE_LABELS).length &&
    Object.keys(SOURCE_LABELS).every(group => reportedGroups.has(group)) && sources.every(row => row.healthy);
  const anyCapture = sources.some(row => row.lastCapture !== "Never");
  const ep=payload?.egress;
  const scopeNames={combined:"Combined production",productionA:"Sales Tracker + PTG",productionB:"MegaFrame + MegaFlyer"};
  const validBytes=n=>Number.isSafeInteger(n)&&n>=0;
  const egress=ep&&["combined","organization"].includes(ep.mode)&&Array.isArray(ep.scopes)&&Number.isFinite(Date.parse(ep.updated_at||""))&&typeof ep.plan_ok==="boolean"&&typeof ep.provisional==="boolean"&&validBytes(ep.vault_projected_bytes)&&validBytes(ep.vault_budget_bytes)&&ep.vault_budget_bytes>0
    &&ep.scopes.length===(ep.mode==="combined"?1:2)&&new Set(ep.scopes.map(s=>s?.name)).size===ep.scopes.length&&ep.scopes.every(s=>(ep.mode==="combined"?s?.name==="combined":["productionA","productionB"].includes(s?.name))&&[s.budget_bytes,s.projected_bytes,s.logged_bytes,s.next_database_bytes].every(validBytes)&&s.budget_bytes>0)
    ?{mode:ep.mode==="combined"?"Combined safety guard":"Organization-specific safety guards",updated:when(ep.updated_at,format),planOk:ep.plan_ok,provisional:ep.provisional,scopes:ep.scopes.map(s=>({name:scopeNames[s.name],budget:bytes(s.budget_bytes),projected:bytes(s.projected_bytes),logged:bytes(s.logged_bytes),next:bytes(s.next_database_bytes)})),vaultProjected:bytes(ep.vault_projected_bytes),vaultBudget:bytes(ep.vault_budget_bytes)}:null;
  const latestRun=Array.isArray(payload?.runs)?payload.runs[0]:null;
  const started=Date.parse(latestRun?.started_at||"");
  const runGroups=Array.isArray(latestRun?.sources)?[...new Set(latestRun.sources.filter(g=>Object.hasOwn(SOURCE_LABELS,g)))]:[];
  const active=latestRun?.outcome==="running"&&Number.isFinite(started)&&Number.isFinite(generatedAt)&&generatedAt>=started&&generatedAt-started<6*3600000&&runGroups.length>0;
  const progress=active?{
    started:when(latestRun.started_at,format),
    elapsed:duration((generatedAt-started)/1000),
    projects:runGroups.map(g=>{
      const reports=rawSources.filter(row=>row.source_group===g);
      return {source:SOURCE_LABELS[g],verified:reports.length===1&&Date.parse(reports[0].last_verified_capture_at||"")>=started};
    })
  }:null;
  if(progress){progress.completed=progress.projects.filter(row=>row.verified).length;progress.total=progress.projects.length;}

  return {
    sources, runs, schedule, failures, destinations, progress, egress,
    matchingDestinationCount: destinations.filter(row=>row.matched).length,
    newerDriveCount: latestDriveRows.size, recentVerifiedCount,
    requestReady: payload?.request_ready === true,
    lastRunnerPoll: when(payload?.last_runner_poll_at, format),
    drive: {
      capacity: Number.isFinite(driveUsed) && Number.isFinite(driveLimit) && driveLimit > 0
        ? bytes(driveUsed) + " of " + bytes(driveLimit) + " (" + Math.round(driveUsed / driveLimit * 100) + "%)" : "Not reported",
      capacityWarning: Number.isFinite(driveUsed) && Number.isFinite(driveLimit) && driveLimit > 0 && driveUsed / driveLimit >= 0.8,
      updated: when(drivePayload.updated_at, format),
      sources: driveSources,
      failure: driveFailure,
    },
    capacity: Number.isFinite(used) && Number.isFinite(limit) && limit > 0
      ? bytes(used) + " of " + bytes(limit) + " (" + Math.round(used / limit * 100) + "%)" : "Not measured",
    capacityWarning: Number.isFinite(used) && Number.isFinite(limit) && limit > 0 && used / limit >= 0.8,
    retention: retentionParts.length ? retentionParts.join(", ") : "Not configured",
    nextRun: nextSchedule ? nextSchedule.kind + " · " + nextSchedule.next : schedule.length ? "Schedule report is outdated" : "Not scheduled",
    activeRequest: request ? (request.state === "claimed" ? "Backup Now is running" : "Backup Now is queued for the private runner") : "",
    healthSignal: allHealthy && runs[0]?.outcome !== OUTCOME_LABELS.failed ? "verified" : anyCapture ? "partial" : "unavailable",
  };
}

  root.BranchlineBackupCenter = { summarizeBackupCenter };
  if (typeof module !== "undefined" && module.exports) module.exports = { summarizeBackupCenter };
})(typeof window !== "undefined" ? window : globalThis);

