// Email delivery for completed-period management reports. Recipient addresses are resolved server-side at
// send time and never stored or logged; provider failures are reduced to a status so no address or key leaks.
const MAX_ROWS = 50;
const ADDRESS = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[^\s@<>(),;:"[\]]+$/;
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const cell = value => typeof value === "number" ? value.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(value ?? "");
const bareAddress = value => String(value || "").match(/<([^<>]+)>\s*$/)?.[1] ?? String(value || "").trim();

export const isEmailAddress = value => ADDRESS.test(String(value || ""));

export function renderReportEmail({ kind, from, to, sheets, test = false }) {
  const period = from === to ? from : from + " to " + to;
  const subject = (test ? "[TEST] " : "") + "Branchline " + kind + " management report · " + period;
  const notice = test ? "TEST DELIVERY: sent only to the Branchline test inbox, not to the scheduled recipients." : "";
  const more = n => n + " more row(s). Open Branchline Sales Tracker for the full report.";
  const text = [subject, ...(notice ? [notice] : []), ...sheets.flatMap(sheet => {
    const rows = sheet.rows.slice(0, MAX_ROWS + 1).map(row => row.map(cell).join(" | "));
    return ["", sheet.name, ...rows, ...(sheet.rows.length > MAX_ROWS + 1 ? [more(sheet.rows.length - MAX_ROWS - 1)] : [])];
  })].join("\n");
  const table = sheet => {
    const [head = [], ...body] = sheet.rows;
    const extra = body.length - MAX_ROWS;
    return `<h3 style="margin:18px 0 6px">${esc(sheet.name)}</h3><table style="border-collapse:collapse;font-size:13px">`
      + `<tr>${head.map(h => `<th style="text-align:left;border-bottom:1px solid #ccd;padding:4px 8px">${esc(cell(h))}</th>`).join("")}</tr>`
      + body.slice(0, MAX_ROWS).map(row => `<tr>${row.map(v => `<td style="padding:3px 8px">${esc(cell(v))}</td>`).join("")}</tr>`).join("")
      + `</table>${extra > 0 ? `<p style="font-size:12px;color:#5d6b7a">${esc(more(extra))}</p>` : ""}`;
  };
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;color:#1c2733;max-width:720px">`
    + (test ? `<p style="background:#fff4d6;border:1px solid #e0b84c;padding:8px 12px;border-radius:6px"><strong>${esc(notice)}</strong></p>` : "")
    + `<h2 style="color:#2f5be7;margin:0 0 4px">${esc(subject.replace(/^\[TEST\] /, ""))}</h2>${sheets.map(table).join("")}</div>`;
  return { subject, text, html };
}

function emailChannel({ transport, from, address, test }) {
  if (typeof transport !== "function") throw new Error("An email transport is required.");
  if (!isEmailAddress(bareAddress(from))) throw new Error("REPORT_EMAIL_FROM must be a valid sender address.");
  return {
    async send(message) {
      const to = String(await address(message.recipientId) || "").trim();
      if (!isEmailAddress(to)) throw new Error("Recipient has no deliverable email address.");
      const content = renderReportEmail({ ...message, test });
      await transport({ from, to, ...content, idempotencyKey: "branchline-report-" + message.deliveryId + "-" + String(message.checksum || "").slice(0, 16),
        headers: { "X-Branchline-Delivery": String(message.deliveryId), "X-Branchline-Mode": test ? "test" : "live" } });
    },
  };
}

// Live channel: the address belongs to the scheduled recipient whose access the database re-checked at claim time.
export const createEmailChannel = ({ transport, from, resolveAddress }) =>
  emailChannel({ transport, from, test: false, address: recipientId => resolveAddress(recipientId) });

// Test channel: every report goes to the one owner-designated inbox, whatever the scheduled recipient.
export function createTestInboxChannel({ transport, from, inbox }) {
  const target = String(inbox || "").trim();
  if (!isEmailAddress(target)) throw new Error("REPORT_TEST_INBOX must be a single valid email address.");
  return emailChannel({ transport, from, test: true, address: () => target });
}

export function resendTransport({ apiKey, fetch: request = globalThis.fetch }) {
  if (!apiKey) throw new Error("RESEND_API_KEY is required for the Resend transport.");
  return async ({ from, to, subject, text, html, headers, idempotencyKey }) => {
    let response;
    try {
      response = await request("https://api.resend.com/emails", { method: "POST",
        headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({ from, to: [to], subject, text, html, headers }) });
    } catch {
      throw new Error("Email provider could not be reached.");
    }
    if (!response.ok) throw new Error("Email provider returned HTTP " + response.status + ".");
  };
}
