(function (root) {
  "use strict";
// Composite PS scorecard. Official ranks exist only under a complete, approved
// policy and verified inputs; otherwise results are an unranked admin preview.
const METRICS = {
  targetAchievement: { field: "progress", label: "Target achievement" },
  salesTotal: { field: "total", label: "Sales" },
  transactions: { field: "transactions", label: "Transactions" },
  averageTicket: { field: "avgTicket", label: "Average ticket" },
  conversion: { field: "conversion", label: "Assisted-client conversion" },
};

// Placeholder only. Weights, metrics and eligibility have not been approved.
const draftPolicy = Object.freeze({
  version: "draft-unapproved",
  approved: false, approvedBy: null, approvedOn: null,
  metrics: Object.freeze([
    { key: "targetAchievement", weight: 0.4, cap: 150 },
    { key: "salesTotal", weight: 0.3 },
    { key: "transactions", weight: 0.15 },
    { key: "conversion", weight: 0.15 },
  ]),
  eligibility: Object.freeze({ minTransactions: 1, period: "month" }),
});

const finite = value => typeof value === "number" && Number.isFinite(value);

function validatePolicy(policy) {
  const errors = [];
  if (!policy || typeof policy !== "object") return { ok: false, errors: ["Policy is missing."] };
  const metrics = Array.isArray(policy.metrics) ? policy.metrics : [];
  if (!metrics.length) errors.push("At least one metric is required.");
  const seen = new Set();
  let sum = 0;
  metrics.forEach(m => {
    if (!METRICS[m?.key]) errors.push("Unknown metric " + String(m?.key) + ".");
    else if (seen.has(m.key)) errors.push("Duplicate metric " + m.key + ".");
    seen.add(m?.key);
    if (!finite(m?.weight) || m.weight <= 0) errors.push("Metric " + String(m?.key) + " needs a positive weight.");
    else sum += m.weight;
    if (m?.cap !== undefined && !(finite(m.cap) && m.cap > 0)) errors.push("Metric " + String(m?.key) + " has an invalid cap.");
  });
  if (metrics.length && Math.abs(sum - 1) > 1e-9) errors.push("Weights must add up to 100%.");
  const e = policy.eligibility || {};
  if (!Number.isInteger(e.minTransactions) || e.minTransactions < 0) errors.push("Minimum transactions must be a whole number.");
  if (e.period !== "month") errors.push("Only completed monthly periods are supported.");
  return { ok: !errors.length, errors };
}

function policyStatus(policy) {
  const validation = validatePolicy(policy);
  const approved = validation.ok && policy.approved === true && typeof policy.version === "string"
    && policy.version && !/draft/i.test(policy.version) && typeof policy.approvedBy === "string" && policy.approvedBy.trim()
    && /^\d{4}-\d{2}-\d{2}$/.test(String(policy.approvedOn || ""));
  return { approved: Boolean(approved), errors: validation.errors,
    reason: approved ? "" : validation.ok ? "Scoring policy is not approved. Official rankings are disabled." : "Scoring policy is incomplete." };
}

// Checks that each recorded figure is internally consistent before it is scored.
function verifyInputs(rows) {
  const issues = [];
  const ids = new Set();
  (rows || []).forEach(row => {
    const add = message => issues.push({ id: row?.id ?? null, message });
    if (!row || typeof row.id !== "string" || !row.id) return add("Missing specialist id.");
    if (ids.has(row.id)) add("Duplicate specialist row.");
    ids.add(row.id);
    if (!finite(row.total) || row.total < 0) add("Sales total is invalid.");
    if (!Number.isInteger(row.transactions) || row.transactions < 0) add("Transaction count is invalid.");
    if (finite(row.total) && Number.isInteger(row.transactions)) {
      if (row.transactions === 0 && row.total > 0) add("Sales recorded without transactions.");
      if (row.transactions > 0 && (!finite(row.avgTicket) || Math.abs(row.avgTicket * row.transactions - row.total) > 0.01)) add("Average ticket does not match sales and transactions.");
    }
    if (row.conversion !== null && row.conversion !== undefined && !(finite(row.conversion) && row.conversion >= 0 && row.conversion <= 100)) add("Conversion is outside 0–100%.");
    if (row.progress !== null && row.progress !== undefined && !(finite(row.progress) && row.progress >= 0)) add("Target achievement is invalid.");
  });
  return { ok: !issues.length, issues };
}

function computeScorecard(rows, policy = draftPolicy, { periodComplete = false } = {}) {
  const status = policyStatus(policy);
  const verification = verifyInputs(rows);
  const metrics = status.errors.length ? [] : policy.metrics;
  const flagged = new Set(verification.issues.map(i => i.id));
  const prepared = (rows || []).filter(r => r && typeof r.id === "string").map(row => {
    const reasons = [];
    if (flagged.has(row.id)) reasons.push("Data verification failed.");
    if (Number.isInteger(row.transactions) && row.transactions < (policy?.eligibility?.minTransactions ?? Infinity)) reasons.push("Below minimum transactions.");
    const raw = {};
    metrics.forEach(m => {
      const value = row[METRICS[m.key].field];
      // Missing source data makes a specialist ineligible; it is never treated as zero.
      if (!finite(value)) reasons.push(METRICS[m.key].label + " is not available.");
      else raw[m.key] = m.cap ? Math.min(value, m.cap) : value;
    });
    return { id: row.id, name: row.name, branch: row.branch, eligible: !reasons.length && metrics.length > 0, reasons, raw };
  });
  const eligible = prepared.filter(r => r.eligible);
  const best = Object.fromEntries(metrics.map(m => [m.key, Math.max(0, ...eligible.map(r => r.raw[m.key]))]));
  eligible.forEach(r => {
    r.components = Object.fromEntries(metrics.map(m => [m.key, best[m.key] > 0 ? r.raw[m.key] / best[m.key] * 100 : 0]));
    r.score = Math.round(metrics.reduce((sum, m) => sum + m.weight * r.components[m.key], 0) * 100) / 100;
  });
  const official = status.approved && verification.ok && periodComplete === true;
  const reason = !status.approved ? status.reason : !verification.ok ? "Data verification found issues. Official rankings are disabled."
    : !periodComplete ? "Official rankings are published only for completed periods." : "";
  let result = prepared.map(r => ({ ...r, rank: null }));
  if (official) {
    const ordered = result.filter(r => r.eligible).sort((a, b) => b.score - a.score || String(a.name).localeCompare(String(b.name)) || a.id.localeCompare(b.id));
    let rank = 0, previous = null;
    ordered.forEach((r, i) => { if (r.score !== previous) rank = i + 1; previous = r.score; r.rank = rank; });
    result = [...ordered, ...result.filter(r => !r.eligible)];
  } else {
    // Preview stays alphabetical so an unapproved score cannot be read as a ranking.
    result.sort((a, b) => String(a.name).localeCompare(String(b.name)) || a.id.localeCompare(b.id));
  }
  return { official, reason, policyVersion: policy?.version ?? null, policyErrors: status.errors, issues: verification.issues, rows: result };
}

  const api = { METRICS, draftPolicy, validatePolicy, policyStatus, verifyInputs, computeScorecard };
  root.BranchlinePsComposite = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
