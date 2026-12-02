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
