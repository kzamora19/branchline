const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const origin = process.env.BRANCHLINE_BROWSER_TEST_ORIGIN || "http://127.0.0.1:4173";

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  const failures = [];
  page.on("pageerror", e => failures.push(e.message));
  try {
    await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
    const demoEntry = page.locator("#enter-demo");
    if (await demoEntry.isVisible()) await demoEntry.click();
    else await page.locator("#demo-role").waitFor({ state: "visible", timeout: 25000 });
    const overview = page.locator('[data-live-page="overview"].active,[data-live-page="inventory"].active');
    await overview.waitFor({ state: "visible", timeout: 25000 });
    const rail = page.locator("#connected-shell > .bl-app-rail");
    assert.equal(await rail.locator(".bl-rail-link").count(), 5);
    assert.equal(await rail.locator(".bl-rail-link").last().getAttribute("aria-label"),"Open MegaPost Studio");
    assert.ok((await rail.boundingBox()).width >= 1000, "Desktop header spans the workspace");
    assert.equal(await page.locator('[data-live-page="apps"]').count(), 0);
    assert.equal(await rail.locator(".bl-r6-branchline-wordart").isVisible(),true,"Desktop workspace wordart remains visible");
    assert.equal(await page.locator("#connected-shell > .connected-sidebar > .branchline-module-label").isVisible(),true);
    await page.setViewportSize({ width: 390, height: 800 });
    assert.equal(await rail.isVisible(), false);
    assert.equal(await page.locator("#connected-shell .bl-mobile-brand").isVisible(), true);
    await page.locator("#connected-menu").click();
    const sidebar=page.locator("#connected-shell > .connected-sidebar");
    await sidebar.evaluate(el=>{if(!el.classList.contains("open"))throw Error("Mobile drawer did not open");});
    assert.equal(await sidebar.locator(":scope > .brand").evaluate(el=>getComputedStyle(el).display),"none","Mobile duplicate Branchline branding must be hidden");
    assert.equal(await sidebar.locator(":scope > .branchline-module-label").isVisible(),true,"Sales Tracker branding remains");
    assert.equal(await sidebar.locator(":scope > .branchline-module-label img").isVisible(),true);
    assert.equal(await sidebar.locator("#connected-nav").isVisible(),true);
    assert.equal(await sidebar.locator("#connected-user-name").isVisible(),true);
    assert.equal(await sidebar.locator("#sign-out").isVisible(),true);
    assert.equal(await page.locator("#connected-menu").isVisible(),true);
    await page.locator("#connected-menu").click();
    assert.equal(await sidebar.evaluate(el=>el.classList.contains("open")),false,"Hamburger still closes drawer");
    assert.equal(await page.locator('[data-live-page="apps"]').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+2),true,
      "No horizontal overflow on mobile");
    assert.deepEqual(failures,[],"Runtime errors: "+failures.join("; "));
    console.log("PASS: Sales navigation omits the duplicate Applications page and preserves shortcuts.");
    const headerPage=await browser.newPage({viewport:{width:1440,height:920}});
    try {
      await headerPage.goto(`${origin}/apps/persistent/`,{waitUntil:"domcontentloaded"});
      const images=headerPage.locator("#workspace-apps button img");
      await images.last().waitFor({state:"visible"});
      assert.equal(await images.count(),5);
      await headerPage.waitForFunction(()=>Array.from(document.querySelectorAll("#workspace-apps button img")).every(img=>img.complete&&img.naturalWidth>0));
      const expected=["ptg.png","sales.png","megaframe.png","megaflyer.png","megapost.svg"];
      for(const width of [1440,390]){
        await headerPage.setViewportSize({width,height:920});
        const icons=await images.evaluateAll(imgs=>imgs.map(img=>{
          const tile=img.parentElement,r=tile.getBoundingClientRect(),style=getComputedStyle(tile),border=getComputedStyle(tile,"::after"),button=tile.parentElement.getBoundingClientRect();
          return {file:img.getAttribute("src").split("?")[0].split("/").pop(),width:r.width,height:r.height,radius:style.borderRadius,overflow:style.overflow,borderColor:border.borderTopColor,borderWidth:border.borderTopWidth,borderRadius:border.borderRadius,buttonWidth:button.width,buttonHeight:button.height,loaded:img.complete&&img.naturalWidth>0,filter:getComputedStyle(img).filter};
        }));
        assert.deepEqual(icons.map(icon=>icon.file),expected.map(name=>"Approved."+name));
        const first=icons[0];
        assert.ok(icons.every(icon=>icon.loaded&&icon.width>0&&Math.abs(icon.width-icon.height)<1&&Math.abs(icon.width-first.width)<1),"All five visible tile shells have the same square dimensions");
        assert.ok(icons.every(icon=>icon.radius===first.radius&&icon.radius==="24%"&&icon.overflow==="hidden"&&icon.borderRadius===first.borderRadius&&icon.borderColor==="rgb(72, 201, 255)"&&icon.borderWidth===first.borderWidth&&parseFloat(icon.borderWidth)>0&&icon.filter==="none"),"All icons share one clipped corner shape and cyan border");
        assert.ok(icons.every(icon=>Math.abs(icon.buttonWidth-first.buttonWidth)<1&&Math.abs(icon.buttonHeight-first.buttonHeight)<1),"All five navigation hit areas remain equal");
      }
      await headerPage.setViewportSize({width:1440,height:920});
      const tiles=headerPage.locator("#workspace-apps .workspace-icon-tile");
      for(let i=0;i<5;i++){
        const tile=tiles.nth(i),outlined=(await tile.screenshot()).toString("base64");
        const hideBorder=await headerPage.addStyleTag({content:"#workspace-apps .workspace-icon-tile::after{visibility:hidden!important}"});
        const original=(await tile.screenshot()).toString("base64");
        await hideBorder.evaluate(el=>el.remove());
        const cyanPixels=await headerPage.evaluate(async ({outlined,original})=>{
          async function pixels(encoded){
            const image=new Image();image.src="data:image/png;base64,"+encoded;await image.decode();
            const canvas=document.createElement("canvas");canvas.width=image.width;canvas.height=image.height;
            const ctx=canvas.getContext("2d");ctx.drawImage(image,0,0);
            return ctx.getImageData(0,0,canvas.width,canvas.height).data;
          }
          const a=await pixels(outlined),b=await pixels(original);let count=0;
          for(let j=0;j<a.length;j+=4)if(a[j+1]>b[j+1]+12&&a[j+2]>b[j+2]+12&&a[j+1]>a[j]+35)count++;
          return count;
        },{outlined,original});
        assert.ok(cyanPixels>8,"Shared cyan border renders on "+expected[i]+": "+cyanPixels);
      }
      console.log("PASS: all five original icons load inside identical visible rounded shells on desktop and mobile; cyan borders render.");
    } finally {await headerPage.close();}
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1});
