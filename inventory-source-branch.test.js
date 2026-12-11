const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const inventory = require("./inventory.js");
const PGlite = process.env.BRANCHLINE_PGLITE ? require(process.env.BRANCHLINE_PGLITE).PGlite : null;
const branches = [{ id: "one", name: "Santiago", code: "STG" }, { id: "two", name: "Tuguegarao", code: "TUG" }];

test("report identity accepts matching names/codes and rejects contradictory or blank identities", () => {
  for (const source of ["Santiago", "MEGASAVER SANTIAGO", "STG - MEGASAVER SANTIAGO", "stg", "1st Megasaver Santiago"]) {
    inventory.assertReportBranch(source, branches[0]);
  }
  for (const source of ["Tuguegarao", "TUG - MEGASAVER SANTIAGO", "STG - Tuguegarao", "", "Unknown"]) {
    assert.throws(() => inventory.assertReportBranch(source, branches[0]), /does not match selected branch/);
  }
  inventory.assertReportBranch("STG - Santiago", { name: "Santiago" });
  inventory.assertReportBranch("MEGASAVER SANTIAGO", { name: "Santiago (Demo)", code: "STG" });
});

test("unified review blocks wrong-branch mappings and carries source provenance to inventory jobs", async () => {
  const { inspectWorkbook, prepareImport, createImportJobs } = await import("./unified-import.mjs");
  const read = (rows, file, id) => inspectWorkbook({ SheetNames: ["Data"], Sheets: { Data: { rows } } }, file, id,
    { utils: { sheet_to_json: sheet => sheet.rows } })[0];
  const sheets = [
    read([["Item Code", "Item Name", "Santiago", "Total"], ["101", "TCL TV", 1, 1]], "stock.xlsx", "stock"),
    read([["Item Code", "Item Name", "Loc Code", "serial No", "tran Date"],
      ["101", "TCL TV", "STG - Santiago", "SOURCE-UNIT", 46000]], "serials.xlsx", "serials"),
  ];
  sheets.forEach(sheet => Object.assign(sheet.config, { complete: true, reportDate: "2026-11-02T08:00:00+08:00" }));
  const options = { branches, operations: ["inventory"], today: "2026-11-02", asOf: "2026-11-02" };
  const wrong = prepareImport(sheets, { ...options, locationMap: { Santiago: "two", "STG - Santiago": "two" } }, { inventory });
  assert.equal(wrong.valid, false);
  assert.ok(wrong.issues.some(issue => /does not match selected branch/.test(issue.message)));
  const correct = prepareImport(sheets, { ...options, locationMap: { Santiago: "one", "STG - Santiago": "one" } }, { inventory });
  assert.equal(correct.valid, true, JSON.stringify(correct.issues));
  const [job] = createImportJobs(correct, () => "unused");
  assert.equal(job.rpc, "import_unified_inventory");
  assert.equal(job.params.p_branch, "one");
  assert.ok(job.params.p_items.every(item => item.source_location === "Santiago" || item.source_location === "STG - Santiago"));
});

test("real PostgreSQL validates both APIs atomically, preserves old clients and permits migration reapplication", { skip: !PGlite }, async () => {
  const db = new PGlite();
  const branch = "00000000-0000-0000-0000-000000000001";
  try {
    await db.exec(`create role anon; create role authenticated;
      create table branches(id uuid primary key,name text not null,code text);
      insert into branches values('${branch}','Santiago','STG');
      create table writes(value jsonb);
      create function import_inventory(p_branch uuid,p_reported_at timestamptz,p_files text,p_items jsonb)
      returns jsonb language plpgsql security definer as $$
      begin
        if jsonb_array_length(p_items)=0 then raise exception 'The stock report is empty.'; end if;
        insert into writes values(p_items); return p_items;
      end; $$;
      create function import_unified_inventory(p_branch uuid,p_reported_at timestamptz,p_files text,p_items jsonb)
      returns jsonb language plpgsql security definer as $$
      begin
        if jsonb_array_length(p_items)=0 then raise exception 'The stock report is empty.'; end if;
        insert into writes values(p_items); return p_items;
      end; $$;`);
    const sql = fs.readFileSync(path.join(__dirname, "supabase", "migrations", "20261123000000_inventory_source_branch.sql"), "utf8");
    await db.exec(sql);
    await db.exec(sql);
    for (const api of ["import_inventory", "import_unified_inventory"]) {
      const call = items => db.query(`select ${api}($1,now(),'fixture',$2::jsonb)`, [branch, JSON.stringify(items)]);
      for (const source of ["MEGASAVER TUGUEGARAO", "TUG - Santiago", "STG - Tuguegarao", "", null]) {
        await assert.rejects(call([{ source_location: source }]), /does not match selected branch/);
      }
      await assert.rejects(call([{ source_location: "Santiago" }, {}]), /does not match selected branch/);
      await call([{ source_location: "STG - MEGASAVER SANTIAGO" }]);
      await call([{ barcode: "101" }]);
    }
    assert.equal((await db.query("select count(*)::int n from writes")).rows[0].n, 4);
    const permission = await db.query("select has_function_privilege('authenticated','inventory_validate_source_branch(uuid,jsonb)','execute') allowed");
    assert.equal(permission.rows[0].allowed, false);
  } finally { await db.close(); }
});


