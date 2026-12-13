import test from "node:test";
import assert from "node:assert/strict";
import {queueCatalogSync,syncNativeCatalog} from "../catalog-sync-native.mjs";
const storage=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}};
test("queue is dealer-scoped, deduplicated, padded and excludes non-barcode values",()=>{
 const s=storage();queueCatalogSync({dealer_id:"a"},["65729","00065729","bad"],s);queueCatalogSync({dealer_id:"b"},["2"],s);
 assert.deepEqual(JSON.parse(s.getItem("branchline-catalog-sync-v1:a")),["00065729"]);
 assert.deepEqual(JSON.parse(s.getItem("branchline-catalog-sync-v1:b")),["00000002"]);
});
test("non-production environments never load or write production references",async()=>{
 const result=await syncNativeCatalog({salesUrl:"https://staging.supabase.co",profile:{dealer_id:"a",role:"admin"},current:()=>true,loadCore:()=>{throw Error("must not load")}});
 assert.equal(result,null);
});
test("missing PTG session preserves pending queue; non-admin never loads core",async()=>{
 globalThis.localStorage=storage();globalThis.sessionStorage=storage();
 const base={salesUrl:"https://psoopubvdpwztzkdyifa.supabase.co",current:()=>true,codes:["65729"],loadCore:()=>{throw Error("must not load")}};
 const member=await syncNativeCatalog({...base,profile:{dealer_id:"a",role:"manager"}});assert.equal(member.pending,true);
 const admin=await syncNativeCatalog({...base,profile:{dealer_id:"a",role:"admin"}});assert.equal(admin.pending,true);
 assert.deepEqual(JSON.parse(localStorage.getItem("branchline-catalog-sync-v1:a")),["00065729"]);
});
