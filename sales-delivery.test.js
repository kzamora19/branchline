const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const D = require("./sales-delivery.js");
const Demo = require("./demo-data.js");

test("delivery fees validate without becoming product sales", () => {
  D.validate("delivery", 500);
  D.validate("delivery", 0);
  D.validate("pickup", null);
  D.validate(null, null, true);
  assert.throws(() => D.validate("delivery", null), /Use 0.00 for free delivery/);
  for (const [method, fee] of [["pickup", 10], ["pickup", 0], [null, 10], ["", null], ["other", null], ["delivery", -1], ["delivery", NaN], ["delivery", Infinity], ["delivery", 1.001], ["delivery", 10000000000]]) {
    assert.throws(() => D.validate(method, fee));
  }
});

test("free delivery is counted and retained distinctly from no DG", () => {
  const groups = D.monitoring([{ id: "free", ps_id: "one" }, { id: "none", ps_id: "one" }],
    [{ sale_id: "free", amount: "0.00" }], [{ id: "one", full_name: "PS One" }]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].quantity, 1);
  assert.equal(groups[0].amount, 0);
  assert.equal(groups[0].sales[0].dg_amount, 0);
});

test("availability blocks unavailable quantities but permits retained serials and unchanged edits", () => {
  assert.equal(D.availability({ quantity: 0, serialized: false }, [], 1).blocked, true);
  assert.equal(D.availability({ quantity: 0, serialized: true }, [], 1).blocked, true);
  assert.equal(D.availability({ quantity: 0, serialized: true }, [{ serial: "LATE" }], 1).blocked, false);
  assert.match(D.availability({ quantity: 0, serialized: true }, [{ serial: "LATE" }], 1).warning, /late sale/);
  assert.equal(D.availability({ quantity: 1, serialized: false }, [], 2).blocked, true);
  assert.equal(D.availability({ quantity: 0, serialized: false }, [], 2, 2).blocked, false);
  assert.equal(D.availability({ quantity: 0, serialized: false }, [], 2, 2).warning, "");
  assert.equal(D.availability({ quantity: 2, serialized: false }, [], 2).warning, "");
  assert.match(D.availability(null, [], 1).warning, /cannot be verified/);
});

test("retained absent serial choices expire after 72 hours without affecting active or sale-owned serials", () => {
  const now = Date.parse("2027-01-02T00:00:00Z");
  assert.equal(D.retainedSerialWithinGrace({ status: "absent", absent_since: "2026-12-30T00:00:01Z" }, now), true);
  assert.equal(D.retainedSerialWithinGrace({ status: "absent", absent_since: "2026-12-30T00:00:00Z" }, now), false);
  assert.equal(D.retainedSerialWithinGrace({ status: "absent", absent_since: "2027-01-02T00:00:01Z" }, now), false);
  assert.equal(D.retainedSerialWithinGrace({ status: "absent" }, now), false);
  assert.equal(D.retainedSerialWithinGrace({ status: "available", absent_since: "2027-01-01T00:00:00Z" }, now), false);
});

test("DG monitoring counts invoices once, sums fees only, and separates unassigned source names", () => {
  const sales = [
    { id: "a", ps_id: "one", customer_name: "Customer A" },
    { id: "b", ps_id: "one", customer_name: "Customer B" },
    { id: "c", ps_id: "two" },
    { id: "d", ps_id: null, branch_id: "branch", ps_name: "Source Name" },
  ];
  const groups = D.monitoring(sales, [{ sale_id: "a", amount: "150.00" }, { sale_id: "b", amount: 250 }, { sale_id: "d", amount: 100 }, { sale_id: "outside", amount: 99999 }],
    [{ id: "one", full_name: "PS One" }]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].name, "PS One");
  assert.equal(groups[0].quantity, 2);
  assert.equal(groups[0].amount, 400);
  assert.equal(groups[0].sales[0].dg_amount, 150);
});

