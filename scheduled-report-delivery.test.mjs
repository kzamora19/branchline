import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildManagementReport } from "./management-reports.mjs";
import { reportArgsForPeriod, buildDeliveryReport, runDeliveryCycle } from "./supabase/functions/management-report-delivery/delivery.mjs";

const digest = async text => createHash("sha256").update(text).digest("hex");
const inputs = {
  branches: [{ id: "A", name: "Branch A" }, { id: "B", name: "Branch B" }],
  profiles: [{ id: "p1", role: "ps", active: true, branch_id: "A", full_name: "Ana" }, { id: "pt", role: "ps", active: true, branch_id: "A", full_name: "Test PS" }],
  sales: [
    { id: "s1", branch_id: "A", sold_on: "2027-01-04", ps_id: "p1", customer_name: "Real Buyer", invoice_number: "1" },
    { id: "s2", branch_id: "B", sold_on: "2027-01-04", ps_id: "p1", customer_name: "Other Branch", invoice_number: "2" },
    { id: "s3", branch_id: "A", sold_on: "2027-01-04", ps_id: "pt", customer_name: "Walk in", invoice_number: "3" },
    { id: "s4", branch_id: "A", sold_on: "2027-01-03", ps_id: "p1", customer_name: "Earlier", invoice_number: "4" },
  ],
  lines: [{ sale_id: "s1", quantity: 2, selling_price: 500, brand: "X" }, { sale_id: "s2", quantity: 1, selling_price: 900 },
    { sale_id: "s3", quantity: 1, selling_price: 700 }, { sale_id: "s4", quantity: 1, selling_price: 300 }],
};
const item = (over = {}) => ({ id: "d1", lease: "L1", kind: "daily", from: "2027-01-04", to: "2027-01-04", dealerId: "D", recipientId: "r1",
  channel: "email", branchIds: ["A"], attempt: 1, liveSend: false, ...over });

function mockRpc({ enabled = true, items = [], completeError = () => null, statusFor = outcome => outcome } = {}) {
  const calls = [];
  const rpc = async (name, args) => {
    calls.push([name, args]);
    if (name === "branchline_report_enqueue_due") return { data: { enabled, queued: enabled ? items.length : 0 } };
    if (name === "branchline_report_claim") return { data: items };
    const error = completeError(args);
    return error ? { error: { message: error } } : { data: { status: statusFor(args.p_outcome) } };
  };
  return { rpc, calls };
}

test("completed periods map to the identical management report range", () => {
  for (const [kind, from, to] of [["daily", "2027-01-04", "2027-01-04"], ["weekly", "2026-12-28", "2027-01-03"], ["monthly", "2026-12-01", "2026-12-31"]]) {
    const report = buildManagementReport({ ...reportArgsForPeriod({ kind, from, to }), branches: [], sales: [], isTestSale: () => false,
      linesForSale: () => [], amountForLine: () => 0 });
    assert.deepEqual([report.range.from, report.range.to], [from, to], kind);
  }
  assert.throws(() => buildDeliveryReport(item({ kind: "weekly", from: "2027-01-01", to: "2027-01-03" }), inputs, buildManagementReport), /does not match/);
  assert.throws(() => reportArgsForPeriod({ kind: "ytd", from: "2027-01-01", to: "2027-01-02" }), /Invalid/);
});

test("report covers only the scheduled branches and period and excludes test sales", () => {
  const report = buildDeliveryReport(item(), inputs, buildManagementReport);
  assert.equal(report.transactions, 1);
  assert.equal(report.net, 1000);
  assert.doesNotMatch(JSON.stringify(report.sheets), /Real Buyer|Other Branch|Walk in/);
});

test("disabled scheduler never claims deliveries", async () => {
  const { rpc, calls } = mockRpc({ enabled: false });
  const summary = await runDeliveryCycle({ rpc, loadInputs: async () => inputs, buildManagementReport, digest, now: new Date("2027-01-05T00:10:00Z") });
  assert.equal(summary.enabled, false);
  assert.deepEqual(calls.map(c => c[0]), ["branchline_report_enqueue_due"]);
});

test("without live approval the runner records a dry run and never calls a channel", async () => {
  let sends = 0;
  const { rpc, calls } = mockRpc({ items: [item()] });
  const summary = await runDeliveryCycle({ rpc, loadInputs: async () => inputs, buildManagementReport, digest,
    channels: { email: { send: async () => { sends += 1; } } }, now: new Date("2027-01-05T00:10:00Z") });
  assert.equal(sends, 0);
  assert.equal(summary.dryRun, 1);
  const complete = calls.find(c => c[0] === "branchline_report_complete")[1];
  assert.equal(complete.p_outcome, "dry_run");
  assert.match(complete.p_payload_sha256, /^[0-9a-f]{64}$/);
  assert.equal(complete.p_lease, "L1");
});

