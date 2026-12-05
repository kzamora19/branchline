const test = require("node:test");
const assert = require("node:assert/strict");
const { draftPolicy, validatePolicy, policyStatus, verifyInputs, computeScorecard } = require("./ps-composite-score.js");

const approved = { ...draftPolicy, version: "2026-12 v1", approved: true, approvedBy: "Owner", approvedOn: "2026-12-05" };
const rows = [
  { id: "a", name: "Ana", branch: "S", total: 200, transactions: 4, avgTicket: 50, conversion: 40, progress: 200 },
  { id: "b", name: "Ben", branch: "S", total: 100, transactions: 2, avgTicket: 50, conversion: 20, progress: 100 },
  { id: "c", name: "Cara", branch: "S", total: 300, transactions: 3, avgTicket: 100, conversion: null, progress: 90 },
  { id: "d", name: "Dan", branch: "S", total: 0, transactions: 0, avgTicket: 0, conversion: null, progress: 0 },
];

test("the shipped draft policy is valid but never produces official ranks", () => {
  assert.deepEqual(validatePolicy(draftPolicy), { ok: true, errors: [] });
  assert.equal(policyStatus(draftPolicy).approved, false);
  const card = computeScorecard(rows, draftPolicy, { periodComplete: true });
  assert.equal(card.official, false);
  assert.match(card.reason, /not approved/);
  assert.ok(card.rows.every(r => r.rank === null));
  assert.deepEqual(card.rows.map(r => r.name), ["Ana", "Ben", "Cara", "Dan"]);
});

test("approval needs complete metadata, known metrics and weights totalling 100%", () => {
  assert.equal(policyStatus({ ...approved, approvedBy: "" }).approved, false);
  assert.equal(policyStatus({ ...approved, version: "draft-2" }).approved, false);
  assert.match(validatePolicy({ ...approved, metrics: [{ key: "salesTotal", weight: 0.5 }] }).errors.join(), /100%/);
  assert.match(validatePolicy({ ...approved, metrics: [{ key: "profit", weight: 1 }] }).errors.join(), /Unknown metric profit/);
  const broken = computeScorecard(rows, { ...approved, metrics: [] }, { periodComplete: true });
  assert.equal(broken.official, false);
  assert.ok(broken.rows.every(r => !r.eligible));
});

test("approved policy ranks only eligible specialists and never imputes missing metrics", () => {
  const card = computeScorecard(rows, approved, { periodComplete: true });
  assert.equal(card.official, true);
  const byId = Object.fromEntries(card.rows.map(r => [r.id, r]));
  assert.deepEqual(byId.c.reasons, ["Assisted-client conversion is not available."]);
  assert.match(byId.d.reasons.join(), /minimum transactions/);
  assert.equal(byId.c.rank, null);
  // Ana: capped achievement 150 (best), sales 200/200, tx 4/4, conversion 40/40 -> 100.
  assert.equal(byId.a.score, 100);
  // Ben: 100/150*40 + 100/200*30 + 2/4*15 + 20/40*15 = 26.67+15+7.5+7.5.
  assert.equal(byId.b.score, 56.67);
  assert.deepEqual(card.rows.filter(r => r.rank).map(r => [r.id, r.rank]), [["a", 1], ["b", 2]]);
});

test("official ranks wait for a completed period and clean data", () => {
  assert.match(computeScorecard(rows, approved).reason, /completed periods/);
  const bad = [...rows, { id: "e", name: "Eve", total: 100, transactions: 2, avgTicket: 10, conversion: 120, progress: 10 }];
  const v = verifyInputs(bad);
  assert.deepEqual(v.issues.map(i => i.message), ["Average ticket does not match sales and transactions.", "Conversion is outside 0–100%."]);
  const card = computeScorecard(bad, approved, { periodComplete: true });
  assert.equal(card.official, false);
  assert.ok(card.rows.every(r => r.rank === null));
  assert.equal(verifyInputs([rows[0], rows[0]]).issues[0].message, "Duplicate specialist row.");
});

test("tied scores share a rank", () => {
  const tie = [rows[0], { ...rows[0], id: "z", name: "Zed" }];
  const card = computeScorecard(tie, approved, { periodComplete: true });
  assert.deepEqual(card.rows.map(r => [r.id, r.rank]), [["a", 1], ["z", 1]]);
});

test("dashboard panel shows an unranked preview to admins only until policy approval", () => {
  const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
  const source = fs.readFileSync(path.join(__dirname, "auth-app.js"), "utf8");
  const begin = source.indexOf("  function psCompositePanel() {");
  const impl = source.slice(begin, source.indexOf("\n  function matches(", begin));
  const render = (role, policy, month = "2026-11") => vm.runInNewContext(impl + "\npsCompositePanel();", {
    window: { BranchlinePsComposite: require("./ps-composite-score.js"), BranchlinePsCompositePolicy: policy },
    isSalesStaff: r => r === "ps" || r === "ae", currentProfile: { role }, demoStore: null,
    ui: { period: "month", month }, localISODate: () => "2026-12-06", scopeBranchIds: () => new Set(["b"]),
    psAwardRankingRows: (scope, windowArg, limit) => { assert.equal(limit, Infinity); return rows; },
    periodLabel: () => "November 2026", escapeHTML: t => String(t),
    tableBlock: (key, heads, list, rowHTML) => heads.join("|") + list.map(rowHTML).join(""),
    panel: (title, detail, body) => title + " · " + detail + " · " + body,
  });
  assert.equal(render("manager"), "");
  assert.equal(render("ps", approved), "");
  const preview = render("admin");
  assert.match(preview, /^Composite PS score .*not approved/);
  assert.match(preview, /^[^<]*Preview\|/);
  assert.doesNotMatch(preview, /#1/);
  assert.equal(render("manager", approved, "2026-12"), "");
  const official = render("manager", approved);
  assert.match(official, /Official composite ranking under policy 2026-12 v1/);
  assert.match(official, /<strong>#1<\/strong><\/td><td>Ana/);
});
