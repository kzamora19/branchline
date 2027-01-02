import { prepareGlobalReferenceReport, prepareBranchInventoryReports } from "./branch-inventory-import.mjs";
import { detect, extractSheet, consolidate, dateISO, filenameYear, text, key, FIELDS, canonicalBrand, isAmbiguousBrand } from "./import-engine/core.mjs";

export { FIELDS };
export const TYPES = {
  products: "Product catalog", memo: "Memo / kiosk memo", forecast: "Sales forecast",
  reference: "Sales database", inventory: "Inventory quantities", serials: "Serialized items",
  daily: "Daily Monitoring", unknown: "Unrecognized - map or exclude", skip: "Exclude this sheet",
};
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const normalized = value => text(value).toLowerCase();
const error = (message, source = "") => ({ severity: "ERROR", issue: "IMPORT_VALIDATION", message, source_file: source });

function metadata(rows) {
  const cells = rows.slice(0, 20).flat().map(text);
  const period = cells.find(value => /period covered/i.test(value)) || "";
  const months = "(January|February|March|April|May|June|July|August|September|October|November|December)";
  const match = new RegExp(`${months}\\s+(\\d{1,2}),?\\s+(20\\d{2})\\s*[-\\u2013\\u2014]\\s*${months}\\s+(\\d{1,2}),?\\s+(20\\d{2})`, "i").exec(period);
  const make = at => match ? dateISO(`${match[at + 2]}-${String(MONTHS.indexOf(match[at].toLowerCase()) + 1).padStart(2, "0")}-${match[at + 1].padStart(2, "0")}`) : "";
  let memoNumber = "", reportDate = "";
  cells.forEach((value, index) => {
    if (/memo\s*(?:number|no\.?)\b/i.test(value)) {
      memoNumber ||= `${value} ${cells[index + 1] || ""}`.match(/\b[A-Z][A-Z0-9]*-\d+(?:-\d{6}-\d{6})?\b/i)?.[0] || "";
    }
    if (!reportDate && /execute|report date|as of|macarthur/i.test(value)) {
      const stamp = /(\d{1,2}\/\d{1,2}\/\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i.exec(value);
      if (stamp) {
        const day = dateISO(stamp[1]);
        let hour = Number(stamp[2]);
        if (stamp[5]) hour = hour % 12 + (stamp[5].toUpperCase() === "PM" ? 12 : 0);
        if (day && hour < 24 && Number(stamp[3]) < 60 && Number(stamp[4] || 0) < 60) {
          reportDate = `${day}T${String(hour).padStart(2, "0")}:${stamp[3]}:${stamp[4] || "00"}+08:00`;
        }
      }
    }
  });
  return { validFrom: make(1), validTo: make(4), memoNumber, reportDate };
}

export function inspectWorkbook(book, file, fileId, XLSX) {
  if (book.SheetNames.includes("Import Manifest")) {
    throw new Error(`${file}: saved Extractor workbooks need the workbook adapter, which is not supported in this first raw-file release. Upload the original sources instead.`);
  }
  return book.SheetNames.map((name, index) => {
    const sheet = book.Sheets[name];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: "", blankrows: true, range: 0 });
    const mapping = detect(rows, file);
    const dailyHeader = rows.slice(0, 100).findIndex(row => row.some(value => key(value) === "ftty") && row.some(value => key(value) === "ftly"));
    const daily = MONTHS.includes(normalized(name)) && dailyHeader >= 0;
    return {
      id: `${fileId}:${index}`, file, name, rows, merges: sheet["!merges"] || [],
      date1904: !!book.Workbook?.WBProps?.date1904, ...metadata(rows),
      config: {
        ...mapping, role: daily ? "daily" : mapping.role,
        year: filenameYear(file) || "", forecastYear: filenameYear(file) || "",
        cutoff: "", branch: "", complete: false, blankZero: false,
        dateOrder: "mdy", repairExcelDates: false, ...metadata(rows),
      },
    };
  });
}

