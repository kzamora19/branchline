// Focused adapter for the existing branch inventory dialog. Use the same
// workbook detection, footer recognition, date parsing and matrix quantities
// as Inventory Counts & Serials / the unified importer.
import { extractSheet, text, barcode, key } from "./import-engine/core.mjs";

// Some report exporters visually group barcode cells but omit or misplace the
// XLSX merge range. Never fill down arbitrary blank codes automatically.
// Show the exact preceding product and continuation row for operator review.
export function stockBarcodeContinuations(sheet) {
  const { header, cols, locationCols = [] } = sheet.config;
  if (sheet.config.role !== "inventory" || cols.barcode < 0 || cols.description < 0) return [];
  const covered = new Map();
  for (const m of sheet.merges || []) {
    if (m.s.r <= header || m.s.c !== cols.barcode || m.e.c !== cols.barcode || m.e.r <= m.s.r ||
        !barcode(sheet.rows[m.s.r]?.[cols.barcode])) continue;
    for (let i=m.s.r+1;i<=m.e.r;i++) covered.set(i,m.s.r);
  }
  const result = [];
  let anchor = -1;
  const footer = value => /^(?:grand\s+total|total(?:\s+qty)?\s*:?)$/i.test(text(value));
  for (let i=header+1;i<sheet.rows.length;i++) {
    const row=sheet.rows[i]||[], code=barcode(row[cols.barcode]), desc=text(row[cols.description]);
    if (!row.some(v=>text(v)) || footer(code) || footer(desc) || key(code)===key(sheet.rows[header]?.[cols.barcode])) {
      anchor=-1; continue;
    }
    if (code) { anchor=desc ? i : -1; continue; }
    if (covered.has(i)) { anchor=covered.get(i); continue; }
    if (anchor<0 || !desc || ![cols.total,...locationCols.map(l=>l.index)].some(c=>c>=0 && text(row[c]))) {
      anchor=-1; continue;
    }
    const previous=sheet.rows[anchor]||[];
    result.push({row:i+1,anchor:anchor+1,barcode:barcode(previous[cols.barcode]),
      previousDescription:text(previous[cols.description]),description:desc});
  }
  return result;
}

export function confirmStockBarcodeContinuations(sheet, approved = []) {
  const candidates=stockBarcodeContinuations(sheet);
  if (!Array.isArray(approved) || approved.length!==candidates.length ||
      JSON.stringify(approved)!==JSON.stringify(candidates))
    throw Error("Review and confirm the actual missing-barcode continuation rows before validating.");
  if (!candidates.length) return sheet;
  const col=sheet.config.cols.barcode, groups=new Map();
  for (const item of candidates) groups.set(item.anchor-1,Math.max(groups.get(item.anchor-1)??0,item.row-1));
  const merges=(sheet.merges||[]).filter(m=>!(m.s.c===col && m.e.c===col && groups.has(m.s.r)));
  for (const [anchor,end] of groups) {
    const originalEnd=Math.max(anchor,...(sheet.merges||[]).filter(m=>m.s.c===col&&m.e.c===col&&m.s.r===anchor).map(m=>m.e.r));
    merges.push({s:{r:anchor,c:col},e:{r:Math.max(end,originalEnd),c:col}});
  }
  return {...sheet,merges};
}

function buildReferenceLocations(rows, sources) {
  if (sources.length > 150) throw Error("PTG reference quantities support at most 150 locations per report.");
  const locations = new Map(), names = new Set();
  for (const source of sources) {
    const name = text(source).toUpperCase();
    if (!name || name.length > 150 || names.has(name)) throw Error("Invalid or duplicate PTG reference location: " + source);
    names.add(name);
    locations.set(source, { name, seen: new Set(), items: [] });
  }
  for (const {location, barcode: sourceBarcode, quantity} of rows) {
    const entry = locations.get(location), code = sourceBarcode.toUpperCase();
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 2147483647)
      throw Error("Invalid PTG reference quantity in " + entry.name + ": " + code);
    if (!/^[A-Z0-9-]{1,64}$/.test(code) || entry.seen.has(code))
      throw Error("Invalid or duplicate PTG reference barcode in " + entry.name + ": " + code);
    entry.seen.add(code);
    // PTG displays omitted items as zero in a complete snapshot.
    if (quantity > 0) entry.items.push({barcode:code, quantity});
  }
  return [...locations.values()].map(({name, items}) => ({name, complete:true, items}));
}

