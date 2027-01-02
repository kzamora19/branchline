"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const A=require("./analytics.js");

test("R6 executive metrics include signed returns, keep scope-aware missing figures unavailable, and use store counts",()=>{
  const input={month:"2026-11",through:"2026-11-10",today:"2026-11-10",rules:A.makeRules("all",[]),
    daily:{"2026-11-01":1000,"2026-11-03":-200,"2025-11-01":400},target:2000,
    transactions:[{id:"p1",branchId:"s",date:"2026-11-01"},{id:"p1",branchId:"s",date:"2026-11-01"}],
    storeCounts:[{branch_id:"s",counted_on:"2026-11-01",visitors:10}],
    priorAvailable:true,currentAvailable:true,targetCoverageComplete:true};
  const m=A.executiveMetrics(input);
  assert.equal(m.actual,800);
  assert.equal(m.previous,400);
  assert.equal(m.yoy,1);
  assert.equal(m.target,2000);
  assert.equal(m.achievement,.4);
  assert.equal(m.transactions,1);
  assert.equal(m.netSalesPerPurchase,800);
  assert.equal(m.conversion,.1);
  assert.equal(m.trafficCoverage,1);
  assert.equal(m.grossProfit,null);
  assert.equal(m.grossMargin,null);
  assert.equal(m.expectedSeries.at(-1).value,2000);
  const missing=A.executiveMetrics({...input,currentAvailable:false,priorAvailable:false,targetCoverageComplete:false});
  for(const field of ["actual","previous","yoy","target","achievement","transactions","netSalesPerPurchase","conversion","grossProfit","grossMargin"])assert.equal(missing[field],null,field);
  assert.equal(A.executiveMetrics({...input,storeCounts:[]}).conversion,null);
});

test("R6 quality checks are branch/date scoped and do not count return invoices as purchases",()=>{
  const sales=[
    {branch_id:"s",sold_on:"2026-11-01",invoice_number:"A",city:"Santiago",barangay:"B",ps_id:"ps"},
    {branch_id:"s",sold_on:"2026-11-02",invoice_number:" a ",city:"",barangay:"B",ps_id:null},
    {branch_id:"s",sold_on:"2026-11-02",invoice_number:"RET-1"},
    {branch_id:"other",sold_on:"2026-11-02",invoice_number:"A"},
    {branch_id:"s",sold_on:"2026-10-01",invoice_number:"A"}
  ];
  const facts=[{branchId:"s",date:"2026-11-01",category:"",subCategory:"TV",amount:100,quantity:1},
    {branchId:"other",date:"2026-11-01",category:"",amount:NaN,quantity:1}];
  assert.deepEqual(A.executiveDataQuality({sales,facts,branchIds:["s"],targetBranchIds:[],from:"2026-11-01",to:"2026-11-30"}),{
    invoicesReviewed:2,missingAddress:1,missingInvoice:0,duplicateInvoiceGroups:1,unassignedInvoices:1,unclassifiedLines:1,invalidLineAmounts:0,missingTargets:1
  });
});

test("R6 dashboard is restricted to managers and uses selling prices with test sales excluded",()=>{
  const app=fs.readFileSync(path.join(__dirname,"auth-app.js"),"utf8");
  const start=app.indexOf("function executiveDashboardPanel()");
  const end=app.indexOf("function renderOverview()",start);
  assert.ok(start>0&&end>start);
  const body=app.slice(start,end);
  assert.match(body,/\["manager","district_manager","admin"\]\.includes\(currentProfile.role\)/);
  assert.match(body,/analyticsFacts\(ids, "price", true\)/);
  assert.match(body,/Verified acquisition-cost records required/);
  assert.match(app,/executiveDashboardPanel\(\)\}<details class="overview-summary" open><summary>Sales totals/);
});


test("R6 branch-day coverage distinguishes explicit zero, missing day, invalid record and unrelated branch",()=>{
  const facts=[
    {branchId:"s",date:"2026-11-01",amount:100},
    {branchId:"s",date:"2026-11-02",amount:0,summary:true},
    {branchId:"other",date:"2026-11-03",amount:900},
    {branchId:"s",date:"2026-11-04",amount:NaN}
  ];
  const index=A.executiveCoverageIndex(facts);
  const args={index,branchIds:["s"],from:"2026-11-01"};
  const complete=A.executiveCoverage({...args,to:"2026-11-02"});
  assert.equal(complete.amount,100);assert.equal(complete.complete,true);assert.equal(complete.summaryDays,1);
  const partial=A.executiveCoverage({...args,to:"2026-11-03"});
  assert.equal(partial.amount,100);assert.equal(partial.observed,2);assert.equal(partial.expected,3);assert.equal(partial.status,"partial");
  const absent=A.executiveCoverage({...args,from:"2026-11-03",to:"2026-11-03"});
  assert.equal(absent.amount,null);assert.equal(absent.status,"unavailable");
  const zero=A.executiveCoverage({...args,from:"2026-11-02",to:"2026-11-02"});
  assert.equal(zero.amount,0);
  const invalid=A.executiveCoverage({...args,to:"2026-11-04"});
  assert.equal(invalid.amount,null);assert.equal(invalid.status,"invalid");
  assert.equal(A.executiveCoverage({...args,branchIds:["s","other"],to:"2026-11-02"}).complete,false);
});