test("branch import reuses all-location layout and retains per-branch quantities", async () => {
  const { inspectWorkbook } = await import("./unified-import.mjs");
  const { prepareBranchInventoryReports } = await import("./branch-inventory-import.mjs");
  const read = (rows, file) => inspectWorkbook({ SheetNames: ["Data"], Sheets: { Data: { rows } } }, file, file,
    { utils: { sheet_to_json: sheet => sheet.rows } })[0];
  const stock = read([["Item Code", "Item Name", "Santiago", "Tuguegarao", "Total", "EK-017"],
    ["101", "TCL TV", 1, 2, 3, 4], ["102", "Kettle", 5, "", 5, 1],
    ["", "Total Qty :", 6, 2, 8, 5]], "stock.xlsx");
  const serials = read([["Item Code","Item Name","Loc Code","serial No","tran Date"],
    ["101","TCL TV","STG - Santiago","A","2026-01-01"],
    ["101","TCL TV","TUG - Tuguegarao","B","2026-01-02"],
    ["101","TCL TV","TUG - Tuguegarao","C","2026-01-03"]], "serials.xlsx");
  const opts = { branches, selectedBranch: "one", reportedAt: "2026-11-02T08:00:00+08:00", today: "2026-11-02", blankZero: true };
  const all = prepareBranchInventoryReports(stock, serials, { ...opts, allLocations: true }, inventory);
  assert.deepEqual(all.replacements.map(r => [r.branch,r.quantity,r.serialQuantity]), [["one",6,1],["two",2,2]]);
  assert.equal(all.replacements[1].items[0].quantity, 2);
  const single = prepareBranchInventoryReports(stock, serials, opts, inventory);
  assert.deepEqual(single.replacements.map(r => r.branch), ["one"]);
  assert.deepEqual(single.excluded, ["Tuguegarao"]);
  assert.throws(() => prepareBranchInventoryReports(stock, serials, { ...opts, blankZero: false }, inventory), /blank|invalid/i);
  const incomplete = { ...serials, rows: serials.rows.slice(0, 2) };
  const partial = prepareBranchInventoryReports(stock, incomplete, { ...opts, allLocations: true }, inventory);
  assert.deepEqual(partial.replacements.map(r=>r.branch),["one"]);
  assert.deepEqual(partial.skippedBranches.map(r=>r.branch),["two"]);
  const wrong = { ...stock, rows: stock.rows.map((r, i) => i === 1 ? ["101","TCL TV",1,2,99,4] : [...r]) };
  assert.throws(() => prepareBranchInventoryReports(wrong, serials, opts, inventory), /total/i);
  const malformed = { ...stock, rows: stock.rows.map((r, i) => i === 1 ? ["","TCL TV",1,2,3,4] : [...r]) };
  assert.throws(() => prepareBranchInventoryReports(malformed, serials, opts, inventory), /barcode/i);
  const mismatch = { ...serials, rows: [serials.rows[0], ...serials.rows.slice(2)] };
  assert.throws(() => prepareBranchInventoryReports(stock, mismatch, opts, inventory), /coverage/);
});

