/* Pure calculation helpers for the Analytics page. No DOM, no network: unit-tested in analytics.test.js.
   Dates are ISO "YYYY-MM-DD" strings handled in UTC so results never depend on the viewer's time zone. */
(function (root) {
  "use strict";

  const DAY_MS = 86400000;
  const pad = number => String(number).padStart(2, "0");
  const toMs = iso => {
    const [year, month, day] = String(iso).slice(0, 10).split("-").map(Number);
    return Date.UTC(year, month - 1, day);
  };
  const fromMs = ms => {
    const date = new Date(ms);
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  };

  const RULES = {
    all: { label: "Every day", weekdays: [0, 1, 2, 3, 4, 5, 6] },
    weekdays: { label: "Weekdays (Monday to Thursday)", weekdays: [1, 2, 3, 4] },
    weekends: { label: "Weekends (Friday to Sunday)", weekdays: [5, 6, 0] },
  };

  function addDays(iso, days) {
    return fromMs(toMs(iso) + days * DAY_MS);
  }

  function weekday(iso) {
    return new Date(toMs(iso)).getUTCDay();
  }

  function daysInMonth(month) {
    const [year, number] = month.split("-").map(Number);
    return new Date(Date.UTC(year, number, 0)).getUTCDate();
  }

  const monthStart = month => `${month}-01`;
  const monthEnd = month => `${month}-${pad(daysInMonth(month))}`;

  function shiftMonth(month, delta) {
    const [year, number] = month.split("-").map(Number);
    const date = new Date(Date.UTC(year, number - 1 + delta, 1));
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}`;
  }

  // Monday is the first day of the week.
  function weekStart(iso) {
    const day = weekday(iso);
    return addDays(iso, -(day === 0 ? 6 : day - 1));
  }

  // The same day of the previous month, clamped (Mar 31 -> Feb 28/29).
  function sameDayPriorMonth(iso) {
    const prior = shiftMonth(iso.slice(0, 7), -1);
    return `${prior}-${pad(Math.min(Number(iso.slice(8, 10)), daysInMonth(prior)))}`;
  }

  // The same calendar day of the previous year, clamped (Feb 29 -> Feb 28).
  function sameDayPriorYear(iso) {
    const year = Number(iso.slice(0, 4)) - 1;
    const month = `${year}-${iso.slice(5, 7)}`;
    return `${month}-${pad(Math.min(Number(iso.slice(8, 10)), daysInMonth(month)))}`;
  }

  // null means "no comparison possible" (nothing to compare against), never 0% or infinity.
  function growth(current, previous) {
    const now = Number(current);
    const before = Number(previous);
    if (!Number.isFinite(now) || !Number.isFinite(before) || before <= 0) return null;
    return (now - before) / before;
  }

  function sumDaily(daily, from, to) {
    let total = 0;
    for (const date of Object.keys(daily)) {
      if (date >= from && date <= to) total += daily[date];
    }
    return total;
  }

  function dailyTotals(rows) {
    const daily = {};
    rows.forEach(row => {
      const date = String(row.date).slice(0, 10);
      daily[date] = (daily[date] || 0) + Number(row.amount || 0);
    });
    return daily;
  }

  // Accepts comma, space or newline separated dates; reports entries that are not real calendar dates.
  function parseHolidays(text) {
    const dates = [];
    const invalid = [];
    String(text || "").split(/[\s,;]+/).filter(Boolean).forEach(token => {
      const valid = /^\d{4}-\d{2}-\d{2}$/.test(token) && fromMs(toMs(token)) === token;
      if (valid) {
        if (!dates.includes(token)) dates.push(token);
      } else {
        invalid.push(token);
      }
    });
    return { dates, invalid };
  }

  function makeRules(basis, holidayDates, branchClosures = []) {
    const preset = RULES[basis] || RULES.all;
    return { weekdays: preset.weekdays, holidays: holidayDates || [], branchClosures };
  }

  function calendarOccursOn(event, date) {
    return event.starts_on <= date && event.ends_on >= date
      && (!event.weekdays?.length || event.weekdays.includes(weekday(date)));
  }

  function calendarOccursBetween(event, from, to) {
    const start = event.starts_on > from ? event.starts_on : from;
    const end = event.ends_on < to ? event.ends_on : to;
    for (let day = 0; day < 7 && addDays(start, day) <= end; day += 1) {
      if (calendarOccursOn(event, addDays(start, day))) return true;
    }
    return false;
  }

  function sellingDayWeight(iso, rules) {
    if (!rules.weekdays.includes(weekday(iso)) || rules.holidays.includes(iso)) return 0;
    const groups = rules.branchClosures || [];
    return groups.length ? groups.filter(ranges => !ranges.some(row => calendarOccursOn(row, iso))).length / groups.length : 1;
  }

  function isSellingDay(iso, rules) {
    return sellingDayWeight(iso, rules) > 0;
  }

  function countSellingDays(from, to, rules) {
    if (!from || !to || to < from) return 0;
    let count = 0;
    for (let ms = toMs(from); ms <= toMs(to); ms += DAY_MS) {
      count += sellingDayWeight(fromMs(ms), rules);
    }
    return count;
  }

  /* Pace-based projection: average daily sales on the selling days that have finished,
     applied to the selling days still to come. Today's partial sales count as actual but today
     is not used to compute the rate. The result is a forecast and is always labelled as one. */
  function forecastMonth({ month, refDate, daily, rules, partialDay = false, minDays = 5 }) {
    const start = monthStart(month);
    const end = monthEnd(month);
    const totalDays = countSellingDays(start, end, rules);
    if (!refDate || refDate < start) {
      return { status: "not-started", value: null, rate: null, totalDays, elapsedDays: 0, remainingDays: totalDays, paceDays: totalDays };
    }
    const actual = sumDaily(daily, start, refDate > end ? end : refDate);
    if (refDate >= end) {
      return { status: "final", value: actual, rate: totalDays ? actual / totalDays : 0, totalDays, elapsedDays: totalDays, remainingDays: 0, paceDays: 0 };
    }
    const rateThrough = partialDay ? addDays(refDate, -1) : refDate;
    const elapsedDays = countSellingDays(start, rateThrough, rules);
    const remainingDays = countSellingDays(addDays(refDate, 1), end, rules);
    const paceDays = remainingDays + (partialDay ? sellingDayWeight(refDate, rules) : 0);
    if (!totalDays || elapsedDays < minDays) {
      return { status: "insufficient", value: null, rate: null, totalDays, elapsedDays, remainingDays, paceDays };
    }
    const rate = sumDaily(daily, start, rateThrough) / elapsedDays;
    return { status: "projected", value: actual + rate * remainingDays, rate, totalDays, elapsedDays, remainingDays, paceDays };
  }

  function requiredPace({ target, actual, paceDays }) {
    const goal = Number(target) || 0;
    if (goal <= 0) return { gap: null, perDay: null, met: false };
    const gap = Math.max(goal - actual, 0);
    return { gap, perDay: paceDays > 0 ? gap / paceDays : null, met: actual >= goal };
  }

  // Share of the month's selling days that should be done by now (used to flag "behind pace").
  function expectedFraction({ month, refDate, rules, partialDay = false }) {
    const total = countSellingDays(monthStart(month), monthEnd(month), rules);
    if (!refDate || !total) return null;
    const through = refDate >= monthEnd(month) ? monthEnd(month) : partialDay ? addDays(refDate, -1) : refDate;
    return countSellingDays(monthStart(month), through, rules) / total;
  }

  // Running totals for the chart: solid actuals up to refDate, then a separate forecast path.
  function cumulativeSeries({ month, refDate, daily, rules, rate }) {
    const start = monthStart(month);
    const days = daysInMonth(month);
    const actual = [];
    const forecast = [];
    let running = 0;
    for (let day = 1; day <= days; day += 1) {
      const date = `${month}-${pad(day)}`;
      if (refDate && date <= refDate) {
        running += daily[date] || 0;
        actual.push({ day, value: running });
        if (date === refDate) forecast.push({ day, value: running });
      } else if (refDate && rate != null) {
        running += rate * sellingDayWeight(date, rules);
        forecast.push({ day, value: running });
      }
    }
    return { actual, forecast, days, start };
  }

  function groupTrend(rows, keyOf, current, previous) {
    const groups = new Map();
    rows.forEach(row => {
      const date = String(row.date).slice(0, 10);
      const inCurrent = date >= current.from && date <= current.to;
      const inPrevious = date >= previous.from && date <= previous.to;
      if (!inCurrent && !inPrevious) return;
      const key = keyOf(row);
      if (!groups.has(key)) groups.set(key, { key, current: 0, previous: 0 });
      const group = groups.get(key);
      if (inCurrent) group.current += Number(row.amount || 0);
      if (inPrevious) group.previous += Number(row.amount || 0);
    });
    const list = [...groups.values()];
    const total = list.reduce((sum, item) => sum + item.current, 0);
    return list
      .map(item => ({ ...item, growth: growth(item.current, item.previous), share: total > 0 ? item.current / total : null }))
      .sort((a, b) => b.current - a.current || String(a.key).localeCompare(String(b.key)));
  }

  function achievement(actual, target) {
    return Number(target) > 0 ? actual / target : null;
  }

  // Best and weakest performers by target achievement; people without a target are left out, never ranked as 0%.
  function topAndBottom(entries, count = 3) {
    const ranked = entries
      .map(entry => ({ ...entry, achievement: achievement(entry.actual, entry.target) }))
      .filter(entry => entry.achievement !== null)
      .sort((a, b) => b.achievement - a.achievement || String(a.name).localeCompare(String(b.name)));
    const topCount = Math.min(count, Math.ceil(ranked.length / 2));
    const bottomCount = Math.min(count, Math.floor(ranked.length / 2));
    return {
      top: ranked.slice(0, topCount),
      bottom: ranked.slice(ranked.length - bottomCount).reverse(),
      ranked: ranked.length,
    };
  }

  const average = (total, count) => (count > 0 ? total / count : null);

  /* Walk-in traffic per branch per day. A whole-store count entered by a manager wins over the sum of the
     PS counts for that day; if none exists, the PS counts are summed. Conversion only uses days that have a
     count, so days with no data never dilute the rate. */
  function walkInSummary({ from, to, storeCounts = [], psCounts = [], transactions = [] }) {
    const inRange = date => date >= from && date <= to;
    const days = new Map();
    const slot = (branchId, date) => {
      const key = `${branchId}|${date}`;
      if (!days.has(key)) days.set(key, { branchId, date, store: null, ps: null });
      return days.get(key);
    };
    storeCounts.forEach(row => {
      const date = String(row.counted_on).slice(0, 10);
      if (inRange(date)) slot(row.branch_id, date).store = Number(row.visitors);
    });
    psCounts.forEach(row => {
      const date = String(row.counted_on).slice(0, 10);
      if (inRange(date)) {
        const entry = slot(row.branch_id, date);
        entry.ps = (entry.ps || 0) + Number(row.clients_assisted);
      }
    });
    let visitors = 0;
    let storeDays = 0;
    let psDays = 0;
    const counted = new Set();
    days.forEach((entry, key) => {
      if (entry.store !== null) { visitors += entry.store; storeDays += 1; counted.add(key); }
      else if (entry.ps !== null) { visitors += entry.ps; psDays += 1; counted.add(key); }
    });
    const matched = new Set(transactions
      .filter(item => counted.has(`${item.branchId}|${item.date}`))
      .map(item => item.id));
    const sales = matched.size;
    return {
      visitors,
      transactions: sales,
      conversion: visitors > 0 ? sales / visitors : null,
      storeDays,
      psDays,
      coveredDays: counted.size,
    };
  }

  /* Payment-mix: actual share per payment mode against the managers' targets.
     Per branch a mode target may be a share (percent of that branch's monthly target) and/or a peso amount.
     A peso amount wins; otherwise the share is turned into pesos using the branch target. */
  const UNSPECIFIED = "Unspecified";
  function comparisonPaymentMode(value) {
    const mode = String(value || "").trim();
    const key = mode.toLowerCase().replace(/[^a-z0-9]/g, "");
    const groups = {
      cash: "Store Operations", cod: "Store Operations", cashondelivery: "Store Operations", cashondeliverycod: "Store Operations", storeoperations: "Store Operations",
      debit: "Credit Card", debitcard: "Credit Card", credit: "Credit Card", creditcard: "Credit Card",
      nonstore: "Digital Payment", digital: "Digital Payment", digitalpayment: "Digital Payment",
      deferred: "Flexi Deals", flexi: "Flexi Deals", flexideals: "Flexi Deals",
      goldmine: "Gold Mine", techzone: "Techzone", subdealer: "Subdealer",
      corporate: "Corporate", corporateinstitutional: "Corporate", institutionalcorporate: "Corporate", homecredit: "Home Credit",
    };
    return groups[key] || mode || UNSPECIFIED;
  }
  function paymentMix({ sales = [], modes = [], targets = [], branchTargets = new Map(), tolerance = 2 }) {
    modes = [...new Set(modes.map(comparisonPaymentMode))];
    const groupedTargets = new Map();
    targets.forEach(item => {
      const mode = comparisonPaymentMode(item.mode);
      const key = `${item.branch_id}|${mode}`;
      const entry = groupedTargets.get(key) || { ...item, mode, amount: null, share_pct: null };
      const hasAmount = item.amount !== null && item.amount !== undefined && item.amount !== "";
      const hasShare = item.share_pct !== null && item.share_pct !== undefined && item.share_pct !== "";
      const base = Number(branchTargets.get(item.branch_id)) || 0;
      if (hasAmount || (hasShare && base > 0)) entry.amount = (entry.amount || 0) + (hasAmount ? Number(item.amount) : Number(item.share_pct) / 100 * base);
      if (hasShare) entry.share_pct = (entry.share_pct || 0) + Number(item.share_pct);
      groupedTargets.set(key, entry);
    });
    targets = [...groupedTargets.values()];
    const rows = new Map();
    const slot = mode => {
      if (!rows.has(mode)) rows.set(mode, { mode, sales: 0, transactions: 0, peso: null, base: 0, pctSum: 0, pctN: 0, hasShare: false });
      return rows.get(mode);
    };
    modes.forEach(slot);
    let total = 0;
    let totalTransactions = 0;
    sales.forEach(sale => {
      const entry = slot(comparisonPaymentMode(sale.mode));
      entry.sales += Number(sale.amount) || 0;
      entry.transactions += 1;
      total += Number(sale.amount) || 0;
      totalTransactions += 1;
    });
    targets.forEach(item => {
      const entry = slot(item.mode);
      const branchTarget = Number(branchTargets.get(item.branch_id)) || 0;
      const hasAmount = item.amount !== null && item.amount !== undefined && item.amount !== "";
      const hasShare = item.share_pct !== null && item.share_pct !== undefined && item.share_pct !== "";
      let peso = null;
      if (hasAmount) peso = Number(item.amount);
      else if (hasShare && branchTarget > 0) peso = (Number(item.share_pct) / 100) * branchTarget;
      if (peso !== null) entry.peso = (entry.peso || 0) + peso;
      if (branchTarget > 0) entry.base += branchTarget;
      if (hasShare) { entry.pctSum += Number(item.share_pct); entry.pctN += 1; entry.hasShare = true; }
    });
    const order = new Map(modes.map((mode, index) => [mode, index]));
    const list = [...rows.values()].map(entry => {
      let targetPct = null;
      if (entry.peso !== null && entry.base > 0) targetPct = (entry.peso / entry.base) * 100;
      else if (entry.pctN) targetPct = entry.pctSum / entry.pctN;
      const share = total > 0 ? (entry.sales / total) * 100 : null;
      let status = "none";
      if (targetPct !== null && share !== null) {
        const diff = share - targetPct;
        status = Math.abs(diff) <= tolerance ? "on" : diff > 0 ? "above" : "below";
      } else if (entry.peso !== null && entry.peso > 0) {
        const ratio = entry.sales / entry.peso;
        status = Math.abs(ratio - 1) <= tolerance / 100 ? "on" : ratio > 1 ? "above" : "below";
      }
      return {
        mode: entry.mode,
        sales: entry.sales,
        transactions: entry.transactions,
        share,
        targetPct,
        targetAmount: entry.peso,
        achievement: entry.peso > 0 ? entry.sales / entry.peso : null,
        status,
      };
    }).filter(entry => entry.sales > 0 || entry.transactions > 0 || entry.targetPct !== null || entry.targetAmount !== null)
      .sort((a, b) => (order.has(a.mode) ? order.get(a.mode) : 999) - (order.has(b.mode) ? order.get(b.mode) : 999) || b.sales - a.sales);
    return { rows: list, total, totalTransactions, hasTargets: list.some(entry => entry.targetPct !== null || entry.targetAmount !== null) };
  }

  /* Rule-based diagnosis. Every finding is derived from numbers passed in; causes are labelled as likely
     causes to verify on the floor, never as facts the data cannot prove. */
  function buildInsights(ctx) {
    const fmt = ctx.fmt || (value => String(Math.round(value)));
    const pct = (value, digits = 1) => `${(value * 100).toFixed(digits)}%`;
    const out = [];
    const add = item => out.push({ levelRank: { high: 0, medium: 1, low: 2, good: 3 }[item.level], ...item });
    const t = ctx.traffic || {};
    const perDay = (value, days) => (days > 0 ? value / days : null);
    const visitorsPerDay = perDay(t.visitors, t.coveredDays);
    const priorVisitorsPerDay = perDay(t.priorVisitors, t.priorCoveredDays);
    const trafficChange = growth(visitorsPerDay, priorVisitorsPerDay);
    const conversionDrop = t.conversion !== null && t.conversion !== undefined && t.priorConversion !== null && t.priorConversion !== undefined
      ? t.conversion - t.priorConversion : null;
    const ticketChange = growth(t.avgTicket, t.priorAvgTicket);
    const salesGrowth = ctx.mtd ? growth(ctx.mtd.sales, ctx.mtd.priorSales) : null;

    const drivers = [];
    if (trafficChange !== null && trafficChange <= -0.05) drivers.push({ key: "traffic", text: `walk-in traffic is down ${pct(-trafficChange)} per counted day (${Math.round(visitorsPerDay)} vs ${Math.round(priorVisitorsPerDay)})` });
    if (conversionDrop !== null && conversionDrop <= -0.01) drivers.push({ key: "conversion", text: `conversion fell ${(-conversionDrop * 100).toFixed(1)} points (${pct(t.conversion)} vs ${pct(t.priorConversion)})` });
    if (ticketChange !== null && ticketChange <= -0.05) drivers.push({ key: "ticket", text: `the average sale is down ${pct(-ticketChange)} (${fmt(t.avgTicket)} vs ${fmt(t.priorAvgTicket)})` });
    const dataGaps = [];
    if (!t.coveredDays) dataGaps.push("No walk-in counts are recorded this period, so traffic and conversion cannot be checked.");
    else if (ctx.elapsedDays && t.coveredDays < Math.ceil(ctx.elapsedDays * 0.5)) dataGaps.push(`Walk-ins are counted on only ${t.coveredDays} of ${ctx.elapsedDays} days, so conversion is a partial view.`);

    // 1. Target pace
    if (ctx.target > 0 && ctx.achievement !== null && ctx.expected !== null) {
      const gapPts = ctx.expected - ctx.achievement;
      const forecastShort = ctx.forecast && ctx.forecast.status === "projected" ? ctx.target - ctx.forecast.value : null;
      if (gapPts > 0.05) {
        const causes = drivers.length
          ? drivers.map(d => `Compared with the prior period, ${d.text}.`)
          : [t.coveredDays ? "Traffic, conversion and average sale are all steady against the prior period, so the shortfall looks like a volume or target-setting gap rather than one broken step." : "The cause cannot be pinned down without walk-in counts; sales volume is simply behind the target pace."];
        if (salesGrowth !== null && salesGrowth < 0) causes.push(`Month-to-date sales are ${pct(-salesGrowth)} below the same days last month.`);
        add({
          id: "pace", level: gapPts > 0.15 ? "high" : "medium", area: "Target pace",
          title: `Behind target pace by ${(gapPts * 100).toFixed(1)} points`,
          finding: `${pct(ctx.achievement)} of the ${fmt(ctx.target)} target is done, against ${pct(ctx.expected)} expected by now.`,
          causes: dataGaps.length ? [...causes, ...dataGaps] : causes,
          effects: [forecastShort !== null && forecastShort > 0 ? `At the current rate the month ends about ${fmt(forecastShort)} short of target (forecast ${fmt(ctx.forecast.value)}).` : "If the pace does not change, the target will be missed.", "Missing the target lowers the branch's share of the district result and the PS incentive base."],
          plans: [ctx.pace && ctx.pace.perDay != null ? `Aim for ${fmt(ctx.pace.perDay)} per remaining selling day to still reach target.` : "Review the remaining days with the branch manager.", ...planForDrivers(drivers), "Check the weekend (Fri–Sun) schedule: fully staff the brands that sell most."],
        });
      } else if (ctx.achievement >= ctx.expected) {
        add({ id: "pace-ok", level: "good", area: "Target pace", title: "On or ahead of target pace", finding: `${pct(ctx.achievement)} done against ${pct(ctx.expected)} expected.`, causes: [], effects: ["The target is on course if this rate holds."], plans: ["Protect the lead: keep stock of the top brands and avoid discount-driven sales that erode margin."] });
      }
    } else if (!(ctx.target > 0)) {
      add({ id: "no-target", level: "medium", area: "Data", title: "No target set for this selection", finding: "Pace, achievement and PS ranking cannot be judged without a target.", causes: ["The branch target for this month has not been entered."], effects: ["Underperformance goes unnoticed and PS targets show as zero."], plans: ["Ask the branch manager to set the monthly target in Targets."] });
    }

    // 2. Traffic and conversion health
    if (t.coveredDays && t.conversion !== null && t.conversion !== undefined && !drivers.some(d => d.key === "conversion")) {
      if (t.conversion < 0.15) {
        add({ id: "low-conv", level: "medium", area: "Conversion", title: `Low conversion (${pct(t.conversion)})`, finding: `${t.transactions} sale(s) from ${t.visitors} visitors on counted days.`,
          causes: ["Likely causes (verify on the floor): visitors browsing without a PS approach, stock or price not matching what visitors ask for, weak closing of financing/instalment offers.", ...dataGaps],
          effects: ["Most store traffic is leaving without buying, so more foot traffic alone will not lift sales."],
          plans: ["Ask every PS to greet and qualify each visitor and record the reason for no sale for one week.", "Run a short coaching round on closing and the financing options.", "Compare PS conversion to find who to learn from."] });
      }
    }
    drivers.forEach(driver => {
      if (driver.key === "traffic") add({ id: "traffic", level: trafficChange <= -0.15 ? "high" : "medium", area: "Traffic", title: "Walk-in traffic is falling", finding: `Traffic ${driver.text}.`, causes: ["Likely causes (verify): weaker promotions or advertising, fewer paydays/holidays in the period, competitor activity, mall or road disruption."], effects: ["Fewer visitors means fewer chances to sell; sales fall even if conversion holds."], plans: ["Plan a promotion or social post around the next payday weekend.", "Invite past customers and warm leads to visit.", "Check whether store-closed days or events reduced opening hours."] });
      if (driver.key === "conversion") add({ id: "conv-drop", level: "high", area: "Conversion", title: "Conversion is dropping", finding: `Conversion ${driver.text}.`, causes: ["Likely causes (verify): stock-outs on requested models, prices above competitors, PS absent or busy at peak hours, a change in staffing."], effects: ["Traffic is being wasted: the same visitors produce fewer sales."], plans: ["Review stock availability for the best-selling models.", "Ensure PS coverage at peak hours (weekends, paydays).", "Review recent price or promo changes."] });
      if (driver.key === "ticket") add({ id: "ticket", level: "medium", area: "Average sale", title: "Average sale value is shrinking", finding: `Customers are spending less per sale: ${driver.text}.`, causes: ["Likely causes (verify): more low-price items, heavier discounting, fewer big-ticket sales (aircon, TV, refrigerator)."], effects: ["Sales fall even when the number of transactions holds."], plans: ["Train PS on add-ons and step-up models.", "Feature big-ticket items with financing offers."] });
    });
    if (dataGaps.length && !out.some(item => item.id === "pace")) {
      add({ id: "walkin-gap", level: "low", area: "Data", title: "Walk-in counts are incomplete", finding: dataGaps[0], causes: ["Store visitors or PS clients assisted are not being logged every day."], effects: ["Conversion and traffic diagnosis are unreliable, so root causes are guesses."], plans: ["Make daily walk-in logging part of the opening/closing routine (store visitors by the manager, clients assisted by PS)."] });
    }

    // 3. Brands
    const brands = ctx.brands || [];
    const declining = brands.filter(b => b.growth !== null && b.growth <= -0.15 && b.previous > 0 && b.previous >= (ctx.priorBrandTotal || 0) * 0.05).slice(0, 3);
    declining.forEach(b => add({
      id: `brand-${b.key}`, level: b.growth <= -0.3 ? "high" : "medium", area: "Brand", title: `${b.key} is down ${pct(-b.growth, 0)}`,
      finding: `${fmt(b.current)} vs ${fmt(b.previous)} in the prior period.`,
      causes: ["Likely causes (verify): low stock or missing models, a competitor promo, the brand's PS absent or inactive, price changes, end of a campaign."],
      effects: [`The brand's lost sales (${fmt(b.previous - b.current)}) widen the gap to the branch target.`],
      plans: [`Confirm stock and display of ${b.key} models.`, `Ask the ${b.key} PS for the three top customer objections and act on them.`, "Consider a short brand promotion or bundle."],
    }));
    const top = brands[0];
    if (top && top.share !== null && top.share >= 0.5 && brands.length > 1) {
      add({ id: "concentration", level: "low", area: "Brand mix", title: `${top.key} carries ${pct(top.share, 0)} of sales`, finding: "Sales depend heavily on one brand.", causes: ["Other brands are under-performing or under-promoted."], effects: ["A stock-out or promo change from this brand would swing the whole branch result."], plans: ["Set growth targets for the next two brands and promote them on the floor."] });
    }

    // 4. Product specialists
    const ps = (ctx.ps || []).filter(entry => entry.achievement !== null);
    if (ps.length && ctx.expected !== null) {
      const behind = ps.filter(entry => entry.achievement < ctx.expected - 0.05);
      const zero = (ctx.ps || []).filter(entry => entry.actual <= 0);
      if (behind.length) {
        add({ id: "ps-behind", level: behind.length / ps.length > 0.5 ? "high" : "medium", area: "Product specialists", title: `${behind.length} of ${ps.length} PS are behind pace`,
          finding: `Lowest: ${behind.slice().sort((a, b) => a.achievement - b.achievement).slice(0, 3).map(entry => `${entry.name} (${pct(entry.achievement, 0)})`).join(", ")}.`,
          causes: ["Likely causes (verify): brand with seasonal or slow demand, low traffic at that PS's category, schedule/leave, or a target that is too high for the brand."],
          effects: ["The branch target rests on fewer people, raising the required pace for the rest."],
          plans: ["Hold a one-to-one with each lagging PS: agree a daily sales and client-contact goal.", "Pair lagging PS with a strong PS for floor coaching.", "Review whether the individual target fits the brand's potential."] });
      }
      if (zero.length) {
        add({ id: "ps-zero", level: "medium", area: "Product specialists", title: `${zero.length} PS with no sales this period`, finding: zero.slice(0, 5).map(entry => entry.name).join(", ") + ".", causes: ["Not yet recorded, on leave, new hires, or sales entered under another PS."], effects: ["Their share of the branch target is not being covered."], plans: ["Confirm each PS's status and that their sales are being recorded under their own name."] });
      }
    }

    // 5. Payment mix
    const mix = ctx.paymentMix;
    if (mix && mix.total > 0) {
      const off = mix.rows.filter(row => row.status === "below" || row.status === "above");
      if (mix.hasTargets && off.length) {
        const worst = off.slice().sort((a, b) => Math.abs((b.share || 0) - (b.targetPct || 0)) - Math.abs((a.share || 0) - (a.targetPct || 0)))[0];
        add({ id: "mix", level: "medium", area: "Payment mix", title: `${off.length} payment mode(s) off the target mix`,
          finding: off.slice(0, 4).map(row => `${row.mode}: ${row.share === null ? "n/a" : row.share.toFixed(1) + "%"} vs ${row.targetPct === null ? "peso target" : row.targetPct.toFixed(1) + "%"} target`).join("; ") + ".",
          causes: [`Likely causes (verify): customers choose the mode that is easiest to offer; ${worst.mode} is ${worst.status === "below" ? "not being pushed" : "over-used"} at the counter.`],
          effects: ["A skewed mix changes cash flow, financing cost and the commission mix."],
          plans: ["Brief PS on the target mix and the benefits of each mode.", "Promote the under-used mode (e.g. instalment plan, card promo) at the point of sale.", "Review mix again next week."] });
      }
      const unspecified = mix.rows.find(row => row.mode === UNSPECIFIED);
      if (unspecified && mix.total > 0 && unspecified.sales / mix.total > 0.1) {
        add({ id: "mix-blank", level: "low", area: "Data", title: "Many sales have no payment mode", finding: `${pct(unspecified.sales / mix.total, 0)} of sales value has no payment mode recorded.`, causes: ["Older entries made before payment modes existed, or the field is skipped."], effects: ["The payment-mix pie understates the real mix."], plans: ["Make the payment mode required when entering a sale and correct old entries."] });
      }
    }

    // 6. Pricing / discounting against SRP
    const pr = ctx.pricing;
    if (pr && pr.srpBasis > 0) {
      const ratio = pr.sold / pr.srpBasis;
      if (ratio < 0.92) {
        add({ id: "discount", level: ratio < 0.85 ? "high" : "medium", area: "Pricing", title: `Selling at ${pct(ratio)} of SRP on average`, finding: `Recorded prices are about ${pct(1 - ratio)} below SRP on lines that have an SRP.`,
          causes: ["Likely causes (verify): promotional pricing, negotiated discounts, or SRP outdated in the catalog."],
          effects: ["Sales volume may be held up by price cuts at the cost of margin."],
          plans: ["Set a discount ceiling by brand and require manager approval beyond it.", "Check the catalog SRPs are current."] });
      }
    }

    // 7. Growth highlights
    if (salesGrowth !== null && salesGrowth >= 0.1 && !out.some(item => item.id === "pace")) {
      add({ id: "growth", level: "good", area: "Growth", title: `Sales up ${pct(salesGrowth)} on last month`, finding: "Month-to-date sales are ahead of the same days last month.", causes: [], effects: ["Momentum improves the chance of reaching target."], plans: ["Identify which brand or PS drove the lift and repeat it."] });
    }
    return out.sort((a, b) => a.levelRank - b.levelRank);
  }

  function planForDrivers(drivers) {
    const plans = [];
    drivers.forEach(driver => {
      if (driver.key === "traffic") plans.push("Run a traffic builder: payday promo, social post, and call-outs to past customers.");
      if (driver.key === "conversion") plans.push("Improve conversion: PS approach every visitor, check stock of requested models, push financing offers.");
      if (driver.key === "ticket") plans.push("Lift the average sale: step-up models, bundles and add-ons.");
    });
    return plans;
  }

  function inventorySummary({ catalog, stock, serials, facts, branchIds, today, from, to }) {
    const key = row => `${row.branch_id}\0${row.barcode}`;
    const stocks = new Map(stock.map(row => [key(row), row]));
    const rows = new Map();
    for (const item of catalog) {
      if (!branchIds.has(item.branch_id)) continue;
      const tracked = stocks.get(key(item));
      rows.set(key(item), { ...item, quantity: tracked ? Number(tracked.quantity) : null,
        serialized: tracked ? tracked.serialized : null, sold: 0, sales: 0,
        current: 0, days30: 0, days60: 0, days90: 0, unknown: 0 });
    }
    for (const unit of serials) {
      const row = rows.get(key(unit));
      if (!row || unit.status !== "available") continue;
      const age = unit.received_on ? (toMs(today) - toMs(unit.received_on)) / DAY_MS : NaN;
      const band = !Number.isFinite(age) || age < 0 ? "unknown"
        : age < 30 ? "current" : age < 60 ? "days30" : age < 90 ? "days60" : "days90";
      row[band] += 1;
    }
    for (const fact of facts) {
      if (fact.date < from || fact.date > to || fact.summary) continue;
      const row = rows.get(`${fact.branchId}\0${fact.barcode}`);
      if (row) { row.sold += Number(fact.quantity) || 0; row.sales += fact.amount; }
    }
    const products = [...rows.values()];
    const total = field => products.reduce((sum, row) => sum + (Number(row[field]) || 0), 0);
    return { products, units: total("quantity"), tracked: products.filter(row => row.quantity !== null).length,
      uninitialized: products.filter(row => row.quantity === null).length,
      stockouts: products.filter(row => row.quantity === 0).length,
      unclassified: products.filter(row => !String(row.brand || "").trim() || String(row.brand).trim().toLowerCase() === "unclassified" || !String(row.category || "").trim()).length,
      current: total("current"), days30: total("days30"), days60: total("days60"), days90: total("days90"), unknown: total("unknown"),
      missingSrp: products.filter(row => row.missing_srp).length };
  }

  function inventoryMonthsOnHand({ products, facts, branchIds, today, unavailable = false }) {
    const from = `${today.slice(0,4)}-01-01`, to = addDays(monthStart(today.slice(0,7)), -1);
    const months = Number(today.slice(5,7)) - 1;
    const sold = new Map(), brands = new Map(), saleBrands = new Map(), history = new Set();
    const keyOf = row => `${row.branch_id}\0${row.barcode}`;
    const known = new Set(products.filter(row => branchIds.has(row.branch_id)).map(keyOf));
    for (const row of facts) {
      if (!branchIds.has(row.branchId) || row.summary || !row.barcode || !row.date || row.date > today) continue;
      const quantity = Number(row.quantity);
      if (row.quantity == null || !Number.isSafeInteger(quantity)) throw new Error("Cannot calculate months-on-hand: a product sale has an invalid unit quantity.");
      const key = `${row.branchId}\0${row.barcode}`;
      history.add(key);
      if (row.date < from || row.date > to) continue;
      sold.set(key, (sold.get(key) || 0) + quantity);
      if (row.brand) saleBrands.set(key, String(row.brand).trim().toLowerCase());
    }
    const finish = row => {
      const average = unavailable || !months || (row.salesUnknown && !row.partialValuation) ? null : Math.max(0, row.selloutValue) / months;
      const stock = row.stockUnknown && !row.partialValuation ? null : row.stockValue;
      const moh = row.stockUnknown || row.salesUnknown || stock === null || average === null ? null
        : average === 0 ? stock === 0 ? 0 : null : stock / average;
      const status = unavailable ? "Sales unavailable" : !months ? "No completed months"
        : row.stockUnknown ? "Stock / SRP unavailable" : row.unmatchedSales ? "Unmatched product sales" : row.salesUnknown ? "SRP unavailable"
          : average === 0 ? stock > 0 ? "No sell-out" : "No stock or sell-out"
            : moh > 3 ? "Over 3 months" : "Within 3 months";
      return { ...row, stockUnits: row.unknownStockProducts ? null : row.stockUnits,
        stockValue: stock, selloutValue: unavailable || (row.salesUnknown && !row.partialValuation) ? null : row.selloutValue,
        monthlySelloutValue: average, targetStockValue: average === null ? null : average * 3,
        moh, mohStatus: status, mohBad: status === "No sell-out" || (moh !== null && moh > 3),
        from, to, months };
    };
    const rows = products.filter(row => branchIds.has(row.branch_id)).map(row => {
      const units = sold.get(keyOf(row)) || 0;
      const blankSrp = row.srp == null || (typeof row.srp === "string" && row.srp.trim() === "");
      const srp = blankSrp ? 0 : Number(row.srp);
      const hasHistory = history.has(keyOf(row));
      const validSrp = blankSrp ? !unavailable && !hasHistory : Number.isFinite(srp) && srp >= 0;
      const stockUnknown = row.quantity === null || !Number.isFinite(row.quantity) || (!validSrp && row.quantity !== 0);
      const salesUnknown = !validSrp && hasHistory;
      const stockValue = stockUnknown ? 0 : row.quantity * (validSrp ? srp : 0);
      const selloutValue = salesUnknown ? 0 : units * (validSrp ? srp : 0);
      if (![stockValue, selloutValue].every(Number.isFinite)) throw new Error("Cannot calculate months-on-hand: SRP valuation exceeds supported amounts.");
      const key = `${row.branch_id}\0${String(row.brand || "Unclassified").trim().toLowerCase()}`;
      if (!brands.has(key)) brands.set(key, { branch_id: row.branch_id, brand: row.brand || "Unclassified",
        stockValue: 0, selloutValue: 0, stockUnknown: false, salesUnknown: false, partialValuation: true,
        stockUnits: 0, missingStockSrpUnits: 0, missingSalesSrpUnits: 0, unmatchedSalesUnits: 0, unknownStockProducts: 0 });
      const brand = brands.get(key);
      if (row.quantity === null || !Number.isFinite(row.quantity)) brand.unknownStockProducts += 1;
      else brand.stockUnits += row.quantity;
      if (!validSrp) {
        if (row.quantity !== null && Number.isFinite(row.quantity)) brand.missingStockSrpUnits += row.quantity;
        brand.missingSalesSrpUnits += Math.abs(units);
      }
      brand.stockValue += stockValue;
      brand.selloutValue += selloutValue;
      if (![brand.stockValue, brand.selloutValue].every(Number.isFinite)) throw new Error("Cannot calculate brand months-on-hand: valuation exceeds supported amounts.");
      brand.stockUnknown ||= stockUnknown;
      brand.salesUnknown ||= salesUnknown;
      return { ...row, ...finish({ stockValue, selloutValue, stockUnknown, salesUnknown }) };
    });
    const unmatchedBrands = new Map(), unmatchedBranches = new Map();
    for (const [key, units] of sold) {
      if (!units || known.has(key)) continue;
      const branch = key.split("\0")[0], brandName = saleBrands.get(key);
      const group = brandName ? unmatchedBrands : unmatchedBranches, groupKey = brandName ? `${branch}\0${brandName}` : branch;
      group.set(groupKey, (group.get(groupKey) || 0) + Math.abs(units));
    }
    for (const [key, brand] of brands) if (unmatchedBrands.has(key) || unmatchedBranches.has(brand.branch_id)) {
      brand.salesUnknown = true;
      brand.unmatchedSales = true;
      brand.unmatchedSalesUnits = (unmatchedBrands.get(key) || 0) + (unmatchedBranches.get(brand.branch_id) || 0);
    }
    const total = { stockValue: 0, selloutValue: 0, stockUnknown: false, salesUnknown: false,
      partialValuation: true, stockUnits: 0, missingStockSrpUnits: 0, missingSalesSrpUnits: 0,
      unmatchedSalesUnits: 0, unknownStockProducts: 0 };
    for (const brand of brands.values()) {
      for (const field of ["stockValue","selloutValue","stockUnits","missingStockSrpUnits","missingSalesSrpUnits","unmatchedSalesUnits","unknownStockProducts"]) total[field] += brand[field];
      total.stockUnknown ||= brand.stockUnknown;
      total.salesUnknown ||= brand.salesUnknown;
      total.unmatchedSales ||= brand.unmatchedSales;
    }
    return { from, to, months, products: rows, brands: [...brands.values()].map(finish), total: finish(total) };
  }

  function inventoryForecast({ products, facts, branchIds, from, to, today, targetMonth = today.slice(0, 7), unavailable = false, annualUnavailable = unavailable, adjustments = [], closures = [], holidays = [], eventAdjustments = [] }) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(targetMonth)) throw new Error("Choose a valid forecast month.");
    const cutoff = addDays(monthStart(targetMonth), -1);
    const through = targetMonth === today.slice(0, 7) ? today : cutoff < today ? cutoff : today;
    const demand = facts.filter(row => branchIds.has(row.branchId) && !row.summary && row.date <= through);
    const allTime = from === "0001-01-01";
    let start = allTime ? "" : from;
    if (allTime) demand.forEach(row => { if (!start || row.date < start) start = row.date; });
    const end = to > through ? through : to;
    let months = 0;
    if (start && start <= end) {
      if (fromMs(toMs(start)) !== start || fromMs(toMs(end)) !== end) {
        throw new Error("Cannot forecast inventory: invalid history dates.");
      }
      for (let month = start.slice(0, 7); month <= end.slice(0, 7); month = shiftMonth(month, 1)) {
        const first = start > monthStart(month) ? start : monthStart(month);
        const last = end < monthEnd(month) ? end : monthEnd(month);
        months += ((toMs(last) - toMs(first)) / DAY_MS + 1) / daysInMonth(month);
      }
    }
    const sold = new Map(), monthSold = new Map(), annualSold = new Map();
    const annualFrom = `${today.slice(0,4)}-01-01`;
    for (const row of facts) {
      if (!branchIds.has(row.branchId) || row.summary || !row.barcode || row.date < annualFrom || row.date > today) continue;
      const quantity = Number(row.quantity);
      if (row.quantity == null || !Number.isSafeInteger(quantity)) throw new Error("Cannot calculate annual sell-out: a product sale has an invalid unit quantity.");
      const key = `${row.branchId}\0${row.barcode}`;
      annualSold.set(key, (annualSold.get(key) || 0) + quantity);
    }
    const completedEnd = addDays(monthStart(today.slice(0,7)), -1);
    const autoEnd = [end, cutoff, completedEnd].sort()[0];
    const historyEnd = allTime ? autoEnd : end;
    const historyStartFor = () => allTime ? annualFrom : start;
    const targetStart = monthStart(targetMonth), targetEnd = monthEnd(targetMonth);
    for (const row of facts) {
      if (!branchIds.has(row.branchId) || row.summary || !row.barcode || row.date > today
        || row.date < targetStart || row.date > targetEnd) continue;
      const quantity = Number(row.quantity);
      if (row.quantity == null || !Number.isSafeInteger(quantity)) throw new Error("Cannot forecast inventory: a product sale has an invalid unit quantity.");
      const key = `${row.branchId}\0${row.barcode}`;
      monthSold.set(key, (monthSold.get(key) || 0) + quantity);
    }
    const closureRules = new Map(), openMonthCounts = new Map(), remainingOpenCounts = new Map();
    const rulesFor = branch => {
      if (!closureRules.has(branch)) closureRules.set(branch, makeRules("all", holidays,
        [closures.filter(row => !row.branch_ids.length || row.branch_ids.includes(branch))]));
      return closureRules.get(branch);
    };
    const openDays = (branch, month) => {
      const key = `${branch}\0${month}`;
      if (!openMonthCounts.has(key)) openMonthCounts.set(key, countSellingDays(monthStart(month), monthEnd(month), rulesFor(branch)));
      return openMonthCounts.get(key);
    };
    const hasClosures = holidays.length > 0 || closures.length > 0;
    const monthCounts = new Map();
    const elapsedMonths = (first, branch) => {
      if (!first || first > historyEnd) return 0;
      const key = !allTime && hasClosures ? `${branch}\0${first}` : first;
      if (monthCounts.has(key)) return monthCounts.get(key);
      let count = 0;
      for (let month = first.slice(0, 7); month <= historyEnd.slice(0, 7); month = shiftMonth(month, 1)) {
        const a = first > monthStart(month) ? first : monthStart(month);
        const b = historyEnd < monthEnd(month) ? historyEnd : monthEnd(month);
        count += (!allTime && hasClosures ? countSellingDays(a, b, rulesFor(branch)) : (toMs(b) - toMs(a)) / DAY_MS + 1) / daysInMonth(month);
      }
      monthCounts.set(key, count);
      return count;
    };
    const categoryKey = value => String(value || "").trim().toLowerCase();
    const catalogCategories = new Map(products.map(row => [`${row.branch_id}\0${row.barcode}`, categoryKey(row.category)]));
    const categories = new Map(), branchActivity = new Map();
    for (const row of demand) {
      if (!start || row.date < start || row.date > end || !row.barcode) continue;
      const quantity = Number(row.quantity);
      if (row.quantity == null || !Number.isSafeInteger(quantity)) {
        throw new Error("Cannot forecast inventory: a product sale has an invalid unit quantity.");
      }
      const key = `${row.branchId}\0${row.barcode}`;
      if (quantity > 0) {
        if (!branchActivity.has(row.branchId)) branchActivity.set(row.branchId, new Set());
        branchActivity.get(row.branchId).add(row.date.slice(0, 7));
      }
      if (row.date >= historyStartFor(row.branchId) && row.date <= historyEnd) sold.set(key, (sold.get(key) || 0) + quantity);
      const category = categoryKey(row.category) || catalogCategories.get(key);
      if (!category || category === "unclassified" || !quantity) continue;
      const groupKey = `${row.branchId}\0${category}`;
      if (!categories.has(groupKey)) categories.set(groupKey, new Map());
      const monthly = categories.get(groupKey), month = row.date.slice(0, 7);
      monthly.set(month, (monthly.get(month) || 0) + quantity);
    }
    const seasonal = new Map();
    for (const [key, monthly] of categories) {
      const observed = branchActivity.get(key.split("\0")[0]);
      const years = [...new Set([...monthly.keys()].map(month => month.slice(0, 4)))].filter(year =>
        year < targetMonth.slice(0, 4) && `${year}-01-01` >= start && `${year}-12-31` <= end
        && Array.from({ length: 12 }, (_, index) => `${year}-${pad(index + 1)}`).every(month => observed?.has(month))).sort();
      const netUnits = month => {
        const units = Math.max(0, monthly.get(month) || 0);
        const fraction = hasClosures ? openDays(key.split("\0")[0], month) / daysInMonth(month) : 1;
        return fraction ? units / fraction : 0;
      };
      const total = years.reduce((sum, year) => sum + Array.from({ length: 12 }, (_, index) => netUnits(`${year}-${pad(index + 1)}`)).reduce((a, b) => a + b, 0), 0);
      const targetUnits = years.reduce((sum, year) => sum + netUnits(`${year}-${targetMonth.slice(5, 7)}`), 0);
      if (years.length >= 2 && total > 0) seasonal.set(key, { factor: targetUnits * 12 / total, years });
    }
    const approved = new Map(adjustments.map(row => [`${row.branch_id}\0${categoryKey(row.category)}`, row]));
    const approvedEvents = new Map(eventAdjustments.map(row => [`${row.branch_id}\0${categoryKey(row.category)}`, row]));
    const moh = inventoryMonthsOnHand({ products, facts, branchIds, today, unavailable: annualUnavailable });
    return { from: start, to: end, months, targetMonth, moh, products: moh.products.map(row => {
      const key = `${row.branch_id}\0${row.barcode}`;
      const branchSold = unavailable ? null : sold.get(key) || 0;
      const historyFrom = historyStartFor(row.branch_id);
      const historyMonths = elapsedMonths(historyFrom, row.branch_id);
      const soldThisMonth = unavailable ? null : monthSold.get(key) || 0;
      const pattern = seasonal.get(`${row.branch_id}\0${categoryKey(row.category)}`);
      const insufficientHistory = !historyMonths || (allTime && historyMonths < 1);
      const seasonalFactor = unavailable || insufficientHistory ? null : pattern?.factor ?? 1;
      const sellingDays = hasClosures ? openDays(row.branch_id, targetMonth) : daysInMonth(targetMonth);
      if (!remainingOpenCounts.has(row.branch_id)) remainingOpenCounts.set(row.branch_id,
        countSellingDays(targetStart > today ? targetStart : today, targetEnd, rulesFor(row.branch_id)));
      const remainingSellingDays = remainingOpenCounts.get(row.branch_id);
      const calendarFactor = sellingDays / daysInMonth(targetMonth);
      const baseRate = seasonalFactor === null ? null : Math.max(0, branchSold) / historyMonths * seasonalFactor * calendarFactor;
      const adjustment = approved.get(`${row.branch_id}\0${categoryKey(row.category)}`);
      const approvedPercent = adjustment ? Number(adjustment.percent) : 0;
      const eventAdjustment = approvedEvents.get(`${row.branch_id}\0${categoryKey(row.category)}`);
      const eventPercent = eventAdjustment ? Number(eventAdjustment.percent) : 0;
      if (![approvedPercent,eventPercent].every(value => Number.isFinite(value) && value >= -100)) throw new Error("Cannot forecast inventory: invalid approved adjustment.");
      const rate = baseRate === null ? null : baseRate * (1 + approvedPercent / 100) * (1 + eventPercent / 100);
      if (rate !== null && (!Number.isFinite(rate) || rate > Number.MAX_SAFE_INTEGER)) throw new Error("Approved adjustment exceeds supported forecast units.");
      // Calendar fractions can leave an exact integer a few floating-point steps above itself.
      const forecast = rate === null ? null : Math.max(0, Math.ceil(rate - Number.EPSILON * Math.max(1, rate) * 8));
      const targetRate = rate === null ? null : rate * 3;
      if (targetRate !== null && (!Number.isFinite(targetRate) || targetRate > Number.MAX_SAFE_INTEGER)) throw new Error("Three-month forecast exceeds supported units.");
      const stockTarget = targetRate === null ? null : Math.max(0, Math.ceil(targetRate - Number.EPSILON * Math.max(1, targetRate) * 8));
      const baselineForecast = baseRate === null ? null : Math.max(0, Math.ceil(baseRate - Number.EPSILON * Math.max(1, baseRate) * 8));
      const remainingDemand = forecast === null ? null : sellingDays < daysInMonth(targetMonth) && !remainingSellingDays ? 0 : Math.max(0, forecast - Math.max(0, soldThisMonth));
      const reorder = stockTarget === null || row.quantity === null ? null : Math.max(0, stockTarget - row.quantity);
      const stockAlert = stockTarget === null ? "Forecast unavailable" : row.quantity === null ? "Stock unknown"
        : stockTarget === 0 ? "No recorded demand"
          : row.quantity * 10 <= stockTarget * 3 ? "Critical stock"
            : row.quantity * 10 <= stockTarget * 6 ? "Low stock"
              : row.quantity * 10 <= stockTarget * 9 ? "Moderate stock" : "Sufficient stock";
      const forecastBasis = rate === null ? unavailable ? "Forecast unavailable" : "Insufficient history" : pattern
        ? `Seasonal category pattern (${pattern.years.join(", ")})`
        : "Monthly average (insufficient seasonal history)";
      const monthlyRate = unavailable || !historyMonths ? null : Math.max(0, branchSold) / historyMonths;
      const movementStatus = unavailable ? "Unavailable" : insufficientHistory ? "Insufficient history"
        : branchSold <= 0 ? "No recorded net sales" : historyMonths < 3 ? "Insufficient history"
          : monthlyRate < 1 ? "Slow moving" : "Regular movement";
      const movementReason = unavailable ? "Branch demand data unavailable"
        : `${branchSold} net branch units / ${Number(historyMonths.toFixed(2))} ${allTime ? "calendar months" : "open-month equivalents"} (${historyFrom || "unknown"} to ${historyEnd}); ${monthlyRate === null ? "unknown" : Number(monthlyRate.toFixed(2))} units/month before seasonality or approved adjustments.`;
      return { ...row, branchSold, forecast, stockTarget, reorder, stockAlert, seasonalFactor, forecastBasis, forecastMonth: targetMonth,
        movementStatus, movementReason, historyTo: historyEnd,
        annualSold: annualUnavailable ? null : annualSold.get(key) || 0, annualFrom, annualTo: today,
        soldThisMonth, remainingDemand, historyFrom, historyMonths, baselineForecast, approvedPercent,
        sellingDays, remainingSellingDays, calendarFactor, eventPercent, eventReason: eventAdjustment?.reason || "",
        adjustmentReason: adjustment?.reason || "No approved external adjustment" };
    }) };
  }

  function salesSummary(facts, keyOf) {
    const groups = new Map();
    for (const fact of facts) {
      const key = keyOf(fact);
      if (!groups.has(key)) groups.set(key, { key, sales: 0, units: 0, unknownUnits: false, transactions: new Set() });
      const row = groups.get(key);
      row.sales += fact.amount;
      row.units += Number(fact.quantity) || 0;
      if (fact.summary) row.unknownUnits = true;
      row.transactions.add(fact.saleId);
    }
    return [...groups.values()].map(row => ({ ...row, transactions: row.transactions.size }))
      .sort((a, b) => b.sales - a.sales || a.key.localeCompare(b.key));
  }

  function salesLineAmount(line, basis) {
    const price = basis === "srp" ? (line.srp ?? line.selling_price) : line.selling_price;
    return Number(price) * Number(line.quantity);
  }

  // Snapshot-scoped index: no persistent cache, no sharing between accounts.
  // Build line facts only once for each basis and role scope; return new objects
  // so callers cannot mutate the cached data. Refresh replaces the source snapshot.
  function createSalesFactReader({sales,linesBySale,staffId=null,isExcluded=()=>false}){
    const variants=new Map();
    return (ids,basis="price",exclude=false)=>{
      const key=JSON.stringify([basis,exclude]),allowed=new Set(ids);
      let index=variants.get(key);
      if(!index){
        const byBranch=new Map(),allRows=[];
        for(const sale of sales){
          if(staffId!==null&&sale.ps_id!==staffId||exclude&&isExcluded(sale))continue;
          const branch=sale.branch_id,rows=byBranch.get(branch)||[];
          for(const line of linesBySale.get(sale.id)||[]){
            const fact={
              date:sale.sold_on.slice(0,10),saleId:sale.id,branchId:branch,psId:sale.ps_id,psName:sale.ps_name||"",
              brand:(line.brand||"").trim()||"Unbranded",category:(line.category||"").trim(),subCategory:(line.sub_category||"").trim(),
              product:(line.model_description||"").trim()||"Unnamed product",barcode:line.barcode,quantity:Number(line.quantity),
              amount:salesLineAmount(line,basis),
              srpAmount:line.srp!=null&&Number(line.srp)>0&&Number(line.selling_price)>0?Number(line.srp)*Number(line.quantity):0,
              soldAmount:line.srp!=null&&Number(line.srp)>0&&Number(line.selling_price)>0?Number(line.selling_price)*Number(line.quantity):0
            };rows.push(fact);allRows.push(fact);
          }
          byBranch.set(branch,rows);
        }
        index={byBranch,allRows};variants.set(key,index);
        // Only the supported price bases and optional exclusion variants need
        // to be retained; bound memory even if a caller supplies other values.
        if(variants.size>4)variants.delete(variants.keys().next().value);
      }
      const rows=allowed.size===1?(index.byBranch.get(allowed.values().next().value)||[]):index.allRows.filter(row=>allowed.has(row.branchId));
      return rows.map(row=>({...row}));
    };
  }

  // R6 BI lab: pure, read-only executive metrics. Callers supply authorized, reconciled selling-price data only.
  function executiveMetrics({ month, through, today, daily, rules, target, transactions = [], storeCounts = [], priorAvailable = false, currentAvailable = false, targetCoverageComplete = false }) {
    const start = monthStart(month), end = monthEnd(month);
    const inRange = row => row.date >= start && row.date <= through;
    const current = through >= start && through <= end && currentAvailable;
    const actual = current ? sumDaily(daily, start, through) : null;
    const previousEnd = sameDayPriorYear(through);
    const previous = priorAvailable ? sumDaily(daily, monthStart(previousEnd.slice(0, 7)), previousEnd) : null;
    const goal = targetCoverageComplete && Number(target) > 0 ? Number(target) : null;
    const forecast = current ? forecastMonth({ month, refDate: through, daily, rules, partialDay: through === today }) : { status: "insufficient", value: null, rate: null };
    const purchaseCount = current ? new Set(transactions.filter(inRange).map(row => row.id)).size : null;
    // Store counts only; PS-assistance records may double-count customers.
    const walk = current ? walkInSummary({ from: start, to: through, storeCounts, transactions }) : { conversion: null, coveredDays: 0, visitors: 0, transactions: 0 };
    const coverage = current ? [...new Set(storeCounts.filter(row => row.counted_on >= start && row.counted_on <= through).map(row => row.branch_id + "|" + row.counted_on))].length : 0;
    const expected = current && goal !== null ? expectedFraction({ month, refDate: through, rules, partialDay: through === today }) : null;
    const series = current ? cumulativeSeries({ month, refDate: through, daily, rules, rate: forecast.status === "projected" ? forecast.rate : null }) : { actual: [], forecast: [], days: daysInMonth(month) };
    const totalWeight = countSellingDays(start, end, rules);
    const expectedSeries = goal !== null && totalWeight > 0 ? Array.from({length:daysInMonth(month)}, (_, i) => ({day:i+1,value:goal*countSellingDays(start,addDays(start,i),rules)/totalWeight})) : [];
    return { actual, previous, yoy: actual !== null && previous !== null ? growth(actual, previous) : null,
      target: goal, achievement: actual !== null && goal !== null ? achievement(actual, goal) : null,
      forecast, transactions: purchaseCount, netSalesPerPurchase: purchaseCount > 0 ? actual / purchaseCount : null,
      conversion: walk.conversion, trafficCoverage: coverage, visitors: walk.visitors, matchedPurchases: walk.transactions,
      expected, series, expectedSeries,
      grossProfit: null, grossMargin: null };
  }

  // Aggregate quality signals only. Scope and source selection are the caller's responsibility.
  function executiveDataQuality({ sales = [], facts = [], branchIds = [], targetBranchIds = [], from, to }) {
    const ids = new Set(branchIds), scope = sales.filter(sale => ids.has(sale.branch_id) && sale.sold_on >= from && sale.sold_on <= to && !/^RET-/i.test(sale.invoice_number || ""));
    const seen = new Map();
    for (const sale of scope) {
      const invoice = String(sale.invoice_number || "").trim().toLowerCase();
      if (invoice) {
        const key = JSON.stringify([sale.branch_id, invoice]);
        seen.set(key,(seen.get(key)||0)+1);
      }
    }
    const scopedFacts = facts.filter(row=>ids.has(row.branchId)&&row.date>=from&&row.date<=to&&!row.summary);
    return {
      invoicesReviewed: scope.length,
      missingAddress: scope.filter(row=>!String(row.city||"").trim()||!String(row.barangay||"").trim()).length,
      missingInvoice: scope.filter(row=>!String(row.invoice_number||"").trim()).length,
      duplicateInvoiceGroups: [...seen.values()].filter(n=>n>1).length,
      unassignedInvoices: scope.filter(row=>!row.ps_id).length,
      unclassifiedLines: scopedFacts.filter(row=>!String(row.category||"").trim()||!String(row.subCategory||"").trim()).length,
      invalidLineAmounts: scopedFacts.filter(row=>!Number.isFinite(row.amount)||!Number.isFinite(row.quantity)).length,
      missingTargets: [...ids].filter(id=>!targetBranchIds.includes(id)).length
    };
  }

  // Read-only review records, not a persisted incident/assignment workflow.
  function executiveQualityRecords({sales=[],facts=[],branchIds=[],targetBranchIds=[],from,to}={}){
    const allowed=new Set(branchIds),targetSet=new Set(targetBranchIds),groups=new Map(),issues=[];
    const scope=sales.filter(s=>allowed.has(s.branch_id)&&typeof s.sold_on==="string"&&s.sold_on>=from&&s.sold_on<=to);
    const byId=new Map(scope.map(s=>[s.id,s]));
    const add=(kind,severity,s,detail)=>issues.push({kind,severity,branchId:s.branch_id,date:s.sold_on||null,saleId:s.id||null,invoice:String(s.invoice_number||"").trim()||null,detail});
    for(const s of scope){
      if(/^RET-/i.test(s.invoice_number||""))continue;
      const invoice=String(s.invoice_number||"").trim();
      if(!invoice)add("Missing invoice","high",s,"Invoice number is blank.");
      else{
        const key=JSON.stringify([s.branch_id,invoice.toLowerCase()]);
        const list=groups.get(key)||[];list.push(s);groups.set(key,list);
      }
      if(!s.ps_id)add("Unassigned sale","review",s,"No recorded staff assignment.");
      if(!String(s.city||"").trim()||!String(s.barangay||"").trim())add("Missing location","review",s,"City or barangay is blank; review applicable collection requirements.");
    }
    for(const list of groups.values())if(list.length>1)for(const s of list)add("Possible duplicate invoice","high",s,list.length+" purchase records share this normalized invoice number in the branch and selected period.");
    const seen=new Set();
    for(const f of facts){
      const sale=byId.get(f.saleId);
      if(f.summary||!sale||sale.branch_id!==f.branchId||f.date<from||f.date>to)continue;
      for(const [kind,severity,flag,detail] of [
        ["Missing product classification","review",!String(f.category||"").trim()||!String(f.subCategory||"").trim(),"One or more detail lines lack category or subcategory."],
        ["Invalid line amount","high",!Number.isFinite(f.amount)||!Number.isFinite(f.quantity),"One or more detail lines have an invalid numeric amount or quantity."]
      ]){
        const key=JSON.stringify([sale.id,kind]);
        if(flag&&!seen.has(key)){seen.add(key);add(kind,severity,sale,detail);}
      }
    }
    for(const id of allowed)if(!targetSet.has(id))issues.push({kind:"Missing monthly target",severity:"high",branchId:id,date:null,saleId:null,invoice:null,detail:"No positive target in the selected month."});
    return issues.sort((a,b)=>Number(b.severity==="high")-Number(a.severity==="high")||a.kind.localeCompare(b.kind)||String(a.date||"").localeCompare(String(b.date||""))||String(a.saleId||"").localeCompare(String(b.saleId||"")));
  }

  // Additional data-quality observations use only the actual scoped inputs.
  // Unavailable sources are not interpreted as clean or missing data.
  function executiveQualityExtended({sales=[],facts=[],branchIds=[],targets=[],stock=null,serials=null,history=null,from,to,month}={}){
    const allowed=new Set(branchIds),out=[],scoped=sales.filter(s=>allowed.has(s.branch_id)&&s.sold_on>=from&&s.sold_on<=to&&!/^RET-/i.test(s.invoice_number||""));
    const add=(kind,severity,branchId,date,sourceKey,detail,saleId=null,invoice=null)=>out.push({kind,severity,branchId,date,sourceKey,detail,saleId,invoice});
    const detailBySale=new Map();
    for(const f of facts){if(!f.summary&&allowed.has(f.branchId)&&f.date>=from&&f.date<=to){const list=detailBySale.get(f.saleId)||[];list.push(f);detailBySale.set(f.saleId,list);}}
    for(const s of scoped){
      if(!String(s.customer_name||"").trim())add("Missing customer name","review",s.branch_id,s.sold_on,"sale:"+s.id,"Customer name is blank in this purchase record.",s.id,s.invoice_number);
      if(!detailBySale.has(s.id))add("Missing sale details","high",s.branch_id,s.sold_on,"sale:"+s.id,"No transaction detail lines were loaded for this purchase.",s.id,s.invoice_number);
      const entries=detailBySale.get(s.id)||[];
      if(entries.some(f=>f.quantity===0||!Number.isInteger(f.quantity)))add("Invalid quantity","high",s.branch_id,s.sold_on,"sale:"+s.id,"A detail line has zero or non-integer quantity; inspect the source.",s.id,s.invoice_number);
    }
    for(const branchId of allowed){
      const rows=targets.filter(t=>t.branch_id===branchId&&String(t.month||"").slice(0,7)===month);
      if(rows.some(t=>t.amount==null||t.amount===""||!Number.isFinite(Number(t.amount))||Number(t.amount)<=0)||rows.length>1)
        add("Invalid monthly target","high",branchId,null,"month:"+month,"A target is invalid or more than one record exists for this branch and month.");
    }
    if(Array.isArray(stock)&&Array.isArray(serials)){
      const byStock=new Map(),serialKeys=new Set(),duplicates=new Set();
      for(const u of serials){if(!allowed.has(u.branch_id)||u.status!=="available")continue;const key=JSON.stringify([u.branch_id,u.barcode]),serial=String(u.serial||"").trim().toUpperCase(),serialKey=JSON.stringify([u.branch_id,serial]);byStock.set(key,(byStock.get(key)||0)+1);if(!serial||serialKeys.has(serialKey))duplicates.add(key);serialKeys.add(serialKey);}
      for(const row of stock){if(!allowed.has(row.branch_id))continue;const key=JSON.stringify([row.branch_id,row.barcode]),qty=Number(row.quantity),source="stock:"+String(row.barcode||"");
        if(row.quantity==null||!Number.isInteger(qty)||qty<0)add("Invalid inventory quantity","high",row.branch_id,null,source,"Recorded stock quantity is missing, negative or non-integer.");
        if(row.serialized===true&&Number.isInteger(qty)&&qty!==(byStock.get(key)||0))add("Inventory serial discrepancy","high",row.branch_id,null,source,"Serialized stock count differs from available serial record count.");
        if(duplicates.has(key))add("Invalid serial record","high",row.branch_id,null,source,"Available serial is blank or duplicated in this branch.");
      }
    }
    if(Array.isArray(history)){
      const sums=new Map();for(const f of facts){if(!f.summary&&allowed.has(f.branchId)&&f.date>=from&&f.date<=to&&Number.isFinite(f.amount)){const k=JSON.stringify([f.branchId,f.date]);sums.set(k,(sums.get(k)||0)+f.amount);}}
      for(const row of history){const day=String(row.day||"").slice(0,10),key=JSON.stringify([row.branch_id,day]);if(!allowed.has(row.branch_id)||day<from||day>to||!sums.has(key)||!Number.isFinite(row.sales))continue;
        if(Math.abs(sums.get(key)-row.sales)>0.01)add("Sales reconciliation discrepancy","review",row.branch_id,day,"daily:"+day,"Recorded detail and imported daily monitoring totals differ; coverage and basis must be reviewed before correction.");
      }
    }
    return out;
  }
  function qualitySourceKey(row,month){
    return row.sourceKey||(row.saleId?"sale:"+row.saleId:"month:"+month);
  }

  // R6 reporting: recorded amounts are not evidence of complete periods.
  // Evidence is tracked per authorized branch and calendar date; no missing day is silently zero-filled.
  function executiveCoverageIndex(facts = []) {
    const index = new Map();
    for (const row of facts) {
      if (!row.branchId || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) continue;
      const dates = index.get(row.branchId) || new Map();
      const v = dates.get(row.date) || { amount:0,valid:0,invalid:0,summary:false,detail:false };
      if (Number.isFinite(row.amount)) { v.amount += row.amount; v.valid++; if(row.summary)v.summary=true;else v.detail=true; }
      else v.invalid++;
      dates.set(row.date,v);index.set(row.branchId,dates);
    }
    return index;
  }

  function executiveCoverage({ facts = [], index = null, branchIds = [], from, to, rulesByBranch = {} }) {
    const ids = new Set(branchIds), source = index || executiveCoverageIndex(facts);
    let invalid=0,amount=0,present=0,summaryDays=0,detailDays=0,expected=0,observed=0;
    if (from <= to) for (const id of ids) {
      const rules = rulesByBranch[id] || makeRules("all", []);
      const dates = source.get(id);
      for (let day = from; day <= to; day = addDays(day,1)) {
        const v=dates?.get(day), selling=countSellingDays(day,day,rules)>0;
        if(selling){expected++;if(v?.valid)observed++;}
        if(!v)continue;
        invalid+=v.invalid;
        if(v.valid){present++;amount+=v.amount;summaryDays+=Number(v.summary);detailDays+=Number(v.detail);}
      }
    }
    const complete = expected > 0 && observed === expected && invalid === 0;
    return { amount: present && invalid===0 ? amount : null, observed, expected, summaryDays,
      detailDays, invalid, complete, status: invalid ? "invalid" : !present ? "unavailable" : complete ? "recorded" : "partial" };
  }

  function executivePeriodComparisons({ through, facts = [], index = null, branchIds = [], rulesByBranch = {} }) {
    const source=index||executiveCoverageIndex(facts);
    const m = through.slice(0,7), y = Number(through.slice(0,4)), q = Math.floor((Number(m.slice(5))-1)/3);
    const quarterStart = `${y}-${pad(q*3+1)}-01`;
    const priorQuarterMonth = shiftMonth(m,-3);
    const priorQuarterEnd = `${priorQuarterMonth}-${pad(Math.min(Number(through.slice(8)),daysInMonth(priorQuarterMonth)))}`;
    const prevYearEnd = sameDayPriorYear(through);
    const priorYearWeekday = addDays(through, -52 * 7);
    const ranges = [
      ["Day vs yesterday",through,through,addDays(through,-1),addDays(through,-1),"previous day"],
      ["Day vs last week",through,through,addDays(through,-7),addDays(through,-7),"same weekday last week"],
      ["Day vs last year",through,through,priorYearWeekday,priorYearWeekday,"same weekday 52 weeks earlier"],
      ["Week to date",weekStart(through),through,addDays(weekStart(through),-7),addDays(through,-7),"same elapsed week"],
      ["Month to date",monthStart(m),through,monthStart(shiftMonth(m,-1)),sameDayPriorMonth(through),"same elapsed month"],
      ["Month to date YoY",monthStart(m),through,monthStart(prevYearEnd.slice(0,7)),prevYearEnd,"same elapsed month last year"],
      ["Quarter to date",quarterStart,through,monthStart(shiftMonth(quarterStart.slice(0,7),-3)),priorQuarterEnd,"same elapsed quarter"],
      ["Year to date",`${y}-01-01`,through,`${y-1}-01-01`,prevYearEnd,"same elapsed year"],
      ["Rolling 12 months",monthStart(shiftMonth(m,-11)),through,monthStart(shiftMonth(m,-23)),prevYearEnd,"preceding matching 12 months"]
    ];
    return ranges.map(([name,from,to,priorFrom,priorTo,comparison])=>{
      const current=executiveCoverage({index:source,branchIds,rulesByBranch,from,to});
      const prior=executiveCoverage({index:source,branchIds,rulesByBranch,from:priorFrom,to:priorTo});
      return {name,from,to,priorFrom,priorTo,comparison,current,prior,
        growth:current.complete && prior.complete && current.amount!==null && prior.amount!==null ? growth(current.amount,prior.amount) : null};
    });
  }

  // Management estimates use observed branch-days, never assume missing days are zero.
  // Targets and sales are matched within the same branches. No unrecorded
  // historical sales are imputed; all partial projections retain their scope.
  function scopedManagementMetrics({ through, today, index, branchIds, rulesByBranch={}, targets=[], from=monthStart(through.slice(0,7)), end=monthEnd(through.slice(0,7)), minDays=5 }) {
    const finished=through===today?addDays(through,-1):through;
    const goals=new Map();
    for(const row of targets) if(branchIds.includes(row.branch_id)&&Number.isFinite(Number(row.amount))&&Number(row.amount)>0)
      goals.set(row.branch_id,(goals.get(row.branch_id)||0)+Number(row.amount));
    const entries=branchIds.map(id=>{
      const rules=rulesByBranch[id]||makeRules("all",[]);
      const current=executiveCoverage({index,branchIds:[id],rulesByBranch,from,to:through});
      const elapsed=executiveCoverage({index,branchIds:[id],rulesByBranch,from,to:finished});
      // Closed-day transactions are part of recorded sales but not the selling-day rate.
      let sum=0,weight=0;
      for(let day=from;day<=finished;day=addDays(day,1)){
        const w=countSellingDays(day,day,rules),v=index.get(id)?.get(day);
        if(w>0&&v?.valid&&!v.invalid){sum+=v.amount;weight+=w;}
      }
      const future=countSellingDays(addDays(through,1),end,rules);
      const rate=weight>=minDays?sum/weight:null;
      const projected=current.amount===null||elapsed.invalid ? null :
        through>=end ? current.amount : rate===null ? null : current.amount+rate*future;
      return {id,current,elapsed,target:goals.get(id)||null,projected,rate};
    });
    const matched=entries.filter(x=>x.target!==null&&x.current.amount!==null);
    const forecasted=entries.filter(x=>x.projected!==null);
    const projectedTargeted=forecasted.filter(x=>x.target!==null);
    const total=(rows,f)=>rows.reduce((a,x)=>a+f(x),0);
    const target=matched.length?total(matched,x=>x.target):null;
    const actual=matched.length?total(matched,x=>x.current.amount):null;
    const projectionTarget=projectedTargeted.length?total(projectedTargeted,x=>x.target):null;
    return {entries,target,actual,achievement:target>0?actual/target:null,
      targetCount:matched.length,forecastCount:forecasted.length,projectedTargetCount:projectedTargeted.length,
      projected:forecasted.length?total(forecasted,x=>x.projected):null,
      projectedAchievement:projectionTarget>0?total(projectedTargeted,x=>x.projected)/projectionTarget:null,
      partial:forecasted.length!==branchIds.length||forecasted.some(x=>!x.elapsed.complete||!x.current.complete),
      observed:total(entries,x=>x.current.observed),expected:total(entries,x=>x.current.expected)};
  }

  function yearEndSalesProjection({ through, index, branchIds, rulesByBranch = {} }) {
    if (!branchIds.length) return null;
    const year = through.slice(0, 4);
    const from = `${year}-01-01`;
    const end = `${year}-12-31`;
    const lastFinishedDay = addDays(through, -1);
    let projected = 0;
    for (const id of branchIds) {
      const rules = rulesByBranch[id] || makeRules("all", []);
      const coverage = executiveCoverage({ index, branchIds: [id], rulesByBranch, from, to: lastFinishedDay });
      if (!coverage.complete || coverage.expected < 5) return null;
      const remaining = countSellingDays(through, end, rules);
      projected += coverage.amount + coverage.amount / coverage.expected * remaining;
    }
    return projected;
  }

  // Detail-only operational analytics. Reconciled summary history has no customer, product or fulfillment detail.
  function executiveOperations({ sales=[], facts=[], branchIds=[], from,to, staff=[], deliveryFees=[] }) {
    const ids=new Set(branchIds), people=new Map(staff.map(row=>[row.id,row.role]));
    const invoices=new Map(sales.filter(row=>ids.has(row.branch_id)&&row.sold_on>=from&&row.sold_on<=to).map(row=>[row.id,row]));
    const items=new Map(), fees=new Map(deliveryFees.map(row=>[row.sale_id,Number(row.amount)]));
    for(const row of facts) {
      if(row.summary||!ids.has(row.branchId)||!invoices.has(row.saleId)||!Number.isFinite(row.amount)||!Number.isFinite(row.quantity))continue;
      const v=items.get(row.saleId)||{positive:0,negative:0,positiveUnits:0,negativeUnits:0};
      if(row.quantity>0){v.positive+=row.amount;v.positiveUnits+=row.quantity;}
      if(row.quantity<0){v.negative+=row.amount;v.negativeUnits-=row.quantity;}
      items.set(row.saleId,v);
    }
    const groups=new Map(), geography=new Map(), fulfillment=new Map();
    let gross=0,returned=0,purchases=0,returnInvoices=0,unknown=0,feesTotal=0,feeMissing=0;
    const inc=(map,key,amount,count=1)=>{const v=map.get(key)||{key,amount:0,count:0};v.amount+=amount;v.count+=count;map.set(key,v);};
    for(const [id,sale] of invoices){
      const v=items.get(id);
      if(!v){unknown++;continue;}
      const hasPurchase=v.positiveUnits>0, hasReturn=v.negativeUnits>0;
      gross+=v.positive;returned-=v.negative;purchases+=Number(hasPurchase);returnInvoices+=Number(hasReturn);
      const role=people.get(sale.ps_id);
      inc(groups,role==="ae"?"Account Executive":role==="ps"?"Product Specialist":"Other / unassigned",v.positive+v.negative,Number(hasPurchase));
      if(!hasPurchase)continue;
      const city=String(sale.city||"").trim(),barangay=String(sale.barangay||"").trim();
      if(city&&barangay){
        const key=JSON.stringify([city.toLocaleLowerCase(),barangay.toLocaleLowerCase()]);
        const row=geography.get(key)||{city,barangay,amount:0,count:0,customers:new Set()};
        const customer=String(sale.customer_name||"").trim().toLocaleLowerCase();
        row.amount+=v.positive;row.count++;if(customer)row.customers.add(customer);geography.set(key,row);
      }
      const method=sale.fulfillment_method==="delivery"?"Delivery":sale.fulfillment_method==="pickup"?"Pick up":"Not specified";
      inc(fulfillment,method,v.positive);
      if(method==="Delivery"){
        const fee=fees.get(id);
        if(Number.isFinite(fee))feesTotal+=fee;else feeMissing++;
      }
    }
    const sorted=map=>[...map.values()].sort((a,b)=>b.amount-a.amount||String(a.key).localeCompare(String(b.key)));
    return {gross,returned,net:gross-returned,purchases,returnInvoices,unknown,
      returnValueRatio:gross>0?returned/gross:null,feesTotal,feeMissing,
      staff:sorted(groups),fulfillment:sorted(fulfillment),
      geography:[...geography.values()].filter(row=>row.customers.size>=5).map(({customers,...row})=>row).sort((a,b)=>b.amount-a.amount),
      suppressedGeographyGroups:[...geography.values()].filter(row=>row.customers.size<5).length};
  }

  // Coaching-only indicators: no composite score unless every approved component is verifiable.
  function executiveCoaching({facts=[],sales=[],profiles=[],targets=[],psCounts=[],branchIds=[],from,to}){
    const ids=new Set(branchIds),active=profiles.filter(p=>p.active&&p.role==="ps"&&ids.has(p.branch_id));
    const counts=new Map(),goals=new Map(),rows=new Map(),invoiceMap=new Map();
    active.forEach(p=>counts.set(p.branch_id,(counts.get(p.branch_id)||0)+1));
    targets.forEach(t=>{if(ids.has(t.branch_id)&&Number(t.amount)>0)goals.set(t.branch_id,(goals.get(t.branch_id)||0)+Number(t.amount));});
    active.forEach(p=>{
      const goal=goals.get(p.branch_id),count=counts.get(p.branch_id);
      rows.set(p.id,{id:p.id,branchId:p.branch_id,name:p.full_name||"PS",target:goal>0?Math.ceil(goal/count/50000)*50000:null,net:0,days:new Set(),invoices:new Map(),assists:new Map(),categories:new Map()});
    });
    for(const sale of sales)if(ids.has(sale.branch_id)&&sale.sold_on>=from&&sale.sold_on<=to)invoiceMap.set(sale.id,sale);
    for(const f of facts){
      const sale=invoiceMap.get(f.saleId),r=sale&&rows.get(sale.ps_id);
      if(!r||r.branchId!==sale.branch_id||!Number.isFinite(f.amount)||!Number.isFinite(f.quantity))continue;
      r.net+=f.amount;
      if(f.quantity>0){
        r.days.add(f.date);
        const inv=r.invoices.get(f.saleId)||{date:f.date,amount:0,codes:new Set()};
        inv.amount+=f.amount;if(f.barcode)inv.codes.add(f.barcode);r.invoices.set(f.saleId,inv);
        const category=f.category||"Unclassified";r.categories.set(category,(r.categories.get(category)||0)+f.amount);
      }
    }
    for(const c of psCounts){
      const r=rows.get(c.ps_id),date=String(c.counted_on||"").slice(0,10),n=Number(c.clients_assisted);
      if(r&&r.branchId===c.branch_id&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date&&date>=from&&date<=to&&c.clients_assisted!=null&&Number.isFinite(n)&&n>=0)r.assists.set(date,n);
    }
    return [...rows.values()].map(r=>{
      const inv=[...r.invoices.values()],matched=inv.filter(i=>r.assists.has(i.date)).length,assists=[...r.assists.values()].reduce((a,b)=>a+b,0);
      const category=[...r.categories].sort((a,b)=>b[1]-a[1])[0];
      // Only recorded assisted-count days are observable; a missing date breaks a streak.
      // A day with no purchase is not proof of attendance or complete transaction coverage.
      const countedDates=[...r.assists.keys()].sort();
      let noPurchaseDays=0,longestNoPurchaseRun=0,run=0,previous=null;
      for(const date of countedDates){
        if(r.days.has(date)){run=0;}else{
          noPurchaseDays++;run=previous&&addDays(previous,1)===date?run+1:1;
          longestNoPurchaseRun=Math.max(longestNoPurchaseRun,run);
        }
        previous=date;
      }
      const recordedPurchaseAmount=inv.reduce((a,b)=>a+b.amount,0);
      // Repeat-purchase indicator is limited to the same recorded PS and period.
      // Do not expose customer names or small repeat/nonrepeat cohorts.
      const customerPurchases=new Map();
      const normalize=value=>String(value||"").trim().toLowerCase().replace(/\s+/g," ");
      for(const invoiceId of r.invoices.keys()){
        const sale=invoiceMap.get(invoiceId);
        const identity=[sale?.customer_name,sale?.city,sale?.barangay].map(normalize);
        if(identity.some(value=>!value))continue;
        const key=JSON.stringify(identity);
        customerPurchases.set(key,(customerPurchases.get(key)||0)+1);
      }
      const repeatCount=[...customerPurchases.values()].filter(n=>n>1).length;
      const singleCount=customerPurchases.size-repeatCount;
      const publishRepeat=customerPurchases.size>=5&&[repeatCount,singleCount].every(n=>n===0||n>=5);
      return {id:r.id,branchId:r.branchId,name:r.name,target:r.target,net:r.net,achievement:r.target? r.net/r.target:null,
        recordedPurchaseDays:r.days.size,purchaseInvoices:inv.length,avgPurchase:inv.length?recordedPurchaseAmount/inv.length:null,
        purchaseSalesPerPurchaseDay:r.days.size?recordedPurchaseAmount/r.days.size:null,
        countedNoPurchaseDays:countedDates.length?noPurchaseDays:null,longestCountedNoPurchaseRun:countedDates.length?longestNoPurchaseRun:null,
        repeatCustomerShare:publishRepeat?repeatCount/customerPurchases.size:null,
        multiProductRate:inv.length?inv.filter(i=>i.codes.size>1).length/inv.length:null,assistDays:r.assists.size,assists,matched,
        conversion:assists>0?matched/assists:null,topCategory:category?.[0]||null,score:null};
    }).sort((a,b)=>b.net-a.net);
  }

  // Aggregate customer activity from the selected branch's recorded detail, not identity inference across branches.
  function executiveCustomers({sales=[],facts=[],branchIds=[],from,to,minCustomers=5}){
    if(!Number.isInteger(minCustomers)||minCustomers<5)throw Error("Customer reporting threshold must be at least five");
    const ids=new Set(branchIds),bySale=new Map(),customers=new Map();
    for(const f of facts){
      if(!ids.has(f.branchId)||f.date>to||f.summary||!Number.isFinite(f.amount)||!Number.isFinite(f.quantity))continue;
      const a=bySale.get(f.saleId)||{purchases:0,net:0};a.net+=f.amount;if(f.quantity>0)a.purchases++;bySale.set(f.saleId,a);
    }
    const norm=v=>String(v||"").trim().toLowerCase().replace(/\s+/g," ");
    let unidentified=0;
    for(const s of sales){
      const amount=bySale.get(s.id);if(!ids.has(s.branch_id)||s.sold_on>to||!amount)continue;
      const name=norm(s.customer_name),city=norm(s.city),barangay=norm(s.barangay);
      if(!name||!city||!barangay){if(amount.purchases&&s.sold_on>=from)unidentified++;continue;}
      const key=JSON.stringify([s.branch_id,name,city,barangay]),r=customers.get(key)||{purchaseIds:new Set(),periodIds:new Set(),last:null,priorPurchase:false,net:0};
      if(amount.purchases){r.purchaseIds.add(s.id);if(s.sold_on>=from)r.periodIds.add(s.id);else r.priorPurchase=true;if(!r.last||s.sold_on>r.last)r.last=s.sold_on;}
      r.net+=amount.net;customers.set(key,r);
    }
    const current=[...customers.values()].filter(r=>r.periodIds.size),enough=current.length>=minCustomers;
    const returning=current.filter(r=>r.purchaseIds.size>1),visits=current.reduce((a,r)=>a+r.periodIds.size,0);
    const returningFromPrior = current.filter(row => row.priorPurchase).length;
    const firstObserved = current.length - returningFromPrior;
    const publishCohorts = enough && [returningFromPrior, firstObserved].every(count => count === 0 || count >= minCustomers);
    const inactive=[...customers.values()].filter(r=>r.last&&r.last<=addDays(to,-90));
    // Each published recency bucket must pass the privacy floor, including its complement.
    // These are recorded purchase groups, not verified unique people or marketing lists.
    const history=[...customers.values()].filter(r=>r.last);
    const recencyBuckets=[{label:"0–30 days",count:0},{label:"31–60 days",count:0},{label:"61–89 days",count:0},{label:"90+ days",count:0}];
    for(const r of history){
      const days=Math.floor((toMs(to)-toMs(r.last))/DAY_MS);
      if(!Number.isFinite(days)||days<0)continue;
      recencyBuckets[days<=30?0:days<=60?1:days<90?2:3].count++;
    }
    const recencyTotal=recencyBuckets.reduce((n,r)=>n+r.count,0);
    const publishRecency=recencyTotal>=minCustomers&&recencyBuckets.every(r=>r.count===0||r.count>=minCustomers);
    const purchaseHistoryDays=history.length;
    const publishInactive=inactive.length>=minCustomers&&(purchaseHistoryDays-inactive.length===0||purchaseHistoryDays-inactive.length>=minCustomers);
    return {active:enough?current.length:null,repeatRate:enough?returning.length/current.length:null,
      firstObserved:publishCohorts?firstObserved:null,returningFromPrior:publishCohorts?returningFromPrior:null,
      frequency:enough?visits/current.length:null,averageRecordedLifetime:enough?current.reduce((a,r)=>a+r.net,0)/current.length:null,
      inactive90:publishInactive?inactive.length:null,recency:publishRecency?recencyBuckets.map(r=>({...r,share:r.count/recencyTotal})):null,unidentified};
  }

  // Measured change decomposition using comparable recorded traffic days only.
  // Compare matched branch-days, not merely equal numbers of traffic rows.
  function executiveDriverInputs({index,branchIds=[],rulesByBranch={},from,to,storeCounts=[],transactions=[]}){
    const coverage=executiveCoverage({index,branchIds,rulesByBranch,from,to});
    if(!coverage.complete||coverage.amount===null)return null;
    const ids=new Set(branchIds),required=new Set(),counts=new Map();
    const key=(b,d)=>JSON.stringify([b,d]);
    for(const id of ids){
      const rules=rulesByBranch[id]||makeRules("all",[]);
      for(let date=from;date<=to;date=addDays(date,1)){
        // Include recorded activity on nominally closed days, so the numerator and denominator align.
        if(isSellingDay(date,rules)||index?.get(id)?.get(date)?.valid)required.add(key(id,date));
      }
    }
    for(const row of storeCounts){
      const date=String(row.counted_on||"").slice(0,10),k=key(row.branch_id,date),n=Number(row.visitors);
      if(!required.has(k))continue;
      if(row.visitors==null||!Number.isInteger(n)||n<0||counts.has(k))return null;
      counts.set(k,n);
    }
    if(!required.size||counts.size!==required.size)return null;
    const purchases=new Set();
    for(const t of transactions){
      if(!ids.has(t.branchId)||t.date<from||t.date>to)continue;
      if(!required.has(key(t.branchId,t.date))||!t.id)return null;
      purchases.add(JSON.stringify([t.branchId,t.id]));
    }
    const visitors=[...counts.values()].reduce((a,b)=>a+b,0);
    if(visitors<=0||purchases.size<=0)return null;
    return {visitors,purchases:purchases.size,sales:coverage.amount};
  }

  // Deterministic management prompts: no forecast or financial claim without source evidence.
  function executiveReviewActions({metrics={},coverage={},quality={},inventory=[],coaching=[]}={}){
    const out=[];
    const add=(key,priority,title,detail)=>out.push({key,priority,title,detail});
    if(!coverage.complete)add("coverage","high","Confirm daily sales coverage","Review missing or invalid branch-day records before interpreting performance.");
    if(quality.missingTargets>0)add("targets","high","Review missing branch targets",quality.missingTargets+" authorized branch(es) lack a recorded target.");
    if(quality.duplicateInvoiceGroups>0)add("invoices","high","Review possible duplicate invoices",quality.duplicateInvoiceGroups+" invoice group(s) flagged; do not delete records automatically.");
    if(quality.invalidLineAmounts>0)add("amounts","high","Review invalid sales amounts",quality.invalidLineAmounts+" line(s) need validation against source documents.");
    if(coverage.complete&&Number.isFinite(metrics.achievement)&&Number.isFinite(metrics.expected)&&metrics.achievement<metrics.expected)
      add("pace","medium","Investigate below-target pace","Review counted traffic, conversion, average purchase value and stock availability before assigning a cause.");
    const stockouts=inventory.filter(r=>r.review==="Stockout candidate").length;
    if(stockouts)add("stock","medium","Review possible stockouts",stockouts+" product/branch record(s) have zero current stock and positive recorded net units.");
    const missing=coaching.filter(r=>r.target==null).length;
    if(missing)add("ps-target","medium","Verify PS target allocation",missing+" active PS record(s) lack a derived target.");
    if(quality.missingAddress>0||quality.unclassifiedLines>0)add("classification","review","Complete record classifications","Review missing addresses and product classifications before drawing market conclusions.");
    return out;
  }

  function executiveDrivers(current,prior){
    const valid=x=>x&&[x.visitors,x.purchases,x.sales].every(Number.isFinite)&&x.visitors>0&&x.purchases>0;
    if(!valid(current)||!valid(prior))return null;
    const c0=prior.purchases/prior.visitors,c1=current.purchases/current.visitors,t0=prior.sales/prior.purchases,t1=current.sales/current.purchases;
    return {traffic:(current.visitors-prior.visitors)*c0*t0,conversion:current.visitors*(c1-c0)*t0,ticket:current.visitors*c1*(t1-t0),change:current.sales-prior.sales};
  }

  // Rank review priorities by measured negative contribution, not assumed causal factors.
  function executiveDriverReview(drivers){
    if(!drivers||![drivers.traffic,drivers.conversion,drivers.ticket,drivers.change].every(Number.isFinite))return null;
    const residual=drivers.traffic+drivers.conversion+drivers.ticket-drivers.change;
    if(!Number.isFinite(residual)||Math.abs(residual)>Math.max(.005,Math.abs(drivers.change)*1e-10))return null;
    const reviews=[
      {key:"traffic",label:"Walk-in traffic",amount:drivers.traffic,review:"Check visitor counts, footfall by day, and recorded campaign dates before adjusting field marketing."},
      {key:"conversion",label:"Conversion",amount:drivers.conversion,review:"Review counted visitors, purchase invoices, stock availability and documented customer objections before coaching."},
      {key:"ticket",label:"Net sales per purchase",amount:drivers.ticket,review:"Inspect product and payment mix, discounts, returns and multi-product purchases before changing offers."},
    ];
    return reviews.filter(row=>row.amount<-.005).sort((a,b)=>Math.round(a.amount*100)-Math.round(b.amount*100)||a.key.localeCompare(b.key));
  }

  // Cost inputs must be explicit, period-matched accounting records; never substitute SRP.
  function executiveProfitability({netSales,costOfGoods,otherIncome,operatingExpenses,fixedCosts,variableCosts,averageInventoryCost,complete=false}={}){
    const valid=v=>typeof v==="number"&&Number.isFinite(v);
    const out={grossProfit:null,grossMargin:null,netIncome:null,netMargin:null,expenseRatio:null,breakEven:null,gmroi:null};
    if(!complete||!valid(netSales)||!valid(costOfGoods))return out;
    out.grossProfit=netSales-costOfGoods;
    if(netSales>0)out.grossMargin=out.grossProfit/netSales;
    if(valid(otherIncome)&&valid(operatingExpenses)){out.netIncome=out.grossProfit+otherIncome-operatingExpenses;if(netSales>0){out.netMargin=out.netIncome/netSales;out.expenseRatio=operatingExpenses/netSales;}}
    if(netSales>0&&valid(fixedCosts)&&valid(variableCosts)&&variableCosts<netSales)out.breakEven=fixedCosts/(1-variableCosts/netSales);
    if(valid(averageInventoryCost)&&averageInventoryCost>0)out.gmroi=out.grossProfit/averageInventoryCost;
    return out;
  }

  // Inventory review is advisory; stock snapshots are current and demand is recorded, not certified.
  function executiveInventory({products=[],facts=[],coverageFacts=facts,branchIds=[],rulesByBranch={},today,days=90}){
    const ids=new Set(branchIds),from=addDays(today,1-days),activity=new Map(),key=(b,c)=>JSON.stringify([b,String(c||"")]);
    const coverageIndex=executiveCoverageIndex(coverageFacts),detailIndex=executiveCoverageIndex(facts.filter(f=>!f.summary));
    const branchCoverage=new Map(),invalidProducts=new Set(),weekFrom=addDays(today,-83);
    for(const id of ids){
      const coverage=executiveCoverage({index:coverageIndex,branchIds:[id],rulesByBranch,from,to:today});
      const detail=executiveCoverage({index:detailIndex,branchIds:[id],rulesByBranch,from,to:today});
      branchCoverage.set(id,{...detail,complete:coverage.complete&&detail.complete&&coverage.summaryDays===0});
    }
    for(const f of facts){
      if(!ids.has(f.branchId)||f.summary||f.date<from||f.date>today)continue;
      if(!f.barcode||!Number.isFinite(f.quantity)||!Number.isFinite(f.amount)){invalidProducts.add(f.branchId);continue;}
      const k=key(f.branchId,f.barcode),v=activity.get(k)||{units:0,amount:0,purchaseDays:new Set(),weeks:Array(12).fill(0)};
      v.units+=f.quantity;v.amount+=f.amount;
      if(f.quantity>0){
        v.purchaseDays.add(f.date);
        if(f.date>=weekFrom){const week=Math.floor((toMs(f.date)-toMs(weekFrom))/DAY_MS/7);if(week>=0&&week<12)v.weeks[week]+=f.quantity;}
      }
      activity.set(k,v);
    }
    const rows=products.filter(p=>ids.has(p.branch_id)).map(p=>{
      const v=activity.get(key(p.branch_id,p.barcode)),qty=p.quantity==null?null:Number(p.quantity);
      const coverage=branchCoverage.get(p.branch_id),complete=!!coverage?.complete&&!invalidProducts.has(p.branch_id);
      const stock=Number.isFinite(qty)&&qty>=0?qty:null,netUnits=v?v.units:complete?0:null,netSales=v?v.amount:complete?0:null,rate=netUnits>0?netUnits/days:null;
      let xyz=null,variation=null;
      // Twelve consecutive seven-day buckets of gross purchases; no inferred zero from missing dates.
      if(complete&&days>=84&&v){
        const mean=v.weeks.reduce((a,b)=>a+b,0)/12;
        if(mean>0){variation=Math.sqrt(v.weeks.reduce((a,b)=>a+(b-mean)**2,0)/12)/mean;xyz=variation<=.5?"X":variation<=1?"Y":"Z";}
      }
      return {branchId:p.branch_id,barcode:p.barcode,product:p.model_description||p.barcode,stock,netUnits,netSales,
        purchaseDays:v?.purchaseDays.size||0,historyComplete:complete,historyDays:days,daysSupply:complete&&stock!==null&&rate?stock/rate:null,
        detailCoverage:complete?"Complete detail days":(coverage?.observed??0)+"/"+(coverage?.expected??0)+" selling days; incomplete detail",xyz,variation,
        oldSerials:Number(p.days90)||0,review:stock===null?"Stock unconfirmed":stock===0&&netUnits>0?"Stockout candidate":stock>0&&!v?complete?"Stock with zero recorded purchases":"Stock with no recorded activity":complete&&stock>0&&rate&&stock/rate>90?"High days of supply":"Review normally",abc:null};
    });
    for(const id of ids){
      const ordered=rows.filter(r=>r.branchId===id&&r.netSales>0).sort((a,b)=>b.netSales-a.netSales),total=ordered.reduce((a,r)=>a+r.netSales,0);
      let cumulative=0;for(const r of ordered){r.abc=cumulative/total<.8?"A":cumulative/total<.95?"B":"C";cumulative+=r.netSales;}
    }
    return rows.sort((a,b)=>(b.netSales||0)-(a.netSales||0));
  }

  // Counts branch/barcode positions, not peso value or physical units. Classification is advisory.
  // Incomplete demand evidence, unknown balances and zero-stock positions are not forced into a category.
  // Proposed weights are a preview, not an approved personnel evaluation policy.
  const executiveScorecardWeights = Object.freeze({achievement:40,conversion:20,average:15,attachment:10,consistency:10,compliance:5});
  function executiveScorecard({values={},verified={},weights=executiveScorecardWeights,benchmarks={}}={}){
    const keys=Object.keys(executiveScorecardWeights);
    if(!keys.every(k=>typeof weights[k]==="number"&&Number.isFinite(weights[k])&&weights[k]>=0&&weights[k]<=100)||
      Math.abs(keys.reduce((n,k)=>n+weights[k],0)-100)>1e-8)throw Error("Scorecard weights must total 100%");
    const metrics=keys.map(key=>{
      const value=typeof values[key]==="number"&&Number.isFinite(values[key])&&values[key]>=0?values[key]:null;
      const benchmark=typeof benchmarks[key]==="number"&&Number.isFinite(benchmarks[key])&&benchmarks[key]>0?benchmarks[key]:null;
      const score=verified[key]===true&&value!==null&&benchmark!==null?Math.min(1,value/benchmark):null;
      return {key,weight:weights[key],value,benchmark,score,weighted:score===null?null:score*weights[key]};
    });
    return {metrics,score:metrics.every(r=>r.weight===0||r.score!==null)?metrics.reduce((n,r)=>n+(r.weighted??0),0):null};
  }

  // One level at a time. Never materialize a company-wide nested tree or include a summary row as an invoice.
  const executiveDrillLevels=["company","district","branch","category","subcategory","brand","product","transaction"];
  function executiveDrilldown({facts=[],branches=[],branchIds=[],from,to,path=[]}={}){
    if(!Array.isArray(path)||path.length>=executiveDrillLevels.length||typeof from!=="string"||typeof to!=="string"||from>to)return null;
    const ids=new Set(branchIds),byId=new Map(branches.filter(b=>ids.has(b.id)).map(b=>[b.id,b]));
    const normalized=(v,fallback)=>String(v??"").trim()||fallback;
    const groups=new Map();let matching=0,invalid=0;
    for(const f of facts){
      if(f.summary||!byId.has(f.branchId)||f.date<from||f.date>to||typeof f.date!=="string"||!f.saleId)continue;
      const b=byId.get(f.branchId);
      const barcode=normalized(f.barcode,""),product=normalized(f.product,"Unnamed product");
      const keys=["company",String(b.district_id||""),String(b.id),normalized(f.category,"Unclassified"),normalized(f.subCategory,"Unclassified"),normalized(f.brand,"Unbranded"),JSON.stringify([barcode,barcode?"":product]),String(f.saleId)];
      if(!path.every((v,i)=>v===keys[i]))continue;
      matching++;
      if(!Number.isFinite(f.amount)||!Number.isFinite(f.quantity)){invalid++;continue;}
      const labels=["Authorized company scope",normalized(b.districtName,"Unassigned district"),normalized(b.name,"Unavailable branch"),keys[3],keys[4],keys[5],product+(barcode?" · "+barcode:""),normalized(f.invoiceNumber,"Recorded transaction")+" · "+f.date];
      const level=path.length,key=keys[level],g=groups.get(key)||{key,label:labels[level],amount:0,units:0,invoices:new Set(),date:f.date};
      g.amount+=f.amount;g.units+=f.quantity;g.invoices.add(String(f.saleId));groups.set(key,g);
    }
    return {level:executiveDrillLevels[path.length],matching,invalid,rows:[...groups.values()].map(({invoices,...g})=>({...g,transactions:invoices.size})).sort((a,b)=>b.amount-a.amount||a.label.localeCompare(b.label)||a.key.localeCompare(b.key))};
  }

  function executiveTransferReview(rows) {
    const donors = new Map();
    for (const row of rows) {
      if (!row.historyComplete || row.historyDays < 90 || !row.barcode ||
          !(row.stock > 0) || !(row.daysSupply > 90)) continue;
      const previous = donors.get(row.barcode);
      if (!previous || row.daysSupply > previous.daysSupply ||
          (row.daysSupply === previous.daysSupply && row.branchId < previous.branchId)) {
        donors.set(row.barcode, row);
      }
    }
    return rows.flatMap(receiver => {
      const donor = donors.get(receiver.barcode);
      if (!donor || !receiver.historyComplete || receiver.historyDays < 90 ||
          receiver.stock !== 0 || !(receiver.netUnits > 0) || receiver.branchId === donor.branchId) return [];
      return [{ donor, receiver }];
    }).sort((a, b) => b.receiver.netUnits - a.receiver.netUnits ||
      a.receiver.barcode.localeCompare(b.receiver.barcode) || a.receiver.branchId.localeCompare(b.receiver.branchId));
  }

  function executiveInventoryHealth(rows = [], { slowPurchaseDays = 3, overstockDays = 90, minimumHistoryDays = 90 } = {}) {
    if (!Number.isInteger(slowPurchaseDays) || slowPurchaseDays < 1 ||
        !Number.isFinite(overstockDays) || overstockDays <= 0 ||
        !Number.isInteger(minimumHistoryDays) || minimumHistoryDays < 90) throw new Error("Invalid inventory health thresholds");
    const categories = ["Healthy inventory", "Overstock", "Slow-moving inventory", "Dead stock candidate", "Unclassified", "Zero stock"];
    const groups = Object.fromEntries(categories.map(label => [label, []]));
    const seen = new Set();
    for (const row of rows) {
      const key = JSON.stringify([row.branchId, row.barcode]);
      if (!row.branchId || !row.barcode || seen.has(key)) continue;
      seen.add(key);
      let category = "Unclassified";
      if (row.stock === 0) category = "Zero stock";
      else if (Number.isFinite(row.stock) && row.stock > 0 && row.historyComplete === true &&
               row.historyDays >= minimumHistoryDays && Number.isInteger(row.purchaseDays) && row.purchaseDays >= 0) {
        if (row.purchaseDays === 0 && row.netUnits === 0) category = "Dead stock candidate";
        else if (row.purchaseDays > 0 && Number.isFinite(row.netUnits) && row.netUnits > 0) {
          if (row.purchaseDays <= slowPurchaseDays) category = "Slow-moving inventory";
          else if (Number.isFinite(row.daysSupply) && row.daysSupply > overstockDays) category = "Overstock";
          else if (Number.isFinite(row.daysSupply) && row.daysSupply >= 0) category = "Healthy inventory";
        }
      }
      groups[category].push(row);
    }
    return categories.map(label => ({ label, count: groups[label].length, rows: groups[label] }));
  }

  function executiveCampaigns({events=[],facts=[],branchIds=[],through,rulesByBranch={},maxDays=366}){
    const index=executiveCoverageIndex(facts),ids=new Set(branchIds);
    return events.filter(e=>!e.cancelled_at&&!e.closed&&(e.campaign_type||e.kind==="promotion")&&e.starts_on<=through&&e.ends_on>=e.starts_on).slice(0,100).map(e=>{
      const branches=(e.branch_ids?.length?e.branch_ids:[...ids]).filter(id=>ids.has(id));
      const end=e.ends_on<through?e.ends_on:through,days=Math.floor((toMs(end)-toMs(e.starts_on))/DAY_MS)+1;
      if(!branches.length||days<1||days>maxDays||e.weekdays?.length)return null;
      const calc=(from,to)=>executiveCoverage({index,branchIds:branches,from,to,rulesByBranch});
      const before=calc(addDays(e.starts_on,-days),addDays(e.starts_on,-1)),during=calc(e.starts_on,end);
      const afterEnd=addDays(e.ends_on,days),after=afterEnd<=through?calc(addDays(e.ends_on,1),afterEnd):null;
      return {id:e.id,branchIds:branches,title:e.title,from:e.starts_on,to:end,branches:branches.length,before,during,after, beforeRange:{from:addDays(e.starts_on,-days),to:addDays(e.starts_on,-1)},duringRange:{from:e.starts_on,to:end},afterRange:after?{from:addDays(e.ends_on,1),to:afterEnd}:null,
        difference:before.complete&&during.complete&&before.amount!==null&&during.amount!==null?during.amount-before.amount:null};
    }).filter(Boolean);
  }

  const api = {
    executiveScorecard, executiveScorecardWeights, executiveDrilldown, executiveInventory, executiveInventoryHealth, executiveTransferReview, executiveCampaigns, executiveCoaching, executiveCustomers, executiveDriverInputs, executiveDrivers, executiveDriverReview, executiveReviewActions, executiveProfitability,
    executiveMetrics, executiveQualityRecords, executiveQualityExtended, qualitySourceKey, executiveDataQuality, executiveCoverageIndex, executiveCoverage, executivePeriodComparisons, executiveOperations,
    yearEndSalesProjection, scopedManagementMetrics,
    salesLineAmount, createSalesFactReader,
    inventorySummary, inventoryForecast, inventoryMonthsOnHand, salesSummary,
    paymentMix, comparisonPaymentMode, buildInsights, UNSPECIFIED,
    RULES, addDays, weekday, daysInMonth, monthStart, monthEnd, shiftMonth, weekStart,
    sameDayPriorMonth, sameDayPriorYear, growth, sumDaily, dailyTotals, parseHolidays, makeRules,
    isSellingDay, countSellingDays, forecastMonth, requiredPace, expectedFraction, cumulativeSeries,
    groupTrend, achievement, topAndBottom, average, walkInSummary, calendarOccursOn, calendarOccursBetween,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.BranchlineAnalytics = api;
})(typeof window !== "undefined" ? window : globalThis);
