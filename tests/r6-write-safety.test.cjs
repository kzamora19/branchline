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

async function previewInventoryImport(referenceResponse, role = "admin", demoStore = false) {
 const { compileFunction, constants }=require("node:vm");
 const from=source.indexOf("  function openInventoryImport("),to=source.indexOf("  function openInventoryAdjust(",from);
 assert.ok(from>0&&to>from);
 const open=compileFunction(source.slice(from,to)+"openInventoryImport();",
   ["client","currentProfile","demoStore","managesInventory","openModal","inventoryBranchField","fieldHTML",
    "window","liveData","escapeHTML","uppercaseEntry","inventoryWriteRpc","guardedBusinessWrite","refreshConfirmedWrite","reconcileNativeCatalog"],
   {filename:path.resolve(__dirname,"../auth-app.js"),importModuleDynamically:constants.USE_MAIN_CONTEXT_DEFAULT_LOADER});
 const status={}, button={addEventListener:(_event, handler)=>{button.click=handler;}};
 const calls=[], refreshes=[];
 const liveData={branches:[{id:"branch",name:"Santiago",code:"STG"}],inventoryStock:[],inventoryCatalog:[]};
 const rows={
   stock:[["Report Date 11/02/2026 8:14:29 AM"],["Item Code","Item Name","MEGASAVER SANTIAGO","Central Warehouse","Total"],["101","TV",1,4,5]],
   serials:[["Item Code","Item Name","Loc Code","Serial No","Tran Date"],["101","TV","STG - Santiago","A","2026-01-01"]],
 };
 const file=type=>({name:type+".xlsx",arrayBuffer:async()=>type});
 const window={XLSX:{read:type=>({SheetNames:["Data"],Sheets:{Data:{rows:rows[type]}}}),
   utils:{sheet_to_json:sheet=>sheet.rows}},BranchlineInventory:require("../inventory.js"),
   BranchlineDemo:{philippineDate:()=>"2026-11-02"}};
 let modal;
 const rpc=async(name,args)=>{
   calls.push([name,args]);
   return name==="import_ptg_location_quantities" ? referenceResponse() : {data:"00000000-0000-0000-0000-000000000001"};
 };
 open({rpc},{id:"actor",dealer_id:"dealer",role},demoStore,()=>true,options=>{modal=options;},()=>"",(_label,_name,control)=>control,
   window,liveData,String,value=>value,(_client,name,payload)=>rpc(name,payload),make().guardedBusinessWrite,
   async()=>{refreshes.push(true);},async()=>null);
 const form={isConnected:true,addEventListener(){},querySelector:selector=>selector.endsWith("result]")?status:button,
   elements:{stock:{files:[file("stock")]},serials:{files:[file("serials")]},branch:{value:"branch"},
     reported:{value:""},blank_zero:{checked:false},ptg_reference:{checked:true},complete:{checked:false}}};
 modal.onReady(form);
 await button.click();
 form.elements.complete.checked=true;
 return {submit:()=>modal.onSubmit(form),calls,refreshes,status,body:modal.body};
}

test("branch inventory confirms live stock first and retries only a definitively rejected reference save",async()=>{
 let count=0;
 const {submit,calls,refreshes,status}=await previewInventoryImport(()=>
   ++count===1 ? {error:{code:"57014",message:"Reference update timed out in PostgreSQL"}} : {data:2});
 assert.match(status.innerHTML,/Live stock replacement: 1 branch/);
 assert.match(status.innerHTML,/PTG reference quantities: 2 locations/);
 await assert.rejects(submit,e=>e.code==="57014"&&!e.requiresReconciliation);
 assert.match(status.textContent,/1\/1 live stock snapshots confirmed.*PTG reference quantities not yet confirmed/);
 assert.match(await submit(),/PTG reference quantities updated for 2 locations/);
 assert.deepEqual(calls.map(([name])=>name),["import_inventory","import_ptg_location_quantities","import_ptg_location_quantities"]);
 assert.equal(calls[0][1].p_reported_at,"2026-11-02T08:14:29+08:00");
 assert.equal(calls[1][1].p_reported_at,calls[0][1].p_reported_at);
 assert.deepEqual(calls[1][1].p_locations[1],{name:"CENTRAL WAREHOUSE",complete:true,items:[{barcode:"00000101",quantity:4}]});
 assert.equal(refreshes.length,1);
});

test("an unexpected reference receipt requires reconciliation; manager and demo imports stay live-only",async()=>{
 const unknown=await previewInventoryImport(()=>({data:1}));
 await assert.rejects(unknown.submit,e=>e.requiresReconciliation===true&&/PTG reference quantity update.*Do not submit again/.test(e.message));
 assert.equal(unknown.calls.length,2);
 assert.equal(unknown.refreshes.length,0);
 for(const [role,demo] of [["manager",false],["admin",true]]){
  const legacy=await previewInventoryImport(()=>assert.fail("PTG write outside production admin scope"),role,demo);
  assert.doesNotMatch(legacy.body,/name="ptg_reference"/);
  await legacy.submit();
  assert.deepEqual(legacy.calls.map(([name])=>name),["import_inventory"]);
 }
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