test("R6 comparisons clamp dates, handle leap years, and withhold growth on partial periods",()=>{
  const facts=[
    {branchId:"s",date:"2026-03-31",amount:200},
    {branchId:"s",date:"2026-03-30",amount:100},
    {branchId:"s",date:"2026-03-24",amount:50},
    {branchId:"s",date:"2026-02-28",amount:80},
    {branchId:"s",date:"2025-03-31",amount:70},
    {branchId:"s",date:"2025-04-01",amount:80}
  ];
  const rows=A.executivePeriodComparisons({through:"2026-03-31",facts,branchIds:["s"]});
  assert.equal(rows.length,9);
  assert.equal(rows.find(r=>r.name==="Day vs yesterday").growth,1);
  assert.equal(rows.find(r=>r.name==="Day vs last week").growth,3);
  const lastYear=rows.find(r=>r.name==="Day vs last year");
  assert.equal(lastYear.priorFrom,"2025-04-01");
  assert.equal(lastYear.priorTo,lastYear.priorFrom);
  assert.equal(lastYear.growth,1.5);
  const m=rows.find(r=>r.name==="Month to date");
  assert.equal(m.priorTo,"2026-02-28");assert.equal(m.growth,null);
  assert.equal(rows.find(r=>r.name==="Quarter to date").priorFrom,"2025-10-01");
  assert.equal(rows.find(r=>r.name==="Rolling 12 months").from,"2025-04-01");
  const leap=A.executivePeriodComparisons({through:"2024-02-29",branchIds:["s"]});
  assert.equal(leap.find(r=>r.name==="Month to date YoY").priorTo,"2023-02-28");
});

test("Year-end sales projection uses completed recorded days and branch-specific pace", () => {
  const through = "2026-01-06";
  const branchIds = ["a", "b"];
  const rulesByBranch = { a: A.makeRules("all", []), b: A.makeRules("all", ["2026-02-01"]) };
  const facts = branchIds.flatMap((branchId, i) => Array.from({ length: 5 }, (_, day) => ({
    branchId, date: A.addDays("2026-01-01", day), amount: (i + 1) * 100,
  })));
  const args = { through, branchIds, rulesByBranch };
  const index = A.executiveCoverageIndex([...facts, { branchId: "a", date: through, amount: 9000 }]);
  assert.equal(A.yearEndSalesProjection({ ...args, index }), 365 * 100 + 364 * 200);
  assert.equal(A.yearEndSalesProjection({ ...args, index: A.executiveCoverageIndex(facts.slice(1)) }), null);
  assert.equal(A.yearEndSalesProjection({ ...args, index, through: "2026-01-05" }), null);
});

test("Return reason lookup limits selected invoices and discards replies after an account change", async () => {
  const vm = require("node:vm");
  const source = fs.readFileSync(path.join(__dirname, "auth-app.js"), "utf8");
  const scope = new Set(["s"]);
  const sales = [
    { id: "return", branch_id: "s", sold_on: "2026-11-02", invoice_number: "RET-1" },
    { id: "foreign", branch_id: "other", sold_on: "2026-11-02", invoice_number: "RET-2" },
    { id: "purchase", branch_id: "s", sold_on: "2026-11-02", invoice_number: "INV-1" },
  ];
  const status = {}, table = {};
  const form = { isConnected: true, querySelector: selector => selector.includes("status") ? status : table };
  let modal, reply, queried;
  const c = vm.createContext({
    window: { BranchlineAnalytics: A },
    currentProfile: { id: "manager", role: "manager" }, demoStore: null, ui: { period: "month" },
    scopeBranchIds: () => scope, anchorMonth: () => "2026-11", localISODate: () => "2026-11-03",
    analyticsFacts: () => sales.map(sale => ({ saleId: sale.id, date: sale.sold_on, amount: -50,
      quantity: sale.id === "purchase" ? 1 : -1 })),
    visibleSales: () => sales, branchName: id => id, formatMoney: String, openModal: options => { modal = options; },
    client: { from(tableName) {
      assert.equal(tableName, "sales_returns");
      return { select(columns) {
        assert.equal(columns, "return_sale_id,reason");
        return { in(column, ids) {
          assert.equal(column, "return_sale_id");
          queried = Array.from(ids);
          return new Promise(resolve => { reply = resolve; });
        } };
      } };
    } },
  });
  const reportStart = source.indexOf("  function openRecordedSaleReturns()");
  vm.runInContext(source.match(/^  function escapeHTML\(value\) \{[\s\S]*?^  \}/m)[0], c);
  vm.runInContext(source.slice(reportStart, source.indexOf("  function executiveDashboardPanel()", reportStart)), c);
  c.openRecordedSaleReturns();
  const first = modal.onReady(form);
  assert.deepEqual(queried, ["return"]);
  reply({ data: [{ return_sale_id: "return", reason: "<example>" }] });
  await first;
  assert.match(table.innerHTML, /RET-1[\s\S]*&lt;example&gt;/);
  assert.doesNotMatch(table.innerHTML, /RET-2|INV-1/);
  const previous = table.innerHTML;
  const second = modal.onReady(form);
  c.currentProfile = { id: "another-manager", role: "manager" };
  reply({ data: [{ return_sale_id: "return", reason: "Stale response" }] });
  await second;
  assert.equal(table.innerHTML, previous);
  c.currentProfile = { id: "staff", role: "ps" };
  modal = null;
  c.openRecordedSaleReturns();
  assert.equal(modal, null);
});

