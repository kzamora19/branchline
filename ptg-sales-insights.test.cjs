const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const edge = fs.readFileSync(path.join(__dirname, "supabase/functions/ptg-inventory/index.ts"), "utf8");

test("PTG sales insights require verified PTG session and use mapped authorized branch codes", () => {
  assert.match(edge, /ptg-auth/);
  assert.match(edge, /action: "session"/);
  assert.match(edge, /account\.mustChangePassword/);
  assert.match(edge, /const isStockLookup = mode === "stock" \|\| mode === "codes";/);
  assert.match(edge, /\(isStockLookup \|\| account\.role === "SYSTEM_ADMIN"\) \? linkedBranches/);
  assert.match(edge, /code === account\.branchCode/);
  assert.match(edge, /\.in\("branch_id", ids\)/);
  assert.match(edge, /PTG_SALES_INSIGHTS_ENABLED/);
  assert.match(edge, /!== "true"/);
});

test("insights return only product-level aggregation without private sale-line or identity fields", () => {
  const from = edge.indexOf('if (mode === "insights")');
  const to = edge.indexOf('const branchStock = branches.map', from);
  assert.ok(from >= 0 && to > from);
  const body = edge.slice(from, to);
  assert.match(body, /sales\.from\("sale_lines"\)/);
  assert.match(body, /\.select\("id,sale_id,quantity,sales!inner\(sold_on\)"\)/);
  assert.match(body, /\.gte\("sales\.sold_on", from\)/);
  assert.match(body, /\.lte\("sales\.sold_on", today\)/);
  assert.match(body, /transactions\.add\(line\.sale_id\)/);
  assert.match(body, /recent: \{ from, to: today, units, transactions: transactions\.size/);
  assert.doesNotMatch(body, /\b(?:customer_name|ps_name|salesperson_code|payment_mode|serial_numbers)\b/i);
  assert.match(body, /too many sales lines to summarize safely/);
});

test("existing inventory and serial lookup modes remain available", () => {
  assert.match(edge, /if \(mode === "codes"\)/);
  assert.match(edge, /"stock", "serials", "insights"/);
  assert.match(edge, /if \(mode === "stock"\)/);
  assert.match(edge, /inventory_serials/);
});

test("Stock coverage is verified inside PTG-authorized branch scope, never assumed to be zero", () => {
  const start = edge.indexOf('if (mode === "insights")');
  const end = edge.indexOf('const branchStock = branches.map',start);
  const body = edge.slice(start,end);
  assert.match(body, /Promise\.all\(branches\.map\(async branch =>/);
  assert.match(body, /sales\.from\("inventory_snapshots"\)/);
  assert.match(body, /\.eq\("branch_id", branch\.id\)/);
  assert.match(body, /trackedBranches === branches\.length/);
  assert.match(body, /stockCoverage,/);
  assert.match(body, /source: "Branchline Sales Tracker", aggregated: true/);
  assert.doesNotMatch(body, /select\(".*customer_name|select\(".*ps_name/);
});

test("serial drill-down checks requested branch against the authorized scope", () => {
  assert.match(edge, /canViewSerials: account\.role === "SYSTEM_ADMIN" \|\| branch\.code === account\.branchCode/);
  assert.match(edge, /branches\.find\(branch => branch\.code === branchCode\)/);
  assert.match(edge, /if \(branchCode !== undefined && !selectedBranch\)/);
  assert.match(edge, /row\.branch_id === selectedBranch\.id/);
  assert.match(edge, /\.in\("branch_id", serializedIds\)/);
  assert.match(edge, /\.order\("received_on", \{ ascending: true, nullsFirst: false \}\)/);
});

test("PTG stock filter uses dealer-wide positive MACSBE quantities, with linked-branch fallback", () => {
  const start = edge.indexOf('if (mode === "codes")');
  const end = edge.indexOf('const barcode = String(input', start);
  assert.ok(start >= 0 && end > start);
  const body = edge.slice(start, end);
  assert.match(body, /dealerIds\.size !== 1/);
  assert.match(body, /"ptg_positive_reference_barcodes", \{ p_dealer_id: dealerId \}/);
  assert.match(body, /if \(referenceError\) throw referenceError/);
  assert.match(body, /if \(referenceBarcodes !== null\)/);
  assert.ok(body.indexOf('scope: "MACSBE quantity snapshots"') < body.indexOf('sales.from("inventory_stock")'));
  assert.match(body, /\.in\("branch_id", ids\)\.gt\("quantity", 0\)/);
  const sql = fs.readFileSync(path.join(__dirname, "supabase/ptg-stock-filter-read.sql"), "utf8");
  assert.match(sql, /returns text\[\]/i);
  assert.match(sql, /security invoker/i);
  assert.match(sql, /select distinct q.barcode/i);
  assert.match(sql, /q.dealer_id = p_dealer_id and q.quantity > 0/i);
  assert.match(sql, /else null::text\[\]/i);
  assert.match(sql, /revoke all on function .* from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function .* to service_role/i);
});
