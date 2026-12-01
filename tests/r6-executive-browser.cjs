const { chromium } = require("playwright");
const assert = require("node:assert/strict");
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const context=await browser.newContext({serviceWorkers:"block",viewport:{width:1440,height:900}});
    await context.route("**/*",r=>new URL(r.request().url()).origin==="http://127.0.0.1:4173"?r.continue():r.abort());
    const page=await context.newPage(), errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("dialog",async d=>{errors.push(d.message());await d.dismiss();});
    await page.goto("http://127.0.0.1:4173/branchline/",{waitUntil:"domcontentloaded"});
    await page.locator("#demo-role").waitFor({timeout:30000});
    const panel=page.getByRole("region",{name:"Executive Management Dashboard"});
    assert.equal(await page.locator("#demo-role").inputValue(),"admin");
    assert.equal(await page.locator("#login-form").isVisible(),false);
    await panel.waitFor({timeout:30000});
    for(const label of ["Recorded net sales","PS coaching indicators","Management report downloads","Period comparisons & source coverage","Inventory review","Inventory Health Analysis","Projected target achievement","Net profit margin"]){
      assert.ok(await panel.getByText(label,{exact:false}).first().count(),label+" absent");
    }
    const health=panel.getByRole("region",{name:"Inventory Health Analysis"});
    await health.waitFor();
    const group=health.locator("details").first();
    await group.locator("summary").click();
    assert.equal(await group.getAttribute("open"),"");
    assert.equal(await group.locator("table").isVisible(),true);
    const scorecard=panel.getByRole("region",{name:"PS Performance Scorecard"});
    await scorecard.getByText("Preview scorecard weights",{exact:true}).click();
    await scorecard.getByRole("button",{name:"Validate draft weights"}).click();
    assert.match(await scorecard.locator("[data-r6-score-status]").textContent(),/Draft valid: 100%/);
    await scorecard.locator('[data-r6-score-weight="achievement"]').fill("41");
    await scorecard.getByRole("button",{name:"Validate draft weights"}).click();
    assert.match(await scorecard.locator("[data-r6-score-status]").textContent(),/must total 100%/);
    const question=panel.getByText("Why are we behind our monthly target?",{exact:true});
    await question.click();
    await question.locator("..").getByRole("button",{name:"View supporting analysis"}).click();
    assert.equal(await panel.locator("#r6-sales-diagnostic").getAttribute("open"),"");
    await panel.getByRole("button",{name:"Explore company-to-transaction drill-down"}).click();
    const drill=page.getByRole("dialog",{name:"Universal analytical drill-down"});
    await drill.waitFor();
    const first=drill.locator("[data-r6-drill-row]").first();
    if(await first.count()){
      await first.click();assert.ok(await drill.getByRole("heading",{name:"District",exact:true}).count());
      await drill.getByRole("button",{name:"Back one level"}).click();
      assert.ok(await drill.getByRole("heading",{name:"Company",exact:true}).count());
    }
    await drill.getByRole("button",{name:"Close",exact:true}).last().click();
    await page.locator("#demo-role").selectOption("ps");
    await panel.waitFor({state:"detached",timeout:30000});
    assert.deepEqual(errors,[]);
    const workspace=await context.newPage();
    const shellErrors=[];workspace.on("pageerror",e=>shellErrors.push(e.message));
    await workspace.goto("http://127.0.0.1:4173/branchline/apps/persistent/",{waitUntil:"domcontentloaded"});
    await workspace.getByRole("button",{name:"View local workspace health"}).click();
    const healthDialog=workspace.getByRole("dialog",{name:"R6 Workspace Health · Local observation"});
    await healthDialog.waitFor();
    assert.equal(await healthDialog.locator("tbody tr").count(),6);
    assert.equal(await healthDialog.getByText("Not opened",{exact:true}).count(),6);
    await healthDialog.getByRole("button",{name:"Close",exact:true}).click();
    await workspace.locator("#workspace-apps [data-app='sales']").click();
    const salesFrame=workspace.locator("iframe[data-app='sales']");
    await salesFrame.waitFor();
    await workspace.waitForFunction(()=>document.querySelector("iframe[data-app='sales']")?.dataset.ready==="true");
    await salesFrame.evaluate(f=>f.dataset.r6TestIdentity="kept");
    await workspace.getByRole("button",{name:"Branchline Workspace Home"}).click();
    await workspace.getByRole("button",{name:"View local workspace health"}).click();
    const row=healthDialog.getByRole("row").filter({hasText:"Sales Tracker"});
    assert.match(await row.innerText(),/Local document observed/);
    await healthDialog.getByRole("button",{name:"Close",exact:true}).click();
    await workspace.locator("#workspace-apps [data-app='sales']").click();
    assert.equal(await salesFrame.getAttribute("data-r6-test-identity"),"kept");
    const assistantButton=workspace.getByRole("button",{name:"Branchline Assistant",exact:true});
    await assistantButton.waitFor();
    const inside=workspace.frameLocator('iframe[data-app="sales"]');
    await inside.locator("#demo-role").waitFor();
    await inside.locator("#demo-role").selectOption("admin");
    const managementPanel=inside.getByRole("region",{name:"Management review assistant"});
    await managementPanel.waitFor();
    // Static legacy forms are intentionally mounted but hidden. They must
    // not be mistaken for a visible dialog that contains unsaved work.
    assert.ok(await inside.locator('[hidden] [role="dialog"][aria-modal="true"]').count()>0);
    await assistantButton.click();
    const helper=workspace.locator(".bl-help-panel");
    const managementQuestions=helper.getByRole("region",{name:"Management questions"});
    await managementQuestions.getByRole("button",{name:"Why are we behind our monthly target?",exact:true}).click();
    const targetQuestion=managementPanel.locator('[data-r6-management-question="target-pace"]');
    await targetQuestion.locator("summary").waitFor();
    try { await targetQuestion.locator("p").first().waitFor({timeout:10000}); } catch(error) { console.error("Management navigation diagnostics:",await helper.textContent(),await targetQuestion.getAttribute("open"),await salesFrame.getAttribute("src"));throw error; }
    assert.equal(await targetQuestion.getAttribute("open"),"");
    await helper.waitFor({state:"hidden",timeout:10000});
    assert.equal(await helper.isVisible(),false);
    assert.equal(await salesFrame.getAttribute("data-r6-test-identity"),"kept");
    // A real visible authorized dialog must still block assistant navigation.
    await inside.getByRole("button",{name:"Explore company-to-transaction drill-down"}).click();
    const openDialog=inside.getByRole("dialog",{name:"Universal analytical drill-down"});
    await openDialog.waitFor();
    await assistantButton.click();
    await managementQuestions.getByRole("button",{name:"Why are we behind our monthly target?",exact:true}).click();
    await helper.getByText("Close or save the open Sales Tracker dialog before reviewing management questions.",{exact:true}).waitFor();
    assert.equal(await openDialog.isVisible(),true);
    await helper.getByRole("button",{name:"Close",exact:true}).click();
    await openDialog.getByRole("button",{name:"Close",exact:true}).last().click();
    await inside.locator("#demo-role").selectOption("ps");
    await managementPanel.waitFor({state:"detached"});
    await assistantButton.click();
    await managementQuestions.getByRole("button",{name:"Which PS needs coaching?",exact:true}).click();
    await helper.getByText("Open Overview in Sales Tracker with an authorized management role, then select the question again. No management answer was exposed.",{exact:true}).waitFor({timeout:10000});
    assert.equal(await managementPanel.count(),0);
    await helper.getByRole("button",{name:"Close",exact:true}).click();
    await workspace.getByRole("button",{name:"Announcements & Updates",exact:true}).click();
    const localNotices=workspace.getByRole("dialog",{name:"R6 announcements and updates"});
    await localNotices.getByText(/Production release checks and live announcements are disabled/).waitFor();
    await localNotices.getByRole("button",{name:"Close",exact:true}).click();
    assert.deepEqual(shellErrors,[]);
    await workspace.close();
    console.log("PASS: local fictional-data executive dashboard appears for administrator and is not exposed to PS.");
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
