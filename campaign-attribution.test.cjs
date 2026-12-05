const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const C = require("./campaign-attribution.js");

test("every SQL gap code has a review message", () => {
  const sql = fs.readFileSync(__dirname + "/supabase/official-campaign-attribution-candidate.sql", "utf8");
  const codes = [...new Set([...sql.matchAll(/'([A-Z_]{6,})'/g)].map(m => m[1]))];
  assert.ok(codes.length >= 10);
  for (const code of codes) assert.ok(C.GAP_MESSAGES[code], code);
});

test("barcodes are deduplicated the same way the database normalizes them", () => {
  assert.deepEqual(C.parseBarcodes("00123, 123\nabc ABC;  x-1"), ["00123", "abc", "x-1"]);
  assert.throws(() => C.parseBarcodes("9".repeat(65)), /too long/);
});

test("asset link requests require app, reference, checksum and branches", () => {
  const base = { campaignId: "c1", app: "flyer", assetRef: " flyer/42 ", sha256: "A".repeat(64), branchIds: ["b1", "b1"], barcodes: "1 01" };
  assert.deepEqual(C.assetLinkRequest(base), { p_campaign: "c1", p_app: "flyer", p_asset_ref: "flyer/42",
    p_asset_sha256: "a".repeat(64), p_branch_ids: ["b1"], p_barcodes: ["1"] });
  assert.throws(() => C.assetLinkRequest({ ...base, app: "ptg" }), /MegaFrame/);
  assert.throws(() => C.assetLinkRequest({ ...base, sha256: "abc" }), /SHA-256/);
  assert.throws(() => C.assetLinkRequest({ ...base, branchIds: [] }), /branch/);
  assert.throws(() => C.assetLinkRequest({ ...base, campaignId: "" }), /campaign/);
});

test("attribution is available only for record-backed rows and gaps stay visible", () => {
  const s = C.summarize({
    products: ["123", "456"], assets: [{ app: "megaframe", assetRef: "f/1", sha256: "f".repeat(64), barcodes: ["123"] }],
    attributed: [{ branchId: "b1", barcode: "00123", invoices: 2, amount: 1500 }, { branchId: "b2", barcode: "9", invoices: 0, amount: 10 }],
    gaps: [{ code: "PRODUCT_WITHOUT_PROMOTION_SALES", barcode: "456", invoices: 0 }, { code: "NEW_CODE" }],
  }, { b1: "Branch A" });
  assert.equal(s.available, true);
  assert.deepEqual(s.rows, [{ branch: "Branch A", barcode: "00123", invoices: 2, amount: 1500 }]);
  assert.equal(s.total, 1500);
  assert.equal(s.gaps.length, 2);
  assert.match(s.gaps[1].message, /Unrecognized/);
  const empty = C.summarize({ attributed: [], gaps: [{ code: "PERIOD_NOT_ELAPSED" }] });
  assert.equal(empty.available, false);
  assert.equal(empty.provisional, true);
  assert.equal(C.summarize(null).available, false);
});

test("auth-app attribution action escapes source text and sends scoped RPCs", async () => {
  const vm = require("node:vm");
  const src = fs.readFileSync(__dirname + "/auth-app.js", "utf8");
  const start = src.indexOf("  async function runCampaignAttributionAction(");
  const end = src.indexOf("  function checkResult(", start);
  assert.ok(start > 0 && end > start);
  const el = value => ({ value, textContent: "", innerHTML: "" });
  const fields = { "[data-campaign-attribution-result]": el(""), "[data-campaign-link-barcodes]": el("00123 123 <b>"),
    "[data-campaign-asset-app]": el("flyer"), "[data-campaign-asset-ref]": el("flyer/9"), "[data-campaign-asset-sha]": el("ab".repeat(32)),
    "[data-campaign-asset-barcodes]": el("123") };
  const box = { querySelector: s => fields[s] };
  const root = { querySelector: s => s === "[data-campaign-attribution]" ? box : s === "[data-campaign-evidence]" ? { value: "c1" } : null };
  const calls = [];
  const replies = {
    branchline_campaign_link_products: { added: 2, linkedProducts: 2 },
    branchline_campaign_link_asset: { created: true },
    branchline_campaign_attribution: { products: ["123"], assets: [], attributed: [{ branchId: "b1", barcode: "<i>1</i>", invoices: 1, amount: 5 }],
      gaps: [{ code: "NO_ASSETS" }] },
  };
  const ctx = { window: { BranchlineCampaignAttribution: C }, liveData: { calendar: { events: [{ id: "c1", branch_ids: ["b1", "b9"] }] },
      branches: [{ id: "b1", name: "A&B" }, { id: "b2", name: "Other" }, { id: "b9", name: "Hidden" }] },
    scopeBranchIds: () => new Set(["b1", "b2"]), escapeHTML: v => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    formatMoney: v => "PHP " + v, checkResult: r => r.data,
    client: { rpc: async (name, args) => { calls.push([name, args]); return { data: replies[name] }; } } };
  vm.runInNewContext(src.slice(start, end) + "\nthis.run = runCampaignAttributionAction;", ctx);
  const button = kind => ({ disabled: false, closest: () => root, matches: s => s === kind });
  await ctx.run(button("[data-campaign-link-products]"));
  assert.equal(JSON.stringify(calls[0]), JSON.stringify(["branchline_campaign_link_products", { p_campaign: "c1", p_barcodes: ["00123", "<b>"] }]));
  await ctx.run(button("[data-campaign-link-asset]"));
  assert.equal(JSON.stringify(calls[1][1].p_branch_ids), '["b1"]');
  await ctx.run(button("[data-campaign-attribution-load]"));
  const html = fields["[data-campaign-attribution-result]"].innerHTML;
  assert.match(html, /A&amp;B/);
  assert.match(html, /&lt;i&gt;1&lt;\/i&gt;/);
  assert.doesNotMatch(html, /<i>/);
  assert.match(html, /No MegaFrame, Flyer or MegaPost asset/);
});
