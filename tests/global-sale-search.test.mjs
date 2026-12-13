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
test("normal sale submit checks and manual late-sale confirmation stay separate from search",()=>{
 assert.match(source,/productSuggestions\(event\.target\.value, catalog\)/);
 assert.match(source,/saleSearchStockLabel\(inventoryStockFor\(saleBranch, item\.barcode\)/);
 assert.match(source,/const blocked = saleGroups\(\)\.find\(group => stockState\(group\.product, group\.qty\)\.blocked/);
 assert.match(source,/event\.stopImmediatePropagation\(\);\s*notifyAvailability\(blocked\.row, true\)/);
 assert.match(source,/form\.elements\.show_unavailable\.checked && stock\?\.serialized === false && stock\.quantity === 0/);
 assert.match(source,/data-confirm-manual required/);
});