test("R6 operations separate returns, staff roles and fees; location reporting suppresses small customer groups",()=>{
  const sales=[],facts=[],deliveryFees=[];
  for(let i=1;i<=5;i++){
    sales.push({id:"p"+i,branch_id:"s",sold_on:"2026-11-01",ps_id:i===1?"ae":"ps",customer_name:"Synthetic customer "+i,city:"City A",barangay:"Barangay A",fulfillment_method:i===1?"delivery":"pickup"});
    facts.push({saleId:"p"+i,branchId:"s",date:"2026-11-01",quantity:1,amount:100});
  }
  deliveryFees.push({sale_id:"p1",amount:25});
  sales.push({id:"r1",branch_id:"s",sold_on:"2026-11-02",ps_id:"ae",invoice_number:"RET-1",city:"City B",barangay:"B"});
  facts.push({saleId:"r1",branchId:"s",date:"2026-11-02",quantity:-1,amount:-50});
  for(let i=1;i<=5;i++){
    sales.push({id:"x"+i,branch_id:"s",sold_on:"2026-11-02",ps_id:"ps",customer_name:"Same synthetic customer",city:"City B",barangay:"B"});
    facts.push({saleId:"x"+i,branchId:"s",date:"2026-11-02",quantity:1,amount:20});
  }
  sales.push({id:"out",branch_id:"other",sold_on:"2026-11-01"});
  facts.push({saleId:"out",branchId:"other",date:"2026-11-01",quantity:1,amount:10000});
  const o=A.executiveOperations({sales,facts,branchIds:["s"],from:"2026-11-01",to:"2026-11-30",staff:[{id:"ae",role:"ae"},{id:"ps",role:"ps"}],deliveryFees});
  assert.equal(o.gross,600);assert.equal(o.returned,50);assert.equal(o.net,550);assert.equal(o.purchases,10);
  assert.equal(o.returnInvoices,1);assert.equal(o.feesTotal,25);assert.equal(o.feeMissing,0);
  assert.equal(o.staff.find(r=>r.key==="Account Executive").amount,50);
  assert.equal(o.geography.length,1);assert.equal(o.geography[0].count,5);
  assert.equal(o.suppressedGeographyGroups,1);assert.equal(Object.hasOwn(o.geography[0],"customers"),false);
});


