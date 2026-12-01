"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const source=fs.readFileSync(path.join(__dirname,"../apps/persistent/r6-local-widgets.js"),"utf8");
const shell=fs.readFileSync(path.join(__dirname,"../apps/persistent/shell.js"),"utf8");
const sales=fs.readFileSync(path.join(__dirname,"../auth-app.js"),"utf8");
const guide=require("../widgets/guide-content.js");
function evaluate({protocol="http:",hostname="127.0.0.1",pathname="/branchline/apps/persistent/",topLevel=true,lab=true,optIn=true}={}){
 const events=[];
 const window={location:{protocol,hostname,pathname},document:{currentScript:{hasAttribute:name=>optIn&&name==="data-r6-local-widgets"},documentElement:{hasAttribute:name=>lab&&name==="data-r6-local-lab"},readyState:"loading",addEventListener:(name,handler)=>events.push(name)}};
 window.top=topLevel?window:{};
 vm.runInNewContext(source,{window});
 return events;
}
test("R6 robot bootstrap is explicit loopback, top level and exact route only",()=>{
 assert.deepEqual(evaluate(),["DOMContentLoaded"]);
 assert.deepEqual(evaluate({hostname:"localhost",pathname:"/branchline/apps/persistent/index.html"}),["DOMContentLoaded"]);
 for(const options of [{protocol:"https:",hostname:"kzamora19.github.io"},{hostname:"example.com"},{topLevel:false},{lab:false},{optIn:false},{pathname:"/branchline/"},{pathname:"/branchline/apps/persistent/other.html"}])assert.deepEqual(evaluate(options),[],JSON.stringify(options));
});
test("R6 question keys match the fixed shell allowlist and Sales Tracker details",()=>{
 const widgetKeys=[...source.matchAll(/^ \["([^"]+)","[^"]+"\]/gm)].map(m=>m[1]);
 const shellKeys=JSON.parse(shell.match(/const managementKeys=new Set\((\[[^\]]+\])\)/)[1]);
 const salesKeys=JSON.parse(sales.match(/const questionKeys=(\[[^\]]+\])/)[1]);
 assert.equal(widgetKeys.length,9);assert.deepEqual(widgetKeys,shellKeys);assert.deepEqual(widgetKeys,salesKeys);
 assert.equal(new Set(widgetKeys).size,9);
});
test("R6 curated guide identifies all six application contexts",()=>{
 assert.equal(guide.contextFor("/branchline/"),"sales-tracker");
 assert.equal(guide.contextFor("/first-megasaver-ptg/products/"),"price-tag-generator");
 assert.equal(guide.contextFor("/first-megasaver-ptg/studios/local-demo/","?studio=megaframe"),"megaframe-studio");
 assert.equal(guide.contextFor("/first-megasaver-ptg/studios/local-demo/","?studio=flyer"),"flyer-studio");
 assert.equal(guide.contextFor("/first-megasaver-ptg/studios/megapost/"),"megapost-studio");
 assert.equal(guide.contextFor("/first-megasaver-ptg/data-desk/local-demo/"),"data-desk");
 assert.ok(guide.searchEntries("","megapost-studio").length);
 assert.ok(guide.searchEntries("","data-desk").length);
});
