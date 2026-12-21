"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const roles = {
  admin: ["Administrator", "overview sales analytics targets products customers users inventory settings"],
  manager: ["Branch Manager", "overview sales analytics targets products customers inventory settings"],
  district_manager: ["District Manager", "overview sales analytics targets products customers inventory settings"],
  ps: ["Product Specialist", "overview sales analytics inventory settings"],
  ae: ["Account Executive", "overview sales analytics inventory settings"],
  inventory_controller: ["Inventory Controller", "inventory settings"],
  stock_custodian: ["Stock Custodian", "inventory settings"],
};

(async () => {
  const origin = process.env.BRANCHLINE_BROWSER_TEST_ORIGIN || "http://127.0.0.1:4173";
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, serviceWorkers: "block" });
    // No live credentials, external services or network writes. Change config only in
    // this test's response, never the checked-out or deployed application file.
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.endsWith("/supabase-config.js")) {
        return route.fulfill({ contentType: "application/javascript", body: "window.BRANCHLINE_SUPABASE_CONFIG=Object.freeze({labMode:true});" });
      }
      return route.continue();
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("dialog", async dialog => { errors.push(dialog.message()); await dialog.dismiss(); });
    await page.goto(origin + "/branchline/", { waitUntil: "domcontentloaded" });
    await page.locator("#demo-role").waitFor({ timeout: 30000 });
    await page.locator('[data-topic-key="overview"] [data-topic="Performance"]').click();
    const diagnostic = page.locator("#r6-sales-diagnostic");
    await diagnostic.locator(":scope > summary").click();
    const inputs = diagnostic.locator("#r6-diagnostic-inputs");
    const contributions = diagnostic.locator("#r6-diagnostic-contributions");
    await inputs.locator(":scope > summary").click();
    assert.equal(await inputs.locator("table").isVisible(), false);
    assert.equal(await contributions.getAttribute("open"), "");
    await page.waitForFunction(() => Object.keys(localStorage).some(key => key.includes("r6-diagnostic-inputs") && localStorage.getItem(key) === "closed"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("#demo-role").waitFor({ timeout: 30000 });
    await page.locator('[data-topic-key="overview"] [data-topic="Performance"]').click();
    assert.equal(await inputs.getAttribute("open"), null);
    assert.equal(await contributions.getAttribute("open"), "");
    await inputs.locator(":scope > summary").click();
    assert.equal(await inputs.locator("table").isVisible(), true);
    const operations = page.locator("details").filter({ has: page.locator(':scope > summary', { hasText: "Returns, fulfillment and staff sales" }) });
    await operations.locator(":scope > summary").click();
    const staffSales = operations.locator("details").filter({ has: page.locator(':scope > summary', { hasText: "Staff sales (net)" }) });
    const fulfillment = operations.locator("details").filter({ has: page.locator(':scope > summary', { hasText: "Fulfillment (purchase sales)" }) });
    await staffSales.locator(":scope > summary").click();
    assert.equal(await staffSales.locator("table").isVisible(), false);
    assert.equal(await fulfillment.locator("table").isVisible(), true);
    assert.equal(await page.locator('[data-topic-key="overview"] [data-topic="Inventory"]').count(), 0);
    await page.locator('#connected-nav [data-live-page="inventory"]').click();
    await page.locator('[data-inventory-tab="analysis"]').click();
    const health = page.locator("#r6-inventory-health .inventory-health-panel");
    await health.locator(":scope > summary").click();
    const healthChart = health.locator("#r6-inventory-health-chart");
    const healthSummary = health.locator("#r6-inventory-health-summary");
    assert.equal(await health.locator('[data-export-table="r6-inventory-health"]').count(), 1);
    assert.equal(await page.locator('[data-export-table="r6-transfer-review"]').count(), 1);
    assert.equal(await page.locator('[data-export-table="r6-inventory-review"]').count(), 1);
    await health.locator('[data-export-table="r6-inventory-health"]').click();
    const csvOption = page.locator('#branchline-export-formats [value="csv"]');
    await csvOption.waitFor();
    const download = page.waitForEvent("download");
    await csvOption.click();
    const exported = await download;
    assert.match(fs.readFileSync(await exported.path(), "utf8"), /Classification/);
    await exported.delete();
    await healthSummary.locator(":scope > summary").click();
    assert.equal(await healthSummary.locator("table").isVisible(), false);
    assert.equal(await healthChart.getAttribute("open"), "");
    const screenshots = process.env.SALES_UI_SCREENSHOTS;
    if (screenshots) fs.mkdirSync(screenshots, { recursive: true });
    let views = 0, toggles = 0, reports = 0;
    const visit = async (name) => {
      const nav = page.locator('#connected-nav [data-live-page="' + name + '"]');
      // Check the actual menu contract and route; mobile drawer visibility is
      // exercised by the existing shell tests.
      await nav.evaluate(button => button.click());
      await page.locator('#connected-nav [data-live-page="' + name + '"][aria-current="page"]').waitFor({ state: "attached" });
      await page.locator("#live-results").waitFor({ state: "attached" });
      views++;
    };
    const toggleVisibleSections = async () => {
      const sections = page.locator("#live-results .section-toggle");
      for (let i = 0, n = await sections.count(); i < n; i++) {
        const toggle = sections.nth(i);
        if (!await toggle.isVisible()) continue;
        const before = await toggle.getAttribute("aria-expanded");
        const body = page.locator("#" + await toggle.getAttribute("aria-controls"));
        await toggle.click();
        assert.equal(await toggle.getAttribute("aria-expanded"), String(before === "false"));
        assert.equal(await body.evaluate(e => e.hidden), before === "true");
        await toggle.click();
        assert.equal(await toggle.getAttribute("aria-expanded"), before);
        toggles++;
      }
    };
    const chooseReports = async () => {
      const choices = page.locator("#live-results .report-topics > .topic-buttons > button");
      for (let i = 0, n = await choices.count(); i < n; i++) {
        const button = choices.nth(i);
        if (!await button.isVisible()) continue;
        await button.click();
        assert.equal(await button.getAttribute("aria-pressed"), "true");
        assert.equal(await page.locator("#" + await button.getAttribute("aria-controls")).isVisible(), true);
        reports++;
      }
    };
    for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      for (const [role, [label, allowed]] of Object.entries(roles)) {
        if (await page.locator("#demo-role").inputValue() !== role) await page.locator("#demo-role").selectOption(role);
        await page.waitForFunction(label => document.querySelector(".connected-heading .eyebrow")?.textContent === label.toUpperCase(), label);
        await page.locator("#live-results").waitFor({ state: "attached" });
        const navigation = page.locator("#connected-nav [data-live-page]");
        assert.deepEqual(await navigation.evaluateAll(nodes => nodes.map(n => n.dataset.livePage)), allowed.split(" "));
        assert.equal(await navigation.locator("svg[aria-hidden=true]").count(), allowed.split(" ").length);
        for (const name of allowed.split(" ")) {
          await visit(name);
          if (["overview", "analytics", "sales", "products", "customers", "inventory", "users", "settings", "targets"].includes(name)) {
            await toggleVisibleSections();
          }
          if (role === "admin" && screenshots && ["overview", "analytics"].includes(name)) {
            await page.screenshot({ path: path.join(screenshots, name + "-" + viewport.width + ".png") });
          }
          if (name === "overview") {
            assert.equal(await page.locator('[data-section-key="overview-snapshot"] .section-toggle').count(), 1);
            if (role === "ae") assert.doesNotMatch(await page.locator(".sales-snapshot").textContent(), /Monthly target|Personal target|Achievement/i);
            await chooseReports();
          }
          if (name === "settings" || name === "users") await chooseReports();
          if (name === "inventory") {
            assert.equal(await page.locator('[data-inventory-tab="analysis"]').count(), ["admin", "district_manager", "manager"].includes(role) ? 1 : 0);
          }
          if (name === "analytics") {
            await chooseReports();
            const range = page.locator('[data-filter="anRange"]');
            await range.evaluate(select => { select.value = "all"; select.dispatchEvent(new Event("input", { bubbles: true })); });
            await page.locator('[data-topic-key="lifetime"]').waitFor({ state: "attached" });
            await toggleVisibleSections();
            await chooseReports();
          }
        }
      }
    }
    assert.ok(views >= 70, "Expected both viewports for all role menus");
    assert.ok(toggles > 20 && reports > 20, "Expected meaningful collapse and report coverage");
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ views, toggles, reports, roles: Object.keys(roles).length, viewports: 2, errors: errors.length }));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
