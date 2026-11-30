import assert from "node:assert/strict";
import { chromium } from "playwright";
const origin="http://127.0.0.1:4173";
const browser=await chromium.launch({headless:true,args:["--no-sandbox"]});
try{
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 const errors=[];
 page.on("pageerror",e=>errors.push(e.message));
 const fixture=(name,role,kind)=>`<!doctype html><html><head><title>${name}</title></head><body><header class="${kind}"><details class="bl-r6-account"><summary><strong>${name}</strong><small>${role}</small></summary></details></header><input aria-label="Unsaved draft" value=""><div style="height:1800px"></div></body></html>`;
 await page.route(origin+"/branchline/",r=>r.fulfill({contentType:"text/html",body:fixture("Test Sales Staff","Account Executive · Corporate","bl-app-rail")}));
 await page.route(origin+"/first-megasaver-ptg/",r=>r.fulfill({contentType:"text/html",body:fixture("Test PTG Staff","Team Leader","ptg-universal-app-rail")}));
 // Real preview shell assets are served from the checkout; only application
 // documents are synthetic to avoid accessing production sessions.
 await page.goto(origin+"/apps/persistent/");
 const header=await page.locator("#workspace-header").elementHandle();
 await page.locator("#workspace-apps [data-app=sales]").click();
 const sales=page.frameLocator("iframe[data-app=sales]");
 await sales.getByLabel("Unsaved draft").fill("Unsaved invoice note");
 await page.waitForFunction(()=>document.querySelector("#account-name").textContent==="Test Sales Staff");
 assert.equal(await sales.locator("header").evaluate(el=>getComputedStyle(el).display),"none");
 await page.locator("#workspace-apps [data-app=ptg]").click();
 const ptg=page.frameLocator("iframe[data-app=ptg]");
 await ptg.getByLabel("Unsaved draft").fill("PTG batch retained");
 await page.waitForFunction(()=>document.querySelector("#account-role").textContent==="Team Leader");
 assert.equal(await page.locator("iframe[data-app=sales]").count(),1);
 assert.equal(await page.locator("iframe[data-app=sales]").isVisible(),false);
 await page.locator("#workspace-apps [data-app=sales]").click();
 assert.equal(await sales.getByLabel("Unsaved draft").inputValue(),"Unsaved invoice note");
 assert.equal(await header.evaluate(el=>el===document.querySelector("#workspace-header")),true);
 await sales.locator("header").evaluate(el=>{el.hidden=true;});
 await page.waitForFunction(()=>document.querySelector("#account-name").textContent==="Account");
 await sales.locator("header").evaluate(el=>{el.hidden=false;});
 await page.waitForFunction(()=>document.querySelector("#account-name").textContent==="Test Sales Staff");
 await page.locator("#workspace-home").click();
 await page.locator("#workspace-apps [data-app=ptg]").click();
 assert.equal(await ptg.getByLabel("Unsaved draft").inputValue(),"PTG batch retained");
 await page.setViewportSize({width:390,height:844});
 assert.equal(await header.evaluate(el=>el===document.querySelector("#workspace-header")),true);
 assert.ok(await page.locator("#workspace-header").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"Mobile header must not overflow horizontally");
 assert.deepEqual(errors,[]);
 console.log("Persistent shell: header identity retained; application frames, drafts, account role and mobile width verified.");
}finally{await browser.close();}