test("branch import accepts original single-location stock with an identified matching serial report", async () => {
  const { inspectWorkbook } = await import("./unified-import.mjs");
  const { prepareBranchInventoryReports } = await import("./branch-inventory-import.mjs");
  const read = (rows, file) => inspectWorkbook({ SheetNames: ["Data"], Sheets: { Data: { rows } } }, file, file,
    { utils: { sheet_to_json: sheet => sheet.rows } })[0];
  const stock = read([["Item Code","Item Name","Santiago","Total"],["101","TCL TV",1,1],["Total Qty :","",1,1]],"stock.xlsx");
  const serials = read([["Item Code","Item Name","Loc Code","serial No","tran Date"],
    ["101","TCL TV","STG - Santiago","UNIT","2026-01-01"]],"serials.xlsx");
  const opts = { branches, selectedBranch: "one", reportedAt: "2026-11-02T08:00:00+08:00", today: "2026-11-02" };
  const result = prepareBranchInventoryReports(stock, serials, opts, inventory);
  assert.equal(result.replacements[0].items[0].barcode,"00000101");
  assert.equal(result.replacements[0].items[0].quantity,1);
  assert.equal(result.replacements[0].items[0].serials[0].serial,"UNIT");
  assert.throws(() => prepareBranchInventoryReports(stock, serials, { ...opts, selectedBranch: "two" }, inventory), /selected branch/);
});


test("five explicitly merged barcode groups consolidate quantities in both inventory import paths", async () => {
  const { inspectWorkbook } = await import("./unified-import.mjs");
  const { extractSheet } = await import("./import-engine/core.mjs");
  const { prepareBranchInventoryReports } = await import("./branch-inventory-import.mjs");
  const read = (rows, file, merges=[]) => inspectWorkbook({SheetNames:["Data"],Sheets:{Data:{rows,"!merges":merges}}},file,file,{utils:{sheet_to_json:s=>s.rows}})[0];
  const rows=[["Item Code","Item Name","Santiago","Tuguegarao","Total"]];
  const merges=[], units=[["Item Code","Item Name","Loc Code","serial No","tran Date"]];
  for(let i=0;i<5;i++){
    const code=String(601012+i).padStart(8,"0"),desc="DAIKIN AIRCON "+i,start=rows.length;
    rows.push([code,desc,1,1,2],["",desc+" VARIANT",2,1,3]);
    merges.push({s:{r:start,c:0},e:{r:start+1,c:0}});
    for(let j=0;j<3;j++) units.push([code,desc,"STG - Santiago",code+"-S"+j,"2026-01-01"]);
    for(let j=0;j<2;j++) units.push([code,desc,"TUG - Tuguegarao",code+"-T"+j,"2026-01-01"]);
  }
  rows.push(["Total Qty :","",15,10,25]);
  const stock=read(rows,"stock.xlsx",merges),serials=read(units,"serials.xlsx");
  const opts={branches,selectedBranch:"one",reportedAt:"2026-11-02T08:00:00+08:00",today:"2026-11-02",allLocations:true};
  const parsed=extractSheet({...stock,rows:rows.map(r=>[...r])},{...stock.config,reportDate:opts.reportedAt,complete:true});
  assert.equal(parsed.issues.filter(i=>i.severity==="ERROR").length,0,JSON.stringify(parsed.issues));
  assert.equal(parsed.inventory.length,10);
  assert.deepEqual(parsed.inventory[0].merged_source_rows,[2,3]);
  const plan=prepareBranchInventoryReports(stock,serials,opts,inventory);
  assert.deepEqual(plan.replacements.map(p=>[p.items.length,p.quantity,p.serialQuantity]),[[5,15,15],[5,10,10]]);
  const single=prepareBranchInventoryReports(stock,serials,{...opts,allLocations:false},inventory);
  assert.equal(single.replacements[0].items[0].quantity,3);
  const unmerged=read(rows.map(r=>[...r]),"stock.xlsx",merges.slice(1));
  assert.throws(()=>prepareBranchInventoryReports(unmerged,serials,opts,inventory),/barcode/i);
  const duplicateRows=rows.map(r=>[...r]); duplicateRows[2][0]=duplicateRows[1][0];
  assert.throws(()=>prepareBranchInventoryReports(read(duplicateRows,"stock.xlsx",merges.slice(1)),serials,opts,inventory),/duplicate stock barcode/i);
  const conflict=rows.map(r=>[...r]); conflict[2][0]="00000999";
  assert.throws(()=>prepareBranchInventoryReports(read(conflict,"stock.xlsx",merges),serials,opts,inventory),/conflicting identities/i);
  assert.throws(()=>prepareBranchInventoryReports(read(rows.map(r=>[...r]),"stock.xlsx",[...merges,{s:{r:1,c:2},e:{r:2,c:2}}]),serials,opts,inventory),/quantity cell spans/i);
  const missingSerial=read(units.slice(0,-1),"serials.xlsx");
  assert.throws(()=>prepareBranchInventoryReports(stock,missingSerial,opts,inventory),/serials/i);
});


