const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require("node:path").join(__dirname, "auth-app.js"), "utf8");
const start = source.indexOf("  function openWalkInDailyModal(");
const code = source.slice(start, source.indexOf("  function closeModal(", start));
const growthStart = source.indexOf("  function growthCell(");
const growthCode = source.slice(growthStart, source.indexOf("\n  }", growthStart) + 4);
const A = require("./analytics.js");

function fixture(isPs, psWalkins = [
  { branch_id: "branch", counted_on: "2026-11-03", ps_id: "ps", clients_assisted: 5 },
  { branch_id: "branch", counted_on: "2026-11-03", ps_id: "other", clients_assisted: 3 },
  { branch_id: "other", counted_on: "2026-11-03", ps_id: "other", clients_assisted: 100 },
]) {
  const roots = [];
  let closed = 0, entries = 0;
  const summary = { coveredDays: 1, visitors: 3, conversion: 0.5 };
  const context = vm.createContext({
    window: { BranchlineAnalytics: {
      ...A, walkInSummary: () => summary,
    } },
    walkInDailyCtx: { ids: new Set(["branch"]), isPs, monthStart: "2026-11-03", through: "2026-11-03" },
    transactionsDailyCtx: null, collectingExports: false, modalRoot: null,
    currentProfile: { id: "ps", role: isPs ? "ps" : "manager" }, liveData: { psWalkins },
    storeCountsFor: () => [], withHistoryTransactions: () => [], analyticsFacts: () => [],
    dailyComparisonSheet: (name, body, headers, footer) => ({ name, body, headers, footer }),
    escapeHTML: String, exportButton: () => "", wireDialogExport: () => {},
    localISODate: () => "2026-12-01",
    closeModal: () => { closed++; }, openWalkInModal: (kind, options) => {
      assert.equal(kind, isPs ? "ps" : "store");
      assert.equal(options.day, "2026-11-03");
      assert.equal(options.range.from, "2026-11-03");
      assert.equal(options.range.to, "2026-11-03");
      assert.ok(options.ids.has("branch"));
      entries++;
    },
    document: {
      body: { appendChild: root => roots.push(root) },
      createElement: () => {
        const nodes = new Map();
        return { handlers: {}, innerHTML: "", addEventListener(name, fn) { this.handlers[name] = fn; },
          querySelector(selector) {
            if (selector === "[data-walkin-entry]" && isPs) return null;
            if (!nodes.has(selector)) nodes.set(selector, { value: "2026-11-03",
              handlers: {}, setCustomValidity() {}, reportValidity: () => true,
              addEventListener(name, fn) { this.handlers[name] = fn; } });
            return nodes.get(selector);
          } };
      },
    },
  });
  vm.runInContext(growthCode + "\n" + code, context);
  return { context, roots, get closed() { return closed; }, get entries() { return entries; } };
}

for (const isPs of [true, false]) {
  test(`${isPs ? "PS clients" : "manager walk-ins"} daily popup closes through X and backdrop, not content`, () => {
    for (const action of ["x", "close", "nested-close", "backdrop", "content"]) {
      const f = fixture(isPs);
      f.context.openWalkInDailyModal();
      const root = f.roots.at(-1), before = f.closed;
      const target = action === "backdrop" ? root : { closest: () => action === "content" ? null : {} };
      assert.doesNotThrow(() => root.handlers.pointerdown({ target }));
      assert.equal(f.closed - before, action === "content" ? 0 : 1);
      assert.match(root.innerHTML, /data-modal-close>×/);
    }
  });
  test(`${isPs ? "PS clients" : "manager walk-ins"} popup still closes after changing dates`, () => {
    const f = fixture(isPs);
    f.context.openWalkInDailyModal();
    const root = f.roots.at(-1);
    root.handlers.change({ target: root.querySelector("[data-walkin-from]") });
    assert.equal(f.roots.length, 2);
    const replacement = f.roots.at(-1), before = f.closed;
    replacement.handlers.pointerdown({ target: { closest: () => ({}) } });
    assert.equal(f.closed, before + 1);
  });
}