export function sourceLocations(sheets) {
  const locations = new Set();
  for (const sheet of sheets) {
    const config = sheet.config;
    if (config.role === "inventory") {
      for (const location of config.locationCols || []) locations.add(location.name);
    }
    if (["inventory", "serials"].includes(config.role) && config.cols?.location >= 0) {
      for (const row of sheet.rows.slice(config.header + 1)) {
        const value = text(row[config.cols.location]);
        if (value && !/^(?:total|loc code|location)$/i.test(value)) locations.add(value);
      }
    }
  }
  return [...locations].sort();
}

function validateSalesSheet(sheet, api) {
  if (sheet.date1904) throw new Error("Sales History supports only the 1900-date-system export.");
  const parsed = api.parseSalesHistory(sheet.rows, { repairExcelDates: !!sheet.config.repairExcelDates });
  if (parsed.stats.skipped || parsed.stats.datesBad) {
    throw new Error(`${parsed.stats.skipped} unusable sales row(s). Correct the source rather than silently dropping transactions.`);
  }
  for (const sale of parsed.sales) {
    if (!dateISO(sale.sold_on)) throw new Error(`Invalid sale date for invoice ${sale.invoice}.`);
    for (const line of sale.lines) {
      if (!text(line.barcode) || !Number.isSafeInteger(line.qty) || line.qty === 0 || !Number.isFinite(line.price)) {
        throw new Error(`Invalid sale line in invoice ${sale.invoice}.`);
      }
      line.brand = canonicalBrand(line.brand, line.description);
      if (isAmbiguousBrand(line.brand)) {
        throw new Error(`Barcode ${line.barcode}: shortened brand "${line.brand}" needs a confirmed full brand in the source description; no brand was guessed.`);
      }
    }
  }
  // The legacy parser intentionally tolerates malformed prices/quantities. New imports must not.
  const header = sheet.rows.findIndex(row => row.some(value => key(value) === "invoiceno") && row.some(value => key(value) === "trandate"));
  const names = sheet.rows[header].map(key);
  const qtyAt = names.indexOf("qty"), netAt = names.indexOf("net");
  const number = value => Number(text(value).replace(/[,\s\u20b1]/g, ""));
  for (const [index, row] of sheet.rows.slice(header + 1).entries()) {
    if (!row.some(value => text(value))) continue;
    if (!text(row[netAt]) || !Number.isFinite(number(row[netAt])) || !Number.isSafeInteger(number(row[qtyAt]))) {
      throw new Error(`Sales row ${header + index + 2}: NET and integer QTY must be valid; values will not be rounded or defaulted.`);
    }
  }
  return parsed;
}

