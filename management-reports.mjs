// Read-only aggregated management reporting. Never include customer identifiers.
const utcDay = value => {
  const d = new Date(String(value || "") + "T12:00:00Z");
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : d;
};
const iso = d => d.toISOString().slice(0, 10);
const monthEnd = month => iso(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0, 12)));

export function managementRange(kind, { month, day, today }) {
  if (!["daily", "weekly", "monthly", "ytd"].includes(kind)) throw new Error("Unsupported report period.");
  if (!utcDay(today)) throw new Error("Invalid reporting cutoff date.");
  const baseMonth = month || today.slice(0, 7);
  if (!utcDay(baseMonth + "-01")) throw new Error("Invalid report month.");
  if (baseMonth > today.slice(0, 7)) throw new Error("Choose a report month with elapsed dates.");
  const endMonth = monthEnd(baseMonth);
  if (day && !utcDay(day)) throw new Error("Invalid report date.");
  const cutoff = endMonth < today ? endMonth : today;
  const anchor = day?.slice(0, 7) === baseMonth && day < cutoff ? day : cutoff;
  if (kind === "daily") return { kind, from: anchor, to: anchor, label: "Daily · " + anchor };
  if (kind === "weekly") {
    const d = utcDay(anchor), weekday = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - weekday);
    const from = iso(d);
    d.setUTCDate(d.getUTCDate() + 6);
    const endOfWeek = iso(d);
    const to = endOfWeek < today ? endOfWeek : today;
    return { kind, from, to, label: "Weekly · " + from + " to " + to };
  }
  const from = kind === "monthly" ? baseMonth + "-01" : baseMonth.slice(0, 4) + "-01-01";
  return { kind, from, to: anchor, label: (kind === "monthly" ? "Monthly" : "Year to date") + " · " + from + " to " + anchor };
}

// Previous fully elapsed calendar period; Philippine-local cutoff is supplied by caller.
// This is independent of the dashboard month/day selection.
export function completedReportAnchor(kind,today){
 if(!["daily","weekly","monthly","ytd"].includes(kind)||!utcDay(today))throw Error("Invalid completed report period.");
 const d=utcDay(today);
 if(kind==="weekly"){const mondayOffset=(d.getUTCDay()+6)%7;d.setUTCDate(d.getUTCDate()-mondayOffset-1);}
 else if(kind==="monthly"){d.setUTCDate(0);}
 else {d.setUTCDate(d.getUTCDate()-1);}
 if(kind==="ytd"&&iso(d).slice(0,4)!==today.slice(0,4))return null;
 const day=iso(d);
 return {month:day.slice(0,7),day,today};
}

function sortedRows(groups, headings) {
  return [headings, ...[...groups.values()]
    .sort((a, b) => b.amount - a.amount || String(a.label).localeCompare(String(b.label)))
    .map(item => [item.label, item.transactions.size, item.amount])];
}