for (const isPs of [true, false]) {
  test(`${isPs ? "PS" : "manager"} can enter the selected day by clicking FT TY`, () => {
    const f = fixture(isPs);
    f.context.openWalkInDailyModal();
    const root = f.roots.at(-1);
    assert.doesNotMatch(root.innerHTML, /data-walkin-entry/);
    assert.match(root.innerHTML, /data-walkin-day="2026-11-03"/);
    root.handlers.click({ target: { closest: selector => selector === "[data-walkin-day]" ? { dataset: { walkinDay: "2026-11-03" } } : null } });
    assert.equal(f.entries, 1);
  });
}

test("managers see scoped daily PS assistance before store walk-ins", () => {
  const f = fixture(false);
  f.context.openWalkInDailyModal();
  const html = f.roots.at(-1).innerHTML;
  assert.match(html, /<th>Date<\/th><th>Day<\/th><th>PS inputs<\/th><th>FT TY<\/th>/);
  assert.match(html, /<tr><td>2026-11-03<\/td><td>Tue<\/td><td><button[^>]*>8<\/button><\/td><td><button[^>]*>3<\/button><\/td>/);
  assert.doesNotMatch(html, />108</);
});

test("assistance comparison distinguishes missing counts from explicitly recorded zero", () => {
  const missing = fixture(false, []);
  missing.context.openWalkInDailyModal();
  assert.match(missing.roots.at(-1).innerHTML, /<tr><td>2026-11-03<\/td><td>Tue<\/td><td><button[^>]*>—<\/button><\/td>/);
  const zero = fixture(false, [{ branch_id: "branch", counted_on: "2026-11-03", ps_id: "ps", clients_assisted: 0 }]);
  zero.context.openWalkInDailyModal();
  assert.match(zero.roots.at(-1).innerHTML, /<tr><td>2026-11-03<\/td><td>Tue<\/td><td><button[^>]*>0<\/button><\/td>/);
});

test("only managers and above receive the additional clients-assisted column", () => {
  for (const role of ["district_manager", "admin"]) {
    const f = fixture(false);
    f.context.currentProfile.role = role;
    f.context.openWalkInDailyModal();
    assert.match(f.roots.at(-1).innerHTML, /<th>PS inputs<\/th><th>FT TY<\/th>/);
  }
  const ps = fixture(true);
  ps.context.openWalkInDailyModal();
  assert.doesNotMatch(ps.roots.at(-1).innerHTML, /<th>PS inputs<\/th>/);
  assert.match(ps.roots.at(-1).innerHTML, /<th>Date<\/th><th>Day<\/th><th>FT TY<\/th>/);
  for (const role of ["inventory_controller", "stock_custodian"]) {
    const f = fixture(false);
    f.context.currentProfile.role = role;
    f.context.openWalkInDailyModal();
    assert.doesNotMatch(f.roots.at(-1).innerHTML, /<th>PS inputs<\/th>/);
  }
});

test("downloaded manager comparison exports the additional column in the same position", () => {
  const f = fixture(false);
  f.context.collectingExports = true;
  const exported = f.context.openWalkInDailyModal();
  assert.equal(exported.name, "Traffic and transactions by day");
  assert.deepEqual(Array.from(exported.headers), ["Date", "Day", "PS inputs",
    "FT TY", "FT LY", "FT +/-% (TY vs LY)", "TR# TY", "TR# LY", "TR# +/-% (TY vs LY)",
    "Conv. rate TY", "Conv. rate LY", "Conv. rate +/-% (TY vs LY)"]);
  assert.match(exported.footer, /<tfoot><tr><th scope="row">Total<\/th><td><\/td><td>8<\/td>/);
});