test("visually grouped stock rows without Excel merge metadata require explicit confirmation",async()=>{
 const {inspectWorkbook}=await import("./unified-import.mjs");
 const {prepareBranchInventoryReports,stockBarcodeContinuations,confirmStockBarcodeContinuations}=await import("./branch-inventory-import.mjs");
 const read=(rows,file,merges=[])=>inspectWorkbook({SheetNames:["Data"],Sheets:{Data:{rows,"!merges":merges}}},file,file,{utils:{sheet_to_json:s=>s.rows}})[0];
 const rows=[["Item Code","Item Name","Santiago","Tuguegarao","Total"]],units=[["Item Code","Item Name","Loc Code","serial No","tran Date"]];
 for(let i=0;i<5;i++){
   const code=String(601012+i).padStart(8,"0"),desc="Product "+i;
   rows.push([code,desc,1,1,2],["",desc+" variant",2,1,3]);
   for(let j=0;j<3;j++)units.push([code,desc,"STG - Santiago",code+"-S"+j,"2026-01-01"]);
   for(let j=0;j<2;j++)units.push([code,desc,"TUG - Tuguegarao",code+"-T"+j,"2026-01-01"]);
 }
 rows.push(["Total Qty :","",15,10,25]);
 const stock=read(rows,"stock.xlsx"),serials=read(units,"serials.xlsx");
 const opts={branches,selectedBranch:"one",reportedAt:"2026-11-02T08:00:00+08:00",today:"2026-11-02",allLocations:true};
 const proposed=stockBarcodeContinuations(stock);
 assert.deepEqual(proposed.map(c=>c.row),[3,5,7,9,11]);
 assert.throws(()=>prepareBranchInventoryReports(stock,serials,opts,inventory),/barcode/i);
 assert.throws(()=>confirmStockBarcodeContinuations(stock,proposed.slice(1)),/confirm/i);
 assert.throws(()=>confirmStockBarcodeContinuations(stock,proposed.map((c,i)=>i===0?{...c,barcode:"999"}:c)),/confirm/i);
 const plan=prepareBranchInventoryReports(stock,serials,{...opts,confirmedContinuations:proposed},inventory);
 assert.deepEqual(plan.replacements.map(p=>[p.items.length,p.quantity,p.serialQuantity]),[[5,15,15],[5,10,10]]);
 assert.equal(plan.confirmedContinuations,5);
 const withReferences=prepareBranchInventoryReports(stock,serials,{...opts,allLocations:false,
   saveReferenceQuantities:true,confirmedContinuations:proposed},inventory);
 assert.deepEqual(withReferences.replacements.map(p=>p.branch),["one"]);
 assert.deepEqual(withReferences.referenceLocations[1],{name:"TUGUEGARAO",complete:true,
   items:[601012,601013,601014,601015,601016].map(code=>({barcode:String(code).padStart(8,"0"),quantity:2}))});
 assert.equal(stock.rows[2][0],"");
 assert.equal(prepareBranchInventoryReports(stock,serials,{...opts,allLocations:false,confirmedContinuations:proposed},inventory).replacements[0].quantity,15);
 const validMerge=read(rows,"stock.xlsx",[{s:{r:1,c:0},e:{r:2,c:0}}]);
 assert.equal(stockBarcodeContinuations(validMerge).length,4);
 const orphan=read([rows[0],["","Unknown product",2,0,2],rows[1]],"stock.xlsx");
 assert.deepEqual(stockBarcodeContinuations(orphan),[]);
 const separated=read([rows[0],rows[1],[],rows[2]],"stock.xlsx");
 assert.deepEqual(stockBarcodeContinuations(separated),[]);
 const wrongTotal=read(rows.map((row,i)=>i===2?["",row[1],2,1,4]:[...row]),"stock.xlsx");
 assert.throws(()=>prepareBranchInventoryReports(wrongTotal,serials,{...opts,confirmedContinuations:stockBarcodeContinuations(wrongTotal)},inventory),/total/i);
 assert.throws(()=>prepareBranchInventoryReports(stock,read(units.slice(0,-1),"serials.xlsx"),{...opts,confirmedContinuations:proposed},inventory),/serials/i);
});


