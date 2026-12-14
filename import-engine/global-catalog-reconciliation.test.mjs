import test from "node:test";
import assert from "node:assert/strict";
import {planCatalogCutover,canonicalBarcode,planGlobalCatalog,conflictFingerprint,applyCatalogResolutions} from "./global-catalog-reconciliation.mjs";
const complete={barcode:"00000528",description:"ASAHI DESK FAN",brand:"ASAHI",category:"ELECTRIC FAN",sub_category:"DESK FAN"};
test("normalized aliases collapse without discarding confirmed metadata",()=>{
 const r=planGlobalCatalog({ptg:[complete,{barcode:"528",description:complete.description,brand:"",category:"",sub_category:""}],sales:[{...complete,model_description:complete.description,srp:1200}]});
 assert.equal(canonicalBarcode("528"),"00000528");
 assert.equal(r.rows.length,1);assert.equal(r.review.length,0);
 assert.equal(r.rows[0].brand,"ASAHI");assert.equal(r.rows[0].srp,1200);
});
test("global catalog includes products from either app, optional metadata stays null",()=>{
 const r=planGlobalCatalog({sales:[complete],ptg:[{barcode:"999",description:"NO KNOWN BRAND"}]});
 assert.equal(r.rows.length,2);
 assert.deepEqual(r.rows.find(x=>x.barcode==="00000999"),{barcode:"00000999",description:"NO KNOWN BRAND",brand:null,category:null,sub_category:null,srp:null});
});
test("conflicting identities, taxonomy and SRP never overwrite source data",()=>{
 for(const input of [
  {ptg:[complete,{...complete,barcode:"528",description:"OTHER MODEL"}]},
  {ptg:[complete],sales:[{...complete,category:"OTHER CATEGORY"}]},
  {sales:[{...complete,srp:1200}],srps:[{barcode:"528",model_description:complete.description,srp:1300}]},
  {sales:[complete],srps:[{barcode:"528",model_description:"OTHER MODEL",srp:1200}]}
 ]){
  const r=planGlobalCatalog(input);assert.equal(r.rows.length,0);assert.equal(r.review.length,1);
 }
});
test("missing description and invalid prices are rejected",()=>{
 assert.equal(planGlobalCatalog({ptg:[{barcode:"1"}]}).review.length,1);
 assert.equal(planGlobalCatalog({sales:[{...complete,srp:-1}]}).review.length,1);
});

test("explicit conflict resolution preserves evidence and rejects stale snapshots",()=>{
 const plan=planGlobalCatalog({sales:[complete],ptg:[{...complete,description:"OTHER MODEL"}]});
 const entry=plan.review[0];
 const decision={barcode:entry.barcode,fingerprint:conflictFingerprint(entry),evidence:"Verified supplier register",product:{...complete,srp:1200}};
 const result=applyCatalogResolutions(plan,[decision]);
 assert.equal(result.rows.length,1);
 assert.equal(result.review.length,0);
 assert.deepEqual(result.resolved[0].entry,entry);
 assert.equal(applyCatalogResolutions(plan,[{...decision,evidence:""}]).review.length,1);
 assert.equal(applyCatalogResolutions(plan,[{...decision,product:{...complete,srp:-1}}]).review.length,1);
 const changed=planGlobalCatalog({sales:[complete],ptg:[{...complete,description:"NEW MODEL"}]});
 assert.equal(applyCatalogResolutions(changed,[decision]).review.length,1);
 assert.throws(()=>applyCatalogResolutions(plan,[decision,decision]),/Duplicate resolution/);
});

test("cutover keeps every conflicting alias and amount at its original source", () => {
  const input = {
    sales: [{...complete, srp:1200}, {barcode:"529",description:"OTHER PRODUCT"}],
    ptg: [complete, {...complete,barcode:"528",description:"DIFFERENT MODEL"}, {barcode:""}],
    srps: [{barcode:"528",model_description:complete.description,srp:1400}]
  };
  const plan = planCatalogCutover(input);
  assert.deepEqual(plan.shared.map(row=>row.barcode),["00000529"]);
  assert.equal(plan.blocked.length,1);
  assert.equal(plan.retained.length,1);
  const [entry] = plan.retained;
  assert.deepEqual(entry.ptg.map(row=>row.barcode),["00000528","528"]);
  assert.equal(entry.sales[0].srp,1200);
  assert.equal(entry.standardPrices[0].srp,1400);
  input.srps[0].srp=1500;
  assert.notEqual(planCatalogCutover(input).retained[0].fingerprint,entry.fingerprint);
});
