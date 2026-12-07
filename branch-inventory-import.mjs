// Focused adapter for the existing branch inventory dialog. Use the same
// workbook detection, footer recognition, date parsing and matrix quantities
// as Inventory Counts & Serials / the unified importer.
import { extractSheet, text } from "./import-engine/core.mjs";

export function prepareBranchInventoryReports(stockSheet, serialSheet, options, inventoryApi) {
  const { branches, selectedBranch, allLocations = false, blankZero = false,
    reportedAt, today, knownStock = [], knownCatalog = [] } = options;
  if (!Number.isFinite(Date.parse(reportedAt)) || reportedAt.slice(0, 10) > today ||
      Date.parse(reportedAt) > Date.now()) throw Error("Choose a nonfuture report date/time.");
  if (stockSheet.config.role !== "inventory" || serialSheet.config.role !== "serials")
    throw Error("Choose the original stock quantities and serialized items reports in their respective fields.");
  if (!allLocations && !branches.some(b => b.id === selectedBranch)) throw Error("Choose an accessible branch.");
  const read = (sheet, role) => extractSheet(
    { ...sheet, rows: sheet.rows.map(row => [...row]) },
    { ...sheet.config, role, complete: true, blankZero: role === "inventory" && blankZero, reportDate: reportedAt }
  );
  const stock = read(stockSheet, "inventory");
  const serials = read(serialSheet, "serials");
  const errors = [...stock.issues, ...serials.issues].filter(issue => issue.severity === "ERROR");
  if (errors.length) throw Error(errors.slice(0, 5).map(issue =>
    [issue.source_row ? "Row " + issue.source_row + ":" : "", issue.message, issue.details || ""].filter(Boolean).join(" ")
  ).join(" "));
  if (!stock.inventory.length) throw Error("The stock report contains no items.");
  const match = location => {
    const matches = branches.filter(branch => {
      try { inventoryApi.assertReportBranch(location, branch); return true; } catch { return false; }
    });
    if (matches.length > 1) throw Error("Ambiguous report location: " + location);
    return matches[0];
  };
  const sourceNames = [...new Set(stock.inventory.map(row => row.location))];
  const selected = new Map(), excluded = [];
  for (const source of sourceNames) {
    const branch = match(source);
    if (!branch || (!allLocations && branch.id !== selectedBranch)) {
      if (allLocations) throw Error("Unmapped or unauthorized stock location: " + source);
      excluded.push(source); continue;
    }
    if (selected.has(branch.id)) throw Error("Multiple quantity locations match " + branch.name + "; resolve the duplicate mapping.");
    selected.set(branch.id, { branch, source });
  }
  if (!selected.size) throw Error("The quantity report does not contain the selected branch.");
  const serialLocations = new Map(), serialOwners = new Map();
  for (const row of serials.serials) {
    const branch = match(row.location);
    if (allLocations && (!branch || !selected.has(branch.id)))
      throw Error("Serialized report location has no selected quantity coverage: " + row.location);
    const key = inventoryApi.code(row.barcode).toLowerCase() + "\0" + text(row.serial_number).toLowerCase();
    if (serialOwners.has(key)) throw Error("Duplicate product/serial across report rows or locations: " + row.serial_number);
    serialOwners.set(key, row.location);
    if (!branch || !selected.has(branch.id)) continue;
    if (!serialLocations.has(branch.id)) serialLocations.set(branch.id, []);
    serialLocations.get(branch.id).push(row);
  }
  const productsByRow = new Map(stock.products.map(p => [p.source_row, p]));
  const knownSerializedCodes = new Set([...serials.serials.map(unit => inventoryApi.code(unit.barcode).toLowerCase()),
    ...knownStock.filter(item => item.serialized).map(item => inventoryApi.code(item.barcode).toLowerCase())]);
  const replacements = [];
  for (const { branch, source } of selected.values()) {
    const branchSerials = serialLocations.get(branch.id) || [];
    // An empty report can describe one known location, as in the legacy dialog.
    // In a multi-location workbook, absence of any location identifier cannot
    // establish complete serial coverage for that location.
    if (!branchSerials.length && (sourceNames.length !== 1 || serials.serials.length))
      throw Error("Serialized report does not establish coverage for " + branch.name + ". Import a complete paired report for that location.");
    const catalog = new Map(knownCatalog.filter(item => item.branch_id === branch.id)
      .map(item => [inventoryApi.code(item.barcode).toLowerCase(), item]));
    const items = new Map();
    for (const row of stock.inventory.filter(item => item.location === source)) {
      const barcode = inventoryApi.code(row.barcode), key = barcode.toLowerCase();
      const product = productsByRow.get(row.source_row);
      if (!barcode || !text(product?.description)) throw Error("Stock row " + row.source_row + ": barcode and item name are required.");
      if (!Number.isSafeInteger(row.quantity) || row.quantity < 0) throw Error("Stock row " + row.source_row + ": invalid quantity.");
      if (items.has(key)) throw Error("Duplicate stock barcode " + barcode + " in " + branch.name + ".");
      if (product.srp !== null && (!Number.isFinite(product.srp) || product.srp < 0))
        throw Error("Invalid SRP for " + barcode + ".");
      items.set(key, { barcode, description: product.description, brand: catalog.get(key)?.brand || "",
        category: product.category || "", sub_category: product.subcategory || "", srp: product.srp,
        quantity: row.quantity, serialized: knownSerializedCodes.has(key), serials: [] });
    }
    for (const unit of branchSerials) {
      const item = items.get(inventoryApi.code(unit.barcode).toLowerCase());
      if (!item) throw Error("Serial has no matching stock in " + branch.name + ": " + unit.barcode);
      if (!unit.received_on || unit.received_on > reportedAt.slice(0, 10))
        throw Error("Invalid received date for serial " + unit.serial_number);
      item.serialized = true;
      item.serials.push({ serial: unit.serial_number, received_on: unit.received_on });
    }
    for (const item of items.values()) if (item.serialized && item.quantity !== item.serials.length)
      throw Error(branch.name + ": barcode " + item.barcode + " has " + item.quantity + " units but " + item.serials.length + " serials.");
    replacements.push({ branch: branch.id, name: branch.name, location: source, items: [...items.values()],
      quantity: [...items.values()].reduce((sum, item) => sum + item.quantity, 0),
      serialQuantity: branchSerials.length });
  }
  const mergedBarcodes = [...new Set(stock.inventory.filter(row => row.merged_source_rows?.length > 1).map(row => row.barcode))];
  return { replacements, excluded, reportedAt, mergedBarcodes };
}
