// Unattended completed-period report delivery. No customer identifiers leave the report builder,
// and nothing is sent unless the database selects test-inbox or live mode for the claimed delivery.
const DAY = 86400000;
const isoDay = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || "")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
const nextDay = day => new Date(Date.parse(day + "T00:00:00Z") + DAY).toISOString().slice(0, 10);
const testName = value => /^\s*test(?![a-z])/i.test(String(value || ""));

export function reportArgsForPeriod({ kind, from, to }) {
  if (!["daily", "weekly", "monthly"].includes(kind) || !isoDay(from) || !isoDay(to) || from > to) throw new Error("Invalid completed report period.");
  return { kind, month: to.slice(0, 7), day: to, today: nextDay(to) };
}

export function testProfileIds(profiles) {
  return new Set(profiles.filter(p => testName(p.full_name) || testName(p.login_id)).map(p => p.id));
}

export function isTestSale(sale, testIds) {
  return testName(sale.customer_name) || testName(sale.invoice_number) || testIds.has(sale.ps_id);
}

export const sellingPriceAmount = line => Number(line.selling_price) * Number(line.quantity);

export function buildDeliveryReport(item, { branches, profiles, sales, lines }, buildManagementReport) {
  const args = reportArgsForPeriod(item);
  const scope = item.branchIds?.length ? new Set(item.branchIds) : new Set(branches.map(b => b.id));
  const byId = new Map();
  for (const line of lines) {
    if (!byId.has(line.sale_id)) byId.set(line.sale_id, []);
    byId.get(line.sale_id).push(line);
  }
  const testIds = testProfileIds(profiles);
  const report = buildManagementReport({ ...args, branches, profiles, sales, branchIds: scope,
    isTestSale: sale => isTestSale(sale, testIds), linesForSale: id => byId.get(id) || [],
    amountForLine: sellingPriceAmount, basis: "Selling price" });
  if (report.range.from !== item.from || report.range.to !== item.to) throw new Error("Report range does not match the completed delivery period.");
  return report;
}

const message = error => String(error?.message || error || "Delivery failed.").replace(/[^\s@<>"']+@[^\s@<>"']+/g, "[address]")
  .replace(/\s+/g, " ").slice(0, 300);

// The database decides the mode at claim time: dry_run sends nothing, test goes only to the test inbox channel,
// live goes to the scheduled recipient over the approved channel.
export async function runDeliveryCycle({ rpc, loadInputs, buildManagementReport, channels = {}, digest, now = new Date(), limit = 10 }) {
  const call = async (name, args) => {
    const { data, error } = await rpc(name, args);
    if (error) throw new Error(name + ": " + error.message);
    return data;
  };
  const at = now.toISOString();
  const queued = await call("branchline_report_enqueue_due", { p_now: at });
  const summary = { enabled: Boolean(queued?.enabled), queued: queued?.queued || 0, claimed: 0, sent: 0, testSent: 0, dryRun: 0, retry: 0, failed: 0, stale: 0 };
  if (!summary.enabled) return summary;
  const items = await call("branchline_report_claim", { p_limit: limit, p_now: at });
  summary.claimed = items.length;
  for (const item of items) {
    let outcome = "failed", checksum = null, failure = null;
    try {
      const report = buildDeliveryReport(item, await loadInputs(item), buildManagementReport);
      const payload = JSON.stringify({ schema: "branchline-management-report-v1", kind: item.kind, from: item.from, to: item.to,
        sheets: report.sheets, charts: report.charts });
      checksum = await digest(payload);
      const mode = item.mode || (item.liveSend ? "live" : "dry_run");
      const delivery = { deliveryId: item.id, recipientId: item.recipientId, kind: item.kind, from: item.from, to: item.to,
        sheets: report.sheets, checksum, subject: "Branchline " + item.kind + " report · " + item.from + " to " + item.to, payload };
      if (mode === "live") {
        const channel = channels[item.channel];
        if (typeof channel?.send !== "function") throw new Error("Live " + item.channel + " channel adapter is not configured.");
        await channel.send(delivery);
        outcome = "sent";
      } else if (mode === "test") {
        if (typeof channels.test?.send !== "function") throw new Error("Test inbox channel is not configured.");
        await channels.test.send(delivery);
        outcome = "test_sent";
      } else {
        outcome = "dry_run";
      }
    } catch (error) {
      failure = message(error);
    }
    try {
      const done = await call("branchline_report_complete", { p_id: item.id, p_lease: item.lease, p_outcome: outcome,
        p_payload_sha256: outcome === "failed" ? null : checksum, p_error: failure, p_now: at });
      const key = { sent: "sent", test_sent: "testSent", dry_run: "dryRun", retry: "retry", failed: "failed" }[done?.status];
      if (key) summary[key] += 1;
    } catch {
      summary.stale += 1;
    }
  }
  return summary;
}
