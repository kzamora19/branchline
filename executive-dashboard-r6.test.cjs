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
