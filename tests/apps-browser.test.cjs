const { chromium } = require("playwright");
const assert = require("node:assert/strict");

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  const failures = [];
  page.on("pageerror", e => failures.push(e.message));
  try {
    await page.goto("http://127.0.0.1:4173/", { waitUntil: "domcontentloaded" });
    await page.locator("#enter-demo").click();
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
      await headerPage.goto("http://127.0.0.1:4173/apps/persistent/",{waitUntil:"domcontentloaded"});
      const images=headerPage.locator("#workspace-apps button img");
      await images.last().waitFor({state:"visible"});
      assert.equal(await images.count(),5);
      await headerPage.waitForFunction(()=>Array.from(document.querySelectorAll("#workspace-apps button img")).every(img=>img.complete&&img.naturalWidth>0));
      const expected=["ptg.png","sales.png","megaframe.png","megaflyer.png","megapost.svg"];
      for(const width of [1440,390]){
        await headerPage.setViewportSize({width,height:920});
        const icons=await images.evaluateAll(imgs=>imgs.map(img=>({file:img.getAttribute("src").split("?")[0].split("/").pop(),filter:getComputedStyle(img).filter,width:img.getBoundingClientRect().width,height:img.getBoundingClientRect().height,loaded:img.complete&&img.naturalWidth>0})));
        assert.deepEqual(icons.map(icon=>icon.file),expected.map(name=>"Approved."+name));
        assert.ok(icons.slice(0,4).every(icon=>icon.filter.includes("workspace-app-icon-outline")),"Four original icons use cyan contour");
        assert.equal(icons[4].filter,"none","MegaPost retains its built-in cyan border");
        assert.ok(icons.every(icon=>icon.loaded&&icon.width>0&&Math.abs(icon.width-icon.height)<1),"All five official header icons must load as squares");
        assert.ok(icons.slice(0,4).every(icon=>Math.abs(icon.width-icons[0].width)<1),"Other four header icons remain equally sized");
        assert.ok(Math.abs(icons[4].width/icons[0].width-.86/.93)<.01,"MegaPost has only the intended optical size compensation");
        const buttons=await headerPage.locator("#workspace-apps button").evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().width));
        assert.ok(buttons.every(w=>Math.abs(w-buttons[0])<1),"All five button hit areas remain equal");
      }
      await headerPage.setViewportSize({width:1440,height:920});
      for(let i=0;i<4;i++){
        const button=headerPage.locator("#workspace-apps button").nth(i),img=images.nth(i);
        const outlined=(await button.screenshot()).toString("base64");
        await img.evaluate(el=>el.style.filter="none");
        const original=(await button.screenshot()).toString("base64");
        await img.evaluate(el=>el.style.removeProperty("filter"));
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
        assert.ok(cyanPixels>8,"The cyan contour must actually render on "+expected[i]+": "+cyanPixels);
      }
      console.log("PASS: all five official header icons load with optical sizing; all four cyan outlines render in Chromium.");
    } finally {await headerPage.close();}
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1});
