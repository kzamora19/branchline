import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=readFileSync(new URL("../auth-app.js",import.meta.url),"utf8");
const start=source.indexOf("  function productSuggestions(");
const search=source.slice(start,source.indexOf("  const productLabel =",start));
const norm=source.slice(source.indexOf("  function normBarcode("),source.indexOf("  const PAYMENT_FALLBACK"));
const {productSuggestions,saleSearchStockLabel}=Function(norm+"\n"+search+"\nreturn {productSuggestions,saleSearchStockLabel};")();
const product={barcode:"00065729",brand:"LG",model_description:"LG PARTY SPEAKER XBOOM POWER5000"};
test("products are discoverable without stock or sale history; short exact barcode is prioritized",()=>{
 const catalog=[{barcode:"16572900",brand:"OTHER",model_description:"POWER5000"},product];
 assert.deepEqual(productSuggestions("POWER5000",catalog),catalog);
 assert.deepEqual(productSuggestions("65729",catalog),[product,catalog[0]]);
 assert.deepEqual(productSuggestions("lg power5000",catalog),[product]);
 assert.deepEqual(productSuggestions("",catalog),[]);
});
test("exact barcode remains visible beyond result cap",()=>{
 const items=Array.from({length:40},(_,i)=>({barcode:String(i).padStart(8,"0"),brand:"LG",model_description:"65729 SPEAKER"}));
 assert.equal(productSuggestions("65729",[...items,product]).length,30);
 assert.equal(productSuggestions("65729",[...items,product])[0],product);
});
test("stock labels distinguish no stock, unknown and available stock",()=>{
 assert.equal(saleSearchStockLabel({quantity:0},true),"Out of stock · 0 available");
 assert.equal(saleSearchStockLabel(null,true),"Inventory not initialized");
 assert.equal(saleSearchStockLabel({quantity:66},false),"Stock not verified");
 assert.equal(saleSearchStockLabel({quantity:2},true),"Available: 2 in selected branch");
});
test("new sale shortages are non-blocking; corrections and central pilot retain stock checks",()=>{
 assert.match(source,/productSuggestions\(event\.target\.value, catalog\)/);
 assert.match(source,/saleSearchStockLabel\(inventoryStockFor\(saleBranch, item\.barcode\)/);
 assert.match(source,/const blocked = saleGroups\(\)\.find\(group => stockState\(group\.product, group\.qty\)\.blocked/);
 assert.match(source,/event\.stopImmediatePropagation\(\);\s*notifyAvailability\(blocked\.row, true\)/);
 assert.match(source,/const allowStockShortage = !sale && !centralSale/);
 assert.match(source,/if \(allowStockShortage\) return;\s*const blocked/);
 assert.match(source,/if \(\(sale \|\| centralSale\) && state\.blocked\) throw new Error/);
 assert.match(source,/allowStockShortage && inventoryReady && serialShortage\) manualModes\.add/);
 assert.doesNotMatch(source,/Search the complete branch catalog\. For new sales/);
 assert.doesNotMatch(source,/Inventory mismatch\./);
 assert.match(source,/Available: \$\{stock\.quantity\} · no serial required/);
 assert.match(source,/Inventory temporarily unavailable · stock not verified/);
 assert.doesNotMatch(source,/name="show_unavailable"/);
 assert.match(source,/data-confirm-manual required/);
});

test("PS and AE initial inventory reuse the scoped product catalog without catalog RPC or price re-read",async()=>{
 const calls=[];
 const product={branch_id:"santiago",barcode:"00053845",model_description:"Vacuum cleaner",brand:"Test",category:"Appliance",sub_category:"Cleaning",srp:4870};
 const inventoryClient={
   rpc(name){calls.push(name);return query();},
   from(name){calls.push(name);return query();}
 };
 function query(){return {select(){return this;},order(){return this;},range(){return Promise.resolve({data:[],error:null});}};}
 const from=source.indexOf("  async function fetchPagedRows(");
 const to=source.indexOf("  async function refreshInventoryData(",from);
 const load=Function("currentProfile","managesInventory","checkResult",source.slice(from,to)+"\nreturn loadInventoryData;");
 const check=(result,label)=>{if(result.error)throw Error(label+": "+result.error.message);return result.data;};
 for(const role of ["ps","ae"]){
   calls.length=0;
   const loader=load({role,branch_id:"santiago"},()=>false,check);
   const result=await loader(inventoryClient,undefined,Promise.resolve({data:[product],error:null}));
   assert.deepEqual(result.inventoryCatalog,[{...product,missing_srp:false}]);
   assert.ok(!calls.includes("inventory_catalog"));
   assert.ok(!calls.includes("products"));
   assert.ok(calls.includes("inventory_stock"));
   assert.ok(calls.includes("inventory_serials"));
   await assert.rejects(loader(inventoryClient,undefined,Promise.resolve({data:[{...product,branch_id:"other"}],error:null})),/Unexpected branch/);
 }
});
test("inventory RPC retries only transient read timeouts",async()=>{
 const start=source.indexOf("  async function fetchPagedRows(");
 const end=source.indexOf("  async function loadInventoryData(",start);
 const fetch=Function("setTimeout",source.slice(start,end)+"\nreturn fetchInventoryRpc;")(resolve=>resolve());
 let attempts=0;
 const rpc=error=>({rpc(){return {order(){return this;},range(){attempts++;return Promise.resolve(attempts===1?{data:null,error}:{data:[{barcode:"1"}],error:null});}};}});
 assert.deepEqual(await fetch("inventory_catalog",["barcode"],rpc({code:"57014",message:"canceling statement due to statement timeout"})),[{barcode:"1"}]);
 assert.equal(attempts,2);
 attempts=0;
 await assert.rejects(fetch("inventory_catalog",["barcode"],rpc({code:"42501",message:"permission denied"})),/permission denied/);
 assert.equal(attempts,1);
});
test("unverified inventory cannot be submitted and is not described as uninitialized",()=>{
 assert.match(source,/if \(liveData\.inventoryPending\) throw new Error\("Inventory is still loading/);
 assert.match(source,/Inventory temporarily unavailable · stock not verified/);
 assert.match(source,/if \(liveData\.inventoryError\) throw new Error\(liveData\.inventoryError\)/);
});
