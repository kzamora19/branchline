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
 const cached=await page.evaluate(async()=>{const keys=await caches.keys();const name=keys.find(n=>n.startsWith("branchline-shell-"));if(!name)return [];return (await (await caches.open(name)).keys()).map(r=>new URL(r.url).pathname+new URL(r.url).search);});
 for(const path of ["/apps/","/apps/?legacy=1","/apps/persistent/"])assert.ok(cached.includes(path),"Precached "+path);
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
