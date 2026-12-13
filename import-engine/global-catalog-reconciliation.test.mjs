import test from "node:test";
import assert from "node:assert/strict";
import {canonicalBarcode,planGlobalCatalog} from "./global-catalog-reconciliation.mjs";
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