test("R6 coaching excludes AEs and rounds PS targets up",()=>{
  const profiles=[{id:"p",role:"ps",active:true,branch_id:"s"},{id:"q",role:"ps",active:true,branch_id:"s"},{id:"ae",role:"ae",active:true,branch_id:"s"}];
  const sales=[{id:"i",ps_id:"p",branch_id:"s",sold_on:"2026-11-02"},{id:"j",ps_id:"ae",branch_id:"s",sold_on:"2026-11-02"}];
  const facts=[{saleId:"i",date:"2026-11-02",quantity:1,amount:100,barcode:"a"},{saleId:"i",date:"2026-11-02",quantity:1,amount:200,barcode:"b"},{saleId:"j",date:"2026-11-02",quantity:1,amount:100000}];
  const r=A.executiveCoaching({profiles,sales,facts,targets:[{branch_id:"s",amount:1910000}],psCounts:[{ps_id:"p",branch_id:"s",counted_on:"2026-11-02",clients_assisted:4}],branchIds:["s"],from:"2026-11-01",to:"2026-11-30"});
  assert.equal(r.length,2);assert.equal(r[0].target,1000000);assert.equal(r[0].net,300);assert.equal(r[0].conversion,.25);assert.equal(r[0].multiProductRate,1);assert.equal(r[0].score,null);
});
test("PS productivity and no-purchase streaks use recorded dates, not assumed attendance",()=>{
  const profiles=[{id:"p",role:"ps",active:true,branch_id:"s"},{id:"q",role:"ps",active:true,branch_id:"s"},{id:"ae",role:"ae",active:true,branch_id:"s"}];
  const sales=[{id:"a",ps_id:"p",branch_id:"s",sold_on:"2026-11-03"}];
  const facts=[{saleId:"a",date:"2026-11-03",quantity:1,amount:800,barcode:"x"},{saleId:"a",date:"2026-11-03",quantity:1,amount:200,barcode:"y"}];
  const psCounts=["01","02","03","05","06","08","0x"].map(day=>({ps_id:"p",branch_id:"s",counted_on:"2026-11-"+day,clients_assisted:3}));
  psCounts.push({ps_id:"q",branch_id:"other",counted_on:"2026-11-01",clients_assisted:2});
  const rows=A.executiveCoaching({profiles,sales,facts,targets:[{branch_id:"s",amount:1910000}],psCounts,branchIds:["s"],from:"2026-11-01",to:"2026-11-30"});
  const p=rows.find(r=>r.id==="p"),q=rows.find(r=>r.id==="q");
  assert.equal(rows.length,2);
  assert.equal(p.target,1000000);
  assert.equal(p.purchaseSalesPerPurchaseDay,1000);
  assert.equal(p.assistDays,6);
  assert.equal(p.countedNoPurchaseDays,5);
  assert.equal(p.longestCountedNoPurchaseRun,2);
  assert.equal(q.countedNoPurchaseDays,null);
  assert.equal(q.longestCountedNoPurchaseRun,null);
  assert.equal(q.purchaseSalesPerPurchaseDay,null);
  assert.equal(p.score,null);
});
test("PS repeat purchase share protects small cohorts and excludes other PS and missing identifiers",()=>{
  const profiles=[{id:"p",role:"ps",active:true,branch_id:"s"},{id:"q",role:"ps",active:true,branch_id:"s"}];
  const sales=[],facts=[];
  for(let i=0;i<10;i++)for(let j=0;j<(i<5?2:1);j++){
    const id=i+"-"+j;
    sales.push({id,ps_id:"p",branch_id:"s",sold_on:"2026-11-03",customer_name:"Demo "+i,city:"C",barangay:"B"});
    facts.push({saleId:id,date:"2026-11-03",quantity:1,amount:100,barcode:"x"});
  }
  sales.push({id:"other",ps_id:"q",branch_id:"s",sold_on:"2026-11-03",customer_name:"Demo 5",city:"C",barangay:"B"});
  facts.push({saleId:"other",date:"2026-11-03",quantity:1,amount:100,barcode:"x"});
  sales.push({id:"missing",ps_id:"p",branch_id:"s",sold_on:"2026-11-03",customer_name:"Unidentified"});
  facts.push({saleId:"missing",date:"2026-11-03",quantity:1,amount:100,barcode:"x"});
  const input={profiles,sales,facts,branchIds:["s"],from:"2026-11-01",to:"2026-11-30"};
  const p=A.executiveCoaching(input).find(r=>r.id==="p");
  assert.equal(p.repeatCustomerShare,.5);
  assert.equal(A.executiveCoaching({...input,sales:sales.slice(0,7)}).find(r=>r.id==="p").repeatCustomerShare,null);
  assert.doesNotMatch(JSON.stringify(p),/Demo |Unidentified/);
});
test("R6 customer analytics suppress small groups and count repeat invoice activity",()=>{
  const sales=[],facts=[];
  for(let i=0;i<5;i++){sales.push({id:"i"+i,branch_id:"s",sold_on:"2026-11-02",customer_name:"Demo "+i,city:"A",barangay:"B"});facts.push({saleId:"i"+i,branchId:"s",date:"2026-11-02",amount:100,quantity:1});}
  sales.push({...sales[0],id:"prior",sold_on:"2026-10-01"});facts.push({saleId:"prior",branchId:"s",date:"2026-10-01",amount:50,quantity:1});
  const input={sales,facts,branchIds:["s"],from:"2026-11-01",to:"2026-11-30"};
  const result=A.executiveCustomers(input);assert.equal(result.active,5);assert.equal(result.repeatRate,.2);assert.equal(result.averageRecordedLifetime,110);
  assert.equal(A.executiveCustomers({...input,sales:sales.slice(0,4)}).active,null);
  assert.equal(result.firstObserved,null);
  assert.equal(result.returningFromPrior,null);
  const allFirst=A.executiveCustomers({...input,sales:sales.slice(0,5)});
  assert.equal(allFirst.firstObserved,5);
  assert.equal(allFirst.returningFromPrior,0);
  for(let i=1;i<10;i++){
    const returning=i<5;
    const reference=returning?sales[i]:sales[0];
    const date=returning?"2026-10-01":"2026-11-02";
    const id="cohort"+i;
    sales.push({...reference,id,sold_on:date,customer_name:returning?reference.customer_name:"Demo "+i});
    facts.push({saleId:id,branchId:"s",date,amount:100,quantity:1});
  }
  const split=A.executiveCustomers(input);
  assert.equal(split.firstObserved,5);
  assert.equal(split.returningFromPrior,5);

});
test("Customer recency respects exact 90-day boundary, branch scope and cohort privacy",()=>{
  const sales=[],facts=[];
  for(let i=0;i<10;i++){
    const date=i<5?"2026-11-30":"2026-09-01";
    sales.push({id:"i"+i,branch_id:"s",sold_on:date,customer_name:"Demo "+i,city:"A",barangay:"B"});
    facts.push({saleId:"i"+i,branchId:"s",date,amount:100,quantity:1});
  }
  const input={sales,facts,branchIds:["s"],from:"2026-11-01",to:"2026-11-30"};
  const x=A.executiveCustomers(input);
  assert.deepEqual(x.recency.map(r=>r.count),[5,0,0,5]);
  assert.equal(x.inactive90,5);
  assert.equal(x.recency[3].share,.5);
  assert.doesNotMatch(JSON.stringify(x),/Demo /);
  const small=A.executiveCustomers({...input,sales:sales.slice(0,9)});
  assert.equal(small.recency,null);
  assert.equal(small.inactive90,null);
  assert.equal(A.executiveCustomers({...input,branchIds:["other"]}).recency,null);
  assert.throws(()=>A.executiveCustomers({...input,minCustomers:1}),/at least five/);
});
test("R6 profitability never substitutes SRP and driver contributions reconcile",()=>{
  assert.equal(A.executiveProfitability({netSales:1000,costOfGoods:600}).grossProfit,null);
  const p=A.executiveProfitability({complete:true,netSales:1000,costOfGoods:600,otherIncome:20,operatingExpenses:200,fixedCosts:100,variableCosts:600,averageInventoryCost:800});
  assert.equal(p.grossProfit,400);assert.equal(p.netIncome,220);assert.equal(p.gmroi,.5);assert.equal(p.breakEven,250);
  const d=A.executiveDrivers({visitors:120,purchases:30,sales:4500},{visitors:100,purchases:20,sales:2000});
  assert.ok(Math.abs(d.traffic+d.conversion+d.ticket-d.change)<1e-8);
  assert.equal(A.executiveDrivers({visitors:0,purchases:0,sales:0},{}),null);
});
test("Sales diagnostic review orders measured negatives and withholds unreconciled evidence",()=>{
  const d=A.executiveDrivers({visitors:80,purchases:12,sales:900},{visitors:100,purchases:20,sales:2000});
  const reviews=A.executiveDriverReview(d);
  assert.deepEqual(reviews.map(r=>r.key),["conversion","traffic","ticket"]);
  assert.ok(reviews.every(r=>r.amount<0&&r.review.length>0));
  assert.equal(A.executiveDriverReview({...d,change:0}),null);
  assert.equal(A.executiveDriverReview(null),null);
  assert.equal(A.executiveDriverReview({...d,ticket:Infinity}),null);
  assert.deepEqual(A.executiveDriverReview({traffic:100,conversion:50,ticket:0,change:150}),[]);
});
test("R6 inventory distinguishes unknown stock from zero and campaigns require comparable coverage",()=>{
  const facts=[{branchId:"s",barcode:"a",date:"2026-11-02",quantity:3,amount:300},{branchId:"s",barcode:"a",date:"2026-11-03",quantity:-1,amount:-100}];
  const stock=A.executiveInventory({products:[{branch_id:"s",barcode:"a",quantity:0},{branch_id:"s",barcode:"b",quantity:null}],facts,branchIds:["s"],today:"2026-11-30"});
  assert.equal(stock[0].netUnits,2);assert.equal(stock[0].review,"Stockout candidate");assert.equal(stock[1].stock,null);assert.equal(stock[1].daysSupply,null);
  const events=[{id:"campaign",title:"Sample",campaign_type:"sale",starts_on:"2026-11-03",ends_on:"2026-11-03",branch_ids:["s","outside"]}];
  const r=A.executiveCampaigns({events,facts,branchIds:["s"],through:"2026-11-30"});assert.equal(r[0].difference,-400);assert.equal(r[0].after.amount,null);
  assert.equal(r[0].id,"campaign");assert.deepEqual(r[0].branchIds,["s"]);
  assert.deepEqual(r[0].beforeRange,{from:"2026-11-02",to:"2026-11-02"});
  assert.deepEqual(r[0].duringRange,{from:"2026-11-03",to:"2026-11-03"});
  assert.deepEqual(r[0].afterRange,{from:"2026-11-04",to:"2026-11-04"});
});

