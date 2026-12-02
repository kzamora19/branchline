const test=require("node:test"),assert=require("node:assert/strict");
const engine=import("../unified-import.mjs");
test("all uncertain import mutations fail closed, even catalog and daily upserts",async()=>{
 const {executeImportJobs}=await engine;
 for(const rpc of ["import_unified_products","import_unified_sales_history","import_daily_history","import_daily_history_with_payments","import_unified_inventory"]){
  for(const response of [null,{data:null,error:null},{error:{code:"ABCDE",message:"unknown"}},{error:{code:"503",message:"proxy"}}]){
   const jobs=[{rpc,label:"Synthetic",status:"pending",params:{}}];
   await assert.rejects(()=>executeImportJobs(jobs,async()=>response));
   assert.equal(jobs[0].status,"uncertain");
   await assert.rejects(()=>executeImportJobs(jobs,async()=>assert.fail("Unsafe automatic replay")),e=>e.requiresReconciliation===true);
  }
 }
});
test("a definitive SQL rollback permits retry but a completed job never replays",async()=>{
 const {executeImportJobs}=await engine;
 const jobs=[{rpc:"import_unified_products",label:"Catalog",status:"pending",params:{}}];
 await assert.rejects(()=>executeImportJobs(jobs,async()=>({error:{code:"23505",message:"rejected"}})));
 assert.equal(jobs[0].status,"pending");
 await executeImportJobs(jobs,async()=>({data:{products:1}}));
 assert.equal(jobs[0].status,"done");
 await executeImportJobs(jobs,async()=>assert.fail("Completed mutation replayed"));
});

test("durable reviewed import plan preserves batch IDs and step identity after reopening",async()=>{
 const {prepareDurableImportJobs,executeImportJobs}=await engine;
 const crypto=require("node:crypto").webcrypto;
 const calls=[], plan="10000000-0000-0000-0000-000000000001";
 const make=batch=>[{rpc:"import_unified_products",params:{p_items:[{brand:"QA",barcode:"0001"}]},status:"pending"},{rpc:"import_sales_history",params:{p_batch:batch,p_sales:[{invoice:"QA"}]},status:"pending"},{rpc:"import_sales_history",params:{p_batch:batch,p_sales:[{invoice:"QA2"}]},status:"pending"}];
 const rpc=async(name,params)=>{calls.push({name,params});return {data:{id:plan,committed:1,complete:false}};};
 const a=await prepareDurableImportJobs(make("random-a"),rpc,()=>false,crypto);
 const b=await prepareDurableImportJobs(make("random-b"),rpc,()=>false,crypto);
 assert.equal(calls[0].params.p_digest,calls[1].params.p_digest);
 assert.equal(a.jobs[1].params.p_batch,b.jobs[1].params.p_batch);
 assert.equal(a.jobs[1].params.p_batch,a.jobs[2].params.p_batch);
 assert.deepEqual(a.jobs.map(j=>j.receipt),b.jobs.map(j=>j.receipt));
 let writes=0;await executeImportJobs(b.jobs,async(name,params,receipt)=>{assert.equal(receipt.index,writes++);return {data:name==="import_unified_products"?{products:1}:{sales:1}};});assert.equal(writes,3);
});
test("completed plan defaults to receipt recovery and fresh generation needs explicit confirmation",async()=>{
 const {prepareDurableImportJobs}=await engine,crypto=require("node:crypto").webcrypto;
 const jobs=[{rpc:"import_products",params:{p_items:[{barcode:"1"}]},status:"pending"}];
 const calls=[],a="10000000-0000-0000-0000-000000000001",b="10000000-0000-0000-0000-000000000002";
 const rpc=async(name,p)=>{calls.push(p.p_new);return {data:{id:p.p_new?b:a,committed:p.p_new?0:1,complete:!p.p_new}};};
 assert.equal((await prepareDurableImportJobs(jobs,rpc,()=>false,crypto)).id,a);
 assert.deepEqual(calls,[false]);assert.equal((await prepareDurableImportJobs(jobs,rpc,()=>true,crypto)).id,b);assert.deepEqual(calls,[false,false,true]);
 await assert.rejects(()=>prepareDurableImportJobs(jobs,async()=>({data:{id:a,committed:99,complete:true}}),()=>false,crypto),/Invalid recovery/);
});
