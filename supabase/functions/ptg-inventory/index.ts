import { createClient } from "npm:@supabase/supabase-js@2";

const ptgAuthUrl = "https://agknxlowackphvwyvxge.supabase.co/functions/v1/ptg-auth";
const ptgOrigin = "https://kzamora19.github.io";
const linkedBranches = ["CAU", "ILA", "STG", "TUG"];
const macsbeLocationCodes = new Map<string, string>([
  ["AGUSO WAREHOUSE", "AGUSO"],
  ["BULAON WAREHOUSE", "BULAO"],
  ["CARAVAN_CAB", "CARCB"],
  ["CARAVAN_DAU", "CARDA"],
  ["CARAVAN_DEL", "CARDE"],
  ["CARAVAN_GMB", "CARGM"],
  ["CARAVAN_MGL", "CARMG"],
  ["CARAVAN_MNL", "CARML"],
  ["CARAVAN_SMB", "CARSM"],
  ["CARAVAN_SNF", "CARSF"],
  ["CARAVAN_UR2", "CARU2"],
  ["CAUAYAN WAREHOUSE", "CAUWH"],
  ["CENTRAL WAREHOUSE", "CENTR"],
  ["CORPORATE", "CORP"],
  ["DAU WAREHOUSE", "DAUWH"],
  ["DISPLAY/TARLAC MAIN", "DISPL"],
  ["FOR FIXED ASSETS", "FORFA"],
  ["FURNITURE SERVICE", "FURSE"],
  ["KPEPE NE WAREHOUSE", "KAPTN"],
  ["MEGASAVER ANGELES 2", "AC2"],
  ["MEGASAVER ANGELES HENSON", "AC3"],
  ["MEGASAVER ANGELES -SUPER 8", "SUP8"],
  ["MEGASAVER BAGUIO", "BAG"],
  ["MEGASAVER BALANGA", "BLN"],
  ["MEGASAVER BALIUAG HIGHWAY", "BHW"],
  ["MEGASAVER BAYAMBANG", "BAY"],
  ["MEGASAVER CABANATUAN CITY", "CABCT"],
  ["MEGASAVER CAMILING", "SMCA"],
  ["MEGASAVER CAPAS", "SMCAP"],
  ["MEGASAVER CAUAYAN", "CAU"],
  ["MEGASAVER CONCEPCION", "SMC"],
  ["MEGASAVER DAU", "DAU"],
  ["MEGASAVER F. TAÑEDO", "TND"],
  ["MEGASAVER GAPAN", "SMG"],
  ["MEGASAVER GUAGUA", "GUA"],
  ["MEGASAVER GUIMBA", "GMB"],
  ["MEGASAVER ILAGAN (D.ALPHA)", "ILA"],
  ["MEGASAVER LA UNION", "LAU"],
  ["MEGASAVER LUISITA", "LUI"],
  ["MEGASAVER MAGALANG", "MGL"],
  ["MEGASAVER MANILA", "MNL"],
  ["MEGASAVER OLONGAPO CITY", "OLO"],
  ["MEGASAVER PANIQUI APPLIANCE", "SMPA"],
  ["MEGASAVER PANIQUI PRIME", "PPR"],
  ["MEGASAVER SAN JOSE CITY", "SMJ"],
  ["MEGASAVER SAN JOSE DEL MONTE", "DEL"],
  ["MEGASAVER SAN MIGUEL BULACAN", "SMB"],
  ["MEGASAVER SAN PABLO", "SNP"],
  ["MEGASAVER SANTIAGO", "STG"],
  ["MEGASAVER SINDALAN", "SIN"],
  ["MEGASAVER SN FERNANDO DOWNTOWN", "SND"],
  ["MEGASAVER SN. FERNANDO", "SNFDO"],
  ["MEGASAVER STA. MARIA", "STB"],
  ["MEGASAVER TALAVERA", "SMTAL"],
  ["MEGASAVER TUGUEGARAO", "TUG"],
  ["MEGASAVER URDANETA", "URD"],
  ["MEGASAVER URDANETA 2", "UR2"],
  ["MEGASAVER VALENZUELA", "VALEN"],
  ["MEGASAVER VIGAN", "VIG"],
  ["OLONGAPO WAREHOUSE", "OLOWH"],
  ["PASIG WAREHOUSE", "PASWH"],
  ["RESORTS_MANILA", "RWMNL"],
  ["SERVICE", "SERV"],
  ["TECHZONE SERVICE", "CS"],
  ["TUGUEGARAO WAREHOUSE", "TUGWH"],
  ["VILLA GLORIA WAREHOUSE", "VILLA"],
]);
const sales = createClient(Deno.env.get("SUPABASE_URL")!,
  (Deno.env.get("SUPABASE_SECRET_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))!,
  { auth: { persistSession: false, autoRefreshToken: false } });

function reply(status: number, body: Record<string, unknown>) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

Deno.serve(async request => {
  if (request.method !== "POST") return reply(405, { message: "POST required." });
  const authorization = request.headers.get("authorization") ?? "";
  const sessionId = request.headers.get("x-ptg-session-id") ?? "";
  const ptgKey = request.headers.get("x-ptg-public-key") ?? "";
  if (!authorization.startsWith("Bearer ") || !sessionId || !ptgKey) {
    return reply(401, { message: "Sign in to PTG to view stock." });
  }
  try {
    const verified = await fetch(ptgAuthUrl, {
      method: "POST",
      headers: { authorization, apikey: ptgKey, "x-ptg-session-id": sessionId,
        "content-type": "application/json", origin: ptgOrigin },
      body: JSON.stringify({ action: "session" }),
      signal: AbortSignal.timeout(10000),
    });
    if (!verified.ok) return reply(verified.status >= 500 ? 502 : 401, { message: "Could not verify the PTG session." });
    const { ok, account } = await verified.json();
    if (!ok || !account || account.mustChangePassword ||
      !["SYSTEM_ADMIN", "BRANCH_ADMIN", "BRANCH_USER"].includes(account.role)) {
      return reply(403, { message: "This PTG account cannot view stock." });
    }
    const { mode, barcode: input, branch_code: branchCode } = await request.json();
    const isStockLookup = mode === "stock" || mode === "codes";
    const codes = (isStockLookup || account.role === "SYSTEM_ADMIN") ? linkedBranches
      : linkedBranches.filter(code => code === account.branchCode);
    if (!codes.length) return reply(404, { message: "Sales Tracker inventory is unavailable for this branch." });
    const { data: branches, error: branchError } = await sales.from("branches")
      .select("id,code,name,dealer_id").in("code", codes);
    if (branchError || !branches?.length || new Set(branches.map(branch => branch.code)).size !== branches.length) {
      return reply(502, { message: "Could not identify the linked Sales Tracker branches." });
    }
    const ids = branches.map(branch => branch.id);
    const scope = branches.length === 1 ? branches[0].name : "All linked branches";
    if (mode === "codes") {
      // Match the product details lookup: use all locations in the verified
      // dealer's MACSBE reference report when present, not branch-only stock.
      const dealerIds = new Set(branches.map(branch => branch.dealer_id));
      if (dealerIds.size !== 1 || !branches[0].dealer_id) {
        return reply(502, { message: "Could not verify the dealer inventory scope." });
      }
      const dealerId = branches[0].dealer_id;
      const { data: reports, error: reportError } = await sales.from("ptg_location_quantity_reports")
        .select("location_name").eq("dealer_id", dealerId).limit(1);
      if (reportError && reportError.code !== "42P01" && reportError.code !== "PGRST205") throw reportError;
      const barcodes = new Set<string>();
      if (reports?.length) {
        for (let first = 0; ; first += 1000) {
          const { data, error } = await sales.from("ptg_location_quantities").select("barcode")
            .eq("dealer_id", dealerId).gt("quantity", 0)
            .order("barcode").order("location_name").range(first, first + 999);
          if (error) throw error;
          for (const row of data) barcodes.add(row.barcode);
          if (data.length < 1000) break;
        }
        return reply(200, { ok: true, barcodes: [...barcodes], scope: "MACSBE quantity snapshots" });
      }
      // Preserve the existing stock-details fallback when no reference report
      // has been imported. This fallback is also across all linked branches.
      for (let first = 0; ; first += 1000) {
        const { data, error } = await sales.from("inventory_stock").select("barcode,branch_id")
          .in("branch_id", ids).gt("quantity", 0).order("branch_id").order("barcode").range(first, first + 999);
        if (error) throw error;
        for (const row of data) barcodes.add(row.barcode);
        if (data.length < 1000) break;
      }
      return reply(200, { ok: true, barcodes: [...barcodes], scope });
    }
    const barcode = String(input ?? "").trim().toUpperCase();
    if (!["stock", "serials", "insights"].includes(mode) || !/^[A-Z0-9-]{1,64}$/.test(barcode)) {
      return reply(400, { message: "Choose a product barcode." });
    }
    const canonical = /^\d{1,7}$/.test(barcode) ? barcode.padStart(8, "0") : barcode;
    if (mode === "stock") {
      const dealerIds = new Set(branches.map(branch => branch.dealer_id));
      if (dealerIds.size !== 1) return reply(502, { message: "Could not verify the dealer inventory scope." });
      const dealerId = branches[0].dealer_id;
      const { data: reports, error: reportError } = await sales.from("ptg_location_quantity_reports")
        .select("location_name,reported_at,complete").eq("dealer_id", dealerId);
      if (reportError && reportError.code !== "42P01" && reportError.code !== "PGRST205") throw reportError;
      if (reports?.length) {
        const { data: quantities, error: quantityError } = await sales.from("ptg_location_quantities")
          .select("location_name,quantity,reported_at").eq("dealer_id", dealerId).eq("barcode", canonical);
        if (quantityError) throw quantityError;
        const serialBranches = branches.filter(branch => account.role === "SYSTEM_ADMIN" || branch.code === account.branchCode);
        const serializedCodes = new Set<string>();
        if (serialBranches.length) {
          const { data, error } = await sales.from("inventory_stock").select("branch_id")
            .in("branch_id", serialBranches.map(branch => branch.id)).eq("barcode", canonical).eq("serialized", true);
          if (error) throw error;
          for (const branch of serialBranches) {
            if (data.some(row => row.branch_id === branch.id)) serializedCodes.add(branch.code);
          }
        }
        const stock = reports.map(report => {
          const row = quantities.find(item => item.location_name === report.location_name);
          const locationCode = macsbeLocationCodes.get(report.location_name) ?? null;
          const canViewSerials = account.role === "SYSTEM_ADMIN" ||
            (locationCode !== null && locationCode === account.branchCode && linkedBranches.includes(locationCode));
          return {
            code: locationCode ?? report.location_name,
            locationCode,
            name: report.location_name,
            quantity: row?.quantity ?? (report.complete ? 0 : null),
            reportedAt: row?.reported_at ?? (report.complete ? report.reported_at : null),
            serialized: locationCode !== null && serializedCodes.has(locationCode),
            canViewSerials,
          };
        }).sort((a, b) => a.name.localeCompare(b.name));
        return reply(200, { ok: true, scope: "MACSBE quantity snapshots", branches: stock,
          quantity: stock.reduce((sum, item) => sum + (item.quantity ?? 0), 0), serialized: serializedCodes.size > 0 });
      }
    }
    const { data: stock, error: stockError } = await sales.from("inventory_stock")
      .select("branch_id,quantity,serialized").in("branch_id", ids).eq("barcode", canonical);
    if (stockError) throw stockError;
    const quantity = stock.reduce((sum, row) => sum + row.quantity, 0);
    const serialized = stock.some(row => row.serialized);
    if (mode === "insights") {
      // Aggregated activity only: never return raw sale lines, customer identity,
      // payment data, PS information or any branch outside the verified PTG scope.
      if (Deno.env.get("PTG_SALES_INSIGHTS_ENABLED") !== "true")
        return reply(503, { message: "Product sales insights are not enabled." });
      // An absent inventory snapshot is not a zero-stock observation.
      // The user's PTG session already limits 'branches' to their authorized
      // scope; do not reveal any other branch's inventory coverage.
      const snapshotDates = await Promise.all(branches.map(async branch => {
        const { data, error } = await sales.from("inventory_snapshots")
          .select("reported_at").eq("branch_id", branch.id)
          .order("reported_at", { ascending: false }).limit(1);
        if (error) throw error;
        return data?.[0]?.reported_at ?? null;
      }));
      const trackedBranches = snapshotDates.filter(Boolean).length;
      const stockCoverage = {
        trackedBranches,
        linkedBranches: branches.length,
        complete: trackedBranches === branches.length,
        latestReportedOn: snapshotDates.filter(Boolean).sort().at(-1)?.slice(0, 10) ?? null,
      };
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit",
      }).formatToParts(new Date());
      const datePart = (type: string) => parts.find(part => part.type === type)?.value ?? "";
      const today = datePart("year") + "-" + datePart("month") + "-" + datePart("day");
      const sinceDate = new Date(today + "T00:00:00Z");
      sinceDate.setUTCDate(sinceDate.getUTCDate() - 29);
      const from = sinceDate.toISOString().slice(0, 10);
      let units = 0, latestDate = "", rows = 0;
      const transactions = new Set<string>();
      // A single product can appear more than once in an invoice. Paginate
      // over unique sale-line IDs and count each invoice only once.
      for (let start = 0; start <= 5000; start += 500) {
        const { data, error } = await sales.from("sale_lines")
          .select("id,sale_id,quantity,sales!inner(sold_on)")
          .in("branch_id", ids).eq("barcode", canonical)
          .gte("sales.sold_on", from).lte("sales.sold_on", today)
          .order("id", { ascending: true }).range(start, start + 499);
        if (error) throw error;
        const matches = data ?? [];
        if (start === 5000 && matches.length) return reply(503, {
          message: "This product has too many sales lines to summarize safely. Use Sales Tracker for its full report.",
        });
        for (const line of matches) {
          const quantity = Number(line.quantity);
          if (Number.isFinite(quantity)) units += quantity;
          if (line.sale_id) transactions.add(line.sale_id);
          const joined = line.sales as { sold_on?: string } | { sold_on?: string }[] | null;
          const soldOn = String((Array.isArray(joined) ? joined[0] : joined)?.sold_on || "").slice(0, 10);
          if (soldOn > latestDate) latestDate = soldOn;
        }
        rows += matches.length;
        if (matches.length < 500) break;
      }
      return reply(200, {
        ok: true, scope, barcode: canonical, quantity, serialized, stockCoverage,
        recent: { from, to: today, units, transactions: transactions.size,
          lastSaleDate: latestDate || null },
        source: "Branchline Sales Tracker", aggregated: true,
      });
    }
    const branchStock = branches.map(branch => {
      const row = stock.find(item => item.branch_id === branch.id);
      return { code: branch.code, locationCode: branch.code, name: branch.name, quantity: row?.quantity ?? null, serialized: row?.serialized ?? false, canViewSerials: account.role === "SYSTEM_ADMIN" || branch.code === account.branchCode };
    }).sort((a, b) => a.name.localeCompare(b.name));
    if (mode === "stock") return reply(200, { ok: true, quantity, serialized, scope, branches: branchStock });
    let selectedBranch = branches.find(branch => branch.code === branchCode);
    if (branchCode !== undefined && !selectedBranch && account.role === "SYSTEM_ADMIN") {
      const dealerIds = new Set(branches.map(branch => branch.dealer_id));
      if (dealerIds.size !== 1) return reply(502, { message: "Could not verify the dealer inventory scope." });
      const dealerId = branches[0].dealer_id;
      const knownLocation = [...macsbeLocationCodes.values()].includes(branchCode);
      if (knownLocation) {
        const { data, error } = await sales.from("branches").select("id,code,name,dealer_id")
          .eq("dealer_id", dealerId).eq("code", branchCode).maybeSingle();
        if (error) throw error;
        selectedBranch = data ?? undefined;
      } else {
        const { data, error } = await sales.from("ptg_location_quantity_reports").select("location_name")
          .eq("dealer_id", dealerId).eq("location_name", branchCode).maybeSingle();
        if (error) throw error;
        if (!data) return reply(403, { message: "Inventory for this location is outside your PTG access." });
      }
      if (!selectedBranch) return reply(200, { ok: true, quantity: 0, serialized: false, scope, serials: [] });
    }
    if (branchCode !== undefined && !selectedBranch) {
      return reply(403, { message: "Inventory for this branch is outside your PTG access." });
    }
    const serials = [];
    const serializedIds = account.role === "SYSTEM_ADMIN" && selectedBranch ? [selectedBranch.id]
      : stock.filter(row => row.serialized && (!selectedBranch || row.branch_id === selectedBranch.id)).map(row => row.branch_id);
    if (!serializedIds.length) return reply(200, { ok: true, quantity, serialized, scope, serials: [] });
    for (let first = 0; ; first += 1000) {
      const { data, error } = await sales.from("inventory_serials").select("branch_id,serial,received_on")
        .in("branch_id", serializedIds).eq("barcode", canonical).eq("status", "available")
        .order("received_on", { ascending: true, nullsFirst: false }).order("branch_id").order("serial").range(first, first + 999);
      if (error) throw error;
      serials.push(...data.map(row => ({ serial: row.serial, receivedOn: row.received_on,
        branch: selectedBranch?.name ?? branches.find(branch => branch.id === row.branch_id)?.name })));
      if (data.length < 1000) break;
    }
    return reply(200, { ok: true, quantity, serialized, scope, serials });
  } catch {
    return reply(502, { message: "Sales Tracker inventory could not be loaded." });
  }
});
