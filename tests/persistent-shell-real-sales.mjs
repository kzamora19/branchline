import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import path from "node:path";
const origin="http://127.0.0.1:4173";
const browser=await chromium.launch({headless:true,args:["--no-sandbox"]});
try {
  const page=await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:"block"});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  // Mount the actual checked-out Sales Tracker under its real GitHub Pages
  // path, without publishing or using a production account.
  const mime={".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",".mjs":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8",".json":"application/json",".webmanifest":"application/manifest+json",".svg":"image/svg+xml",".png":"image/png",".webp":"image/webp",".woff2":"font/woff2"};
  let salesLoads=0;
  await page.route(origin+"/branchline/**",async route=>{
    const u=new URL(route.request().url());
    const relative=decodeURIComponent(u.pathname.slice("/branchline/".length));
    const file=path.resolve(process.cwd(),relative.endsWith("/")||!relative?relative+"index.html":relative);
    if(!file.startsWith(process.cwd()+path.sep))return route.abort();
    try{
      let body=await readFile(file);
      if(relative==="demo-data.js"){
        body=Buffer.concat([body,Buffer.from(`
          const originalCreateDemo = window.BranchlineDemo.create;
          window.BranchlineDemo.create = options => {
            const demo = originalCreateDemo(options);
            const originalFrom = demo.client.from.bind(demo.client);
            demo.client.from = table => {
              const query = originalFrom(table);
              if(table === "sales" || table === "inventory_stock"){
                const range = query.range.bind(query);
                query.range = (...args) => new Promise(resolve => {
                  if(window.releasedFixtureTables?.has(table)) resolve(range(...args));
                  else window.addEventListener("release-fixture-" + table, () => resolve(range(...args)), {once:true});
                });
              }
              return query;
            };
            return demo;
          };
        `)]);
      }
      if(u.pathname==="/branchline/")salesLoads++;
      return route.fulfill({status:200,contentType:mime[path.extname(file)]||"application/octet-stream",body});
    }catch{return route.fulfill({status:404,body:"Not found"});}
  });
  let ptgLoads=0;
  await page.route(origin+"/first-megasaver-ptg/",route=>{
    ptgLoads++;
    return route.fulfill({contentType:"text/html",body:'<!doctype html><html><head><title>PTG fixture</title></head><body><input aria-label="Unsaved PTG batch"></body></html>'});
  });
  await page.goto(origin+"/branchline/apps/persistent/");
  const header=await page.locator("#workspace-header").elementHandle();
  await page.locator("#workspace-apps [data-app=sales]").click();
  const sales=page.frameLocator("iframe[data-app=sales]");
  await sales.locator("#enter-demo").click({timeout:25000});
  const shell=sales.locator("#connected-shell");
  await shell.waitFor({state:"visible",timeout:25000});
  await sales.locator('[data-live-page="overview"].active,[data-live-page="inventory"].active').waitFor({state:"visible",timeout:25000});
  const animatedLoader=sales.locator(".app-loader");
  await animatedLoader.waitFor({state:"visible"});
  assert.equal(await animatedLoader.locator(".ldr-bar").count(),3);
  assert.ok(await animatedLoader.getByRole("progressbar").getAttribute("aria-valuenow") !== null);
  await sales.locator('[data-live-page="sales"]').click();
  await sales.getByRole("heading",{name:"Sales",exact:true}).waitFor();
  await animatedLoader.waitFor({state:"visible"});
  await sales.locator("body").evaluate(() => {
    window.releasedFixtureTables = new Set(["sales"]);
    window.dispatchEvent(new Event("release-fixture-sales"));
  });
  await sales.locator('[data-live-page="overview"]').click();
  await sales.getByText("Loading inventory data…").waitFor({state:"attached"});
  await sales.getByText("Year-to-date sales",{exact:true}).waitFor();
  await sales.locator('[data-live-page="sales"]').click();
  await animatedLoader.getByRole("progressbar",{name:"Loading inventory"}).waitFor();
  assert.equal(await animatedLoader.getByRole("progressbar").getAttribute("aria-valuenow"),null);
  await sales.locator("body").evaluate(() => {
    window.releasedFixtureTables.add("inventory_stock");
    window.dispatchEvent(new Event("release-fixture-inventory_stock"));
  });
  await animatedLoader.waitFor({state:"hidden"});
  await sales.locator('[data-live-page="sales"].active').waitFor();
  const rail=sales.locator("#connected-shell > .bl-app-rail");
  assert.equal(await rail.evaluate(el=>getComputedStyle(el).display),"none","No duplicate header in actual Sales Tracker");
  assert.equal(await sales.locator("#connected-menu").isVisible(),false,"Desktop uses the Branchline icon for the sidebar");
  const salesName=await sales.locator("#connected-user-name").textContent();
  assert.ok(salesName?.trim());
  await page.waitForFunction(n=>document.querySelector("#account-name").textContent===n,salesName.trim());
  await sales.locator('[data-live-page="sales"]').click();
  await sales.locator('[data-live-page="sales"].active').waitFor({state:"visible"});
  await page.locator("#workspace-apps [data-app=ptg]").click();
  await page.frameLocator("iframe[data-app=ptg]").getByLabel("Unsaved PTG batch").fill("Retained batch");
  await page.locator("#workspace-apps [data-app=sales]").click();
  await sales.locator('[data-live-page="sales"].active').waitFor({state:"visible"});
  assert.equal(salesLoads,1,"Real Sales Tracker document was not reloaded");
  assert.equal(await header.evaluate(el=>el===document.querySelector("#workspace-header")),true);
  await page.locator("#workspace-menu").click();
  assert.equal(await shell.evaluate(el=>el.classList.contains("bl-workspace-collapsed")),true,"Parent menu toggles real Sales Tracker sidebar");
  await page.locator("#workspace-menu").click();
  assert.equal(await shell.evaluate(el=>el.classList.contains("bl-workspace-collapsed")),false);
  await page.locator("#workspace-apps [data-app=ptg]").click();
  assert.equal(await page.frameLocator("iframe[data-app=ptg]").getByLabel("Unsaved PTG batch").inputValue(),"Retained batch");
  assert.equal(ptgLoads,1);
  await page.locator("#workspace-apps [data-app=sales]").click();
  await page.setViewportSize({width:390,height:844});
  assert.equal(await header.evaluate(el=>el===document.querySelector("#workspace-header")),true);
  assert.ok(await page.locator("#workspace-header").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.equal(await sales.locator("#connected-menu").isVisible(),true,"Actual mobile content menu remains reachable");
  assert.deepEqual(errors,[]);
  console.log("PASS: real Sales Tracker demo remains mounted, page selection retained, parent menu and responsive layout work.");
}finally{await browser.close();}
