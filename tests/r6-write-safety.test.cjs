const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"../auth-app.js"),"utf8");
const from=source.indexOf("  function reconciliationRequired("),to=source.indexOf('  window.addEventListener("beforeunload"',from);
assert.ok(from>0&&to>from);
const factory=new Function("refreshData","profile","data","pending", "let currentProfile=profile,liveData=data,workspaceDataPending=pending;"+source.slice(from,to)+";return {guardedBusinessWrite,refreshConfirmedWrite};");
const make=(refresh=async()=>{},profile={},data={},pending=false)=>factory(refresh,profile,data,pending);
test("a confirmed receipt returns once; SQL rejection is not falsely reported as an unknown result",async()=>{
 const guard=make();let calls=0;
 assert.equal(await guard.guardedBusinessWrite("Sale",async()=>{calls++;return {data:"receipt",error:null}}),"receipt");
 assert.equal(calls,1);
 for(const code of ["23505","57014","42501","PGRST202","40001"]){
  await assert.rejects(()=>guard.guardedBusinessWrite("Sale",async()=>({data:null,error:Object.assign(Error("Rejected"),{code})})),e=>e.code===code&&!e.requiresReconciliation);
 }
});
test("lost, invalid and unknown results must never trigger automatic write replay",async()=>{
 const guard=make();
 for(const response of [undefined,null,{}, {error:{code:"503"}}, {error:{message:"Failed to fetch"}}]){
  let calls=0;
  await assert.rejects(()=>guard.guardedBusinessWrite("Inventory",async()=>{calls++;return response}),e=>e.requiresReconciliation===true&&/Do not submit again/.test(e.message));
  assert.equal(calls,1);
 }
 let calls=0;
 await assert.rejects(()=>guard.guardedBusinessWrite("Sale",async()=>{calls++;throw Error("Connection lost");}),e=>e.requiresReconciliation===true);
 assert.equal(calls,1);
});
test("a confirmed write followed by a refresh failure is not resubmitted",async()=>{
 for(const guard of [make(async()=>{throw Error("read failed")}),make(async()=>{},null,{},false),make(async()=>{},{},null,false),make(async()=>{},{},{},true)]){
  await assert.rejects(()=>guard.refreshConfirmedWrite("Sale"),e=>e.requiresReconciliation===true&&/confirmed by the server/.test(e.message));
 }
 await make().refreshConfirmedWrite("Sale");
});
test("modal write guard blocks in-flight or reconciliation-required re-submission",()=>{
 assert.match(source,/if \(readOnly \|\| workspaceWrites \|\| form\.dataset\.writeState === "review"\) return;/);
 assert.match(source,/submit\.disabled = form\.dataset\.writeState === "review"/);
 assert.match(source,/if \(!workspaceWrites && \(event\.target === root \|\| event\.target\.closest\("\[data-modal-close\]"\)\)\) closeModal\(\)/);
});
