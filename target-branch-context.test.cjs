const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const app = fs.readFileSync(require("node:path").join(__dirname, "auth-app.js"), "utf8");
const block = app.slice(app.indexOf("  function targetBranches()"), app.indexOf("  // ---------- People: districts"));
function setup(role, branch_id, branches, assigned = [branch_id]) {
  let modal, saved;
  const ctx = vm.createContext({
    currentProfile: {role, branch_id, id:"actor", dealer_id:"dealer"},
    liveData: {branches, managerLinks: assigned.map(branch_id => ({manager_id:'actor',branch_id}))}, ui:{month:"2026-12"},
    canPickBranch: () => ["admin","district_manager"].includes(role),
    natural: (a,b) => a.localeCompare(b), escapeHTML: String,
    fieldHTML: (label,name,control) => label + control,
    selectHTML: (name,options,selected,extra) => '<select name="'+name+'">'+options.map(x=>x[0]).join(",")+'</select>',
    knownBrands: () => [], titleCase: String, uppercaseEntry: x => x.toUpperCase(),
    openModal: x => {modal=x;}, refreshData: async () => {},
    client: {from: table => ({upsert: async records => {saved={table,records};return {};}})}
  });
  vm.runInContext(block,ctx);
  return {ctx, modal:()=>modal, saved:()=>saved};
}
const branches=[{id:"stg",name:"Santiago"},{id:"cau",name:"Cauayan"}];
const form=(type,rows)=>({bulkCount:()=>rows.length,elements:{type:{value:type},month:{value:"2026-12"},...Object.fromEntries(rows.flatMap((r,i)=>Object.entries(r).map(([k,v])=>["t"+i+"_"+k,{value:v}])))}});
test("manager uses authenticated branch, ignores blank rows, rejects injected branch changes by ignoring row branch fields", async()=>{
  const a=setup("manager","stg",branches);
  vm.runInContext("openBulkTargetsModal()",a.ctx);
  assert.match(a.modal().body,/Assigned branch/);
  assert.doesNotMatch(a.modal().body,/name="t0_branch"/);
  await a.modal().onSubmit(form("brand",[{branch:"cau",brand:"LG",amount:"500000"},{},{brand:"Samsung",amount:"0"}]));
  assert.equal(a.saved().table,"brand_targets");
  assert.deepEqual(Array.from(a.saved().records,r=>[r.branch_id,r.amount]),[["stg",500000],["stg",0]]);
});
test("single-branch district manager gets fixed branch; multi-branch district manager retains selection",async()=>{
  const a=setup("district_manager",null,[branches[0]]);
  vm.runInContext("openBulkTargetsModal()",a.ctx);
  assert.doesNotMatch(a.modal().body,/name="t0_branch"/);
  const b=setup("district_manager",null,branches);
  vm.runInContext("openBulkTargetsModal()",b.ctx);
  assert.match(b.modal().body,/name="t0_branch"/);
  await assert.rejects(b.modal().onSubmit(form("branch",[{branch:"outside",amount:"100"}])),/authorized scope/);
  await b.modal().onSubmit(form("branch",[{branch:"all",amount:"100"}]));
  assert.deepEqual(Array.from(b.saved().records,r=>r.branch_id).sort(),["cau","stg"]);
});
test("single target cannot be reassigned and missing assigned branch fails closed",async()=>{
  const a=setup("manager","stg",branches);
  vm.runInContext("openTargetModal()",a.ctx);
  assert.match(a.modal().body,/Assigned branch/);
  await a.modal().onSubmit({elements:{type:{value:"branch"},brand:{value:""},amount:{value:"200"},branch:{value:"cau"},month:{value:"2026-12"}}});
  assert.equal(a.saved().records[0].branch_id,"stg");
  vm.runInContext('openTargetModal({branch_id:"cau",month:"2026-12-01",amount:10})',a.ctx);
  assert.equal(a.modal().title,"Target unavailable");
  const b=setup("manager","missing",branches);
  vm.runInContext("openBulkTargetsModal()",b.ctx);
  assert.match(b.modal().body,/no branches/);
});

test("manager assigned to several branches retains the authorized choices, excluding unrelated branches",async()=>{
  const a=setup("manager",null,[...branches,{id:"other",name:"Other"}],["stg","cau"]);
  vm.runInContext("openBulkTargetsModal()",a.ctx);
  assert.match(a.modal().body,/name="t0_branch"/);
  assert.doesNotMatch(a.modal().body,/other/);
  await a.modal().onSubmit(form("branch",[{branch:"all",amount:"100"}]));
  assert.deepEqual(Array.from(a.saved().records,r=>r.branch_id).sort(),["cau","stg"]);
});
