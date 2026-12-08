const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const app = fs.readFileSync(require.resolve("../auth-app.js"),"utf8");
const slice = (a,b) => app.slice(app.indexOf(a),app.indexOf(b,app.indexOf(a)));
test("System Maintenance is a dedicated live administrator page",()=>{
  const roleSource=slice("  const salesStaffPages","  const PAGE_SIZE");
  const roles=new Function(roleSource+";return rolePages;")();
  for(const [role,pages] of Object.entries(roles))assert.equal(pages.includes("maintenance"),role==="admin");
  assert.match(app,/page === "maintenance" && demoStore\) return false/);
  assert.match(app,/pages\.includes\("maintenance"\)\) renderSystemMaintenancePage\(\)/);
  assert.match(app,/if \(!button \|\| !rolePageAllowed\(button\.dataset\.livePage\)\) return/);
  assert.doesNotMatch(slice("  function renderSettingsPage","  async function loadEventCalendar"),/dangerZonePanel|backup-center/);
  assert.doesNotMatch(slice("  function renderPeoplePage","  function renderPeoplePage")+app,/data-open="backup-center"/);
});
test("Maintenance renders backup controls only after authorized RPC and safely guards requests",()=>{
  const page=slice("  function renderSystemMaintenancePage","  function renderDemoControls");
  assert.match(page,/loadBackupCenter\(\)\.then/);
  assert.match(page,/if \(!stillCurrent\(\)\) return/);
  assert.match(page,/summary\.requestReady \|\| summary\.activeRequest/);
  assert.match(page,/sessionClient\.rpc\("branchline_request_backup_now"/);
  assert.match(app,/summary\.requestReady && !summary\.activeRequest \? "" : "disabled"/);
  assert.match(app,/return status \+ backup \+ request \+ dangerZonePanel\(\)/);
});
test("Legacy deletion is not available through browser or stale navigation",()=>{
  assert.doesNotMatch(app,/rpc\("wipe_all_data"|data-open="wipe"|openWipeModal\(/);
  assert.match(slice("  function dangerZonePanel","  function storeClosedDatesPanel"),/disabled aria-disabled="true"/);
  const sql=fs.readFileSync(require.resolve("../supabase/system-maintenance-safety.sql"),"utf8");
  assert.match(sql,/revoke execute on function public\.wipe_all_data\(text\) from public, anon, authenticated/);
  assert.doesNotMatch(sql,/delete from|truncate table/i);
});