// Data Desk's global inventory operation publishes original quantity locations
// independently. Only validated, complete, paired branch reports may replace live serial stock.
function prepareGlobalInventory(sheets, options, apis) {
  const operations=options.operations.filter(op=>op!=="inventory");
  const preview=operations.length ? prepareImport(sheets,{...options,operations,globalInventory:false},apis)
    : {catalog:[],sales:[],daily:[],inventory:[],issues:[],sources:[],salespeople:[],result:null};
  const warnings=message=>({severity:"WARNING",issue:"BRANCH_INVENTORY_DEFERRED",message});
  const quantities=sheets.filter(sheet=>sheet.config.role==="inventory");
  const serials=sheets.filter(sheet=>sheet.config.role==="serials");
  if(quantities.length!==1) preview.issues.push(error("Choose exactly one complete all-location quantity report."));
  else {
    const stock=quantities[0], reportedAt=stock.config.reportDate;
    try {
      preview.referenceInventory=prepareGlobalReferenceReport(stock,{today:options.today,reportedAt});
      const quantityLocations=sourceLocations([stock]);
      const eligible=serials.filter(sheet=>sheet.config.complete && sheet.config.reportDate===reportedAt);
      for(const branch of options.branches) {
        const matches=location=>{try{apis.inventory.assertReportBranch(location,branch);return true;}catch{return false;}};
        if(!quantityLocations.some(matches)) continue;
        const paired=eligible.filter(sheet=>sourceLocations([sheet]).some(matches));
        if(!paired.length) {
          preview.issues.push(warnings(branch.name+": live stock and serials unchanged; confirm a complete paired report with the same snapshot time."));
          continue;
        }
        try {
          const plan=prepareBranchInventoryReports(stock,paired,{
            branches:options.branches,selectedBranch:branch.id,blankZero:stock.config.blankZero,
            reportedAt,today:options.today,knownStock:options.knownStock||[],knownCatalog:options.knownProducts||[]
          },apis.inventory);
          for(const entry of plan.replacements) preview.inventory.push({branch:entry.branch,reportedAt,
            source:[stock,...paired].map(sheet=>sheet.file+" :: "+sheet.name).join(" + "),
            items:entry.items.map(({keepDescription,...item})=>({...item,source_location:entry.location}))});
        }catch(failure){preview.issues.push(warnings(branch.name+": live stock and serials unchanged; "+failure.message));}
      }
      // Multiple separate branch files may contain the same product/serial.
      // Validate the entire proposed live replacement set before any writes.
      const serialOwners=new Map(), conflicts=new Set();
      for(const entry of preview.inventory) for(const item of entry.items) for(const unit of item.serials||[]) {
        const identity=JSON.stringify([apis.inventory.code(item.barcode).toUpperCase(),text(unit.serial).toUpperCase()]);
        const prior=serialOwners.get(identity);
        if(prior&&prior!==entry.branch){conflicts.add(prior);conflicts.add(entry.branch);}
        else serialOwners.set(identity,entry.branch);
      }
      if(conflicts.size) {
        preview.inventory=preview.inventory.filter(entry=>!conflicts.has(entry.branch));
        preview.issues.push(warnings("Duplicate product/serial across proposed branch snapshots; live replacement deferred for "+options.branches.filter(b=>conflicts.has(b.id)).map(b=>b.name).join(", ")+". Global quantities remain independent."));
      }
      const unknown=sourceLocations(serials).filter(location=>!options.branches.some(branch=>{
        try{apis.inventory.assertReportBranch(location,branch);return true;}catch{return false;}
      }));
      if(unknown.length)preview.issues.push(warnings("Serial locations outside accessible branches were not imported: "+unknown.join(", ")));
    }catch(failure){preview.issues.push(error(failure.message,stock.file));}
  }
  preview.operations=[...options.operations];
  preview.valid=!preview.issues.some(issue=>issue.severity==="ERROR");
  return preview;
}