test("manager comparison uses store entries or imported history, never PS fallback", () => {
  const A = require("./analytics.js"), H = require("./daily-history.js");
  const date = "2026-11-03";
  const ps = [{ branch_id: "branch", counted_on: date, ps_id: "ps", clients_assisted: 5 }];
  for (const [real, history, expected] of [
    [[], [], "—"],
    [[], [{ branch_id: "branch", day: date, walkins: 12 }], "12"],
    [[{ branch_id: "branch", counted_on: date, visitors: 0 }], [{ branch_id: "branch", day: date, walkins: 12 }], "0"],
    [[{ branch_id: "branch", counted_on: date, visitors: 20 }], [{ branch_id: "branch", day: date, walkins: 12 }], "20"],
  ]) {
    const f = fixture(false, ps);
    f.context.window.BranchlineAnalytics.walkInSummary = A.walkInSummary;
    f.context.storeCountsFor = () => [...real, ...H.historyWalkins(history, real)];
    f.context.openWalkInDailyModal();
    assert.ok(f.roots.at(-1).innerHTML.includes(`<tr><td>${date}</td><td>Tue</td><td><button type="button" class="traffic-assist-link" data-review-ps-day="${date}" aria-label="Review PS inputs for ${date}">5</button></td><td><button type="button" class="traffic-assist-link" data-walkin-day="${date}" aria-label="Record store visitors for ${date}">${expected}</button></td>`));
  }
  const own = fixture(true, ps);
  own.context.window.BranchlineAnalytics.walkInSummary = A.walkInSummary;
  own.context.openWalkInDailyModal();
  assert.ok(own.roots.at(-1).innerHTML.includes(`<tr><td>${date}</td><td>Tue</td><td><button type="button" class="traffic-assist-link" data-walkin-day="${date}" aria-label="Log clients assisted for ${date}">5</button></td>`));
});

test("range totals use summed counts and distinguish missing and zero baselines", () => {
  const f = fixture(false);
  f.context.window.BranchlineAnalytics.walkInSummary = A.walkInSummary;
  f.context.storeCountsFor = () => [
    ["2026-11-01", 30], ["2026-11-02", 10],
    ["2025-11-01", 20], ["2025-11-02", 0], ["2025-11-03", 5],
  ].map(([counted_on, visitors]) => ({ branch_id: "branch", counted_on, visitors }));
  f.context.withHistoryTransactions = () => [
    ["2026-11-01", "a"], ["2026-11-01", "a"], ["2026-11-01", "b"],
    ["2026-11-02", "c"], ["2026-11-03", "d"], ["2025-11-01", "e"], ["2025-11-03", "f"],
  ].map(([date, id]) => ({ date, id, saleId: id, branchId: "branch" }));
  f.context.openWalkInDailyModal({ from: "2026-11-01", to: "2026-11-03" });
  const html = f.roots.at(-1).innerHTML;
  const cells = row => [...row.matchAll(/<t[dh](?: scope="row")?>([\s\S]*?)<\/t[dh]>/g)]
    .map(([, value]) => value.replace(/<[^>]+>/g, ""));
  const rows = [...html.match(/<tbody>(.*?)<\/tbody>/s)[1].matchAll(/<tr>(.*?)<\/tr>/g)].map(([, row]) => cells(row));
  assert.deepEqual(rows[0], ["2026-11-03", "Tue", "8", "—", "5", "—", "1", "1", "0.0%", "n/a", "20.0%", "—"]);
  assert.deepEqual(rows[1], ["2026-11-02", "Mon", "—", "10", "0", "n/a", "1", "0", "n/a", "10.0%", "n/a", "—"]);
  assert.deepEqual(cells(html.match(/<tfoot>(.*?)<\/tfoot>/s)[1]),
    ["Total", "", "8", "40", "25", "+60.0%", "4", "2", "+100.0%", "10.0%", "8.0%", "+25.0%"]);
  f.context.openWalkInDailyModal({ from: "2026-11-03", to: "2026-11-03" });
  assert.deepEqual(cells(f.roots.at(-1).innerHTML.match(/<tfoot>(.*?)<\/tfoot>/s)[1]),
    ["Total", "", "8", "—", "5", "—", "1", "1", "0.0%", "n/a", "20.0%", "—"]);
});


test("manager PS numbers and missing dates are actionable; PS users cannot drill into others", () => {
  const f = fixture(false);
  f.context.openWalkInDailyModal();
  const html = f.roots.at(-1).innerHTML;
  assert.match(html, /data-review-ps-day="2026-11-03"/);
  assert.match(html, /data-review-ps-monthly/);
  const ps = fixture(true);
  ps.context.openWalkInDailyModal();
  assert.doesNotMatch(ps.roots.at(-1).innerHTML, /data-review-ps-day|data-review-ps-monthly/);
});