test("R6 traffic diagnostic requires matching branch-days, not just matching counts",()=>{
  const facts=[{branchId:"s",date:"2026-11-01",amount:100},{branchId:"s",date:"2026-11-02",amount:200}];
  const base={index:A.executiveCoverageIndex(facts),branchIds:["s"],from:"2026-11-01",to:"2026-11-02",transactions:[{branchId:"s",date:"2026-11-01",id:"a"},{branchId:"s",date:"2026-11-02",id:"b"}]};
  const good=[{branch_id:"s",counted_on:"2026-11-01",visitors:10},{branch_id:"s",counted_on:"2026-11-02",visitors:20}];
  assert.deepEqual(A.executiveDriverInputs({...base,storeCounts:good}),{visitors:30,purchases:2,sales:300});
  assert.equal(A.executiveDriverInputs({...base,storeCounts:[good[0],{...good[1],branch_id:"other"}]}),null);
  assert.equal(A.executiveDriverInputs({...base,storeCounts:[good[0],good[0],good[1]]}),null);
  assert.equal(A.executiveDriverInputs({...base,storeCounts:[good[0],{...good[1],visitors:null}]}),null);
});
test("R6 management assistant withholds pace advice without complete coverage",()=>{
  const input={metrics:{achievement:.2,expected:.5},coverage:{complete:false},quality:{missingTargets:1,duplicateInvoiceGroups:2},inventory:[{review:"Stockout candidate"}]};
  const rows=A.executiveReviewActions(input);
  assert.deepEqual(rows.map(r=>r.key),["coverage","targets","invoices","stock"]);
  assert.ok(A.executiveReviewActions({...input,coverage:{complete:true}}).some(r=>r.key==="pace"));
  assert.deepEqual(A.executiveReviewActions({coverage:{complete:true}}),[]);
});