export function prepareImport(sheets, options, apis) {
  if(options.globalInventory && options.operations.includes("inventory")) return prepareGlobalInventory(sheets,options,apis);
  const { branches, operations, locationMap = {}, divisionMap = {}, asOf, today, knownProducts = [], knownStock = [] } = options;
  if (!dateISO(asOf) || !dateISO(today)) throw new Error("Confirm valid pricing and review dates.");
  if (!operations.length) throw new Error("Select at least one operation.");
  const allowed = new Set(branches.map(branch => branch.id));
  const issues = [], parts = [], sales = [], daily = [], directory = new Map(), sourceSummary = [];
  const locations = sourceLocations(sheets);
  const branchCodes = new Map();
  for (const location of locations) {
    const code = /^([A-Z][A-Z0-9]{1,19})\s*-\s*/i.exec(location)?.[1]?.toUpperCase();
    const branch = locationMap[location];
    if (code && branch) {
      if (branchCodes.has(branch) && branchCodes.get(branch) !== code && operations.includes("inventory")) {
        issues.push(error(`Different source location codes were mapped to one branch: ${branchCodes.get(branch)} / ${code}. Confirm the mapping.`));
      }
      branchCodes.set(branch, code);
    }
  }
  const mappings = locations.flatMap(source_name => {
    const branch = locationMap[source_name];
    if (!operations.includes("inventory")) return [];
    if (!allowed.has(branch)) { issues.push(error(`Map inventory location "${source_name}" to an accessible branch.`)); return []; }
    try {
      apis.inventory.assertReportBranch(source_name, branches.find(item => item.id === branch));
    } catch (failure) { issues.push(error(failure.message)); return []; }
    return [{ source_name, location_name: branch, location_code: branchCodes.get(branch) || `B${branches.findIndex(item => item.id === branch) + 1}` }];
  });
  const saleKeys = new Set(), dayKeys = new Set();
  for (const original of sheets) {
    const sheet = { ...original, rows: original.rows.map(row => [...row]) };
    const config = sheet.config;
    const role = config.role;
    sourceSummary.push({ file: sheet.file, sheet: sheet.name, role, original_report_date: sheet.reportDate,
      confirmed_report_date: config.reportDate, forecast_year: config.forecastYear,
      valid_from: config.validFrom, valid_to: config.validTo, memo_number: config.memoNumber,
      complete: config.complete, blank_stock_zero: config.blankZero, repair_excel_dates: !!config.repairExcelDates });
    if (role === "skip") continue;
    if (role === "unknown" || !TYPES[role]) { issues.push(error(`${sheet.name}: map this layout or explicitly exclude it.`, sheet.file)); continue; }
    try {
      if (role === "daily") {
        if (!operations.includes("daily")) continue;
        if (!allowed.has(config.branch)) throw new Error("Choose an accessible branch for Daily Monitoring.");
        const year = Number(config.year);
        if (!Number.isInteger(year) || year < 2000 || year > 2100 || !dateISO(config.cutoff) || config.cutoff.slice(0, 4) !== String(year)) {
          throw new Error("Confirm the monitoring year and a cutoff in that same year.");
        }
        const parsed = apis.daily.parseMonitoring({ [sheet.name]: sheet.rows }, { year, cutoff: config.cutoff });
        if (parsed.warnings.length) throw new Error(parsed.warnings.join(" "));
        if (!parsed.rows.length) throw new Error("No nonempty monitoring days found before the cutoff.");
        for (const row of parsed.rows) {
          const id = `${config.branch}\0${row.day}`;
          if (dayKeys.has(id)) throw new Error(`Repeated branch/day ${row.day} across monitoring sources. Exclude overlapping sheets.`);
          dayKeys.add(id);
        }
        daily.push({ source: `${sheet.file} :: ${sheet.name}`, branch: config.branch, rows: parsed.rows });
        continue;
      }
      if (!Number.isInteger(config.header) || config.header < 0 || config.header >= sheet.rows.length) {
        throw new Error("Choose an existing header row before mapping columns.");
      }
      if (role === "reference" && operations.includes("sales")) {
        const parsed = validateSalesSheet(sheet, apis.sales);
        const mapped = [];
        for (const sale of parsed.sales) {
          if (sale.sold_on > today) throw new Error(`Invoice ${sale.invoice} has future sale date ${sale.sold_on}. Check the source dates and legacy repair setting.`);
          const branch_id = divisionMap[sale.division];
          if (!allowed.has(branch_id)) throw new Error(`Map sales division "${sale.division}" to an accessible branch.`);
          const id = `${branch_id}\0${normalized(sale.invoice)}`;
          if (saleKeys.has(id)) throw new Error(`Repeated invoice ${sale.invoice} for one branch across sales sources. Exclude overlapping sources.`);
          saleKeys.add(id);
          mapped.push({ ...sale, branch_id });
          if (sale.salespersoncode) {
            const person = directory.get(sale.salespersoncode) || { salespersoncode: sale.salespersoncode, names: new Set(), divisions: new Set() };
            for (const name of sale.source_ps_names || [sale.ps_name]) if (name) person.names.add(name);
            person.divisions.add(sale.division);
            directory.set(sale.salespersoncode, person);
          }
        }
        if (!mapped.length) throw new Error("No usable sales found.");
        sales.push({ source: `${sheet.file} :: ${sheet.name}`, sales: mapped,
          dateFrom: parsed.stats.from, dateTo: parsed.stats.to, datesFixed: parsed.stats.datesFixed });
      }
      if (!operations.includes("catalog") && !operations.includes("inventory")) continue;
      const part = extractSheet(sheet, { ...config, referenceSrpFallback: operations.includes("catalog") });
      if (!operations.includes("inventory")) { part.inventory = []; part.serials = []; }
      parts.push(part);
    } catch (caught) {
      issues.push(error(`${sheet.name}: ${caught.message}`, sheet.file));
    }
  }
  const result = parts.length ? consolidate(parts, mappings, `${today}T12:00:00+08:00`, asOf) : null;
  if (result) issues.push(...result.issues);
  const catalog = operations.includes("catalog") ? (result?.products || []).map(item => ({
    barcode: item.barcode, brand: item.brand, description: item.description,
    category: item.category, sub_category: item.subcategory, srp: item.srp,
  })) : [];
  for (const item of catalog) {
    if (!item.description && branches.some(branch => {
      const previous = knownProducts.find(product => product.branch_id === branch.id && normalized(product.barcode) === normalized(item.barcode));
      return !previous?.model_description;
    })) issues.push(error(`Barcode ${item.barcode}: a new catalog item needs a description in Branchline. Missing classifications may remain blank.`));
  }
  const inventory = [];
  if (operations.includes("inventory") && result) {
    for (const coverage of result.coverage) {
      const branch = coverage.location_name;
      if (!allowed.has(branch)) continue;
      const stock = result.inventory.filter(item => item.location_name === branch);
      if (!stock.length) continue;
      const sourceSheets = sheets.filter(sheet => ["inventory", "serials"].includes(sheet.config.role)
        && sourceLocations([sheet]).some(location => locationMap[location] === branch));
      const sourceLocation = sourceLocations(sourceSheets).find(location => locationMap[location] === branch);
      if (!sourceSheets.some(sheet => sheet.config.role === "inventory") || !sourceSheets.some(sheet => sheet.config.role === "serials")) {
        issues.push(error("Inventory replacement requires both quantity and serialized reports for each selected branch."));
      }
      if (sourceSheets.some(sheet => !sheet.config.complete)) issues.push(error("Confirm complete quantity AND serial coverage for every inventory source."));
      const dates = new Set(sourceSheets.map(sheet => sheet.config.reportDate));
      if (dates.size !== 1 || ![...dates][0] || !Number.isFinite(Date.parse([...dates][0])) || [...dates][0].slice(0, 10) > today) {
        issues.push(error("Paired inventory sources must have one confirmed snapshot timestamp, not a future date. Confirm the same snapshot time on both reports."));
      }
      const items = stock.map(row => {
        const product = result.products.find(item => normalized(item.barcode) === normalized(row.barcode));
        const units = result.serials.filter(item => item.location_name === branch && normalized(item.barcode) === normalized(row.barcode));
        const knownSerialized = knownStock.some(item => item.branch_id === branch && normalized(item.barcode) === normalized(row.barcode) && item.serialized);
        if (knownSerialized && row.quantity !== units.length) issues.push(error(`Barcode ${row.barcode}: existing serialized stock requires one serial per available unit.`));
        if (units.some(unit => !unit.received_on || unit.received_on > today)) issues.push(error(`Barcode ${row.barcode}: every serial needs a valid, nonfuture received date before replacement.`));
        if (!Number.isSafeInteger(row.quantity) || row.quantity < 0) issues.push(error(`Barcode ${row.barcode}: quantity must be a nonnegative integer.`));
        return {
          source_location: sourceLocation,
          barcode: row.barcode, description: product?.description || "", brand: product?.brand || "",
          category: product?.category || "", sub_category: product?.subcategory || "", srp: product?.srp ?? null,
          quantity: row.quantity, serialized: units.length > 0 || knownSerialized,
          serials: units.map(unit => ({ serial: unit.serial_number, received_on: unit.received_on })),
        };
      });
      inventory.push({ branch, reportedAt: [...dates][0], source: sourceSheets.map(sheet => `${sheet.file} :: ${sheet.name}`).join(" + "), items });
    }
  }
  for (const person of directory.values()) if (person.names.size > 1) {
    issues.push({ severity: "WARNING", issue: "SALESPERSON_NAMES", message: `Salesperson code ${person.salespersoncode} has multiple source names: ${[...person.names].join(" / ")}. The code and original names will be retained.` });
  }
  if (!catalog.length && !sales.length && !daily.length && !inventory.length) issues.push(error("No selected import operation contains usable data."));
  return {
    catalog, sales, daily, inventory, issues, sources: sourceSummary, result,
    salespeople: [...directory.values()].map(person => ({ ...person, names: [...person.names], divisions: [...person.divisions] })),
    operations: [...operations], valid: !issues.some(item => item.severity === "ERROR"),
  };
}