test("company-wide stock and serial reports exclude external locations and recognize Ilagan D.Alpha", async () => {
 const {inspectWorkbook}=await import("./unified-import.mjs");
 const {prepareBranchInventoryReports}=await import("./branch-inventory-import.mjs");
 const four=[...branches,{id:"three",name:"Ilagan",code:"ILA"},{id:"four",name:"Cauayan",code:"CAU"}];
 const read=(rows,file)=>inspectWorkbook({SheetNames:["Data"],Sheets:{Data:{rows}}},file,file,{utils:{sheet_to_json:s=>s.rows}})[0];
 const stockRows=[["Item Code","Item Name","MEGASAVER SANTIAGO","MEGASAVER TUGUEGARAO","MEGASAVER ILAGAN (D.ALPHA)","MEGASAVER CAUAYAN","AGUSO WAREHOUSE","CAUAYAN WAREHOUSE","CENTRAL WAREHOUSE","Total"],
  ["101","TV",1,2,3,4,5,6,7,28],["102","Kettle",1,2,3,4,5,6,7,28]];
 const serialRows=[["Item Code","Item Name","Loc Code","serial No","tran Date"]];
 for(const [loc,n] of [["STG - Santiago",1],["TUG - Tuguegarao",2],["ILA - MEGASAVER ILAGAN (D.ALPHA)",3],["CAU - Cauayan",4],["AGUSO WAREHOUSE",5],["CAUAYAN WAREHOUSE",6],["CENTRAL WAREHOUSE",7]])
  for(let j=0;j<n;j++)serialRows.push(["101","TV",loc,loc+"-"+j,"2026-01-01"]);
 const opts={branches:four,selectedBranch:"one",allLocations:true,reportedAt:"2026-11-02T08:00:00+08:00",today:"2026-11-02"};
 const stock=read(stockRows,"stock.xlsx"),serials=read(serialRows,"serials.xlsx");
 const plan=prepareBranchInventoryReports(stock,serials,opts,inventory);
 assert.deepEqual(plan.replacements.map(p=>[p.branch,p.quantity,p.serialQuantity]),[["one",2,1],["two",4,2],["three",6,3],["four",8,4]]);
 assert.deepEqual(plan.excluded,["AGUSO WAREHOUSE","CAUAYAN WAREHOUSE","CENTRAL WAREHOUSE"]);
 assert.deepEqual(plan.excludedSerials,plan.excluded);
 const single=prepareBranchInventoryReports(stock,serials,{...opts,allLocations:false},inventory);
 assert.deepEqual(single.replacements.map(p=>p.branch),["one"]);
 const scoped=prepareBranchInventoryReports(stock,serials,{...opts,branches:[four[0]],allLocations:false},inventory);
 assert.equal(scoped.replacements.length,1);
 const incomplete=read(serialRows.filter(r=>!String(r[2]).startsWith("ILA -")),"serials.xlsx");
 const partial=prepareBranchInventoryReports(stock,incomplete,opts,inventory);
 assert.deepEqual(partial.replacements.map(p=>p.branch),["one","two","four"]);
 assert.deepEqual(partial.skippedBranches.map(p=>p.branch),["three"]);
 const santiagoOnly=read(serialRows.filter((r,i)=>i===0||String(r[2]).startsWith("STG -")),"serials.xlsx");
 const tugOnly=read(serialRows.filter((r,i)=>i===0||String(r[2]).startsWith("TUG -")),"serials-tug.xlsx");
 const twoFiles=prepareBranchInventoryReports(stock,[santiagoOnly,tugOnly],opts,inventory);
 assert.deepEqual(twoFiles.replacements.map(p=>[p.branch,p.serialQuantity]),[["one",1],["two",2]]);
 assert.deepEqual(twoFiles.skippedBranches.map(p=>p.branch),["three","four"]);
 assert.throws(()=>prepareBranchInventoryReports(stock,[santiagoOnly,santiagoOnly],opts,inventory),/Duplicate product\/serial/);
 const actualShape=prepareBranchInventoryReports(stock,santiagoOnly,{...opts,saveReferenceQuantities:true},inventory);
 assert.deepEqual(actualShape.replacements.map(p=>p.branch),["one"]);
 assert.deepEqual(actualShape.skippedBranches.map(p=>p.branch),["two","three","four"]);
 assert.deepEqual(single.referenceLocations,[]);
 assert.deepEqual(actualShape.referenceLocations.map(p=>[p.name,p.complete,p.items[0]]),
   stockRows[0].slice(2,-1).map((name,index)=>[name,true,{barcode:"00000101",quantity:index+1}]));
 const noCoverage=read([serialRows[0],...serialRows.filter(r=>r[2]==="AGUSO WAREHOUSE")],"serials.xlsx");
 assert.throws(()=>prepareBranchInventoryReports(stock,noCoverage,opts,inventory),/No registered branch/);
 const bad=read([serialRows[0],...serialRows.filter(r=>String(r[2]).startsWith("TUG -")).slice(0,1)],"serials.xlsx");
 assert.throws(()=>prepareBranchInventoryReports(stock,bad,opts,inventory),/serials/i);
 const contradictory=stockRows.map(r=>[...r]);contradictory[0][4]="STG - MEGASAVER ILAGAN (D.ALPHA)";
 assert.throws(()=>prepareBranchInventoryReports(read(contradictory,"stock.xlsx"),serials,opts,inventory),/Conflicting report location identity/);
 assert.throws(()=>inventory.assertReportBranch("MEGASAVER ILAGAN WAREHOUSE",four[2]),/does not match/);
 assert.throws(()=>inventory.assertReportBranch("STG - MEGASAVER ILAGAN (D.ALPHA)",four[2]),/does not match/);
 inventory.assertReportBranch("MEGASAVER ILAGAN (D.ALPHA)",four[2]);
});