test("demo records, edits and removes DG independently and keeps fees scoped to accessible sales", async () => {
  const store = new Map(), storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) };
  const demo = Demo.create({ storage, catalog: Demo.sampleCatalog(), today: "2026-11-03" });
  const data = async query => { const result = await query; assert.equal(result.error, null, result.error?.message); return result.data; };
  const branch = demo.profile.branch_id;
  demo.setRole("admin");
  await data(demo.client.rpc("import_inventory", { p_branch: branch, p_reported_at: new Date().toISOString(), p_files: "fictional",
    p_items: [
      { barcode: "990099", description: "TCL TEST UNIT", brand: "TCL", category: "TV", quantity: 3, serialized: false, serials: [] },
      { barcode: "990100", description: "TCL TEST OUTDOOR", brand: "TCL", category: "TV", quantity: 0, serialized: false, serials: [] },
    ] }));
  await data(demo.client.rpc("classify_inventory_product", { p_branch: branch, p_barcode: "00990099", p_brand: "TCL", p_category: "TV" }));
  await data(demo.client.rpc("classify_inventory_product", { p_branch: branch, p_barcode: "00990100", p_brand: "TCL", p_category: "TV" }));
  demo.setRole("ps");
  const params = { p_customer_name: "Customer", p_invoice_number: "DG-TEST", p_sold_on: "2026-11-03", p_payment_mode: "Cash",
    p_city: "City", p_barangay: "Barangay", p_lines: [{ barcode: "00990099", quantity: 1, selling_price: 100, srp: 100 }],
    p_serials: [], p_fulfillment_method: "delivery", p_dg_amount: 200 };
  const before = (await data(demo.client.from("sales"))).length;
  for (const lines of [
    [{ barcode: "00990100", quantity: 1, selling_price: 100, srp: 100 }],
    [...params.p_lines, { barcode: "00990100", quantity: 1, selling_price: 0, srp: 0 }],
    [{ ...params.p_lines[0], quantity: 4 }],
  ]) {
    const unavailable = await demo.client.rpc("save_sale_with_delivery", { ...params, p_lines: lines });
    assert.match(unavailable.error.message, /Insufficient/);
    assert.equal((await data(demo.client.from("sales"))).length, before);
    assert.equal((await data(demo.client.from("inventory_stock"))).find(row => row.barcode === "00990099").quantity, 3);
  }
  const id = await data(demo.client.rpc("save_sale_with_delivery", params));
  const missingDg = await demo.client.rpc("save_sale_with_delivery", { ...params, p_sale_id: id, p_dg_amount: null });
  assert.match(missingDg.error.message, /Use 0.00 for free delivery/);
  assert.equal((await data(demo.client.from("sale_delivery_guaranties"))).find(row => row.sale_id === id).amount, 200);
  for (const srp of [null, undefined, "", "100", -1, NaN, Infinity]) {
    const invalidSrp = await demo.client.rpc("save_sale_with_delivery", { ...params, p_sale_id: id, p_lines: [{ ...params.p_lines[0], srp }] });
    assert.match(invalidSrp.error.message, /Enter an SRP/);
    assert.equal((await data(demo.client.from("sale_lines"))).find(row => row.sale_id === id).srp, 100);
  }
  await data(demo.client.rpc("save_sale_with_delivery", { ...params, p_sale_id: id, p_lines: [{ ...params.p_lines[0], srp: 0 }] }));
  assert.equal((await data(demo.client.from("sale_lines"))).find(row => row.sale_id === id).srp, 0);
  await data(demo.client.rpc("save_sale_with_delivery", { ...params, p_sale_id: id }));
  assert.equal((await data(demo.client.from("sale_delivery_guaranties"))).find(row => row.sale_id === id).amount, 200);
  assert.equal((await data(demo.client.from("sale_lines"))).filter(row => row.sale_id === id).reduce((sum, row) => sum + row.quantity * row.selling_price, 0), 100);
  await data(demo.client.rpc("save_sale_with_delivery", { ...params, p_sale_id: id, p_dg_amount: 0 }));
  assert.equal((await data(demo.client.from("sale_delivery_guaranties"))).find(row => row.sale_id === id).amount, 0);
  await data(demo.client.rpc("save_sale_with_delivery", { ...params, p_sale_id: id }));
  const invalid = await demo.client.rpc("save_sale_with_delivery", { ...params, p_sale_id: id, p_fulfillment_method: "pickup" });
  assert.match(invalid.error.message, /Delivery sales only/);
  await data(demo.client.rpc("save_sale_with_delivery", { ...params, p_sale_id: id, p_fulfillment_method: "pickup", p_dg_amount: null }));
  assert.equal((await data(demo.client.from("sale_delivery_guaranties"))).some(row => row.sale_id === id), false);
  assert.equal((await data(demo.client.from("sale_edit_history"))).find(row => row.sale_id === id).previous_values.delivery_guarranty_amount, 200);
  const manual = { ...params, p_invoice_number:"MANUAL-TEST", p_dg_amount:0,
    p_lines:[{barcode:"00990100",quantity:1,selling_price:100,srp:100}],p_serials:[{barcode:"00990100",serial:"Missing-From-Import",manual:true}] };
  const missingConfirmation=await demo.client.rpc("save_sale_with_delivery",{...manual,p_serials:[{...manual.p_serials[0],manual:false}]});
  assert.match(missingConfirmation.error.message,/Confirm adding missing serial/);
  const manualId=await data(demo.client.rpc("save_sale_with_delivery",manual));
  assert.equal((await data(demo.client.from("inventory_stock"))).find(row=>row.barcode==="00990100").quantity,0);
  assert.equal((await data(demo.client.from("manual_sale_serial_entries"))).find(row=>row.sale_id===manualId).serial,"Missing-From-Import");
  assert.match((await demo.client.rpc("save_sale_with_delivery",{...manual,p_invoice_number:"MANUAL-DUPLICATE"})).error.message,/not available/);
  demo.setRole("inventory_controller");
  assert.equal((await data(demo.client.from("sale_delivery_guaranties"))).length, 0);
});

