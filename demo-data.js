(function (root) {
  "use strict";
  const STATE_KEY = "branchline-demo-workspace-v1";
  const CATALOG_KEY = "branchline-demo-catalog-v1";
  const SAMPLE_REVISION = 4;
  const BRANDS = ["TCL", "LG", "Samsung", "Panasonic", "Hanabishi", "Camel", "Sharp", "Sony", "Devant", "Skyworth"];
  const Inventory = typeof module !== "undefined" && module.exports ? require("./inventory-demo.js") : root.BranchlineInventoryDemo;
  const I = typeof module !== "undefined" && module.exports ? require("./inventory.js") : root.BranchlineInventory;
  const Delivery = typeof module !== "undefined" && module.exports ? require("./sales-delivery.js") : root.BranchlineDelivery;
  const roles = ["ps", "ae", "manager", "district_manager", "admin", "inventory_controller", "stock_custodian"];
  const copy = value => JSON.parse(JSON.stringify(value));
  const uid = () => root.crypto.randomUUID();
  const iso = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const now = () => new Date().toISOString();
  const setSerialStatus = (unit, status) => {
    if (status === "absent") {
      if (unit.status !== "absent" || !unit.absent_since) unit.absent_since = now();
    } else {
      unit.absent_since = null;
    }
    unit.status = status;
  };
  const norm = value => String(value || "").trim().toLowerCase();
  const historyNameKey = value => String(value || "").trim().replace(/\s*\[[^]]*\]\s*$/, "").replace(/\s+/g, " ").toLowerCase();
  const historyPsAliasKey = value => ({
    "vermont jay montalban": "vermont montalban",
    "rhyan jhay joson": "ryan joson",
    "jason everly palarca": "jason palarca",
  })[historyNameKey(value)] || historyNameKey(value);
  const testName = value => /^\s*test(?![a-z])/i.test(String(value || ""));
  const testProfile = person => testName(person.full_name) || testName(person.login_id);
  function philippineDate(date = new Date()) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(date);
    const part = type => parts.find(item => item.type === type).value;
    return `${part("year")}-${part("month")}-${part("day")}`;
  }

  function catalogOnly(products) {
    const unique = new Map();
    for (const item of products) {
      const barcode = String(item.barcode || "").trim();
      const description = String(item.model_description || item.description || "").trim();
      const brand = String(item.brand || "").trim();
      if (!barcode || !description || !brand) throw new Error("Every demo product needs a barcode, description and brand.");
      const srp = item.srp == null || item.srp === "" ? null : Number(item.srp);
      if (srp !== null && (!Number.isFinite(srp) || srp < 0)) throw new Error("Demo product SRP must be non-negative.");
      unique.set(barcode, {
        barcode, model_description: description, brand,
        category: String(item.category || ""), sub_category: String(item.sub_category || ""), srp,
      });
    }
    return [...unique.values()];
  }

  function sampleCatalog() {
    return BRANDS.flatMap((brand, index) => [
      { barcode: String(63000 + index * 10).padStart(8, "0"), brand, model_description: `${brand} demonstration television 43 inch`, category: "Television", sub_category: "Smart TV", srp: 22000 + index * 2000 },
      { barcode: String(63001 + index * 10).padStart(8, "0"), brand, model_description: `${brand} demonstration window aircon 1HP`, category: "Aircon", sub_category: "Window Type", srp: 18000 + index * 1000 },
    ]);
  }

  const knownBrand = value => BRANDS.find(brand => norm(brand) === norm(value));
  function demoCatalog(products) {
    return catalogOnly(products.filter(product => knownBrand(product.brand)))
      .map(product => ({ ...product, brand: knownBrand(product.brand) }));
  }

  function seed(catalog, todayISO) {
    const tables = Object.fromEntries([
      "branches", "districts", "profiles", "products", "monthly_targets", "brand_targets", "sales",
      "sale_lines", "sale_serials", "manager_branches", "payment_modes", "company_holidays",
      "ps_walkins", "branch_walkins", "push_messages", "push_alert_schedules",
      "payment_mode_targets", "sales_import_batches", "branch_daily_history", "sale_edit_history",
    ].map(key => [key, []]));
    const dealer = "demo-dealer";
    tables.districts = [
      { id: "district-north", name: "District 1" }, { id: "district-south", name: "District 2" },
      ...[3, 4, 5].map(number => ({ id: `district-${number}`, name: `District ${number}` })),
    ];
    tables.branches = ["Santiago", "Cauayan", "Ilagan", "Tuguegarao"].map((name, i) => ({
      id: `branch-${i}`, name: `${name} (Demo)`, district_id: i < 2 ? "district-north" : "district-south",
    }));
    const brands = [...new Set(catalog.map(p => p.brand))];
    for (const [i, branch] of tables.branches.entries()) {
      brands.slice(0, 3).forEach((brand, j) => tables.profiles.push({
        id: `ps-${i}-${j}`, dealer_id: dealer, full_name: ["Maria Santos", "Paolo Reyes", "Ana Cruz"][j] + ` ${i + 1}`,
        role: "ps", branch_id: branch.id, district_id: branch.district_id, assigned_brand: brand,
        active: true, login_id: `demo_ps_${i}_${j}`, email: `ps-${i}-${j}@example.invalid`,
      }));
      tables.profiles.push({ id: `manager-${i}`, dealer_id: dealer, full_name: `Branch Manager ${i + 1}`, role: "manager",
        branch_id: branch.id, district_id: branch.district_id, active: true, login_id: `demo_bm_${i}`, email: `bm-${i}@example.invalid` });
      tables.manager_branches.push({ manager_id: `manager-${i}`, branch_id: branch.id });
    }
    tables.profiles.push(
      { id: "demo-dm", dealer_id: dealer, full_name: "District Manager", role: "district_manager", district_id: "district-north", branch_id: null, active: true },
      { id: "demo-admin", dealer_id: dealer, full_name: "Demo Administrator", role: "admin", branch_id: null, district_id: null, active: true },
    );
    tables.payment_modes = ["Cash", "Debit Card", "Credit Card", "Home Credit", "Online Payment / Bank Transfer"]
      .map((name, position) => ({ id: `mode-${position}`, name, position }));
    const [year, monthNumber, dayNumber] = todayISO.split("-").map(Number);
    const today = new Date(year, monthNumber - 1, dayNumber);
    for (const yearOffset of [-1, 0]) {
      for (let monthOffset = -2; monthOffset <= 0; monthOffset++) {
        const first = new Date(today.getFullYear() + yearOffset, today.getMonth() + monthOffset, 1);
        const month = iso(first).slice(0, 7);
        for (const [i, branch] of tables.branches.entries()) {
          tables.monthly_targets.push({ id: uid(), dealer_id: dealer, branch_id: branch.id, month: month + "-01", amount: 1200000 + i * 100000 });
          brands.slice(0, 3).forEach(brand => tables.brand_targets.push({ id: uid(), branch_id: branch.id, month: month + "-01", brand, amount: 400000 }));
          const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
          for (let day = 1; day <= days; day++) {
            const date = iso(new Date(first.getFullYear(), first.getMonth(), day));
            if (date > iso(today)) continue;
            tables.branch_walkins.push({ branch_id: branch.id, counted_on: date, visitors: 12 + (day + i) % 15 });
            for (let j = 0; j < 3; j++) {
              const person = tables.profiles.find(p => p.id === `ps-${i}-${j}`);
              if (!person) continue;
              tables.ps_walkins.push({ branch_id: branch.id, ps_id: person.id, counted_on: date, clients_assisted: 4 + (day + j) % 5 });
              if ((day + i + j) % 3 === 0) continue;
              const assignedProducts = catalog.filter(product => norm(product.brand) === norm(person.assigned_brand));
              const product = assignedProducts[day % assignedProducts.length];
              const sale = { id: uid(), branch_id: branch.id, dealer_id: dealer, ps_id: person.id, ps_name: person.full_name,
                customer_name: ["Sample Customer One", "Sample Customer Two", "Walk-in Customer"][day % 3],
                invoice_number: `DEMO-${month}-${i}-${j}-${day}`, sold_on: date, payment_mode: tables.payment_modes[day % 5].name,
                city: "Santiago City, Isabela", barangay: "Baluarte", created_at: `${date}T04:00:00Z`, updated_at: `${date}T04:00:00Z` };
              tables.sales.push(sale);
              tables.sale_lines.push({ ...product, id: uid(), sale_id: sale.id, quantity: 1 + day % 2,
                selling_price: Math.round((product.srp || 15000) * (0.85 + j * 0.03)) });
            }
          }
        }
      }
    }
    tables.products = tables.branches.flatMap(branch => catalog.map(product => ({
      ...product, id: uid(), dealer_id: dealer, branch_id: branch.id, active: true,
    })));
    tables.push_alert_schedules = ["10:00", "13:00", "16:00"].map(send_at => ({ id: uid(), send_at, active: true, created_at: now() }));
    return tables;
  }

  class Query {
    constructor(run) { this.run = run; this.filters = []; this.orders = []; this.start = 0; this.end = Infinity; }
    select() { return this; }
    eq(key, value) { this.filters.push(row => row[key] === value); return this; }
    in(key, values) { this.filters.push(row => values.includes(row[key])); return this; }
    order(key, options = {}) { this.orders.push([key, options.ascending !== false]); return this; }
    range(start, end) { this.start = start; this.end = end; return this; }
    limit(count) { this.end = this.start + count - 1; return this; }
    maybeSingle() { this.single = true; return this; }
    upsert(rows, options) { this.write = { kind: "upsert", rows, keys: options.onConflict.split(",") }; return this; }
    delete() { this.write = { kind: "delete" }; return this; }
    then(resolve, reject) {
      return Promise.resolve().then(() => {
        const result = this.run(this);
        if (!Array.isArray(result.data)) return result;
        let data = result.data.filter(row => this.filters.every(filter => filter(row)));
        data.sort((a, b) => {
          for (const [key, ascending] of this.orders) {
            const order = String(a[key] ?? "").localeCompare(String(b[key] ?? ""), undefined, { numeric: true });
            if (order) return ascending ? order : -order;
          }
          return 0;
        });
        data = data.slice(this.start, this.end + 1);
        return { data: copy(this.single ? data[0] || null : data), error: null };
      }).then(resolve, reject);
    }
  }

  function create({ storage, catalog, catalogLabel = "Illustrative sample products", catalogStamp = "samples", today = philippineDate() }) {
    const clean = demoCatalog(catalog);
    if (!clean.length) throw new Error("The demo catalog is empty.");
    let tables;
    let savedLabel = catalogLabel;
    let scenario = "behind";
    let sampleThrough = today;
    let needsScenario = false;
    const saved = storage.getItem(STATE_KEY);
    let savedRevision = SAMPLE_REVISION;
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed.version !== 1 || !parsed.tables || !parsed.tables.profiles?.length ||
          Object.values(parsed.tables).some(rows => !Array.isArray(rows))) throw new Error("Demo data is invalid. Reset the demo to start again.");
      tables = parsed.tables;
      savedRevision = parsed.sampleRevision;
      scenario = parsed.scenario || "behind";
      sampleThrough = parsed.sampleThrough || today;
      needsScenario = !parsed.scenario;
      savedLabel = parsed.catalogLabel;
      if (catalogStamp !== (parsed.catalogStamp || "samples") || parsed.sampleRevision !== SAMPLE_REVISION) {
        tables.products = tables.branches.flatMap(branch => clean.map(product => ({
          ...product, id: uid(), dealer_id: "demo-dealer", branch_id: branch.id, active: true,
        })));
        savedLabel = catalogLabel;
      }
      if (parsed.sampleRevision !== SAMPLE_REVISION) {
        const brands = [...new Set(clean.map(product => product.brand))];
        for (const [index, person] of tables.profiles.entries()) {
          if (["ps", "ae"].includes(person.role)) person.assigned_brand = knownBrand(person.assigned_brand) || brands[index % brands.length];
        }
        for (const line of tables.sale_lines) {
          if (knownBrand(line.brand)) line.brand = knownBrand(line.brand);
          else {
            const product = clean.find(item => item.category === line.category) || clean[0];
            Object.assign(line, { brand: product.brand, model_description: product.model_description, category: product.category, sub_category: product.sub_category });
          }
        }
        for (const target of tables.brand_targets) target.brand = knownBrand(target.brand) || brands[0];
        const merged = new Map();
        for (const target of tables.brand_targets) {
          const key = JSON.stringify([target.branch_id, target.month, target.brand]);
          if (merged.has(key)) merged.get(key).amount += Number(target.amount);
          else merged.set(key, { ...target, amount: Number(target.amount) });
        }
        tables.brand_targets = [...merged.values()];
        for (const district of tables.districts) {
          if (district.id === "district-north") district.name = "District 1";
          if (district.id === "district-south") district.name = "District 2";
        }
        for (const number of [1, 2, 3, 4, 5]) {
          if (!tables.districts.some(district => district.name === `District ${number}`)) {
            tables.districts.push({ id: uid(), name: `District ${number}` });
          }
        }
      }
      if (sampleThrough < today) {
        const fresh = seed(clean, today);
        const priorYear = day => `${Number(day.slice(0, 4)) - 1}${day.slice(4)}`;
        const dates = new Set(fresh.sales.filter(sale =>
          sale.sold_on > sampleThrough && sale.sold_on <= today ||
          sale.sold_on > priorYear(sampleThrough) && sale.sold_on <= priorYear(today)).map(sale => sale.sold_on));
        const invoices = new Set(tables.sales.map(sale => sale.invoice_number));
        const added = fresh.sales.filter(sale => dates.has(sale.sold_on) && !invoices.has(sale.invoice_number) &&
          tables.profiles.some(person => person.id === sale.ps_id) && tables.branches.some(branch => branch.id === sale.branch_id));
        const ids = new Set(added.map(sale => sale.id));
        tables.sales.push(...added);
        tables.sale_lines.push(...fresh.sale_lines.filter(line => ids.has(line.sale_id)));
        for (const table of ["monthly_targets", "brand_targets", "branch_walkins", "ps_walkins"]) {
          const keys = table.includes("targets") ? ["branch_id", "month", ...(table === "brand_targets" ? ["brand"] : [])]
            : ["branch_id", "counted_on", ...(table === "ps_walkins" ? ["ps_id"] : [])];
          const existing = new Set(tables[table].map(row => JSON.stringify(keys.map(key => row[key]))));
          tables[table].push(...fresh[table].filter(row =>
            tables.branches.some(branch => branch.id === row.branch_id) &&
            (row.counted_on ? dates.has(row.counted_on) : true) &&
            !existing.has(JSON.stringify(keys.map(key => row[key])))));
        }
        sampleThrough = today;
        needsScenario = true;
      }
    } else {
      tables = seed(clean, today);
      needsScenario = true;
    }
    if (savedRevision !== SAMPLE_REVISION) {
      const people = new Map(tables.profiles.map(person => [person.id, person]));
      const sales = new Map(tables.sales.filter(sale => sale.invoice_number?.startsWith("DEMO-")).map(sale => [sale.id, sale]));
      for (const line of tables.sale_lines) {
        const person = people.get(sales.get(line.sale_id)?.ps_id);
        if (!person || brandMatches(line, person)) continue;
        const products = clean.filter(product => brandMatches(product, person));
        if (!products.length) continue;
        const product = products.find(item => item.category === line.category) || products[0];
        Object.assign(line, { barcode: product.barcode, brand: product.brand, model_description: product.model_description,
          category: product.category, sub_category: product.sub_category, srp: product.srp });
      }
    }
    // Add a fictional AE only to browser-local demo data; no live accounts are affected.
    if (!tables.profiles.some(p => p.role === "ae")) {
      const source = tables.profiles.find(p => p.role === "ps" && p.active);
      if (source) tables.profiles.push({ id: "demo-ae", dealer_id: source.dealer_id, full_name: "Test Account Executive",
        role: "ae", branch_id: source.branch_id, district_id: source.district_id, assigned_brand: source.assigned_brand,
        active: true, login_id: "test_ae", email: "demo-ae@example.invalid", test_account: true });
    }
    Inventory.initialize(tables, today, uid);
    tables.sale_delivery_guaranties ||= [];
    tables.manual_sale_serial_entries ||= [];
    let actor = tables.profiles.find(p => ["ps", "ae"].includes(p.role) && p.active) || tables.profiles.find(p => p.role === "admin" && p.active);
    if (!actor) throw new Error("No active demo account. Reset the demo to restore sample accounts.");
    const persist = () => storage.setItem(STATE_KEY, JSON.stringify({ version: 1, sampleRevision: SAMPLE_REVISION, tables, catalogLabel: savedLabel, catalogStamp, scenario, sampleThrough }));
    function applyScenario(value) {
      if (!["behind", "on"].includes(value)) throw new Error("Unknown demo performance scenario.");
      const testIds = new Set(tables.profiles.filter(testProfile).map(person => person.id));
      const saleById = new Map(tables.sales.filter(sale => !testName(sale.customer_name) &&
        !testName(sale.invoice_number) && !testIds.has(sale.ps_id)).map(sale => [sale.id, sale]));
      const groups = new Map();
      for (const line of tables.sale_lines) {
        const sale = saleById.get(line.sale_id);
        if (!sale) continue;
        const key = `${sale.branch_id}:${sale.sold_on.slice(0, 7)}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(line);
      }
      for (const target of tables.monthly_targets) {
        const month = target.month.slice(0, 7);
        if (month > today.slice(0, 7)) continue;
        const lines = groups.get(`${target.branch_id}:${month}`);
        if (!lines?.length) continue;
        const [year, number] = month.split("-").map(Number);
        const days = new Date(year, number, 0).getDate();
        const fraction = month < today.slice(0, 7) || Number(today.slice(8)) === days ? 1 : (Number(today.slice(8)) - 1) / days;
        const ratio = value === "behind" ? fraction * 0.5 : fraction === 1 ? 1.05 : Math.min(0.99, Math.max(fraction + 0.1, fraction * 1.15));
        const goal = Number(target.amount) * ratio;
        const total = lines.reduce((sum, line) => sum + Math.max(0, Number(line.selling_price)) * Math.max(0, line.quantity), 0);
        const quantity = lines.reduce((sum, line) => sum + Math.max(0, line.quantity), 0);
        for (const line of lines) {
          line.selling_price = Math.round((total > 0 ? Math.max(0, Number(line.selling_price)) * goal / total : quantity ? goal / quantity : 0) * 100) / 100;
        }
      }
      scenario = value;
    }
    if (needsScenario) applyScenario(scenario);
    persist();
    const branchIds = () => tables.branches.filter(b => actor.role === "admin" ||
      actor.role === "district_manager" && b.district_id === actor.district_id ||
      ["ps", "ae"].includes(actor.role) && b.id === actor.branch_id ||
      actor.role === "manager" && tables.manager_branches.some(link => link.manager_id === actor.id && link.branch_id === b.id)).map(b => b.id);
    const inventoryBranchIds = () => Inventory.roles.includes(actor.role)
      ? tables.inventory_branch_users.filter(link => link.user_id === actor.id).map(link => link.branch_id) : branchIds();
    const requireRole = (...allowed) => { if (!allowed.includes(actor.role)) throw new Error("This action is not available to this demo role."); };
    const requireBranch = id => { if (!branchIds().includes(id)) throw new Error("This branch is outside the selected demo role's scope."); };
    const visibleSales = () => tables.sales.filter(s => branchIds().includes(s.branch_id) && (!["ps", "ae"].includes(actor.role) || s.ps_id === actor.id));
    function visible(table) {
      if (!Object.hasOwn(tables, table)) throw new Error(`The demo does not support table "${table}".`);
      const ids = inventoryBranchIds();
      if (Inventory.roles.includes(actor.role) && !["profiles", "branches", "districts", "inventory_branch_users", "inventory_stock", "inventory_serials", "inventory_snapshots", "inventory_transfers", "inventory_transfer_batches", "inventory_transfer_notifications", "inventory_events"].includes(table)) return [];
      if (table === "inventory_branch_users") return tables[table].filter(row => actor.role === "admin" || row.user_id === actor.id);
      const canReadBatch = row => ids.includes(row.from_branch) ||
        ids.includes(row.to_branch) && (row.status !== "pending_approval" || ["admin","district_manager"].includes(actor.role));
      if (table === "inventory_transfer_batches") return tables[table].filter(canReadBatch);
      if (table === "inventory_transfer_notifications") return tables[table].filter(row => row.user_id === actor.id &&
        tables.inventory_transfer_batches.some(batch => batch.id === row.batch_id && canReadBatch(batch)));
      if (table === "inventory_transfers") return tables[table].filter(row => row.batch_id
        ? tables.inventory_transfer_batches.some(batch => batch.id === row.batch_id && canReadBatch(batch))
        : ids.includes(row.from_branch) || ids.includes(row.to_branch));
      if (table === "profiles" && Inventory.roles.includes(actor.role)) return [actor];
      if (table === "profiles") return tables.profiles.filter(p => actor.role === "admin" || p.id === actor.id ||
        !["ps", "ae"].includes(actor.role) && (ids.includes(p.branch_id) || p.district_id === actor.district_id && p.role === "district_manager"));
      if (table === "branches") return tables.branches.filter(b => ids.includes(b.id));
      if (table === "districts") return tables.districts.filter(d => actor.role === "admin" || tables.branches.some(b => ids.includes(b.id) && b.district_id === d.id));
      if (table === "sales") return visibleSales();
      if (table === "products" && ["ps", "ae"].includes(actor.role)) return tables.products.filter(product => ids.includes(product.branch_id) && brandMatches(product));
      if (["sale_lines", "sale_serials", "sale_edit_history", "sale_delivery_guaranties", "manual_sale_serial_entries"].includes(table)) {
        const sales = new Set(visibleSales().map(s => s.id));
        return tables[table].filter(row => sales.has(row.sale_id));
      }
      if (table === "manager_branches") return tables[table].filter(row => ids.includes(row.branch_id));
      return tables[table].filter(row => (!row.branch_id || ids.includes(row.branch_id)) &&
        (table !== "ps_walkins" || !["ps", "ae"].includes(actor.role) || row.ps_id === actor.id));
    }
    const insert = (table, row) => { tables[table].push({ id: uid(), ...row }); return tables[table].at(-1); };
    function upsert(table, rows, keys) {
      for (const row of rows) {
        const found = tables[table].find(item => keys.every(key => item[key] === row[key]));
        if (found) Object.assign(found, row);
        else insert(table, row);
      }
    }
    const removeSale = id => {
      const sale = tables.sales.find(row => row.id === id);
      for (const entry of tables.manual_sale_serial_entries) {
        if (entry.sale_id !== id) continue;
        if (!tables.inventory_sale_allocations.some(a => a.sale_id === id && a.barcode === entry.barcode)) {
          const unit = tables.inventory_serials.find(u => u.branch_id === entry.branch_id && u.barcode === entry.barcode && u.serial === entry.serial);
          if (unit?.status === "sold") setSerialStatus(unit, "absent");
        }
        entry.sale_id = null;
      }
      if (sale) Inventory.deleteSale(tables, sale);
      tables.sales = tables.sales.filter(s => s.id !== id);
      for (const table of ["sale_lines", "sale_serials", "sale_edit_history", "sale_delivery_guaranties"]) tables[table] = tables[table].filter(row => row.sale_id !== id);
    };
    function brandMatches(line, person = actor) {
      return I.brandMatches(line, person, tables.profiles, tables.products);
    }
    function brandLines() {
      const brandMatches = I.brandMatcher(actor, tables.profiles, tables.products);
      return tables.sales.filter(s => s.branch_id === actor.branch_id && !testName(s.customer_name) && !testName(s.invoice_number) &&
        !tables.profiles.some(person => person.id === s.ps_id && testProfile(person))).flatMap(sale =>
        tables.sale_lines.filter(l => l.sale_id === sale.id && brandMatches(l)).map(line => ({ sale, line })));
    }
    function rpc(name, p) {
      if (name === "unified_import_capabilities") {
        requireRole("admin", "manager", "district_manager", "inventory_controller", "stock_custodian");
        return { version: 1 };
      }
      if (name === "import_unified_inventory") {
        return { snapshot: Inventory.execute("import_inventory", p, { tables, actor, branchIds: inventoryBranchIds, uid, now, today, preserveBlankSrp: true }) };
      }
      if (name === "import_unified_sales_history") {
        const result = rpc("import_sales_history", p);
        return { ...result, salesperson_codes_preserved: true };
      }
      if (name === "dispatch_inventory") throw new Error("Use the whole-transfer approval/receipt workflow.");
      if (["inventory_catalog", "inventory_destinations", "inventory_sales_serials", "claim_inventory_reminder", "assign_inventory_branches", "classify_inventory_product", "import_inventory", "adjust_inventory", "submit_inventory_transfer", "review_inventory_transfer", "resolve_inventory_transfer"].includes(name)) {
        return Inventory.execute(name, p, { tables, actor, branchIds: inventoryBranchIds, uid, now, today });
      }
      if (name === "save_sale_with_delivery") {
        if (!Array.isArray(p.p_lines)) throw new Error("Sale products must be an array.");
        if (p.p_lines.some(line => typeof line.srp !== "number" || !Number.isFinite(line.srp) || line.srp < 0)) {
          throw new Error("Enter an SRP for every product. Use a valid non-negative amount.");
        }
        tables.manual_sale_serial_entries ||= [];
        const branch = tables.sales.find(row => row.id === p.p_sale_id)?.branch_id || actor.branch_id;
        const manualEntries = [];
        const key = value => String(value || "").trim().toLowerCase();
        const selected = p.p_serials || [];
        if (new Set(selected.map(row => `${I.code(row.barcode)}:${key(row.serial)}`)).size !== selected.length) throw new Error("A serial cannot be selected twice for the same product.");
        for (const row of selected) {
          const barcode = I.code(row.barcode), serial = String(row.serial || "").trim();
          const known = tables.inventory_serials.find(unit => unit.branch_id === branch && unit.barcode === barcode && key(unit.serial) === key(serial));
          if (known) {
            if (known.serial !== serial) throw new Error(`Use the exact recorded serial ${known.serial}.`);
            if (!tables.sale_serials.some(unit => unit.sale_id === p.p_sale_id && unit.barcode === barcode && unit.serial === serial) &&
              !rpc("inventory_sales_serials", {}).some(unit => unit.branch_id === branch && unit.barcode === barcode && unit.serial === serial)) throw new Error(`Serial ${serial} is not available for sales entry.`);
            continue;
          }
          if (!row.manual) throw new Error(`Confirm adding missing serial ${serial}.`);
          if (!serial || !p.p_lines.some(line => I.code(line.barcode) === barcode)) throw new Error("Each serial must name a sale product and a nonblank serial.");
          if (tables.sale_serials.some(unit => unit.barcode === barcode && key(unit.serial) === key(serial) && unit.sale_id !== p.p_sale_id) ||
            tables.inventory_serials.some(unit => unit.barcode === barcode && key(unit.serial) === key(serial) && ["available","sold","transit"].includes(unit.status)) ||
            tables.inventory_transfers.some(t => t.barcode === barcode && ["transit","received"].includes(t.status) && t.serials.some(unit => key(unit.serial) === key(serial)))) throw new Error("Serial is already sold, in transit, or recorded at another branch.");
          tables.inventory_serials.push({ branch_id: branch, barcode, serial, received_on: null, status: "absent", absent_since: now() });
          const entry = { id: uid(), sale_id: null, branch_id: branch, barcode, serial, entered_by: actor.id, entered_at: now() };
          tables.manual_sale_serial_entries.push(entry); manualEntries.push(entry);
        }
        const previous = tables.sales.find(row => row.id === p.p_sale_id);
        const method = p.p_fulfillment_method || null, amount = p.p_dg_amount ?? null;
        Delivery.validate(method, amount, !!previous && !previous.fulfillment_method);
        const fee = tables.sale_delivery_guaranties.find(row => row.sale_id === p.p_sale_id)?.amount ?? null;
        const historyIds = new Set(tables.sale_edit_history.map(row => row.id));
        for (const entry of tables.manual_sale_serial_entries.filter(e => e.sale_id === p.p_sale_id)) {
          if (!tables.inventory_sale_allocations.some(a => a.sale_id === p.p_sale_id && a.barcode === entry.barcode)) {
            const unit = tables.inventory_serials.find(u => u.branch_id === branch && u.barcode === entry.barcode && u.serial === entry.serial);
            if (unit?.status === "sold") setSerialStatus(unit, "absent");
          }
        }
        const id = rpc("save_inventory_sale", p);
        manualEntries.forEach(entry => { entry.sale_id = id; });
        for (const row of tables.sale_serials.filter(row => row.sale_id === id)) {
          if (tables.inventory_sale_allocations.some(a => a.sale_id === id && a.barcode === row.barcode)) continue;
          if (!tables.manual_sale_serial_entries.some(e => e.branch_id === branch && e.barcode === row.barcode && e.serial === row.serial)) throw new Error("Uninitialized inventory requires confirmed manual serials.");
          const count = tables.sale_serials.filter(unit => unit.sale_id === id && unit.barcode === row.barcode).length;
          if (count !== tables.sale_lines.filter(line => line.sale_id === id && line.barcode === row.barcode).reduce((sum,line) => sum + line.quantity, 0)) throw new Error("Choose one serial per unit.");
          setSerialStatus(tables.inventory_serials.find(u => u.branch_id === branch && u.barcode === row.barcode && u.serial === row.serial), "sold");
        }
        tables.sales.find(row => row.id === id).fulfillment_method = method;
        tables.sale_delivery_guaranties = tables.sale_delivery_guaranties.filter(row => row.sale_id !== id);
        if (amount !== null) tables.sale_delivery_guaranties.push({ sale_id: id, amount });
        for (const row of tables.sale_edit_history.filter(row => row.sale_id === id && !historyIds.has(row.id))) {
          row.previous_values.delivery_guarranty_amount = fee;
        }
        return id;
      }
      if (name === "save_inventory_sale") {
        if (!String(p.p_city || "").trim() || !String(p.p_barangay || "").trim()) throw new Error("City / municipality and barangay are required.");
        const selectedSerials = p.p_serials === undefined ? [] : p.p_serials;
        if (!Array.isArray(selectedSerials) || selectedSerials.some(row => !row?.serial?.trim() ||
            !p.p_lines?.some(line => I.code(line.barcode) === I.code(row.barcode)))) throw new Error("Each serial choice must name a sale product and a nonblank available serial.");
        const saleBranch = tables.sales.find(row => row.id === p.p_sale_id)?.branch_id || actor.branch_id;
        if (selectedSerials.length && !tables.inventory_stock.some(row => row.branch_id === saleBranch) &&
          selectedSerials.some(row => !(tables.manual_sale_serial_entries || []).some(entry => entry.branch_id === saleBranch && entry.barcode === I.code(row.barcode) && entry.serial === row.serial.trim()))) throw new Error("Import branch inventory before selecting sale serials.");
        const before = [];
        for (const line of tables.sale_lines.filter(row => row.sale_id === p.p_sale_id)) {
          let group = before.find(row => row.barcode === line.barcode);
          if (!group) {
            group = { barcode: line.barcode, quantity: 0, serials: tables.sale_serials.filter(row => row.sale_id === p.p_sale_id && row.barcode === line.barcode).map(row => ({
              serial: row.serial, received_on: tables.inventory_serials.find(unit => unit.branch_id === saleBranch && unit.barcode === row.barcode && unit.serial === row.serial)?.received_on || null,
            })) };
            before.push(group);
          }
          group.quantity += line.quantity;
        }
        const id = rpc("save_ps_sale", p);
        rpc("save_sale_extras", { p_sale_id: id, p_city: p.p_city, p_barangay: p.p_barangay,
          p_serials: selectedSerials.map(row => ({ barcode: I.code(row.barcode), serial: row.serial.trim() })) });
        Inventory.applySale(tables, tables.sales.find(sale => sale.id === id), before, p.p_reconcile);
        return id;
      }
      if (name === "export_brand_branch_sales_v2") {
        requireRole("ps", "ae");
        return brandLines().map(({ sale, line }) => {
          const peers = tables.sale_lines.filter(item => item.sale_id === sale.id && item.barcode === line.barcode).sort((a, b) => a.id.localeCompare(b.id));
          const offset = peers.slice(0, peers.indexOf(line)).reduce((sum, item) => sum + Number(item.quantity), 0);
          const person = tables.profiles.find(item => item.id === sale.ps_id);
          return {
            line_id: line.id, sold_on: sale.sold_on, invoice_number: sale.invoice_number, ps_name: person?.full_name || sale.ps_name,
            brand: line.brand, category: line.category, sub_category: line.sub_category, model_description: line.model_description,
            quantity: line.quantity, branch_id: sale.branch_id, ps_id: sale.ps_id, salesperson_code: sale.salesperson_code || person?.salesperson_code || "",
            barcode: line.barcode, serial_numbers: tables.sale_serials.filter(item => item.sale_id === sale.id && item.barcode === line.barcode)
              .sort((a, b) => a.position - b.position).slice(offset, offset + Number(line.quantity)).map(item => item.serial),
          };
        });
      }
      if (name === "export_brand_branch_sales") {
        requireRole("ps", "ae");
        return brandLines().map(({ sale, line }) => ({
          line_id: line.id, sold_on: sale.sold_on, invoice_number: sale.invoice_number,
          ps_name: tables.profiles.find(person => person.id === sale.ps_id)?.full_name || sale.ps_name,
          brand: line.brand, category: line.category, sub_category: line.sub_category,
          model_description: line.model_description, quantity: line.quantity, branch_id: sale.branch_id,
        }));
      }
      if (name === "brand_branch_sales") {
        requireRole("ps", "ae");
        return brandLines().map(({ sale, line }) => ({
          ...line, ...sale, amount: line.selling_price * line.quantity,
        }));
      }
      if (name === "brand_sales_contribution") {
        requireRole("ps", "ae");
        const days = new Map();
        for (const { sale, line } of brandLines()) {
          const day = days.get(sale.sold_on) || { sold_on: sale.sold_on, own_price: 0, branch_price: 0, own_srp: 0, branch_srp: 0, missing_srp: 0 };
          day.branch_price += line.selling_price * line.quantity;
          if (sale.ps_id === actor.id) day.own_price += line.selling_price * line.quantity;
          if (line.srp == null) day.missing_srp += line.quantity;
          day.branch_srp += (line.srp ?? line.selling_price) * line.quantity;
          if (sale.ps_id === actor.id) day.own_srp += (line.srp ?? line.selling_price) * line.quantity;
          days.set(sale.sold_on, day);
        }
        return [...days.values()];
      }
      if (name === "get_ps_dashboard") {
        requireRole("ps", "ae");
        const month = p.p_month.slice(0, 7);
        const people = tables.profiles.filter(row => ["ps", "ae"].includes(row.role) && row.active && !testProfile(row) && row.branch_id === actor.branch_id);
        const totals = people.map(person => ({
          id: person.id, total: tables.sales.filter(s => s.ps_id === person.id && s.branch_id === actor.branch_id && s.sold_on.startsWith(month) && !testName(s.customer_name) && !testName(s.invoice_number))
            .reduce((sum, s) => sum + tables.sale_lines.filter(l => l.sale_id === s.id).reduce((n, l) => n + l.selling_price * l.quantity, 0), 0),
        })).sort((a, b) => b.total - a.total || a.id.localeCompare(b.id));
        const target = tables.monthly_targets.find(t => t.branch_id === actor.branch_id && t.month.startsWith(month))?.amount || 0;
        const own = totals.find(row => row.id === actor.id)?.total || 0;
        const total = totals.reduce((sum, row) => sum + row.total, 0);
        return [{ own_sales: own, branch_sales: total, branch_target: target, personal_target: people.length ? Math.ceil(target / people.length / 50000) * 50000 : 0,
          ps_rank: totals.findIndex(row => row.id === actor.id) + 1, ps_count: people.length, team_share: total ? own / total * 100 : 0 }];
      }
      if (name === "save_ps_sale") {
        requireRole("ps", "ae", "manager", "district_manager", "admin");
        if (!p.p_lines?.length) throw new Error("At least one product line is required.");
        if (!p.p_customer_name?.trim() || !p.p_invoice_number?.trim() || !p.p_sold_on || !p.p_payment_mode) throw new Error("Customer, invoice, date and payment mode are required.");
        let sale = p.p_sale_id && visibleSales().find(s => s.id === p.p_sale_id);
        if (p.p_sale_id && !sale) throw new Error("This demo sale is not editable.");
        if (!sale) { requireRole("ps", "ae"); sale = insert("sales", { dealer_id: actor.dealer_id, branch_id: actor.branch_id, ps_id: actor.id, ps_name: actor.full_name, created_at: now() }); }
        if (tables.sales.some(s => s.id !== sale.id && s.branch_id === sale.branch_id && s.invoice_number === p.p_invoice_number)) throw new Error("This invoice number already exists.");
        const lines = p.p_lines.map(line => {
          if (!(line.selling_price >= 0) || !Number.isInteger(line.quantity) || line.quantity < 1) throw new Error("Enter a valid price and quantity.");
          const product = tables.products.find(product => product.branch_id === sale.branch_id && product.barcode === line.barcode);
          if (!product) throw new Error("Product not found in the demo catalog.");
          if (["ps", "ae"].includes(actor.role) && !brandMatches(product)) throw new Error("Choose a demo product from your assigned brand.");
          return { ...product, ...line, id: uid(), sale_id: sale.id };
        });
        if (p.p_sale_id) insert("sale_edit_history", { sale_id: sale.id, previous_values: copy(sale) });
        Object.assign(sale, { customer_name: p.p_customer_name, invoice_number: p.p_invoice_number, sold_on: p.p_sold_on, payment_mode: p.p_payment_mode, updated_at: now() });
        tables.sale_lines = tables.sale_lines.filter(l => l.sale_id !== sale.id).concat(lines);
        return sale.id;
      }
      if (name === "save_sale_extras") {
        requireRole("ps", "ae", "manager", "district_manager", "admin");
        const sale = visibleSales().find(s => s.id === p.p_sale_id);
        if (!sale) throw new Error("Sale not found.");
        Object.assign(sale, { city: p.p_city, barangay: p.p_barangay });
        tables.sale_serials = tables.sale_serials.filter(s => s.sale_id !== sale.id);
        const positions = new Map();
        p.p_serials.forEach(serial => {
          const position = positions.get(serial.barcode) || 0;
          const quantity = tables.sale_lines.filter(line => line.sale_id === sale.id && line.barcode === serial.barcode).reduce((sum, line) => sum + line.quantity, 0);
          if (position >= quantity) throw new Error("Too many serial numbers for this product.");
          insert("sale_serials", { ...serial, position, sale_id: sale.id });
          positions.set(serial.barcode, position + 1);
        });
        return null;
      }
      if (name === "save_ps_walkins" || name === "save_branch_walkins") {
        const store = name === "save_branch_walkins";
        if (store) { requireRole("manager", "district_manager", "admin"); requireBranch(p.p_branch_id); }
        else requireRole("ps", "ae");
        const table = store ? "branch_walkins" : "ps_walkins";
        const row = { branch_id: store ? p.p_branch_id : actor.branch_id, counted_on: p.p_date, ...(store ? { visitors: p.p_count } : { ps_id: actor.id, clients_assisted: p.p_count }) };
        if (p.p_count === null) tables[table] = tables[table].filter(r => r.branch_id !== row.branch_id || r.counted_on !== row.counted_on);
        else upsert(table, [row], store ? ["branch_id", "counted_on"] : ["branch_id", "ps_id", "counted_on"]);
        return null;
      }
      if (["add_product", "update_product", "import_products", "import_unified_products", "delete_products"].includes(name)) {
        requireRole(...(name.includes("import") || name.includes("delete") ? ["admin"] : ["manager", "district_manager", "admin"]));
        if (name === "delete_products") {
          if (tables.inventory_stock.some(row => row.quantity>0 && p.p_barcodes.some(code=>norm(code)===norm(row.barcode))) ||
              tables.inventory_transfers.some(row => row.status==="transit" && p.p_barcodes.some(code=>norm(code)===norm(row.barcode)))) {
            throw new Error("This product has available or in-transit inventory. Reconcile its stock before deleting it.");
          }
          tables.products = tables.products.filter(row => !p.p_barcodes.some(code => norm(code) === norm(row.barcode)));
          return null;
        }
        const items = name === "import_products" || name === "import_unified_products" ? p.p_items.map(item => {
          if (name !== "import_unified_products") return item;
          const previous = tables.products.find(row => row.barcode === I.code(item.barcode));
          return { ...item, brand: item.brand || previous?.brand || "", description: item.description || previous?.model_description || "" };
        }) : [{
          barcode: p.p_barcode, description: p.p_description, brand: p.p_brand, category: p.p_category, sub_category: p.p_sub_category, srp: p.p_srp,
        }];
        const products = catalogOnly(items);
        if (actor.role !== "admin" && products.some(product => tables.products.some(row =>
          row.barcode === (p.p_old_barcode || product.barcode) && row.srp == null && product.srp != null))) {
          throw new Error("Only Admin can complete a product missing SRP.");
        }
        if (products.some(product => !knownBrand(product.brand) && !tables.products.some(row =>
          row.barcode === (p.p_old_barcode || product.barcode) && row.brand === product.brand))) throw new Error(`Demo products must use one of: ${BRANDS.join(", ")}.`);
        if (actor.role !== "admin" && products.some(product => tables.products.some(row =>
          row.barcode === (p.p_old_barcode || product.barcode) && I.needsClassification(row) &&
          ["brand", "category", "sub_category"].some(key => (row[key] || "") !== (product[key] || ""))))) {
          throw new Error("Only an administrator can classify products with missing brand or category.");
        }
        if (name === "update_product" && p.p_old_barcode !== p.p_barcode &&
            tables.inventory_stock.some(row => row.barcode === p.p_old_barcode)) throw new Error("A stocked barcode cannot be renamed. Correct its details without changing its identity.");
        const existingProducts = [...tables.products];
        if (name === "update_product") tables.products = tables.products.filter(row => row.barcode !== p.p_old_barcode);
        for (const branch of tables.branches) {
          upsert("products", products.map(product => {
            const previous = existingProducts.find(item => item.branch_id === branch.id &&
              item.barcode === (p.p_old_barcode || product.barcode));
            const blankSrp = name === "update_product" ? null : previous?.srp ?? null;
            return {
              ...product, dealer_id: actor.dealer_id, srp: product.srp ?? blankSrp,
              category: name !== "update_product" ? product.category.trim() || previous?.category || "" : product.category,
              sub_category: name !== "update_product" ? product.sub_category.trim() || previous?.sub_category || "" : product.sub_category,
              branch_id: branch.id, active: true,
            };
          }), ["branch_id", "barcode"]);
          const snapshot = tables.inventory_snapshots.filter(row => row.branch_id === branch.id).sort((a,b)=>b.imported_at.localeCompare(a.imported_at))[0];
          if (snapshot) for (const product of products) if (!tables.inventory_stock.some(row => row.branch_id === branch.id && row.barcode === product.barcode)) {
            tables.inventory_stock.push({branch_id:branch.id,barcode:product.barcode,quantity:0,serialized:false,snapshot_id:snapshot.id});
          }
        }
        for (const product of products) tables.sale_lines.filter(line => line.barcode === (p.p_old_barcode || product.barcode)).forEach(line => {
          const updated = tables.products.find(row => row.branch_id === line.branch_id && row.barcode === product.barcode) ||
            tables.products.find(row => row.barcode === product.barcode);
          Object.assign(line, { brand: product.brand, model_description: product.model_description, category: updated.category, sub_category: updated.sub_category });
        });
        return { products: products.length };
      }
      if (name === "sync_sale_categories") {
        requireRole("admin");
        let checked = 0, updated = 0;
        for (const line of tables.sale_lines) {
          const sale = tables.sales.find(s => s.id === line.sale_id);
          if ((p.p_from && sale.sold_on < p.p_from) || (p.p_to && sale.sold_on > p.p_to)) continue;
          checked++;
          const product = tables.products.find(row => row.barcode === line.barcode);
          if (product && (p.p_overwrite || !line.category)) { line.category = product.category; line.sub_category = product.sub_category; updated++; }
        }
        return { lines_checked: checked, lines_updated: updated };
      }
      if (name === "import_sales_history" || name === "import_daily_history" || name === "import_daily_history_with_payments") {
        requireRole("admin");
        const daily = name !== "import_sales_history";
        if (name === "import_daily_history_with_payments") {
          for (const row of p.p_rows) {
            if (!Object.hasOwn(row, "payment_breakdown")) continue;
            const breakdown = row.payment_breakdown;
            const channels = ["Store Operations", "Corporate", "Sub Dealer", "Non-Store", "Home Credit", "Credit Card", "Deferred", "Goldmine", "Techzone"];
            if (!breakdown || Array.isArray(breakdown) || Object.keys(breakdown).length !== channels.length ||
                channels.some(channel => !Object.hasOwn(breakdown, channel) || typeof breakdown[channel] !== "number" || !Number.isFinite(breakdown[channel]) || breakdown[channel] < 0))
              throw new Error("Invalid monitoring payment channels.");
            if (Math.abs(Object.values(breakdown).reduce((sum, amount) => sum + amount, 0) - Number(row.sales)) >= 0.01)
              throw new Error("Payment breakdown does not match daily sales.");
          }
        }
        let batch = tables.sales_import_batches.find(row => row.id === p.p_batch);
        if (!batch) batch = insert("sales_import_batches", {
          id: p.p_batch, label: p.p_label, source_file: p.p_file, created_at: now(),
          kind: daily ? "daily" : "sales", sales_count: 0, lines_count: 0, amount: 0,
        });
        const result = { sales: 0, lines: 0, days: 0, skipped_existing: 0, matched_ps: 0, payment_days: 0, payment_skipped: 0 };
        if (daily) {
          requireBranch(p.p_branch);
          for (const row of p.p_rows) {
            const existing = tables.branch_daily_history.find(item => item.branch_id === p.p_branch && item.day === row.day);
            if (name === "import_daily_history_with_payments" && existing && row.payment_breakdown) {
              if (!existing.payment_breakdown && Number(existing.sales) === Number(row.sales) && Number(existing.transactions) === Number(row.transactions)) {
                existing.payment_breakdown = copy(row.payment_breakdown);
                result.payment_days++;
              } else result.payment_skipped++;
            }
            if (existing || name === "import_daily_history" && (
                tables.sales.some(sale => sale.branch_id === p.p_branch && sale.sold_on === row.day) ||
                tables.branch_walkins.some(count => count.branch_id === p.p_branch && count.counted_on === row.day))) {
              if (!existing && row.payment_breakdown) result.payment_skipped++;
              result.skipped_existing++; continue;
            }
            insert("branch_daily_history", { ...row, branch_id: p.p_branch, batch_id: batch.id });
            if (row.payment_breakdown) result.payment_days++;
            batch.amount += Number(row.sales || 0);
            result.days++;
          }
          batch.sales_count += result.days;
        } else {
          for (const row of p.p_sales) {
            requireBranch(row.branch_id);
            if (tables.sales.some(sale => sale.branch_id === row.branch_id && sale.invoice_number === row.invoice)) { result.skipped_existing++; continue; }
            const code = String(row.salespersoncode || "").trim() || null;
            const exactPs = tables.profiles.find(person => ["ps", "ae"].includes(person.role) && person.branch_id === row.branch_id && historyNameKey(person.full_name) === historyNameKey(row.ps_name));
            const aliasMatches = exactPs ? [] : tables.profiles.filter(person => ["ps", "ae"].includes(person.role) && person.branch_id === row.branch_id && historyPsAliasKey(person.full_name) === historyPsAliasKey(row.ps_name));
            const ps = code ? tables.profiles.find(person => person.dealer_id === actor.dealer_id && ["ps", "ae"].includes(person.role) && person.branch_id === row.branch_id && person.salesperson_code === code)
              : exactPs || (aliasMatches.length === 1 ? aliasMatches[0] : null);
            const sale = insert("sales", { branch_id: row.branch_id, dealer_id: actor.dealer_id, ps_id: ps?.id || null, ps_name: row.ps_name,
              salesperson_code: code,
              customer_name: row.customer, invoice_number: row.invoice, sold_on: row.sold_on, payment_mode: row.payment_mode,
              created_at: now(), updated_at: now(), import_batch_id: batch.id });
            for (const line of row.lines) {
              insert("sale_lines", { sale_id: sale.id, barcode: line.barcode, model_description: line.description, brand: line.brand,
                category: line.category, sub_category: line.sub_category, srp: line.srp, selling_price: line.price, quantity: line.qty });
              batch.amount += line.price * line.qty;
              result.lines++;
            }
            if (ps) result.matched_ps++;
            result.sales++;
          }
          batch.sales_count += result.sales;
          batch.lines_count += result.lines;
        }
        const dates = daily ? p.p_rows.map(row => row.day) : p.p_sales.map(row => row.sold_on);
        batch.date_from = [batch.date_from, ...dates].filter(Boolean).sort()[0];
        batch.date_to = [batch.date_to, ...dates].filter(Boolean).sort().at(-1);
        return result;
      }
      if (name === "delete_sales_import") {
        requireRole("admin");
        const sales = tables.sales.filter(s => s.import_batch_id === p.p_batch);
        const result = { sales: sales.length, lines: tables.sale_lines.filter(l => sales.some(s => s.id === l.sale_id)).length,
          days: tables.branch_daily_history.filter(row => row.batch_id === p.p_batch).length };
        sales.forEach(sale => removeSale(sale.id));
        tables.branch_daily_history = tables.branch_daily_history.filter(row => row.batch_id !== p.p_batch);
        tables.sales_import_batches = tables.sales_import_batches.filter(row => row.id !== p.p_batch);
        return result;
      }
      if (["save_push_message", "delete_push_message", "save_push_alert_schedule", "delete_push_alert_schedule", "save_company_holiday", "delete_company_holiday", "add_payment_mode", "delete_payment_mode"].includes(name)) {
        requireRole(...(name.includes("holiday") ? ["admin", "district_manager"] : ["admin"]));
        const table = name.includes("message") ? "push_messages" : name.includes("schedule") ? "push_alert_schedules" : name.includes("holiday") ? "company_holidays" : "payment_modes";
        if (name.startsWith("delete")) tables[table] = tables[table].filter(row => name.includes("holiday") ? row.holiday_date !== p.p_date : row.id !== p.p_id);
        else if (table === "push_messages") insert(table, { status: p.p_status, message: p.p_message, created_at: now() });
        else if (table === "push_alert_schedules") upsert(table, [{ id: p.p_id || uid(), send_at: p.p_send_at, active: p.p_active, created_at: now() }], p.p_id ? ["id"] : ["send_at"]);
        else if (table === "company_holidays") upsert(table, [{ holiday_date: p.p_date, label: p.p_label }], ["holiday_date"]);
        else insert(table, { name: p.p_name, position: tables.payment_modes.length });
        return null;
      }
      if (name === "admin_delete_sale") {
        requireRole("admin"); removeSale(p.p_sale_id); return null;
      }
      if (name === "wipe_all_data") {
        requireRole("admin");
        if (p.p_confirm !== "DELETE EVERYTHING") throw new Error("Confirmation is required.");
        for (const key of Object.keys(tables)) if (!["payment_modes", "profiles"].includes(key)) tables[key] = [];
        tables.profiles = tables.profiles.filter(p => p.role === "admin");
        return null;
      }
      if (name === "create_district" || name === "create_branch" || name === "update_district" || name === "update_branch" || name === "delete_district" || name === "delete_branch") {
        requireRole("admin");
        const table = name.endsWith("district") ? "districts" : "branches";
        if (name.startsWith("delete")) {
          if (table === "branches" && tables.sales.some(s => s.branch_id === p.p_id) ||
              table === "districts" && tables.branches.some(b => b.district_id === p.p_id)) throw new Error("This demo location still has records. Remove them first.");
          tables[table] = tables[table].filter(row => row.id !== p.p_id);
        } else {
          const row = { name: p.p_name, ...(table === "branches" ? { district_id: p.p_district_id, dealer_id: actor.dealer_id } : {}) };
          if (table === "branches") {
            const code = String(p.p_code || "").trim().toUpperCase();
            if (!/^[A-Z][A-Z0-9]{1,9}$/.test(code)) throw new Error("Branch code must be 2-10 letters/numbers, starting with a letter.");
            if (tables.branches.some(branch => branch.id !== p.p_id && branch.code === code)) throw new Error("That branch code is already used in this company.");
            const existing = tables.branches.find(branch => branch.id === p.p_id);
            if (existing?.transfer_sequence > 0 && existing.code !== code) throw new Error("A branch code cannot change after a numbered transfer.");
            Object.assign(row,{code,...(name.startsWith("create")?{transfer_sequence:0}:{})});
          }
          if (name.startsWith("create")) {
            const added = insert(table, row);
            if (table === "branches") {
              const products = catalogOnly(tables.products);
              tables.products.push(...products.map(product => ({ ...product, id: uid(), branch_id: added.id, active: true })));
            }
          } else Object.assign(tables[table].find(row => row.id === p.p_id), row);
        }
        return null;
      }
      if (["admin_set_user_status", "admin_update_profile", "admin_update_profile_with_sales_code", "admin_transfer_user"].includes(name)) {
        requireRole("admin");
        const person = tables.profiles.find(row => row.id === p.p_user_id);
        if (!person) throw new Error("Demo user not found.");
        if (name === "admin_set_user_status") person.active = p.p_active;
        if (name === "admin_update_profile_with_sales_code") {
          const code = String(p.p_salesperson_code || "").trim() || null;
          if (code && !["ps", "ae"].includes(p.p_role)) throw new Error("Salesperson Code is for Product Specialists and Account Executives only.");
          if (code && tables.profiles.some(row => row.id !== person.id && row.dealer_id === person.dealer_id && row.salesperson_code === code)) throw new Error("This Salesperson Code is already assigned to another account in your company.");
          person.salesperson_code = code;
        }
        if (["admin_update_profile", "admin_update_profile_with_sales_code"].includes(name)) Object.assign(person, { full_name: p.p_full_name, assigned_brand: p.p_assigned_brand });
        if (name === "admin_transfer_user") {
          Object.assign(person, { district_id: p.p_district_id, branch_id: p.p_branch_id });
          if (person.role === "manager") tables.manager_branches = tables.manager_branches.filter(row => row.manager_id !== person.id).concat([{ manager_id: person.id, branch_id: p.p_branch_id }]);
        }
        return null;
      }
      throw new Error(`"${name}" is not simulated in this demo. No live request was sent.`);
    }
    function transaction(action) {
      const before = copy(tables);
      try { const data = action(); persist(); return { data, error: null }; }
      catch (error) {
        tables = before;
        actor = tables.profiles.find(row => row.id === actor.id) || actor;
        return { data: null, error: { message: error.message } };
      }
    }
    const client = {
      from(table) {
        return new Query(query => {
          if (!query.write) return { data: visible(table), error: null };
          return transaction(() => {
            requireRole("manager", "district_manager", "admin");
            if (!["monthly_targets", "brand_targets", "payment_mode_targets"].includes(table)) throw new Error("Direct demo writes to this table are not supported.");
            if (query.write.kind === "upsert") {
              for (const row of query.write.rows) requireBranch(row.branch_id);
              upsert(table, query.write.rows, query.write.keys);
            } else {
              const allowed = new Set(visible(table));
              tables[table] = tables[table].filter(row => !(allowed.has(row) && query.filters.every(filter => filter(row))));
            }
            return null;
          });
        });
      },
      rpc(name, params = {}) {
        const read = ["brand_branch_sales", "export_brand_branch_sales", "export_brand_branch_sales_v2", "brand_sales_contribution", "get_ps_dashboard", "inventory_catalog", "inventory_destinations", "inventory_sales_serials"].includes(name);
        return new Query(() => read ? { data: rpc(name, params), error: null } : transaction(() => rpc(name, params)));
      },
      functions: { async invoke(name, { body }) {
        if (name !== "admin-create-user") return { data: null, error: { message: "Email and server services are disabled in demo mode." } };
        return transaction(() => {
          requireRole("admin");
          if (body.action) {
            const person = tables.profiles.find(p => p.id === body.user_id);
            if (!person) throw new Error("Demo user not found.");
            if (body.action === "reset_password") return { temporary_password: "DemoOnly-NotALogin" };
            if (body.action === "delete_user") {
              if (tables.sales.some(s => s.ps_id === person.id)) throw new Error("This user has sales. Disable instead.");
              if (tables.inventory_events.some(row => row.actor_id === person.id) || tables.inventory_snapshots.some(row => row.imported_by === person.id) ||
                  tables.inventory_transfers.some(row => row.dispatched_by === person.id || row.resolved_by === person.id)) throw new Error("This user has inventory history. Disable instead.");
              tables.profiles = tables.profiles.filter(p => p.id !== person.id);
              tables.manager_branches = tables.manager_branches.filter(row => row.manager_id !== person.id);
              tables.inventory_branch_users = tables.inventory_branch_users.filter(row => row.user_id !== person.id);
            } else if (body.action === "update_contact") Object.assign(person, { login_id: body.login, email: body.contact_email });
            else throw new Error("This demo account action is not supported.");
          } else {
            const code = String(body.salesperson_code || "").trim() || null;
            const testAccount = ["ps", "ae"].includes(body.role) && body.test_account === true;
            if (["ps", "ae"].includes(body.role) && !code && !testAccount) throw new Error("Salesperson Code is required for a Product Specialist or Account Executive unless marked as a test account.");
            const login = ["ps", "ae"].includes(body.role) && code ? code : body.login || body.email;
            if (!login) throw new Error("Enter a login ID or email address.");
            if (code && !["ps", "ae"].includes(body.role)) throw new Error("Salesperson Code is for Product Specialists and Account Executives only.");
            if (code && tables.profiles.some(p => p.dealer_id === actor.dealer_id && p.salesperson_code === code)) throw new Error("This Salesperson Code is already assigned to another account in your company.");
            if (tables.profiles.some(p => norm(p.login_id) === norm(login))) throw new Error("Demo login ID already exists.");
            const person = insert("profiles", { dealer_id: actor.dealer_id, role: body.role, full_name: body.full_name,
              district_id: body.district_id, branch_id: body.branch_id || null, assigned_brand: body.brand || null,
              salesperson_code: code,
              test_account: testAccount,
              active: true, login_id: login, email: body.email || null });
            if (person.role === "manager") tables.manager_branches.push({ manager_id: person.id, branch_id: person.branch_id });
            if (Inventory.roles.includes(person.role)) {
              person.branch_id = null; person.district_id = null;
              Inventory.execute("assign_inventory_branches", { p_user: person.id, p_branches: body.branch_ids }, { tables, actor, branchIds: inventoryBranchIds, uid, now, today });
            }
          }
          return { temporary_password: "DemoOnly-NotALogin", email_status: "demo_only" };
        });
      } },
      auth: {
        async updateUser() { return { error: { message: "Demo accounts have no real passwords. No password was changed." } }; },
        async signOut() { return { error: null }; },
      },
    };
    return {
      client,
      get catalogLabel() { return savedLabel; },
      get scenario() { return scenario; },
      setScenario(value) {
        const previous = scenario;
        const result = transaction(() => { applyScenario(value); return null; });
        if (result.error) { scenario = previous; throw new Error(result.error.message); }
      },
      get profile() { return copy(actor); },
      get session() { return { user: { id: actor.id, email: "demo@example.invalid" } }; },
      setRole(role) {
        if (!roles.includes(role)) throw new Error("Unknown demo role.");
        const person = tables.profiles.find(p => p.role === role && p.active);
        if (!person) throw new Error("No active demo account for this role. Reset the demo to restore sample accounts.");
        actor = person;
      },
      reset() { storage.removeItem(STATE_KEY); },
    };
  }

  const api = { create, catalogOnly, demoCatalog, sampleCatalog, philippineDate, STATE_KEY, CATALOG_KEY };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BranchlineDemo = api;
})(typeof window !== "undefined" ? window : globalThis);