test("complete PTG references retain zero-stock locations and reject an ambiguous location label", async () => {
 const {inspectWorkbook}=await import("./unified-import.mjs");
 const {prepareBranchInventoryReports}=await import("./branch-inventory-import.mjs");
 const read=(rows,file)=>inspectWorkbook({SheetNames:["Data"],Sheets:{Data:{rows}}},file,file,{utils:{sheet_to_json:s=>s.rows}})[0];
 const rows=[["Item Code","Item Name","Santiago","Central   Warehouse","Service","Total"],["101","TV",1,0,0,1],["ab-1","Fan",0,2,0,2]];
 const serials=read([["Item Code","Item Name","Loc Code","Serial No","Tran Date"],
   ["101","TV","STG - Santiago","A","2026-01-01"]],"serials.xlsx");
 const opts={branches,selectedBranch:"one",saveReferenceQuantities:true,reportedAt:"2026-11-02T08:00:00+08:00",today:"2026-11-02"};
 const plan=prepareBranchInventoryReports(read(rows,"stock.xlsx"),serials,opts,inventory);
 assert.deepEqual(plan.referenceLocations,[{name:"SANTIAGO",complete:true,items:[{barcode:"00000101",quantity:1}]},
   {name:"CENTRAL WAREHOUSE",complete:true,items:[{barcode:"AB-1",quantity:2}]},{name:"SERVICE",complete:true,items:[]}]);
 // Zero rows for products stocked only elsewhere stay out of the live write.
 assert.deepEqual(plan.replacements[0].items.map(item=>item.barcode),["00000101"]);
 const catalogPlan=prepareBranchInventoryReports(read(rows,"stock.xlsx"),serials,{...opts,addCatalogProducts:true,
   knownCatalog:[{branch_id:"one",barcode:"00000101",model_description:"Curated TV",brand:"ACME"}]},inventory);
 assert.deepEqual(catalogPlan.catalogAdditions,[{barcode:"ab-1",brand:"Unclassified",description:"FAN",category:null,sub_category:null,srp:null}]);
 assert.deepEqual(catalogPlan.replacements[0].items.map(item=>[item.description,item.keepDescription]),[["Curated TV",true]]);
 assert.deepEqual(plan.catalogAdditions,[]);
 const empty=[["Item Code","Item Name","Santiago","Total"],["101","TV",0,0],["ab-1","Fan",0,0]];
 const emptySerials=read([["Item Code","Item Name","Loc Code","Serial No","Tran Date"]],"serials.xlsx");
 assert.deepEqual(prepareBranchInventoryReports(read(empty,"stock.xlsx"),emptySerials,{...opts,saveReferenceQuantities:false},inventory)
   .replacements[0].items.map(item=>[item.barcode,item.quantity]),[["00000101",0],["ab-1",0]]);
 const duplicate=rows.map((row,index)=>[...row.slice(0,-1),index===0?"central warehouse":0,row.at(-1)]);
 assert.throws(()=>prepareBranchInventoryReports(read(duplicate,"stock.xlsx"),serials,opts,inventory),/duplicate PTG reference location/i);
});


