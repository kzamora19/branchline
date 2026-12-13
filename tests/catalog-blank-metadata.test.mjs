import test from "node:test";
import assert from "node:assert/strict";
import {detect} from "../import-engine/core.mjs";
import {prepareImport,createImportJobs} from "../unified-import.mjs";
test("catalog-only import accepts missing brands and classification fields",()=>{
 const rows=[["Barcode","Description","Brand","Category","Subcategory","SRP"],["00065415","EXTREME ACCORDION (PINE COLOR)","","HOME DECOR","BLINDS/CURTAINS",100],["00065416","EXTREME ACCORDION (TEAK COLOR)","","HOME DECOR","BLINDS/CURTAINS",100],["00000001","LG PARTY SPEAKER XBOOM","LG","AUDIO","SPEAKER",1000]];
 const sheet={id:"fixture",file:"synthetic.xlsx",name:"Products",rows,config:{...detect(rows),role:"products"}};
 const preview=prepareImport([sheet],{branches:["a","b","c","d"].map(id=>({id})),operations:["catalog"],asOf:"2026-12-13",today:"2026-12-13"},{});
 assert.equal(preview.valid,true);assert.equal(preview.catalog.length,3);
 assert.equal(preview.catalog.find(x=>x.barcode==="00065415").brand,"");
 assert.equal(preview.catalog.find(x=>x.barcode==="00065416").brand,"");
 assert.equal(createImportJobs(preview,()=>"test")[0].params.p_items.length,3);
});
