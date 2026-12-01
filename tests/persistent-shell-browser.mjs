import assert from "node:assert/strict";
import { chromium } from "playwright";
const origin="http://127.0.0.1:4173";
const browser=await chromium.launch({headless:true,args:["--no-sandbox"]});
try{
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 const errors=[];
 page.on("pageerror",e=>errors.push(e.message));
 const apps=[
  {id:"sales",path:"/branchline/",name:"Test Sales Staff With A Very Long Account Name",role:"Account Executive · Corporate Sales and Branch Assignment",header:"bl-app-rail",identity:"bl-r6-account"},
  {id:"ptg",path:"/first-megasaver-ptg/",name:"Test PTG Staff",role:"Team Leader",header:"ptg-universal-app-rail",identity:"ptg-r6-account"},
  {id:"megaframe",path:"/first-megasaver-ptg/studios/?studio=megaframe",name:"Test Frame Staff",role:"Team Leader",header:"protected",identity:"studio"},
  {id:"flyer",path:"/first-megasaver-ptg/studios/?studio=flyer",name:"Test Flyer Staff",role:"Branch Admin",header:"protected",identity:"studio"},
  {id:"megapost",path:"/first-megasaver-ptg/studios/megapost/",name:"Test Post Staff",role:"Team Leader",header:"mp-header",identity:"mp-account"},
  {id:"desk",path:"/first-megasaver-ptg/data-desk/",name:"Test Data Desk Staff",role:"System Admin",header:"ptg-universal-app-rail",identity:"ptg-r6-account"}
 ];
 const counts=new Map();
 for(const app of apps){
  await page.route(origin+app.path,route=>{
   counts.set(app.id,(counts.get(app.id)||0)+1);
   const id=app.identity==="studio"?'id="workspace-account"':'class="'+app.identity+'"';
   const body=app.header==="protected"?'class="bl-protected-shell"':'';
   const menu=app.id==="megapost"?'<nav class="mp-sidebar"><button aria-label="Toggle sidebar" onclick="document.body.dataset.menu=\'opened\'">Tools</button></nav>':'';
   const fixture=`<!doctype html><html><head><title>${app.name}</title></head><body ${body}><header class="${app.header}"><details ${id}><summary><strong>${app.name}</strong><small>${app.role}</small></summary><button class="secondary-button" onclick="document.querySelector('header').hidden=true">Sign out</button></details></header>${menu}<input aria-label="Unsaved draft" value=""><div id="bl-release-check"><button class="bl-update-bell has-notices" aria-expanded="false" onclick="this.setAttribute('aria-expanded','true');document.getElementById('bl-update-dropdown').hidden=false">Updates</button><div id="bl-update-dropdown" hidden>Application notification</div></div><div style="height:1800px"></div></body></html>`;
   return route.fulfill({contentType:"text/html",body:fixture});
  });
 }
 // Real shell, synthetic application documents reflecting each app's account
 // and navigation markup. No production credentials or private editor access.
 await page.goto(origin+"/apps/persistent/");
 const header=await page.locator("#workspace-header").elementHandle();
 const cards=page.locator("#workspace-choices .dashboard-card");
 assert.equal(await cards.count(),6,"Dashboard exposes six approved destinations");
 assert.equal(await page.locator("#workspace-choices [data-app=desk] img").getAttribute("src"),"../../icons/r6/Approved.data-desk.png");
 assert.equal(await page.locator(".dashboard-panel").count(),3);
 assert.equal(await page.locator("#workspace-welcome").evaluate(el=>el.scrollHeight<=el.clientHeight+1),true,"Desktop dashboard fits without scrolling");
 const headerHeight=await page.locator("#workspace-header").evaluate(el=>el.getBoundingClientRect().height);
 const select=async id=>{
   if(id==="desk"){await page.locator("#workspace-account > summary").click();await page.locator("#workspace-account-tools > summary").click();await page.locator("#workspace-desk").click();}
   else await page.locator("#workspace-apps [data-app="+id+"]").click();
   await page.locator("iframe[data-app="+id+"]").waitFor({state:"visible"});
 };
 for(const app of apps){
   await select(app.id);
   const frame=page.frameLocator("iframe[data-app="+app.id+"]");
   await frame.getByLabel("Unsaved draft").fill("Retained "+app.id);
   await page.waitForFunction(name=>document.querySelector("#account-name").textContent===name,app.name);
   assert.equal(await frame.locator("header").evaluate(el=>getComputedStyle(el).display),"none");
   assert.equal(await header.evaluate(el=>el===document.querySelector("#workspace-header")),true);
 }
 for(const app of apps){
   await select(app.id);
   const frame=page.frameLocator("iframe[data-app="+app.id+"]");
   assert.equal(await frame.getByLabel("Unsaved draft").inputValue(),"Retained "+app.id);
   assert.equal(counts.get(app.id),1,"No reload for "+app.id);
   assert.equal(await page.locator("#workspace-content iframe:visible").count(),1);
   for(const other of apps){
     const inactive=await page.frameLocator("iframe[data-app="+other.id+"]").locator("html").evaluate(el=>el.classList.contains("bl-workspace-inactive"));
     assert.equal(inactive,other.id!==app.id,"Foreground marker matches active application");
   }
 }
 await page.locator("#workspace-home").click();
 assert.equal(await page.locator("#workspace-recent button").count(),6,"Continue Working lists retained sessions");
 await page.locator("#workspace-recent [data-app=megapost]").click();
 assert.equal(await page.frameLocator("iframe[data-app=megapost]").getByLabel("Unsaved draft").inputValue(),"Retained megapost");
 assert.equal(await page.locator("#workspace-header").evaluate(el=>el.getBoundingClientRect().height),headerHeight,"Header height remains stable");
 await page.locator("#workspace-menu").click();
 assert.equal(await page.frameLocator("iframe[data-app=megapost]").locator("body").getAttribute("data-menu"),"opened");
 await page.locator("#workspace-notifications").click();
 await page.frameLocator("iframe[data-app=megapost]").getByText("Application notification").waitFor({state:"visible"});
 assert.equal(await page.frameLocator("iframe[data-app=megapost]").locator("header").evaluate(el=>getComputedStyle(el).display),"none");
 await page.locator("#workspace-account > summary").click();
 await page.locator("#account-controls").click();
 await page.waitForFunction(()=>document.querySelector("#account-name").textContent==="Account");
 await select("sales");
 await page.setViewportSize({width:390,height:844});
 assert.equal(await header.evaluate(el=>el===document.querySelector("#workspace-header")),true);
 assert.ok(await page.locator("#workspace-header").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"Mobile header must not overflow horizontally");
 await page.frameLocator("iframe[data-app=sales]").locator(".bl-r6-account strong").evaluate(el=>el.textContent="Updated identity");
 await page.waitForFunction(()=>document.querySelector("#account-name").textContent==="Updated identity",undefined,{timeout:1000});
 await page.frameLocator("iframe[data-app=sales]").locator(".bl-r6-account strong").evaluate((el,name)=>el.textContent=name,apps[0].name);
 await page.waitForFunction(name=>document.querySelector("#account-name").textContent===name,apps[0].name,{timeout:1000});
 const full=await page.locator("#account-name").textContent();
 assert.equal(full,apps[0].name);
 assert.equal(await page.locator("#account-role").textContent(),apps[0].role);
 // Changing the PTG session marker from a child must discard the PTG
 // family of cached frames without discarding the independent Sales session.
 await select("ptg");
 const ptgDoc=page.frameLocator("iframe[data-app=ptg]").locator("body");
 await ptgDoc.evaluate(()=>localStorage.setItem("ptg_app_session_id","synthetic-session"));
 await ptgDoc.evaluate(()=>localStorage.removeItem("ptg_app_session_id"));
 await page.waitForFunction(()=>document.querySelectorAll("#workspace-content iframe").length===1);
 assert.equal(await page.locator("iframe[data-app=sales]").count(),1);
 await select("sales");
 assert.equal(await page.frameLocator("iframe[data-app=sales]").getByLabel("Unsaved draft").inputValue(),"Retained sales");
 assert.equal(await header.evaluate(el=>el===document.querySelector("#workspace-header")),true);
 await page.setViewportSize({width:1440,height:900});
 await page.locator("#workspace-home").click();
 await page.setViewportSize({width:390,height:844});
 assert.ok(await page.locator("#workspace-welcome").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"Mobile dashboard does not overflow horizontally");
 assert.equal(await page.locator("#workspace-recent button").count(),1,"Revoked sessions no longer appear in Continue Working");
 assert.deepEqual(errors,[]);
 console.log("Six application fixtures: persistent header, retained drafts, no extra loads, active controls, sign-out clearing and long mobile identity verified.");
}finally{await browser.close();}