// Barcodes absent from every branch's catalog. Existing products are never sent,
// so their curated names, brands and classifications stay unchanged.
function buildCatalogAdditions(products, knownCatalog, inventoryApi) {
  const known = new Set(knownCatalog.map(item => inventoryApi.code(item.barcode).toUpperCase()));
  const seen = new Set(), additions = [];
  for (const product of products) {
    const code = inventoryApi.code(product.barcode), upper = code.toUpperCase();
    if (!code || seen.has(upper) || known.has(upper) || !text(product.description)) continue;
    seen.add(upper);
    additions.push({ barcode: code, brand: text(product.brand).toUpperCase() || "Unclassified",
      description: text(product.description).toUpperCase(), category: text(product.category).toUpperCase() || null,
      sub_category: text(product.subcategory).toUpperCase() || null,
      srp: Number.isFinite(product.srp) && product.srp >= 0 ? product.srp : null });
  }
  return additions;
}

export function prepareBranchInventoryReports(stockSheet, serialSheet, options, inventoryApi) {
  const { branches, selectedBranch, allLocations = false, blankZero = false, addCatalogProducts = false,
    saveReferenceQuantities = false, reportedAt, today, knownStock = [], knownCatalog = [], confirmedContinuations = [] } = options;
  const serialSheets = Array.isArray(serialSheet) ? serialSheet : [serialSheet];
  if (!serialSheets.length) throw Error("Choose at least one serialized items report.");
  if (!Number.isFinite(Date.parse(reportedAt)) || reportedAt.slice(0, 10) > today ||
      Date.parse(reportedAt) > Date.now()) throw Error("Choose a nonfuture report date/time.");
  if (stockSheet.config.role !== "inventory" || serialSheets.some(sheet => sheet?.config?.role !== "serials"))
    throw Error("Choose the original stock quantities and serialized items reports in their respective fields.");
  if (!allLocations && !branches.some(b => b.id === selectedBranch)) throw Error("Choose an accessible branch.");
  const read = (sheet, role) => extractSheet(
    { ...sheet, rows: sheet.rows.map(row => [...row]) },
    { ...sheet.config, role, complete: true, blankZero: role === "inventory" && blankZero, reportDate: reportedAt }
  );
  const candidates=stockBarcodeContinuations(stockSheet);
  const reviewedStock=candidates.length && confirmedContinuations.length
    ? confirmStockBarcodeContinuations(stockSheet,confirmedContinuations) : stockSheet;
  const stock = read(reviewedStock, "inventory");
  const serialReads = serialSheets.map(sheet => read(sheet, "serials"));
  // Several serialized reports (for example one per branch) act as one report;
  // duplicate serials across files are rejected below.
  const serials = { serials: serialReads.flatMap(entry => entry.serials),
    issues: serialReads.flatMap(entry => entry.issues) };
  const errors = [...stock.issues, ...serials.issues].filter(issue => issue.severity === "ERROR");
  if (errors.length) throw Error(errors.slice(0, 5).map(issue =>
    [issue.source_row ? "Row " + issue.source_row + ":" : "", issue.message, issue.issue === "MISSING_BARCODE" ? "" : issue.details || ""].filter(Boolean).join(" ")
  ).join(" "));
  if (!stock.inventory.length) throw Error("The stock report contains no items.");
  const match = location => {
    const matches = branches.filter(branch => {
      try { inventoryApi.assertReportBranch(location, branch); return true; } catch { return false; }
    });
    if (matches.length > 1) throw Error("Ambiguous report location: " + location);
    if (!matches.length) {
      // A known branch code or branch name with a contradictory prefix is
      // an identity error, not an external warehouse to silently ignore.
      const prefix = /^([a-z][a-z0-9]{1,19})\s*-\s*(.+)$/i.exec(text(location));
      if (prefix && branches.some(branch => {
        if (text(branch.code).toUpperCase() === prefix[1].toUpperCase()) return true;
        try { inventoryApi.assertReportBranch(prefix[2],branch); return true; } catch { return false; }
      })) throw Error("Conflicting report location identity: " + location);
    }
    return matches[0];
  };
  const sourceNames = [...new Set(stock.inventory.map(row => row.location))];
  const selected = new Map(), excluded = [], excludedSerials = new Set();
  for (const source of sourceNames) {
    const branch = match(source);
    if (!branch || (!allLocations && branch.id !== selectedBranch)) {
      excluded.push(source); continue;
    }
    if (selected.has(branch.id)) throw Error("Multiple quantity locations match " + branch.name + "; resolve the duplicate mapping.");
    selected.set(branch.id, { branch, source });
  }
  if (!selected.size) throw Error("The quantity report does not contain the selected branch.");
  const serialLocations = new Map(), serialOwners = new Map();
  for (const row of serials.serials) {
    const branch = match(row.location);
    if (allLocations && branch && !selected.has(branch.id))
      throw Error("Registered serialized report location has no matching quantity coverage: " + row.location);
    if (!branch || !selected.has(branch.id)) excludedSerials.add(row.location);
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
  const replacements = [], skippedBranches = [];
  for (const { branch, source } of selected.values()) {
    const branchSerials = serialLocations.get(branch.id) || [];
    // An empty report can describe one known location, as in the legacy dialog.
    // In a multi-location workbook, absence of any location identifier cannot
    // establish complete serial coverage for that location.
    if (!branchSerials.length && (sourceNames.length !== 1 || serials.serials.length)) {
      if (!allLocations) throw Error("Serialized report does not establish coverage for " + branch.name + ". Import a complete paired report for that location.");
      skippedBranches.push({branch:branch.id,name:branch.name,location:source,reason:"No matching serialized report coverage"});
      continue;
    }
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
      const known = catalog.get(key);
      // Existing catalog names are curated; the report name is used only for new products.
      items.set(key, { barcode, description: text(known?.model_description) || product.description,
        keepDescription: Boolean(text(known?.model_description)), brand: known?.brand || "",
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
    // Replacement zeroes absent items, so zero rows add no stock information. In an
    // all-locations workbook they would rewrite catalog entries for products this
    // branch does not hold and can exceed the database statement time limit.
    const nonzero = [...items.values()].filter(item => item.quantity > 0);
    // The writer rejects an empty item list; a fully zero branch keeps its rows.
    const stocked = nonzero.length ? nonzero : [...items.values()];
    replacements.push({ branch: branch.id, name: branch.name, location: source, items: stocked,
      quantity: stocked.reduce((sum, item) => sum + item.quantity, 0),
      serialQuantity: branchSerials.length });
  }
  if (!replacements.length) throw Error("No registered branch has matching quantity and serialized report coverage. No stock can be replaced.");
  const mergedBarcodes = [...new Set(stock.inventory.filter(row => row.merged_source_rows?.length > 1).map(row => row.barcode))];
  const locationColumns = stockSheet.config.locationCols;
  const referenceLocations = saveReferenceQuantities
    ? buildReferenceLocations(stock.inventory, locationColumns?.length ? locationColumns.map(column => column.name) : sourceNames) : [];
  return { replacements, skippedBranches, excluded, excludedSerials: [...excludedSerials], referenceLocations,
    catalogAdditions: addCatalogProducts ? buildCatalogAdditions(stock.products, knownCatalog, inventoryApi) : [],
    reportedAt, mergedBarcodes, confirmedContinuations: confirmedContinuations.length };
}


// Central intake reuses the paired-report validator rather than the legacy
// all-location mapping algorithm. One quantity report is authoritative per batch.
export function prepareCentralInventoryReports(sheets, options, inventoryApi) {
  const { branches, today, live = false, references = false, catalog = false,
    knownStock = [], knownCatalog = [], confirmedContinuations = [] } = options;
  if (!live && !references && !catalog) throw Error("Select an inventory destination.");
  const stocks=sheets.filter(s=>s.config.role==="inventory");
  const serials=sheets.filter(s=>s.config.role==="serials");
  if (stocks.length!==1) throw Error("Select exactly one complete original quantity report per inventory batch.");
  const stock=stocks[0], reportedAt=stock.config.reportDate;
  if (!stock.config.complete || !Number.isFinite(Date.parse(reportedAt)) ||
      reportedAt.slice(0,10)>today || Date.parse(reportedAt)>Date.now())
    throw Error("Confirm the complete quantity report and its nonfuture printed timestamp.");
  if (stock.reportDate && Date.parse(stock.reportDate)!==Date.parse(reportedAt))
    throw Error("The confirmed quantity timestamp differs from the printed report.");
  const candidates=stockBarcodeContinuations(stock);
  const reviewed=confirmStockBarcodeContinuations(stock,confirmedContinuations);
  const parsed=extractSheet({...reviewed,rows:reviewed.rows.map(row=>[...row])},
    {...reviewed.config,role:"inventory",complete:true,reportDate:reportedAt});
  const errors=parsed.issues.filter(issue=>issue.severity==="ERROR");
  if (errors.length) throw Error(errors.slice(0,5).map(issue=>issue.message+" "+(issue.details||"")).join(" "));
  if (!parsed.inventory.length) throw Error("The quantity report contains no items.");
  let paired={replacements:[],skippedBranches:[],excluded:[],excludedSerials:[]};
  if (live) {
    if (!serials.length || serials.some(s=>!s.config.complete || Date.parse(s.config.reportDate)!==Date.parse(reportedAt)))
      throw Error("Confirm complete serialized reports and the same snapshot cutoff as the quantity report.");
    paired=prepareBranchInventoryReports(reviewed,serials,{branches,allLocations:true,blankZero:stock.config.blankZero,
      reportedAt,today,knownStock,knownCatalog},inventoryApi);
  }
  // Send the full distinct product list (including zero-quantity products) in
  // bounded batches. The server inserts absent rows only, so stale reviews
  // cannot overwrite a product added or edited after the preview.
  const catalogItems=catalog ? [...new Map(parsed.products.map(p=>[inventoryApi.code(p.barcode).toUpperCase(),
    {barcode:inventoryApi.code(p.barcode),description:text(p.description)}])).values()] : [];
  if (catalogItems.some(p=>!p.barcode || !p.description)) throw Error("Incomplete product identity in quantity report.");
  const sourceNames=stock.config.locationCols?.length ? stock.config.locationCols.map(l=>l.name)
    : [...new Set(parsed.inventory.map(row=>row.location))];
  return {...paired,reportedAt,source:[stock,...(live?serials:[])].map(s=>s.file+" :: "+s.name).join(" + "),
    catalogItems,sourceProducts:Object.fromEntries(parsed.products.map(p=>[inventoryApi.code(p.barcode).toUpperCase(),text(p.description)])),referenceLocations:references?buildReferenceLocations(parsed.inventory,sourceNames):[],
    confirmedContinuations:candidates.length};
}

export function createCentralInventoryJobs(review) {
  const jobs=[];
  for(let i=0;i<review.catalogItems.length;i+=200)jobs.push({rpc:"branchline_add_inventory_catalog",
    label:"Add missing catalog products · "+Math.min(200,review.catalogItems.length-i),
    params:{p_items:review.catalogItems.slice(i,i+200)}});
  for(const entry of review.replacements)jobs.push({rpc:"import_unified_inventory",label:"Replace inventory: "+entry.name,
    params:{p_branch:entry.branch,p_reported_at:review.reportedAt,p_files:review.source,
      p_items:entry.items.map(({keepDescription,...item})=>({...item,description:review.sourceProducts[item.barcode.toUpperCase()]||item.description,brand:"",source_location:entry.location,category:null,sub_category:null,srp:null}))}});
  if(review.referenceLocations.length)jobs.push({rpc:"import_ptg_location_quantities",
    label:"Branchline reference quantities · "+review.referenceLocations.length+" locations",
    params:{p_reported_at:review.reportedAt,p_locations:review.referenceLocations}});
  return jobs.map(job=>({...job,status:"pending",result:null}));
}
