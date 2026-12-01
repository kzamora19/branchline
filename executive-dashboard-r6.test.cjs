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
  assert.match(app,/executiveDashboardPanel\(\)\}<div class="connected-metrics">/);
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
    {branchId:"s",date:"2025-03-31",amount:70}
  ];
  const rows=A.executivePeriodComparisons({through:"2026-03-31",facts,branchIds:["s"]});
  assert.equal(rows.length,8);
  assert.equal(rows.find(r=>r.name==="Day vs yesterday").growth,1);
  assert.equal(rows.find(r=>r.name==="Day vs last week").growth,3);
  const m=rows.find(r=>r.name==="Month to date");
  assert.equal(m.priorTo,"2026-02-28");assert.equal(m.growth,null);
  assert.equal(rows.find(r=>r.name==="Quarter to date").priorFrom,"2025-10-01");
  assert.equal(rows.find(r=>r.name==="Rolling 12 months").from,"2025-04-01");
  const leap=A.executivePeriodComparisons({through:"2024-02-29",branchIds:["s"]});
  assert.equal(leap.find(r=>r.name==="Month to date YoY").priorTo,"2023-02-28");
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