test("R6 inventory XYZ and supply require complete detailed branch-day evidence",()=>{
 const today="2026-11-30",from=A.addDays(today,-89);
 const facts=Array.from({length:90},(_,i)=>({branchId:"s",barcode:"a",date:A.addDays(from,i),quantity:1,amount:100}));
 const products=[{branch_id:"s",barcode:"a",quantity:90},{branch_id:"s",barcode:"b",quantity:3}];
 const base={products,facts,branchIds:["s"],today};
 const rows=A.executiveInventory(base);
 assert.equal(rows[0].xyz,"X");assert.equal(rows[0].daysSupply,90);
 assert.equal(rows[1].netUnits,0);
 const partial=A.executiveInventory({...base,facts:facts.slice(1)});
 assert.equal(partial[0].xyz,null);assert.equal(partial[0].daysSupply,null);assert.equal(partial[1].netUnits,null);
 const summaries=A.executiveInventory({...base,coverageFacts:[...facts,{branchId:"s",date:from,amount:100,summary:true}]});
 assert.equal(summaries[0].xyz,null);assert.equal(summaries[0].daysSupply,null);
});

test("R6 inventory health classifies only supported branch/barcode positions and guards unknown evidence",()=>{
  const base={branchId:"s",stock:10,historyComplete:true,historyDays:90,purchaseDays:10,netUnits:15,daysSupply:60};
  const rows=[
    {...base,barcode:"healthy"},
    {...base,barcode:"over",daysSupply:91},
    {...base,barcode:"slow",purchaseDays:3,daysSupply:200},
    {...base,barcode:"dead",purchaseDays:0,netUnits:0,daysSupply:null},
    {...base,barcode:"unknown",historyComplete:false},
    {...base,barcode:"returns",purchaseDays:2,netUnits:0,daysSupply:null},
    {...base,barcode:"zero",stock:0},
    {...base,barcode:"missing",stock:null},
    {...base,barcode:"healthy"},
    {...base,branchId:"other",barcode:"healthy"}
  ];
  const groups=A.executiveInventoryHealth(rows);
  assert.deepEqual(groups.map(g=>g.count),[2,1,1,1,3,1]);
  assert.equal(groups[3].rows[0].barcode,"dead");
  assert.equal(A.executiveInventoryHealth([{...base,barcode:"over",daysSupply:91}],{overstockDays:100})[0].count,1);
  assert.throws(()=>A.executiveInventoryHealth(rows,{minimumHistoryDays:0}),/thresholds/);
});
test("R6 health does not classify partial history as zero demand",()=>{
  const products=[{branch_id:"s",barcode:"a",quantity:10}];
  const rows=A.executiveInventory({products,facts:[],branchIds:["s"],today:"2026-11-30"});
  assert.equal(rows[0].historyComplete,false);
  assert.equal(A.executiveInventoryHealth(rows)[4].count,1);
});