test("failures are reported for retry, one failure does not block the batch, stale leases are counted", async () => {
  const sent = [];
  const items = [item({ id: "no-adapter", liveSend: true, channel: "push" }), item({ id: "throws", liveSend: true }),
    item({ id: "stale" }), item({ id: "ok", liveSend: true })];
  let firstEmail = true;
  const { rpc, calls } = mockRpc({ items, completeError: args => args.p_id === "stale" ? "Delivery lease is no longer held." : null,
    statusFor: outcome => outcome === "failed" ? "retry" : outcome });
  const summary = await runDeliveryCycle({ rpc, loadInputs: async () => inputs, buildManagementReport, digest, now: new Date("2027-01-05T00:10:00Z"),
    channels: { email: { send: async message => { if (firstEmail) { firstEmail = false; throw new Error("SMTP\n timeout"); } sent.push(message); } } } });
  const outcomes = Object.fromEntries(calls.filter(c => c[0] === "branchline_report_complete").map(c => [c[1].p_id, c[1]]));
  assert.match(outcomes["no-adapter"].p_error, /push channel adapter is not configured/);
  assert.equal(outcomes["no-adapter"].p_payload_sha256, null);
  assert.equal(outcomes.throws.p_error, "SMTP timeout");
  assert.equal(outcomes.ok.p_outcome, "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].recipientId, "r1");
  assert.deepEqual({ claimed: summary.claimed, sent: summary.sent, retry: summary.retry, stale: summary.stale }, { claimed: 4, sent: 1, retry: 2, stale: 1 });
});

test("a load error fails only that delivery", async () => {
  const { rpc, calls } = mockRpc({ items: [item({ id: "bad" }), item({ id: "good" })], statusFor: o => o === "failed" ? "retry" : o });
  const summary = await runDeliveryCycle({ rpc, buildManagementReport, digest, now: new Date("2027-01-05T00:10:00Z"),
    loadInputs: async it => { if (it.id === "bad") throw new Error("sales: timeout"); return inputs; } });
  assert.equal(summary.retry, 1);
  assert.equal(summary.dryRun, 1);
  assert.equal(calls.filter(c => c[0] === "branchline_report_complete").length, 2);
});

test("delivery history view escapes values and shows no report contents", async () => {
  const { readFileSync } = await import("node:fs");
  const vm = await import("node:vm");
  const src = readFileSync(new URL("./auth-app.js", import.meta.url), "utf8");
  const start = src.indexOf("  async function loadReportDeliveryLog(");
  const end = src.indexOf("  async function runCampaignAttributionAction(", start);
  assert.ok(start > 0 && end > start);
  const out = { textContent: "", innerHTML: "" };
  const button = { disabled: false, closest: () => ({ querySelector: () => out }) };
  const calls = [];
  const ctx = { liveData: { profiles: [{ id: "r1", full_name: "<b>Mgr</b>" }] }, checkResult: r => r.data,
    escapeHTML: v => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"), Date,
    client: { rpc: async (name, args) => { calls.push([name, args]); return { data: [
      { kind: "daily", from: "2027-01-04", to: "2027-01-04", recipientId: "r1", channel: "email", status: "dry_run", attempts: 1, lastError: null },
      { kind: "daily", from: "2027-01-04", to: "2027-01-04", recipientId: "zz", channel: "email", status: "retry", attempts: 2, lastError: "<script>", nextAttemptAt: "2027-01-05T00:17:00Z" }] }; } } };
  vm.runInNewContext(src.slice(start, end) + "\nthis.run = loadReportDeliveryLog;", ctx);
  await ctx.run(button);
  assert.equal(calls[0][0], "branchline_report_delivery_log");
  assert.match(out.innerHTML, /&lt;b&gt;Mgr&lt;\/b&gt;/);
  assert.match(out.innerHTML, /&lt;script&gt;/);
  assert.doesNotMatch(out.innerHTML, /<script>|<b>/);
  assert.match(out.innerHTML, /Dry run \(not sent\)/);
  assert.match(out.innerHTML, /Authorized recipient/);
  assert.equal(button.disabled, false);
});