export function buildManagementReport({
  kind, month, day, today, branches = [], profiles = [], sales = [],
  branchIds, isTestSale, linesForSale, amountForLine, basis = "Selling-price basis",
}) {
  const range = managementRange(kind, { month, day, today });
  const ids = branchIds instanceof Set ? branchIds : new Set(branches.map(row => row.id));
  const names = new Map(branches.map(branch => [branch.id, branch.name]));
  const people = new Map(profiles.map(profile => [profile.id, profile]));
  const byBranch = new Map(), byBrand = new Map(), byCategory = new Map(), byPs = new Map(), byAe = new Map(), byDate = new Map();
  const update = (map, key, label, amount, transactionId) => {
    if (!map.has(key)) map.set(key, { label, amount: 0, transactions: new Set() });
    const row = map.get(key); row.amount += amount; row.transactions.add(transactionId);
  };
  let transactions = 0, net = 0, noDetail = 0, invalidAmounts=0;
  const amount = line => {const raw=amountForLine(line);return raw==null||raw===""||!Number.isFinite(Number(raw))?null:Number(raw);};
  for (const sale of sales) {
    const date = String(sale.sold_on || "").slice(0, 10);
    if (!utcDay(date) || date < range.from || date > range.to || !ids.has(sale.branch_id) || isTestSale(sale)) continue;
    const lines = linesForSale(sale.id) || [];
    if (!lines.length) noDetail += 1;
    const values = lines.map(line=>({line,value:amount(line)}));
    const total = values.reduce((sum, row) => {
      if(row.value===null){invalidAmounts++;return sum;}
      return sum+row.value;
    },0);
    transactions += 1; net += total;
    const branchName = names.get(sale.branch_id) || "Unavailable branch";
    update(byBranch, sale.branch_id, branchName, total, sale.id);
    update(byDate, date, date, total, sale.id);
    for (const {line,value} of values) {
      if(value===null)continue;
      const brand=String(line.brand||"Unbranded").trim()||"Unbranded";
      const category=String(line.category||"Unclassified").trim()||"Unclassified";
      update(byBrand,brand,brand,value,sale.id);
      update(byCategory,category,category,value,sale.id);
    }
    const ps = people.get(sale.ps_id);
    if (ps?.role === "ps" && ps.active !== false && ps.branch_id === sale.branch_id
        && !/^\s*test([^a-z]|$)/i.test(ps.full_name || "") && !/^\s*test([^a-z]|$)/i.test(ps.login_id || "")) {
      update(byPs, ps.id, String(ps.full_name || "Staff member") + " · " + branchName, total, sale.id);
    } else if(ps?.role==="ae"&&ps.active!==false&&!/^\s*test([^a-z]|$)/i.test(ps.full_name||"")&&!/^\s*test([^a-z]|$)/i.test(ps.login_id||"")) {
      update(byAe,ps.id,String(ps.full_name||"Account Executive"),total,sale.id);
    }
  }
  const scopeNames = branches.filter(branch => ids.has(branch.id)).map(branch => branch.name).sort();
  const scopeLabel = scopeNames.length === 1 ? scopeNames[0] : scopeNames.length + " authorized branches";
  const formatCurrency = value => Number(value.toFixed(2));
  const round = sheet => ({ ...sheet, rows: sheet.rows.map((row, i) =>
    i === 0 ? row : row.map((v, j) => typeof v === "number" && j === row.length - 1 ? formatCurrency(v) : v)) });
  const sheets = [
    { name: "Report information", rows: [
      ["Field", "Value"], ["Report", range.label], ["Branch scope", scopeLabel],
      ["Sales basis", basis], ["Generated", today], ["Invoices without line details", noDetail], ["Line amounts unavailable (excluded)",invalidAmounts], ["Source", "Recorded sales visible to this account; test records excluded"],
      ["Notice", "Recorded detail only. Missing or invalid line amounts are not estimated; totals may be partial. Historical monitoring summaries are not included."],
    ] },
    { name: "KPI summary", rows: [
      ["Metric", "Value"], ["Net sales", formatCurrency(net)], ["Transactions", transactions],
      ["Net sales per recorded transaction", transactions ? formatCurrency(net / transactions) : "Unavailable"],
      ["PS with recorded sales", byPs.size], ["AE with recorded sales",byAe.size],
    ] },
    round({ name: "By branch", rows: sortedRows(byBranch, ["Branch", "Transactions", "Net sales"]) }),
    round({ name: "By brand", rows: sortedRows(byBrand, ["Brand", "Transactions", "Net sales"]) }),
    round({ name: "By PS", rows: sortedRows(byPs, ["Product Specialist and branch", "Transactions", "Net sales"]) }),
    ...(byAe.size?[round({name:"By AE",rows:sortedRows(byAe,["Account Executive","Transactions","Net sales"])})]:[]),
    ...(byCategory.size?[round({name:"By category",rows:sortedRows(byCategory,["Category","Transactions","Net sales"])})]:[]),
    round({ name: "Daily totals", rows: [...sortedRows(byDate, ["Date", "Transactions", "Net sales"]).slice(0, 1),
      ...[...byDate.values()].sort((a, b) => a.label.localeCompare(b.label)).map(row =>
        [row.label, row.transactions.size, formatCurrency(row.amount)])] }),
  ];
  const top = map => [...map.values()]
    .sort((a, b) => b.amount - a.amount || String(a.label).localeCompare(String(b.label)))
    .slice(0, 5).map(row => ({ label: row.label, amount: formatCurrency(row.amount) }));
  const charts = [
    { title: "Top branches by recorded sales", rows: top(byBranch) },
    { title: "Top brands by recorded sales", rows: top(byBrand) },
  ];
  return { range, transactions, net: formatCurrency(net), sheets, charts };
}