test("R6 scorecard requires verified inputs and positive benchmarks, and rejects invalid weights",()=>{
 const values={achievement:1.2,conversion:.4,average:1000,attachment:.3,consistency:.8,compliance:1};
 const benchmarks={achievement:1,conversion:.5,average:1000,attachment:.5,consistency:1,compliance:1};
 const verified=Object.fromEntries(Object.keys(values).map(k=>[k,true]));
 const complete=A.executiveScorecard({values,benchmarks,verified});
 assert.equal(complete.score,90);
 assert.equal(A.executiveScorecard({values,benchmarks,verified:{...verified,compliance:false}}).score,null);
 assert.equal(A.executiveScorecard({values,benchmarks:{...benchmarks,average:0},verified}).score,null);
 assert.equal(A.executiveScorecard({values:{...values,conversion:null},benchmarks,verified}).score,null);
 assert.throws(()=>A.executiveScorecard({weights:{...A.executiveScorecardWeights,achievement:41}}),/100%/);
 assert.throws(()=>A.executiveScorecard({weights:{...A.executiveScorecardWeights,achievement:-1,conversion:61}}),/100%/);
});
test("R6 drilldown retains scope and dates through all eight levels with signed amounts",()=>{
 const branches=[{id:"s",name:"Santiago",district_id:"d",districtName:"District A"},{id:"x",name:"Other",district_id:"other"}];
 const base={branchId:"s",date:"2026-11-04",category:"TV",subCategory:"LED",brand:"Demo",product:"Model A",barcode:"0001",quantity:1,amount:100,saleId:"p",invoiceNumber:"I-1"};
 const facts=[base,{...base,saleId:"r",invoiceNumber:"RET-1",quantity:-1,amount:-20},{...base,saleId:"excluded",branchId:"x",amount:900},{...base,saleId:"old",date:"2026-10-31",amount:700},{...base,summary:true,amount:5000},{...base,saleId:"bad",amount:NaN}];
 const args={facts,branches,branchIds:["s"],from:"2026-11-01",to:"2026-11-30"};
 const expected=["company","district","branch","category","subcategory","brand","product","transaction"];
 const path=[];
 for(const level of expected){
   const r=A.executiveDrilldown({...args,path});
   assert.equal(r.level,level);assert.equal(r.invalid,1);
   assert.equal(r.rows.reduce((n,g)=>n+g.amount,0),80);
   assert.equal(r.rows.length,level==="transaction"?2:1);
   if(level!=="transaction")path.push(r.rows[0].key);
   else assert.deepEqual(r.rows.map(g=>g.key),["p","r"]);
 }
 assert.equal(A.executiveDrilldown({...args,path:["company","other"]}).rows.length,0);
 assert.equal(A.executiveDrilldown({...args,path:["company","d","s","TV","LED","Demo","wrong"]}).rows.length,0);
});

test("R6 data quality review keeps transaction flags scoped, deduplicates line issues, and omits private fields",()=>{
 const sales=[
  {id:"a",branch_id:"s",sold_on:"2026-11-01",invoice_number:"Inv-1",ps_id:"ps",city:"City",barangay:"",customer_name:"Private"},
  {id:"b",branch_id:"s",sold_on:"2026-11-01",invoice_number:" inv-1 ",ps_id:null,city:"City",barangay:"Area"},
  {id:"r",branch_id:"s",sold_on:"2026-11-01",invoice_number:"RET-1"},
  {id:"x",branch_id:"x",sold_on:"2026-11-01",invoice_number:"INV-1"},
  {id:"old",branch_id:"s",sold_on:"2026-10-01",invoice_number:"INV-1"}
 ];
 const line={saleId:"a",branchId:"s",date:"2026-11-01",category:"",subCategory:"TV",amount:NaN,quantity:1};
 const args={sales,facts:[line,line,{...line,saleId:"x",branchId:"x"},{...line,saleId:"r",summary:true}],branchIds:["s"],targetBranchIds:[],from:"2026-11-01",to:"2026-11-30"};
 const rows=A.executiveQualityRecords(args);
 assert.equal(rows.length,7);
 assert.equal(rows.filter(r=>r.kind==="Possible duplicate invoice").length,2);
 assert.equal(rows.filter(r=>r.kind==="Invalid line amount").length,1);
 assert.equal(rows.filter(r=>r.kind==="Missing product classification").length,1);
 assert.equal(rows.filter(r=>r.kind==="Missing monthly target").length,1);
 assert.ok(rows.every(r=>r.branchId==="s"&&!Object.hasOwn(r,"customer_name")));
 assert.ok(!rows.some(r=>["x","old","r"].includes(r.saleId)));
});