test("frontend exposes monitoring only to managers, and caches the shared module", () => {
  const source = fs.readFileSync(path.join(__dirname, "auth-app.js"), "utf8");
  assert.match(source, /record-sale-floating/);
  const css = fs.readFileSync(path.join(__dirname, "styles.css"), "utf8");
  assert.match(css, /\.button\.record-sale-floating\s*\{\s*position: fixed;/);
  assert.doesNotMatch(css, /\.connected-filters \.record-sale-floating/);
  assert.match(source, /function deliveryMonitoringPanel[\s\S]*?\["manager", "district_manager", "admin"\]/);
  assert.match(source, /data-delivery-person/);
  assert.match(source, /<tr class="sale-summary-row" data-delivery-person="\$\{escapeHTML\(group.key\)\}" tabindex="0"/);
  assert.doesNotMatch(source, /<button[^>]*data-delivery-person/);
  assert.match(source, /closest\("\[data-sale-details\], \[data-delivery-person\], \[data-brand-sale\], \[data-daily-sales-table-date\], \[data-customer-history\]"\)/);
  assert.match(source, /name="dg_amount"[^>]*min="0"[^>]*step="0.01"/);
  assert.match(source, /name="srp"[^>]*min="0"[^>]*required/);
  assert.doesNotMatch(source, /name="dg" type="checkbox"|elements.dg.checked/);
  assert.match(source, /dg_amount.required = delivery/);
  assert.match(source, /method === "delivery" && feeText !== "" \? Number\(feeText\) : null/);
  assert.doesNotMatch(source, /SRP or leave it blank/);
  assert.match(source, /Available: \$\{stock.quantity\} · current inventory/);
  assert.match(source, /BranchlineDelivery\.retainedSerialWithinGrace/);
  assert.match(source, /aria-label="Item availability"/);
  assert.match(source, /guardedSaleWrite\("Sale submission", "save_sale_with_delivery"/);
  assert.match(source, /writeClient\.rpc\("branchline_save_sale_once"/);
  assert.doesNotMatch(source, /Separate fee only\. Not added to product sales/);
  assert.match(source, /productSuggestions\(event\.target\.value,\s*item => form\.elements\.show_unavailable\.checked \|\| !stockState\(item, 1\)\.blocked,\s*catalog\)/);
  assert.match(source, /event\.stopImmediatePropagation\(\);\s*notifyAvailability\(blocked\.row, true\)/);
  assert.match(source, /stock-notice-card/);
  assert.match(fs.readFileSync(path.join(__dirname, "sw.js"), "utf8"), /"\.\/sales-delivery.js"/);
});
