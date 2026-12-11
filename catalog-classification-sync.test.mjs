import {test} from "node:test";
import assert from "node:assert/strict";
import {chooseEvidence,evidenceQuery,syncClassification} from "./scripts/catalog-classification-sync.mjs";
import {SOURCES} from "./scripts/backup-vault-run.mjs";
const url=ref=>"postgresql://postgres:synthetic-test-password@db."+ref+".supabase.co:5432/postgres";
const env={BRANCHLINE_SOURCE_SALES_DB_URL:url(SOURCES.sales),BRANCHLINE_SOURCE_PTG_DB_URL:url(SOURCES.ptg),BRANCHLINE_BACKUP_VAULT_DB_URL:url("ebzyhdmramgrinmoimna"),BRANCHLINE_CLASSIFICATION_SYNC_ENABLE:"OWNER_APPROVED_PRIVATE_RUNNER"};
const evidence={barcode:"00065652",brands:["TCL"],categories:["TV"],subcategories:["SMART"],master_rows:1,memo_rows:5};
const plan={records:4,barcodes:1,hash:"a".repeat(64)};
const dealer="00000000-0000-0000-0000-000000000001",batch="00000000-0000-0000-0000-000000000002";
test("PTG evidence refuses ambiguous brands, categories, bundles and unrelated barcodes",()=>{
 const cases=[evidence,{...evidence,barcode:"00000002",brands:["LG","TCL"]},{...evidence,barcode:"00000003",categories:["BUNDLE"]},{...evidence,barcode:"00000004",subcategories:["SMART","GOOGLE"]},{...evidence,barcode:"00000005",categories:["TV","AIRCON"]}];
 assert.deepEqual(chooseEvidence(cases,cases.map(x=>x.barcode)),[{barcode:"00000004",brand:"TCL",category:"TV",sub_category:null,master_rows:1,memo_rows:5},{barcode:"00065652",brand:"TCL",category:"TV",sub_category:"SMART",master_rows:1,memo_rows:5}]);
 assert.throws(()=>chooseEvidence([evidence],["different"]),/Unexpected/);
 assert.throws(()=>chooseEvidence([evidence,evidence],[evidence.barcode]),/Unexpected/);
 assert.ok(evidenceQuery(["A'B"]).includes("'A''B'"));
 const query=evidenceQuery([evidence.barcode]);
 for(const required of ["KIOSK_MEMO_LIST","SUBDEALER","effective_rank=1","ptg_period_start","ptg_period_end","generate_series(1,8)"])assert.ok(query.includes(required));
});
function reader({healthy=true,protectedWriter=true,records=4,failApply=false}={}){
 const calls=[];
 const read=(connection,sql,options={})=>{
  calls.push({sql,options,host:new URL(connection.url).hostname});
  if(sql.includes("backup_vault.recovery_health"))return {ok:healthy};
  if(sql.includes("pg_proc"))return {ok:protectedWriter};
  if(sql.includes("array_agg(distinct barcode order by barcode) codes"))return [{dealer_id:dealer,codes:[evidence.barcode]}];
  if(sql.includes("public.product_master"))return [evidence];
  if(sql.includes("bounded as"))return [];
  if(sql.includes("catalog_classification_plan"))return {...plan,records};
  if(sql.includes("apply_catalog_classification_repair"))return {batch_id:batch,corrected_records:failApply?0:records,plan_sha256:plan.hash};
  throw Error("Unexpected query");
 };
 return {read,calls};
}
test("preview is read only and does not require vault or write approval",async()=>{
 const {read,calls}=reader();
 const result=await syncClassification({env:{...env,BRANCHLINE_CLASSIFICATION_SYNC_ENABLE:""},read});
 assert.equal(result.status,"PREVIEW");assert.equal(result.eligible_records,4);assert.equal(result.corrected_records,0);
 assert.equal(calls.length,3);assert.ok(calls.every(c=>c.options.readOnly!==false));
});
test("apply checks backup, bounded plan and exact audit receipt",async()=>{
 const {read,calls}=reader();
 const result=await syncClassification({apply:true,env,read});
 assert.equal(result.status,"APPLIED");assert.equal(result.corrected_records,4);assert.equal(result.batch_id,batch);
 assert.equal(calls.filter(c=>c.options.readOnly===false).length,1);
 assert.ok(calls.at(-1).sql.includes(plan.hash));assert.ok(calls[0].sql.includes("recovery_health"));
});
test("disabled writes, unhealthy backup, oversized plans and wrong receipt fail closed",async()=>{
 let x=reader();await assert.rejects(syncClassification({apply:true,env:{...env,BRANCHLINE_CLASSIFICATION_SYNC_ENABLE:""},read:x.read}),/disabled/);assert.equal(x.calls.length,0);
 x=reader({healthy:false});await assert.rejects(syncClassification({apply:true,env,read:x.read}),/recovery/);assert.equal(x.calls.length,1);
 x=reader({protectedWriter:false});await assert.rejects(syncClassification({apply:true,env,read:x.read}),/Protected catalog writer/);assert.ok(x.calls.every(c=>c.options.readOnly!==false));
 x=reader({records:501});await assert.rejects(syncClassification({apply:true,env,read:x.read}),/batch limit/);assert.ok(x.calls.every(c=>c.options.readOnly!==false));
 x=reader({failApply:true});await assert.rejects(syncClassification({apply:true,env,read:x.read}),/outcome uncertain/);
 x=reader();await assert.rejects(syncClassification({env:{...env,BRANCHLINE_SOURCE_PTG_DB_URL:url(SOURCES.sales)},read:x.read}),/pinned project/);
});

test("large reviewed backlogs apply one bounded whole-barcode batch instead of stalling",async()=>{
 const calls=[],other={...evidence,barcode:"00065653"};
 const read=(connection,sql,options={})=>{
  calls.push({sql,options});
  if(sql.includes("backup_vault.recovery_health"))return {ok:true};
  if(sql.includes("pg_proc"))return {ok:true};
  if(sql.includes("array_agg(distinct barcode order by barcode) codes"))return [{dealer_id:dealer,codes:[evidence.barcode,other.barcode]}];
  if(sql.includes("public.product_master"))return [evidence,other];
  if(sql.includes("bounded as"))return [evidence.barcode];
  if(sql.includes("catalog_classification_plan"))return sql.includes(other.barcode)?{...plan,records:504,barcodes:2}:plan;
  if(sql.includes("apply_catalog_classification_repair"))return {batch_id:batch,corrected_records:4,plan_sha256:plan.hash};
  throw Error("Unexpected query");
 };
 const result=await syncClassification({apply:true,env,read});
 assert.equal(result.eligible_records,504);assert.equal(result.corrected_records,4);
 assert.equal(result.remaining_preview_records,500);
 assert.equal(calls.filter(c=>c.options.readOnly===false).length,1);
 assert.ok(!calls.at(-1).sql.includes(other.barcode));
});