export function createImportJobs(preview, uuid) {
  if (!preview.valid) throw new Error("Resolve all blocking review issues before importing.");
  const jobs = [];
  const chunks = (items, size, callback) => {
    for (let index = 0; index < items.length; index += size) callback(items.slice(index, index + size));
  };
  chunks(preview.catalog, 1000, items => jobs.push({ label: `${items.length} catalog products`, rpc: "import_unified_products", params: { p_items: items } }));
  for (const entry of preview.sales) {
    const batch = uuid();
    chunks(entry.sales, 200, sales => jobs.push({ label: `Sales: ${entry.source} (${sales.length} invoices)`, rpc: "import_unified_sales_history",
      params: { p_batch: batch, p_label: entry.source.slice(0, 80), p_file: entry.source, p_sales: sales } }));
  }
  for (const entry of preview.daily) {
    const batch = uuid();
    chunks(entry.rows, 400, rows => jobs.push({ label: `Daily totals: ${entry.source} (${rows.length} days)`, rpc: "import_daily_history_with_payments",
      params: { p_batch: batch, p_label: entry.source.slice(0, 80), p_file: entry.source, p_branch: entry.branch, p_rows: rows } }));
  }
  if (preview.referenceInventory) jobs.push({label: "Global quantity references: "+preview.referenceInventory.locations.length+" locations",rpc:"import_ptg_location_quantities",
    params:{p_reported_at:preview.referenceInventory.reportedAt,p_locations:preview.referenceInventory.locations}});
  for (const entry of preview.inventory) jobs.push({ label: `Replace inventory: ${entry.branch}`, rpc: "import_unified_inventory",
    params: { p_branch: entry.branch, p_reported_at: entry.reportedAt, p_files: entry.source, p_items: entry.items } });
  return jobs.map(job => ({ ...job, status: "pending", result: null }));
}

