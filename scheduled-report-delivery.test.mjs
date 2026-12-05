import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildManagementReport } from "./management-reports.mjs";
import { reportArgsForPeriod, buildDeliveryReport, runDeliveryCycle } from "./supabase/functions/management-report-delivery/delivery.mjs";
import { createEmailChannel, createTestInboxChannel, renderReportEmail, resendTransport } from "./supabase/functions/management-report-delivery/channels.mjs";
import { createServer } from "node:http";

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
      { kind: "daily", from: "2027-01-04", to: "2027-01-04", recipientId: "zz", channel: "email", status: "retry", attempts: 2, lastError: "<script>", nextAttemptAt: "2027-01-05T00:17:00Z" },
      { kind: "weekly", from: "2027-01-04", to: "2027-01-10", recipientId: "r1", channel: "email", status: "test_sent", attempts: 1, lastError: null }] }; } } };
  vm.runInNewContext(src.slice(start, end) + "\nthis.run = loadReportDeliveryLog;", ctx);
  await ctx.run(button);
  assert.equal(calls[0][0], "branchline_report_delivery_log");
  assert.match(out.innerHTML, /&lt;b&gt;Mgr&lt;\/b&gt;/);
  assert.match(out.innerHTML, /&lt;script&gt;/);
  assert.doesNotMatch(out.innerHTML, /<script>|<b>/);
  assert.match(out.innerHTML, /Dry run \(not sent\)/);
  assert.match(out.innerHTML, /Sent to test inbox only/);
  assert.match(out.innerHTML, /Authorized recipient/);
  assert.equal(button.disabled, false);
});

test("test mode delivers only through the test inbox channel and records test_sent", async () => {
  const live = [], inbox = [];
  const { rpc, calls } = mockRpc({ items: [item({ id: "t1", mode: "test" }), item({ id: "t2", mode: "test", recipientId: "r2" })] });
  const summary = await runDeliveryCycle({ rpc, loadInputs: async () => inputs, buildManagementReport, digest, now: new Date("2027-01-05T00:10:00Z"),
    channels: { email: { send: async m => live.push(m) }, test: { send: async m => inbox.push(m) } } });
  assert.equal(live.length, 0);
  assert.deepEqual(inbox.map(m => m.deliveryId), ["t1", "t2"]);
  assert.equal(summary.testSent, 2);
  assert.deepEqual(calls.filter(c => c[0] === "branchline_report_complete").map(c => c[1].p_outcome), ["test_sent", "test_sent"]);
  const missing = mockRpc({ items: [item({ id: "t3", mode: "test" })], statusFor: o => o === "failed" ? "retry" : o });
  await runDeliveryCycle({ rpc: missing.rpc, loadInputs: async () => inputs, buildManagementReport, digest, channels: { email: { send: async m => live.push(m) } } });
  const done = missing.calls.find(c => c[0] === "branchline_report_complete")[1];
  assert.equal(done.p_outcome, "failed");
  assert.match(done.p_error, /Test inbox channel is not configured/);
  assert.equal(live.length, 0, "a missing test inbox never falls back to live recipients");
});

test("email channels address the right mailbox, escape report values and never leak addresses into errors", async () => {
  const mails = [];
  const transport = async mail => mails.push(mail);
  const sheets = [{ name: "By brand", rows: [["Brand", "Net sales"], ["<img src=x>", 1234.5]] }];
  const message = { deliveryId: "d9", recipientId: "r1", kind: "daily", from: "2027-01-04", to: "2027-01-04", sheets, checksum: "ab".repeat(32) };
  await createEmailChannel({ transport, from: "Branchline Reports <reports@example.test>", resolveAddress: async id => id === "r1" ? "manager@example.test" : "" }).send(message);
  await createTestInboxChannel({ transport, from: "reports@example.test", inbox: "owner-test@example.test" }).send(message);
  assert.deepEqual(mails.map(m => m.to), ["manager@example.test", "owner-test@example.test"]);
  assert.equal(mails[0].subject, "Branchline daily management report · 2027-01-04");
  assert.match(mails[1].subject, /^\[TEST\] /);
  assert.match(mails[1].text, /TEST DELIVERY/);
  assert.equal(mails[0].headers["X-Branchline-Mode"], "live");
  assert.equal(mails[1].headers["X-Branchline-Mode"], "test");
  assert.equal(mails[0].idempotencyKey, mails[1].idempotencyKey);
  assert.match(mails[0].html, /&lt;img src=x&gt;/);
  assert.doesNotMatch(mails[0].html, /<img/);
  assert.match(mails[0].text, /1,234\.5/);
  await assert.rejects(createEmailChannel({ transport, from: "reports@example.test", resolveAddress: async () => "" }).send({ ...message, recipientId: "r2" }), /no deliverable email/);
  assert.equal(mails.length, 2, "transport is not called without an address");
  assert.throws(() => createTestInboxChannel({ transport, from: "reports@example.test", inbox: "a@example.test,b@example.test" }), /single valid email/);
  const long = renderReportEmail({ kind: "monthly", from: "2026-12-01", to: "2026-12-31", sheets: [{ name: "By PS", rows: [["PS", "Net"], ...Array.from({ length: 60 }, (_, i) => ["PS " + i, i])] }] });
  assert.match(long.text, /10 more row\(s\)/);
  const { rpc, calls } = mockRpc({ items: [item({ id: "x", mode: "live" })], statusFor: o => o === "failed" ? "retry" : o });
  await runDeliveryCycle({ rpc, loadInputs: async () => inputs, buildManagementReport, digest,
    channels: { email: { send: async () => { throw new Error("550 mailbox manager@example.test unavailable"); } } } });
  assert.equal(calls.find(c => c[0] === "branchline_report_complete")[1].p_error, "550 mailbox [address] unavailable");
});

test("Resend transport retries with one idempotency key and reports only the HTTP status", async () => {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      seen.push({ key: req.headers["idempotency-key"], auth: req.headers.authorization, body: JSON.parse(body) });
      res.writeHead(seen.length === 1 ? 500 : 200, { "Content-Type": "application/json" });
      res.end(seen.length === 1 ? '{"message":"manager@example.test rejected"}' : '{"id":"local"}');
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const urls = [];
  const sink = "http://127.0.0.1:" + server.address().port + "/emails";
  const transport = resendTransport({ apiKey: "re_local_only", fetch: (url, init) => { urls.push(url); return fetch(sink, init); } });
  const channel = createEmailChannel({ transport, from: "reports@example.test", resolveAddress: async () => "manager@example.test" });
  const message = { deliveryId: "d1", recipientId: "r1", kind: "daily", from: "2027-01-04", to: "2027-01-04", sheets: [], checksum: "cd".repeat(32) };
  try {
    const first = await channel.send(message).then(() => null, error => error);
    assert.equal(first.message, "Email provider returned HTTP 500.");
    await channel.send(message);
  } finally {
    server.close();
  }
  assert.deepEqual(urls, ["https://api.resend.com/emails", "https://api.resend.com/emails"]);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].key, "branchline-report-d1-" + "cd".repeat(8));
  assert.equal(seen[1].key, seen[0].key);
  assert.equal(seen[0].auth, "Bearer re_local_only");
  assert.deepEqual(seen[1].body.to, ["manager@example.test"]);
  await assert.rejects(resendTransport({ apiKey: "k", fetch: async () => { throw new Error("getaddrinfo api.resend.com"); } })({}), /could not be reached/);
});