test("central inventory plans keep quantity-only reports independent, reuse paired coverage, and bound catalog writes",async()=>{
 const {inspectWorkbook,prepareCentralInventoryReports,createCentralInventoryJobs,stockBarcodeContinuations}=await import("./unified-import.mjs");
 const read=(rows,file)=>inspectWorkbook({SheetNames:["Data"],Sheets:{Data:{rows}}},file,file,{utils:{sheet_to_json:s=>s.rows}})[0];
 const stock=read([["Item Code","Item Name","Santiago","Tuguegarao","Central Warehouse","Total"],
 ["101","TV",1,2,3,6],["","TV variant",1,0,0,1],["102","Kettle",0,0,1,1]],"quantity.xlsx");
 const serial=read([["Item Code","Item Name","Loc Code","serial No","tran Date"],
 ["101","TV","STG - Santiago","A","2026-01-01"],["101","TV","STG - Santiago","B","2026-01-01"]],"serial.xlsx");
 const stamp="2026-11-02T08:00:00+08:00";
 for(const s of [stock,serial])Object.assign(s.config,{complete:true,reportDate:stamp,blankZero:true});
 const opts={branches,today:"2026-11-02",references:true,catalog:true,confirmedContinuations:stockBarcodeContinuations(stock)};
 assert.throws(()=>prepareCentralInventoryReports([stock],{...opts,confirmedContinuations:[]},inventory),/confirm/i);
 const refs=prepareCentralInventoryReports([stock],opts,inventory);
 assert.equal(refs.replacements.length,0);
 assert.equal(refs.referenceLocations.length,3);
 assert.equal(refs.catalogItems.length,2);
 assert.equal(refs.referenceLocations.find(l=>l.name==="CENTRAL WAREHOUSE").items.length,2);
 const paired=prepareCentralInventoryReports([stock,serial],{...opts,live:true},inventory);
 assert.equal(paired.replacements.length,1);
 assert.equal(paired.replacements[0].items.length,1);
 assert.equal(paired.replacements[0].quantity,2);
 assert.equal(paired.skippedBranches[0].branch,"two");
 const jobs=createCentralInventoryJobs(paired);
 assert.deepEqual(jobs.map(j=>j.rpc),["branchline_add_inventory_catalog","import_unified_inventory","import_ptg_location_quantities"]);
 assert.equal(jobs[1].params.p_items[0].source_location,"Santiago");
 assert.equal(jobs[1].params.p_items[0].srp,null);
 assert.throws(()=>prepareCentralInventoryReports([stock],{...opts,live:true},inventory),/serialized/i);
 assert.throws(()=>prepareCentralInventoryReports([stock,stock],opts,inventory),/exactly one/i);
});


