const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"../auth-app.js"),"utf8");
const from=source.indexOf("  async function saleRecoveryRequestId("),to=source.indexOf('  window.addEventListener("beforeunload"',from);
assert.ok(from>0&&to>from);
const factory=new Function("refreshData","profile","data","pending","crypto", "let currentProfile=profile,liveData=data,workspaceDataPending=pending;"+source.slice(from,to)+";return {guardedBusinessWrite,refreshConfirmedWrite,saleRecoveryRequestId};");
const make=(refresh=async()=>{},profile={},data={},pending=false)=>factory(refresh,profile,data,pending,require("node:crypto").webcrypto);
test("a confirmed receipt returns once; SQL rejection is not falsely reported as an unknown result",async()=>{
 const guard=make();let calls=0;
 const receipt="00000000-0000-0000-0000-000000000001";
 assert.equal(await guard.guardedBusinessWrite("Sale",async()=>{calls++;return {data:receipt,error:null}}),receipt);
 assert.equal(calls,1);
 for(const code of ["23505","57014","42501","PGRST202","40001"]){
  await assert.rejects(()=>guard.guardedBusinessWrite("Sale",async()=>({data:null,error:Object.assign(Error("Rejected"),{code})})),e=>e.code===code&&!e.requiresReconciliation);
 }
});
test("lost, invalid and unknown results must never trigger automatic write replay",async()=>{
 const guard=make();
 for(const response of [undefined,null,{}, {data:null,error:null}, {data:"not a receipt",error:null}, {error:{code:"503"}}, {error:{message:"Failed to fetch"}}]){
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

test("regular sale receipt identity survives reloads and distinguishes actor, branch and edit revision",async()=>{
 const profile={id:"actor-a",dealer_id:"dealer-a"}, payload={p_invoice_number:" INV-1 "};
 const a=await make().saleRecoveryRequestId(profile,"branch-a",payload,null);
 assert.match(a,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
 assert.equal(a,await make().saleRecoveryRequestId(profile,"branch-a",{p_invoice_number:"inv-1",p_customer_name:"changed"},null));
 assert.notEqual(a,await make().saleRecoveryRequestId({...profile,id:"actor-b"},"branch-a",payload,null));
 assert.notEqual(a,await make().saleRecoveryRequestId(profile,"branch-b",payload,null));
 const edited={...payload,p_sale_id:"sale-1"};
 assert.notEqual(await make().saleRecoveryRequestId(profile,"branch-a",edited,"revision-a"),await make().saleRecoveryRequestId(profile,"branch-a",edited,"revision-b"));
 await assert.rejects(()=>make().saleRecoveryRequestId({},"branch-a",payload,null),/Verified account/);
});
