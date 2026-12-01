import assert from "node:assert/strict";
import {chromium} from "playwright";
const origin="http://127.0.0.1:4173";
const browser=await chromium.launch({headless:true});
try{
 const ctx=await browser.newContext({serviceWorkers:"allow",viewport:{width:1280,height:800}});
 const page=await ctx.newPage();
 await page.goto(origin+"/apps/",{waitUntil:"domcontentloaded"});
 await page.waitForURL(origin+"/apps/persistent/");
 await page.locator("#workspace-header").waitFor({state:"visible"});
 await page.waitForFunction(async()=>!!navigator.serviceWorker.controller,undefined,{timeout:45000});
 const cacheDetails=await page.evaluate(async()=>{
   await navigator.serviceWorker.ready;
   const names=await caches.keys();
   const records=await Promise.all(names.filter(n=>n.startsWith("branchline-shell-")).map(async name=>({name,urls:(await (await caches.open(name)).keys()).map(r=>r.url)})));
   const registration=await navigator.serviceWorker.getRegistration();
   return {scope:registration?.scope,controller:navigator.serviceWorker.controller?.scriptURL,records};
 });
 console.log("Service worker cache:",JSON.stringify({scope:cacheDetails.scope,controller:cacheDetails.controller,caches:cacheDetails.records.map(r=>({name:r.name,count:r.urls.length,entries:r.urls.filter(url=>new URL(url).pathname.includes("/apps/"))}))}));
 assert.equal(cacheDetails.scope,origin+"/");
 for(const entry of ["/apps/","/apps/?legacy=1","/apps/persistent/"]){
   assert.ok(cacheDetails.records.some(r=>r.urls.includes(origin+entry)),"Precached "+entry);
 }
 await ctx.setOffline(true);
 await page.goto(origin+"/apps/",{waitUntil:"domcontentloaded"});
 await page.waitForURL(origin+"/apps/persistent/");
 await page.locator("#workspace-header").waitFor({state:"visible"});
 await page.goto(origin+"/apps/?legacy=1",{waitUntil:"domcontentloaded"});
 await page.locator("nav.cards").waitFor({state:"visible"});
 assert.equal(new URL(page.url()).search,"?legacy=1");
 console.log("PASS: existing installed start route, service-worker cache, offline shell and offline legacy fallback.");
 await ctx.close();
}finally{await browser.close();}