test("daily FT entry is role-scoped, and totals and exports are read-only", () => {
  const f = fixture(false, []);
  f.context.window.BranchlineAnalytics.walkInSummary = A.walkInSummary;
  f.context.openWalkInDailyModal();
  const html = f.roots.at(-1).innerHTML;
  assert.match(html, /data-walkin-day="2026-11-03"[^>]*>—<\/button>/);
  assert.doesNotMatch(html.match(/<tfoot>.*?<\/tfoot>/s)[0], /<button/);
  f.context.collectingExports = true;
  assert.doesNotMatch(f.context.openWalkInDailyModal().body, /<button/);
  f.context.collectingExports = false;
  f.context.currentProfile.role = "inventory_controller";
  f.context.openWalkInDailyModal();
  assert.doesNotMatch(f.roots.at(-1).innerHTML, /data-walkin-day|data-review-ps-day/);
});

test("date entry preloads existing count, scopes writes, and returns to the same range", async () => {
  const start = source.indexOf("  function openWalkInModal(");
  const end = source.indexOf("  function openWalkInDailyModal(", start);
  let modal, reopened, refreshes = 0;
  const calls = [];
  const day = "2026-11-03";
  const ctx = vm.createContext({
    currentProfile: { id: "ps", role: "manager" },
    localISODate: () => "2026-12-01", psAssistReviewAuthorized: () => ctx.currentProfile.role === "manager",
    isSalesStaff: role => role === "ps" || role === "ae",
    scopeBranchIds: () => new Set(["one", "two"]),
    liveData: { branches: [{ id: "one", name: "One" }, { id: "two", name: "Two" }], psWalkins: [{ branch_id: "one", ps_id: "ps", counted_on: day, clients_assisted: 0 }] },
    storeCountsFor: () => [{ counted_on: day, visitors: 0 }],
    fieldHTML: (label, name, control) => control,
    selectHTML: (name, options) => JSON.stringify(options),
    escapeHTML: String, openModal: options => { modal = options; },
    client: { rpc: async (name, params) => { calls.push({ name, params }); return {}; } },
    mustRpc: () => {}, refreshData: async () => { refreshes++; },
    openWalkInDailyModal: range => { reopened = range; },
  });
  vm.runInContext(source.slice(start, end), ctx);
  const range = { from: day, to: day };
  ctx.openWalkInModal("store", { day, range, ids: new Set(["one"]) });
  assert.match(modal.body, /readonly/);
  assert.doesNotMatch(modal.body, /"two"/);
  const form = { elements: { branch: { value: "one", addEventListener() {} }, date: { value: day, addEventListener() {} }, count: { value: "" } } };
  modal.onReady(form);
  assert.equal(Number(form.elements.count.value), 0);
  form.elements.count.value = "17";
  assert.equal(await modal.onSubmit(form), false);
  assert.equal(calls[0].name, "save_branch_walkins");
  assert.equal(calls[0].params.p_count, 17);
  assert.equal(calls[0].params.p_date, day);
  assert.equal(refreshes, 1);
  assert.equal(reopened, range);
  form.elements.branch.value = "two";
  await assert.rejects(modal.onSubmit(form), /authorized branch/);
  ctx.currentProfile.role = "ps";
  ctx.openWalkInModal("ps", { day, range, ids: new Set(["one"]) });
  delete form.elements.branch;
  modal.onReady(form);
  assert.equal(Number(form.elements.count.value), 0);
  form.elements.count.value = "4";
  await modal.onSubmit(form);
  assert.equal(calls[1].name, "save_ps_walkins");
  assert.equal(calls[1].params.p_count, 4);
  assert.equal(calls[1].params.p_date, day);
  ctx.currentProfile.role = "inventory_controller";
  modal = null;
  ctx.openWalkInModal("store", { day, range });
  ctx.openWalkInModal("ps", { day, range });
  assert.equal(modal, null);
});