export async function executeImportJobs(jobs, rpc, progress = () => {}) {
  for (const job of jobs) {
    if (job.status === "done") continue;
    // No mutation may be replayed merely because its response was lost.
    // Even upserts can overwrite newer data, so only a definite database rollback
    // permits resubmission without explicit reconciliation.
    if (job.status === "uncertain") {
      const failure = new Error("A previous import response was lost. Verify saved records before proceeding; automatic retry is blocked.");
      failure.requiresReconciliation = true;
      throw failure;
    }
    job.status = "uncertain";
    progress(job);
    let response;
    try {
      response = await rpc(job.rpc, job.params, job.receipt);
    } catch (caught) {
      const failure = new Error(`${job.label}: response unavailable; the server may have committed. ${caught.message}${job.receipt ? " Reopen the same reviewed input to recover its server receipts." : ""}`);
      if (job.receipt) failure.requiresReconciliation = true;
      throw failure;
    }
    if (!response || typeof response !== "object") throw new Error(`${job.label}: missing server response; verify the saved data before continuing.`);
    if (response.error) {
      // Transport failures do not prove rollback.
      if (/^(?:22[A-Z0-9]{3}|23[A-Z0-9]{3}|40[A-Z0-9]{3}|42501|42883|P0001|57014|PGRST202)$/.test(response.error.code || "")) job.status = "pending";
      throw new Error(`${job.label}: ${response.error.message}. Earlier completed steps remain saved.`);
    }
    const countField = { import_products:"products", import_sales_history:"sales", import_unified_products: "products", import_unified_sales_history: "sales", import_daily_history: "days", import_daily_history_with_payments: "days" }[job.rpc];
    const snapshot = typeof response.data === "string" ? response.data : response.data?.snapshot;
    const validResult = job.rpc === "import_ptg_location_quantities" ? Number.isSafeInteger(response.data) && response.data === job.params.p_locations.length : countField ? Number.isSafeInteger(response.data?.[countField]) && response.data[countField] >= 0
      : job.rpc === "import_unified_inventory" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(snapshot || "");
    if (!validResult) {
      const failure = new Error(`${job.label}: missing or invalid server result; verify the saved data before continuing.`);
      if (job.receipt) failure.requiresReconciliation = true;
      throw failure;
    }
    job.result = response.data;
    job.status = "done";
    progress(job);
  }
  return jobs;
}