test("central inventory scales a full 8,321-item quantity file without submitting zero rows to live stock",async()=>{
 const {inspectWorkbook,prepareCentralInventoryReports,createCentralInventoryJobs}=await import("./unified-import.mjs");
 const read=(rows,file)=>inspectWorkbook({SheetNames:["Data"],Sheets:{Data:{rows}}},file,file,{utils:{sheet_to_json:s=>s.rows}})[0];
 const rows=[["Item Code","Item Name","Santiago","Tuguegarao","Total"]];
 for(let i=0;i<8321;i++)rows.push([String(100000+i).padStart(8,"0"),"Product "+i,i<836?1:0,0,i<836?1:0]);
 const stock=read(rows,"quantity.xlsx");
 const serial=read([["Item Code","Item Name","Loc Code","serial No","tran Date"],["00100000","Product 0","STG - Santiago","SERIAL-QA","2026-01-01"]],"serial.xlsx");
 const stamp="2026-11-02T08:00:00+08:00";
 for(const s of [stock,serial])Object.assign(s.config,{complete:true,reportDate:stamp,blankZero:true});
 const review=prepareCentralInventoryReports([stock,serial],{branches,today:"2026-11-02",live:true,references:true,catalog:true},inventory);
 assert.equal(review.catalogItems.length,8321);
 assert.equal(review.replacements[0].items.length,836);
 assert.equal(review.replacements[0].quantity,836);
 assert.equal(review.referenceLocations.find(l=>l.name==="TUGUEGARAO").items.length,0);
 const jobs=createCentralInventoryJobs(review);
 const catalog=jobs.filter(job=>job.rpc==="branchline_add_inventory_catalog");
 assert.equal(catalog.length,42);
 assert.ok(catalog.every(job=>job.params.p_items.length<=200));
});

test("MACSBE December source-shaped sparse 66-location matrix pairs with a single-location serial export",async()=>{
 const {inspectWorkbook,prepareCentralInventoryReports,stockBarcodeContinuations}=await import("./unified-import.mjs");
 const cells=(entries)=>Object.assign(Array(74).fill(""),entries);
 const stamp="2026-12-01T23:00:54+08:00";
 const locs=Array.from({length:66},(_,i)=>({index:[5,6,7,8,10,11,...Array.from({length:60},(_,j)=>13+j)][i],name:i===0?"MEGASAVER SANTIAGO":i===1?"MEGASAVER TUGUEGARAO":"QA LOCATION "+i}));
 const head=cells({1:"Item Code",2:"Item Name",73:"Total"});
 for(const loc of locs)head[loc.index]=loc.name;
 const rows=[[],[],cells({4:"QA BUSINESS\nMacArthur Highway\n12/1/2026 11:00:54 PM"}),[],[],cells({1:"INVENTORY REPORTS PER LOC. (WITH STOCKS ONLY)"}),[],head,
 cells({1:"00000001",2:"QA TV",5:1,6:2,73:3}),cells({2:"QA TV variant",5:1,73:1}),
 cells({1:"00000002",2:"QA FAN",6:4,73:4})];
 const serials=[[],["","Report Name : List of Available Items\nExecute Date : 12/1/2026 11:01:06 PM"],[],[],
 ["","item Code","item Name","Loc Code","serial No","","","tran Date","S.O.E","Age in Mos"],
 ["","00000001","QA TV","STG   - MEGASAVER SANTIAGO","QA-1","","",46000],
 ["","","","STG   - MEGASAVER SANTIAGO","QA-2","","",46000]];
 const read=(rows,name,file)=>inspectWorkbook({SheetNames:[name],Sheets:{[name]:{rows}}},file,file,{utils:{sheet_to_json:s=>s.rows}})[0];
 const q=read(rows,"InventoryReportPerLoc","quantity.xlsx"),s=read(serials,"AvailableSerializedItems","serial.xlsx");
 assert.equal(q.reportDate,stamp);assert.equal(q.config.locationCols.length,66);assert.equal(s.reportDate,"2026-12-01T23:01:06+08:00");
 assert.equal(stockBarcodeContinuations(q).length,1);
 Object.assign(q.config,{complete:true,blankZero:true});Object.assign(s.config,{complete:true,reportDate:stamp});
 const review=prepareCentralInventoryReports([q,s],{branches,today:"2026-12-01",live:true,references:true,catalog:true,confirmedContinuations:stockBarcodeContinuations(q)},inventory);
 assert.equal(review.referenceLocations.length,66);assert.equal(review.replacements.length,1);
 assert.equal(review.replacements[0].serialQuantity,2);assert.equal(review.replacements[0].quantity,2);
 assert.equal(review.skippedBranches[0].branch,"two");assert.equal(review.catalogItems.length,2);
});