test("extended quality flags scope inventory and reconciliation; unavailable sources are not treated as errors",()=>{
 const base={branch_id:"s",sold_on:"2026-11-01",id:"a",invoice_number:"QA"};
 const flags=A.executiveQualityExtended({sales:[base,{...base,id:"x",branch_id:"x"}],facts:[{saleId:"a",branchId:"s",date:"2026-11-01",quantity:0,amount:10}],branchIds:["s"],targets:[{branch_id:"s",month:"2026-11",amount:0}],month:"2026-11",from:"2026-11-01",to:"2026-11-30",stock:[{branch_id:"s",barcode:"0001",quantity:2,serialized:true},{branch_id:"x",barcode:"0002",quantity:-1}],serials:[{branch_id:"s",barcode:"0001",serial:"ABC",status:"available"}],history:[{branch_id:"s",day:"2026-11-01",sales:100}]});
 assert.deepEqual(flags.map(r=>r.kind).sort(),["Invalid monthly target","Invalid quantity","Inventory serial discrepancy","Missing customer name","Sales reconciliation discrepancy"].sort());
 assert.ok(flags.every(r=>r.branchId==="s"&&r.sourceKey));
 assert.equal(A.qualitySourceKey({saleId:"a"},"2026-11"),"sale:a");
 assert.equal(A.executiveQualityExtended({branchIds:["s"],month:"2026-11",stock:null,serials:null,history:null}).length,0);
});

test("snapshot-scoped fact index reduces repeated line scans without scope leakage or stale mutation",()=>{
 const sales=[{id:"a",branch_id:"s",ps_id:"p",sold_on:"2026-11-01",ps_name:"PS"},{id:"b",branch_id:"x",ps_id:"q",sold_on:"2026-11-02"},{id:"t",branch_id:"s",ps_id:"p",sold_on:"2026-11-03"}];
 const line={barcode:"0001",brand:"QA",model_description:"Item",quantity:2,srp:100,selling_price:80};
 const lines=new Map(sales.map(s=>[s.id,[line]]));let lookups=0;
 const reader=A.createSalesFactReader({sales,linesBySale:{get:id=>{lookups++;return lines.get(id)}},staffId:"p",isExcluded:s=>s.id==="t"});
 const first=reader(new Set(["s"]),"price",true);
 assert.equal(first.length,1);assert.equal(first[0].amount,160);
 first[0].amount=999;
 assert.equal(reader(["s"],"price",true)[0].amount,160);
 assert.equal(reader(["x"],"price",true).length,0);assert.equal(lookups,1);
 assert.equal(reader(["s"],"srp",true)[0].amount,200);assert.equal(lookups,2);
 const next=A.createSalesFactReader({sales:[sales[1]],linesBySale:lines});
 assert.equal(next(["s"],"price").length,0);assert.equal(next(["x"],"price").length,1);
});

test("Stock transfer review matches only the same barcode in different well-covered branches", () => {
  const common = { barcode: "001", product: "Demo", historyComplete: true, historyDays: 90 };
  const donor = { ...common, branchId: "a", stock: 20, daysSupply: 110 };
  const receiver = { ...common, branchId: "b", stock: 0, netUnits: 5 };
  const incomplete = { ...receiver, branchId: "c", historyComplete: false };
  const unrelated = { ...receiver, branchId: "d", barcode: "002" };
  const lowStock = { ...donor, branchId: "e", stock: 3, daysSupply: 90 };
  assert.deepEqual(A.executiveTransferReview([lowStock, donor, receiver, incomplete, unrelated]),
    [{ donor, receiver }]);
  assert.deepEqual(A.executiveTransferReview([lowStock, receiver]), []);
});

test("management estimates match sales and targets by branch and distinguish unrecorded days",()=>{
  const branchIds=["a","b","c"],through="2026-12-07",today=through;
  const facts=Array.from({length:5},(_,i)=>({branchId:"a",date:A.addDays("2026-12-01",i),amount:100}));
  facts.push({branchId:"b",date:"2026-12-01",amount:500});
  const index=A.executiveCoverageIndex(facts);
  const m=A.scopedManagementMetrics({through,today,index,branchIds,targets:[{branch_id:"a",amount:1000},{branch_id:"c",amount:9000}]});
  assert.equal(m.achievement,.5);
  assert.equal(m.target,1000);
  assert.equal(m.targetCount,1);
  assert.equal(m.forecastCount,1);
  assert.equal(m.projected,2900);
  assert.equal(m.projectedAchievement,2.9);
  assert.equal(m.partial,true);
  assert.equal(m.observed,6);
  assert.equal(m.expected,21);
  assert.equal(m.entries.find(row=>row.id==="b").projected,null);
  assert.equal(m.entries.find(row=>row.id==="c").current.amount,null);
});