// Recover a reviewed plan by content, not by a filename or an open dialog.
// No customer data is written to local storage.
function canonicalImportValue(value) {
  if (Array.isArray(value)) return value.map(canonicalImportValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => [k, canonicalImportValue(value[k])]));
  return value;
}
async function importDigest(value, cryptoApi) {
  const bytes = await cryptoApi.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(canonicalImportValue(value))));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join("");
}
function digestUuid(hex) {
  return hex.slice(0,8)+"-"+hex.slice(8,12)+"-5"+hex.slice(13,16)+"-8"+hex.slice(17,20)+"-"+hex.slice(20,32);
}
export async function prepareDurableImportJobs(jobs, rpc, confirmNew = () => false, cryptoApi = globalThis.crypto) {
  if (!Array.isArray(jobs) || !jobs.length || !cryptoApi?.subtle) throw Error("Reviewed import and secure recovery support required.");
  const groups = new Map();
  const normalized = jobs.map(job => {
    const params = {...job.params};
    if (params.p_batch != null) {
      if (!groups.has(params.p_batch)) groups.set(params.p_batch, groups.size);
      params.p_batch = "batch-group:" + groups.get(params.p_batch);
    }
    return {rpc:job.rpc,params};
  });
  const digest = await importDigest(["branchline-import-plan-v1",normalized],cryptoApi);
  async function begin(fresh) {
    const response = await rpc("branchline_begin_import_plan",{p_digest:digest,p_steps:jobs.length,p_new:fresh});
    if (response?.error) throw Error("Import recovery setup failed. No import steps started. "+response.error.message);
    const plan = response?.data;
    if (!plan || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(plan.id || "") ||
      !Number.isSafeInteger(plan.committed) || plan.committed < 0 || plan.committed > jobs.length ||
      plan.complete !== (plan.committed === jobs.length)) throw Error("Invalid recovery plan response. No import steps started.");
    return plan;
  }
  let plan = await begin(false);
  if (plan.complete && confirmNew("This identical reviewed import has already completed. Start a new import only if you intend to apply the data again. Cancel will retrieve the previous receipts without writing again.")) plan = await begin(true);
  const recovered = await Promise.all(jobs.map(async (job,index) => {
    const params = {...job.params};
    if (params.p_batch != null) params.p_batch = digestUuid(await importDigest(["branchline-batch-v1",plan.id,groups.get(params.p_batch)],cryptoApi));
    return {...job,params,status:"pending",result:null,receipt:{plan:plan.id,index}};
  }));
  return {id:plan.id,committed:plan.committed,complete:plan.complete,jobs:recovered};
}
