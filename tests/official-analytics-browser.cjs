const { chromium } = require("playwright");
const assert = require("node:assert/strict");
(async()=>{
  const origin=process.env.BRANCHLINE_BROWSER_TEST_ORIGIN||"http://127.0.0.1:4173";
  const browser=await chromium.launch({headless:true});
  try{
    const context=await browser.newContext({serviceWorkers:"block",viewport:{width:1440,height:900}});
    await context.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    const page=await context.newPage(), errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("dialog",async d=>{errors.push(d.message());await d.dismiss();});
    await page.goto(`${origin}/branchline/`,{waitUntil:"domcontentloaded"});
    await page.locator("#demo-role").waitFor({timeout:30000});
    const panel=page.getByRole("region",{name:"Executive Management Dashboard"});
    assert.equal(await page.locator("#demo-role").inputValue(),"admin");
    assert.equal(await page.locator("#login-form").isVisible(),false);
    await panel.waitFor({timeout:30000});
    if(process.argv.includes("--overview-scorecards")){
      const totals=page.locator("details.overview-summary").filter({has:page.locator("summary").getByText("Sales totals",{exact:true})});
      const kpis=panel.locator("#r6-executive-kpis");
      assert.equal(await kpis.locator(":scope > .connected-metrics > article").count(),6);
      await kpis.locator(":scope > summary").click();
      assert.equal(await kpis.locator(":scope > .connected-metrics").isVisible(),false);
      await kpis.locator(":scope > summary").click();
      await totals.locator(":scope > summary").click();
      assert.equal(await totals.locator(".connected-metrics").isVisible(),false);
      await totals.locator(":scope > summary").click();
      assert.equal(await panel.locator("[data-scorecard-evidence]").count(),0,"Individual scorecards must not crowd Overview");
      const charts=page.locator("details.overview-summary").filter({has:page.locator("summary").getByText("Sales charts",{exact:true})});
      assert.equal(await charts.getAttribute("open"),null);
      await charts.locator(":scope > summary").click();
      assert.equal(await charts.locator(".connected-charts").isVisible(),true);
      for(const role of ["admin","manager","district_manager"]){
        await page.locator("#demo-role").selectOption(role);
        await panel.waitFor();
        const ranking=page.locator('section[data-pie-source="psrank"]');
        const toggle=ranking.getByRole("button",{name:"Product Specialist ranking",exact:true});
        if(await toggle.getAttribute("aria-expanded")==="false")await toggle.click();
        const first=ranking.locator("[data-ps-detail]").first();
        const name=await first.locator("td").nth(1).textContent();
        const coaching=panel.locator("details").filter({has:page.locator("summary").getByText("PS coaching indicators",{exact:true})});
        const recorded=await coaching.getByRole("row",{includeHidden:true}).filter({has:page.getByRole("cell",{name,exact:true,includeHidden:true})}).locator("td").allTextContents();
        await first.click();
        const sales=page.getByRole("dialog",{name:name+" · sales",exact:true});
        await sales.waitFor();
        const rows=await sales.locator("[data-breakdown-lines] tbody").innerText();
        await sales.getByRole("button",{name:"View performance scorecard for "+name,exact:true}).click();
        const score=page.getByRole("dialog",{name:name+" · Performance scorecard",exact:true});
        await score.waitFor();
        assert.equal(await score.locator("[data-ps-scorecard-metrics] tbody tr").count(),13);
        for(const [metric,column] of [["Target achievement",4],["Average purchase",7],["Purchase sales per recorded purchase day",8],["Recorded purchase days",5],["Customer conversion on counted days",13]]){
          const value=score.getByRole("row").filter({has:page.getByRole("cell",{name:metric,exact:true})}).locator("td").nth(1);
          assert.equal(await value.textContent(),recorded[column],metric+" must match the existing coaching report");
        }
        assert.match(await score.locator(".dlg-intro").textContent(),/Selling price basis/);
        assert.match(await score.getByRole("row",{name:/Composite score/}).textContent(),/approved benchmarks and complete evidence required/);
        await score.getByRole("button",{name:"Back to PS sales",exact:true}).click();
        await sales.waitFor();
        assert.equal(await sales.locator("[data-breakdown-lines] tbody").innerText(),rows);
        await sales.getByRole("button",{name:"View performance scorecard for "+name,exact:true}).click();
        await score.getByRole("button",{name:"View recorded sales for "+name,exact:true}).click();
        const drill=page.getByRole("dialog",{name:"Universal analytical drill-down"});
        await drill.waitFor();
        assert.ok((await drill.locator(".dlg-intro").textContent()).endsWith("· "+name+"."));
        await drill.getByRole("button",{name:"Close",exact:true}).last().click();
      }
      await page.setViewportSize({width:390,height:844});
      await page.locator('section[data-pie-source="psrank"] [data-ps-detail]').first().click();
      await page.getByRole("button",{name:/View performance scorecard for/}).click();
      const mobileScore=page.getByRole("dialog",{name:/· Performance scorecard$/});
      await mobileScore.waitFor();
      const bounds=await mobileScore.boundingBox();
      assert.ok(bounds.x>=0&&bounds.x+bounds.width<=391,"Scorecard must fit a narrow viewport");
      await mobileScore.getByRole("button",{name:"Close",exact:true}).last().click();
      await page.locator("#demo-role").selectOption("ps");
      await panel.waitFor({state:"detached"});
      assert.equal(await page.locator("[data-ps-scorecard-metrics]").count(),0);
      assert.deepEqual(errors,[]);
      console.log("PASS: collapsible Overview, three management roles, individual scorecard, evidence drill-down and return to unchanged PS sales.");
      return;
    }
    await page.evaluate(() => {
      const help = window.BranchlineHelpPanel.create({ document });
      help.open("assistant", "sales-tracker");
    });
    const managementLink = page.getByRole("button", { name: "Open Sales Tracker management review" });
    await managementLink.click();
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Management review assistant");

    for(const label of ["Recorded net sales","PS coaching indicators","Management report downloads","Period comparisons & source coverage","Inventory review","Inventory Health Analysis","Projected target achievement","Net profit margin"]){
      assert.ok(await panel.getByText(label,{exact:false}).first().count(),label+" absent");
    }
    const comparisonSummary = panel.getByText("Period comparisons & source coverage", { exact: true });
    await comparisonSummary.click();
    const comparisonTable = comparisonSummary.locator("..");
    const evidenceLinks = comparisonTable.locator("[data-period-evidence-from]");
    assert.ok(await evidenceLinks.count() >= 2, "current and prior period invoice links required");
    for (let i=0; i<2; i++) {
      const link = evidenceLinks.nth(i);
      const from = await link.getAttribute("data-period-evidence-from");
      const to = await link.getAttribute("data-period-evidence-to");
      const label = await link.getAttribute("data-period-evidence-label");
      await link.click();
      const modal = page.getByRole("dialog", { name: "Universal analytical drill-down" });
      await modal.waitFor();
      const intro = await modal.locator(".dlg-intro").textContent();
      assert.ok(intro.startsWith(from+" to "+to+" · "), "drill-down must preserve clicked date range");
      assert.ok(intro.includes(label), "drill-down must identify clicked comparison");
      assert.ok(intro.includes("Selling price"), "executive comparison uses selling-price basis");
      await modal.getByRole("button", { name: "Close", exact: true }).last().click();
    }
    const quality=panel.locator("#r6-quality");
    await quality.locator("summary").first().click();
    assert.ok(await quality.getByText("Data Quality Center",{exact:true}).isVisible());
    for(const group of await quality.locator("details").all())await group.locator("summary").click();
    await quality.getByRole("button",{name:"Saved correction register"}).click();
    const register=page.getByRole("dialog",{name:"Data Quality Center · Saved reviews"});
    assert.match(await register.locator("[data-quality-register]").textContent(),/demo is read-only/);
    await register.getByRole("button",{name:"Close",exact:true}).last().click();
    await quality.getByRole("button",{name:"Connected source checks"}).click();
    const sourceChecks=page.getByRole("dialog",{name:"Data Quality Center · Connected source checks"});
    assert.match(await sourceChecks.locator("[data-quality-sources]").textContent(),/not available in the synthetic demo/);
    await sourceChecks.getByRole("button",{name:"Close",exact:true}).last().click();
    const track=quality.getByRole("button",{name:"Track correction"}).first();
    if(await track.count()){
      await track.click();
      const review=page.getByRole("dialog",{name:"Data Quality Center · Review case"});
      await review.waitFor();
      assert.match(await review.locator("[data-quality-case-body]").textContent(),/demo is read-only/);
      assert.ok(await review.getByRole("button",{name:"Save review state"}).isDisabled());
      await review.getByRole("button",{name:"Close",exact:true}).click();
    }
    const health=panel.getByRole("region",{name:"Inventory Health Analysis"});
    await health.waitFor();
    assert.equal(await health.locator("details.inventory-health-panel").getAttribute("open"),"");
    const group=health.locator("details.inventory-health-group").first();
    await group.locator("summary").click();
    assert.equal(await group.getAttribute("open"),"");
    assert.equal(await group.locator("table").isVisible(),true);
    const stockEvidence=health.locator("[data-inventory-evidence-select]").first();
    if(await stockEvidence.count()){
      const stockGroup=stockEvidence.locator("xpath=ancestor::details[1]");
      if(await stockGroup.getAttribute("open")===null)await stockGroup.locator("summary").click();
      await stockEvidence.selectOption({index:1});
      await stockGroup.getByRole("button",{name:"View 90-day recorded invoices"}).click();
      const inventoryDrill=page.getByRole("dialog",{name:"Universal analytical drill-down"});
      await inventoryDrill.waitFor();
      const intro=await inventoryDrill.locator(".dlg-intro").textContent();
      assert.ok(intro.includes("1 authorized branch(es)"));
      assert.ok(intro.includes("Inventory barcode"));
      await inventoryDrill.getByRole("button",{name:"Close",exact:true}).last().click();
    }

    const returns = panel.locator("details").filter({
      has: page.getByText("Returns, fulfillment and staff sales", { exact: true }),
    });
    await returns.locator("summary").click();
    await returns.getByRole("button", { name: "View recorded return reasons" }).click();
    const returnReport = page.getByRole("dialog", { name: "Recorded sales returns" });
    assert.match(await returnReport.locator("[data-return-report-status]").textContent(), /synthetic demo/);
    await returnReport.getByRole("button", { name: "Close", exact: true }).last().click();
    const scorecard=panel.getByRole("region",{name:"PS Performance Scorecard"});
    await scorecard.getByText("PS Performance Scorecard tools",{exact:true}).click();
    await scorecard.getByText("Preview scorecard weights",{exact:true}).click();
    await scorecard.getByRole("button",{name:"Validate draft weights"}).click();
    assert.match(await scorecard.locator("[data-r6-score-status]").textContent(),/Draft valid: 100%/);
    await scorecard.locator('[data-r6-score-weight="achievement"]').fill("41");
    await scorecard.getByRole("button",{name:"Validate draft weights"}).click();
    assert.match(await scorecard.locator("[data-r6-score-status]").textContent(),/must total 100%/);
    await scorecard.locator('[data-r6-score-weight="achievement"]').fill("40");
    await scorecard.getByRole("button",{name:"Test fictional score"}).click();
    assert.match(await scorecard.locator("[data-score-sandbox-status]").textContent(),/unavailable/i);
    for(const key of ["achievement","conversion","average","attachment","consistency","compliance"]){
      const value=key==="average"?"10000":"80";
      await scorecard.locator('[data-score-benchmark="'+key+'"]').fill(value);
      await scorecard.locator('[data-score-sample="'+key+'"]').fill(value);
    }
    await scorecard.getByRole("button",{name:"Test fictional score"}).click();
    assert.match(await scorecard.locator("[data-score-sandbox-status]").textContent(),/Fictional simulation: 100.00 \/ 100/);

    const ranking=page.locator('section[data-pie-source="psrank"]');
    const rankingToggle=ranking.getByRole("button",{name:"Product Specialist ranking",exact:true});
    if(await rankingToggle.getAttribute("aria-expanded")==="false")await rankingToggle.click();
    const psRow=ranking.locator("[data-ps-detail]").first();
    const name=await psRow.locator("td").nth(1).textContent();
    await psRow.click();
    await page.getByRole("button",{name:"View performance scorecard for "+name,exact:true}).click();
    const personMetrics=page.getByRole("dialog",{name:name+" · Performance scorecard",exact:true});
    const personEvidence=personMetrics.locator("[data-scorecard-evidence]");
    assert.equal(await personMetrics.locator("[data-ps-scorecard-metrics] tbody tr").count(),13);
    assert.ok(await personMetrics.locator("[data-ps-scorecard-metrics] th").filter({hasText:/Branch team median/i}).count());
    assert.ok(await personMetrics.locator("[data-ps-scorecard-metrics] th").filter({hasText:/Interpretation/i}).count());
    assert.ok(await personMetrics.getByRole("button",{name:"Export scorecard"}).isVisible());
    for(const label of ["Purchase sales per recorded purchase day","Recorded purchase days","Counted days with no recorded purchase","Longest consecutive counted no-purchase days","Repeat purchase share (same PS / period)","Top recorded purchase category"]){
      assert.ok(await personMetrics.getByRole("cell",{name:label,exact:true}).isVisible(),label+" missing");
    }
    await personEvidence.click();
    const personDrill = page.getByRole("dialog", { name: "Universal analytical drill-down" });
    assert.ok((await personDrill.locator(".dlg-intro").textContent()).endsWith(`· ${name}.`));
    await personDrill.getByRole("button", { name: "Close", exact: true }).last().click();

    const diagnosticPanel = panel.locator("#r6-sales-diagnostic");
    if(await diagnosticPanel.getAttribute("open")===null)await diagnosticPanel.locator(":scope > summary").click();
    const question=panel.locator('[data-r6-management-question="target-pace"]');
    await question.locator("summary").click();
    await question.locator("..").getByRole("button",{name:"View supporting analysis"}).click();
    assert.ok(await diagnosticPanel.getByRole("columnheader", { name: "Comparison input" }).isVisible());
    assert.ok(await diagnosticPanel.getByRole("row", { name: /Sales coverage/i }).isVisible());
    assert.ok(await diagnosticPanel.getByRole("row", { name: /Store visitors/i }).isVisible());
    assert.ok(await diagnosticPanel.getByRole("heading",{name:"Evidence-based review priorities"}).isVisible());
    await panel.getByText("Recorded customer retention and purchase frequency", { exact: true }).click();
    assert.ok(await panel.getByText("First recorded purchase in period", { exact: true }).isVisible());
    assert.ok(await panel.getByText("Returning from prior periods", { exact: true }).isVisible());
    assert.ok(await panel.getByRole("heading",{name:"Recorded purchase recency"}).isVisible());
    const healthPanel=panel.locator("#r6-inventory-health");
    assert.ok(await healthPanel.locator("th").filter({hasText:/What it means/i}).count());
    assert.ok(await healthPanel.getByText(/Latest stock is unconfirmed for \d+ position/).count());
    for(const [key,section] of [
      ["target-pace","#r6-sales-diagnostic"],["ps-coaching","#r6-ps-coaching"],
      ["replenishment","#r6-inventory-health"],["promotion-products","#r6-inventory-health"],
      ["transfers","#inventory-transfer-review"],["data-quality","#r6-quality"]
    ]){
      assert.equal(await panel.locator(`[data-r6-management-question="${key}"]`).evaluate((el,selector)=>Boolean(el.closest(selector)),section),true,key+" should appear in its supporting section");
    }
    for(const key of ["r6-period-comparisons","r6-sales-diagnostic","r6-operations","r6-campaign-comparison",
      "r6-coaching-indicators","r6-customer-intelligence","r6-geography","r6-inventory-health",
      "r6-transfer-review","r6-inventory-review","r6-data-quality","r6-daily-breakdown"]){
      assert.ok(await panel.locator(`[data-export-table="${key}"]`).count(),`missing section export ${key}`);
    }
    const transferQuestion = panel.locator('[data-r6-management-question="transfers"]');
    const transferPanel=panel.locator("#inventory-transfer-review");
    if(await transferPanel.getAttribute("open")===null)await transferPanel.locator(":scope > summary").click();
    await transferQuestion.locator("summary").click();
    await transferQuestion.getByRole("button", { name: "View supporting analysis" }).click();
    assert.ok(await panel.locator("#inventory-transfer-review").getAttribute("open") !== null);



    assert.equal(await panel.locator("#r6-sales-diagnostic").getAttribute("open"),"");
    await panel.getByRole("button",{name:"Explore company-to-transaction drill-down"}).click();
    const drill=page.getByRole("dialog",{name:"Universal analytical drill-down"});
    await drill.waitFor();
    for (const level of ["Company", "District", "Branch", "Category", "Subcategory", "Brand", "Product", "Transaction"]) {
      await drill.getByRole("heading", { name: level, exact: true }).waitFor();
      await drill.locator("[data-r6-drill-row]").first().click();
    }
    const transaction = page.getByRole("dialog", { name: /^Transaction ·/ });
    await transaction.getByRole("button", { name: /Back to analytical drill-down/ }).click();
    await drill.getByRole("heading", { name: "Transaction", exact: true }).waitFor();
    await drill.getByRole("button", { name: "Back one level" }).click();
    await drill.getByRole("heading", { name: "Product", exact: true }).waitFor();
    await drill.getByRole("button", { name: "Start over" }).click();
    await drill.getByRole("heading", { name: "Company", exact: true }).waitFor();
    await drill.getByRole("button",{name:"Close",exact:true}).last().click();
    await page.locator("#demo-role").selectOption("ps");
    await panel.waitFor({state:"detached",timeout:30000});
    for (const role of ["ps", "admin"]) {
      await page.locator("#demo-role").selectOption(role);
      await page.locator('[data-live-page="analytics"]').click();
      const comparisons = page.locator("section.connected-panel").filter({
        has: page.getByRole("heading", { name: "Period comparison", exact: true }),
      });
      await comparisons.waitFor();
      assert.ok(await page.getByText("Projected year-end sales", { exact: true }).isVisible());
      const comparisonToggle = comparisons.getByRole("button", { name: "Period comparison", exact: true });
      if (await comparisonToggle.getAttribute("aria-expanded") === "false") await comparisonToggle.click();
      assert.equal(await comparisons.locator("tbody tr").count(), 9);
      const filters = page.locator("details.universal-filters");
      if (await filters.getAttribute("open") === null) await filters.locator("summary").click();
      await page.locator('[data-filter="pdTrend"]').selectOption("wtd");
      if (await filters.getAttribute("open") !== null) await filters.locator("summary").click();
      const trendPanel = page.locator('section[data-pie-source="an-trend"]');
      const trendToggle = trendPanel.getByRole("button", { name: /^Trend by/ });
      if (await trendToggle.getAttribute("aria-expanded") === "false") await trendToggle.click();
      const trend = trendPanel.locator('[data-table-key="an-trend"]');
      await trend.waitFor();
      assert.ok(await trend.getByRole("columnheader", { name: /Week to date/i }).count());
      assert.ok(await trend.getByRole("columnheader", { name: /Share/i }).count());
      assert.match(await comparisons.getByRole("row", { name: /Day vs last year/ }).innerText(), /same weekday 52 weeks earlier/i);
      for (const period of ["Month to date YoY", "Quarter to date", "Rolling 12 months"]) {
        assert.ok(await comparisons.getByRole("row", { name: new RegExp(period, "i") }).isVisible());
      }
      if (role === "admin") {
        const brandEvidence = trend.locator("[data-trend-evidence]").first();
        const brand = await brandEvidence.getAttribute("data-trend-label");
        await brandEvidence.press("Enter");
        const brandDrill = page.getByRole("dialog", { name: "Universal analytical drill-down" });
        assert.ok((await brandDrill.locator(".dlg-intro").textContent()).endsWith(`· ${brand}.`));
        await brandDrill.getByRole("button", { name: "Close", exact: true }).last().click();
        await filters.locator("summary").click();
        await page.locator('[data-filter="anDim"]').selectOption("ae");
        await filters.locator("summary").click();
        const aeTrend = page.getByRole("button", { name: "Trend by account executive", exact: true });
        if (await aeTrend.getAttribute("aria-expanded") === "false") await aeTrend.click();
        assert.ok(await trend.getByRole("columnheader", { name: /Account Executive/i }).isVisible());
        await page.getByRole("button", { name: "Explore supporting transactions" }).click();
        const sourceDrill = page.getByRole("dialog", { name: "Universal analytical drill-down" });
        assert.match(await sourceDrill.locator(".dlg-intro").textContent(), /Selling price · Recorded invoice detail · Account Executive sales/);
        await sourceDrill.getByRole("button", { name: "Close", exact: true }).last().click();
      }

    }
    await page.locator('[data-live-page="sales"]').click();
    const dailySummary=page.locator("section.connected-panel").filter({has:page.getByRole("heading",{name:"Daily sales summary",exact:true})});
    const dailyChart=dailySummary.locator(".daily-chart-scroll");
    const bars=dailySummary.locator('[data-chart-type-toggle="bar"]');
    const lines=dailySummary.locator('[data-chart-type-toggle="line"]');
    const dailyToggle=dailySummary.locator(".section-toggle");
    if(await dailyToggle.getAttribute("aria-expanded")==="false")await dailyToggle.click();
    await dailyChart.waitFor();
    assert.equal(await dailyChart.getAttribute("data-chart-type"),"bar");
    await lines.click();
    assert.equal(await dailyChart.getAttribute("data-chart-type"),"line");
    assert.equal(await lines.getAttribute("aria-pressed"),"true");
    assert.equal(await dailyChart.locator(".daily-bar").first().evaluate(el=>getComputedStyle(el).display),"none");
    await bars.click();
    assert.equal(await dailyChart.getAttribute("data-chart-type"),"bar");
    assert.ok(await dailySummary.locator("[data-chart-download]").count());
    assert.deepEqual(errors,[]);
    const workspace=await context.newPage();
    const shellErrors=[];workspace.on("pageerror",e=>shellErrors.push(e.message));
    await workspace.goto(`${origin}/branchline/apps/persistent/`,{waitUntil:"domcontentloaded"});
    await workspace.getByRole("button",{name:"View local workspace health"}).click();
    const healthDialog=workspace.getByRole("dialog",{name:"Workspace Health · Local observation"});
    await healthDialog.waitFor();
    assert.equal(await healthDialog.locator("tbody tr").count(),6);
    assert.equal(await healthDialog.getByText("Not opened",{exact:true}).count(),6);
    await healthDialog.getByRole("button",{name:"Check public routes"}).click();
    await workspace.waitForFunction(()=>!document.querySelector("#workspace-health-probe").disabled);
    assert.match(await healthDialog.getByRole("row").filter({hasText:"Sales Tracker"}).innerText(),/HTTP 200 · route reachable/);
    assert.equal(await workspace.locator("iframe[data-app]").count(),0,"Route checking never opens or reloads apps");
    const diagnostic=workspace.waitForEvent("download");
    await healthDialog.getByRole("button",{name:"Export diagnostic report"}).click();
    const download=await diagnostic;
    assert.equal(download.suggestedFilename(),"branchline-health.json");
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
    assert.deepEqual(shellErrors,[]);
    await workspace.close();
    console.log("PASS: isolated management analytics, role restrictions, retained Sales Tracker frame and local health observations.");
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
