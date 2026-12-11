import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {BASELINES} from "../scripts/rollback-preflight.mjs";
import {prepareForwardObjects} from "../scripts/prepare-forward-rollback.mjs";
const manifests={sales:"updates/release.json",ptg:"public/updates/release.json",megaframe:"studio/updates/release.json",flyer:"site/studio/updates/release.json"};
const evidence=Object.fromEntries(["verifiedFreshBackups","verifiedPrivateArtifacts","reconciledInFlightWrites","verifiedCompatibleSchema","verifiedProjects","verifiedWriteSafety","verifiedHostedManifest","reviewedRestoreTree"].map(k=>[k,"synthetic:"+k]));
const run=(d,...a)=>execFileSync("git",["-C",d,...a],{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
const registry=seqs=>JSON.stringify({schema:1,channel:"production",modules:Object.entries(seqs).map(([app,sequence])=>({app,sequence})),workspaceVersion:"synthetic"})+"\n";
const writeRegistry=(d,seqs)=>writeFileSync(join(d,"updates","index.json"),registry(seqs));
const everyModule=n=>({sales:n,ptg:n,megaframe:n,flyer:n});
function fixture(){
 const root=mkdtempSync(join(tmpdir(),"rollback-test-")),repositories={},current={};
 try{
 for(const [group,b] of Object.entries(BASELINES)){
  const d=join(root,group);mkdirSync(d);
  run(d,"init","-q");run(d,"config","user.name","Synthetic QA");run(d,"config","user.email","qa@example.invalid");
  // Fetch exclusively from the local, pinned read-only checkout, not the network.
  run(d,"fetch","--no-tags",join(process.env.ROLLBACK_FIXTURE_ROOT,group),b.sha);
  run(d,"checkout","--detach","-q",b.sha);
  const file=join(d,manifests[group]);
  const stamp=n=>{const m=JSON.parse(readFileSync(file,"utf8"));m.sequence=n;writeFileSync(file,JSON.stringify(m)+"\n");};
  stamp(2026120202);
  mkdirSync(join(d,"supabase"),{recursive:true});
  writeFileSync(join(d,"supabase","qa-synthetic-receipts.sql"),"-- preserve newer receipt schema\n");
  writeFileSync(join(d,"qa-interface.txt"),"new interface\n");
  if(group==="sales")writeRegistry(d,everyModule(2026120202));
  run(d,"add","--all");run(d,"commit","-qm","synthetic current release");
  const head=run(d,"rev-parse","HEAD");
  run(d,"update-ref","refs/remotes/origin/"+b.branch,head);
  stamp(2026120203);writeFileSync(join(d,"qa-interface.txt"),"prior appearance; same backend\n");
  if(group==="sales")writeRegistry(d,everyModule(2026120203));
  run(d,"add","--all");run(d,"commit","-qm","synthetic reviewed compatibility release");
  const compatibilityCommit=run(d,"rev-parse","HEAD");
  repositories[group]=d;current[group]={head,observedHead:head,baselineSha:b.sha,sequence:2026120202,mode:"compatible-ui",compatibilityCommit};
 }
 return {root,repositories,input:{scope:"all",nextSequence:2026120203,current,evidence:{...evidence}}};
 }catch(e){rmSync(root,{recursive:true,force:true});throw e;}
}
test("forward rollback objects preserve refs, backend, and exact compatibility tree; reject stale and unsafe plans",{
 skip:!process.env.ROLLBACK_FIXTURE_ROOT,
},()=>{
 const {root,repositories,input}=fixture();
 try{
 const refs=()=>Object.fromEntries(Object.entries(repositories).map(([g,d])=>[g,run(d,"show-ref")]));
 const before=refs();
 const all=prepareForwardObjects(input,repositories);
 assert.equal(all.status,"PREPARED_REVIEW_ONLY");assert.equal(all.deploymentAuthorized,false);assert.equal(all.prepared.length,4);
 for(const obj of all.prepared){
  const d=repositories[obj.group];
  assert.equal(run(d,"rev-parse",obj.commit+"^"),input.current[obj.group].head);
  assert.equal(run(d,"show",obj.commit+":supabase/qa-synthetic-receipts.sql"),"-- preserve newer receipt schema");
  assert.equal(run(d,"show",obj.commit+":qa-interface.txt"),"prior appearance; same backend");
 }
 assert.deepEqual(refs(),before,"preparation must not move any refs");
 const single=structuredClone(input);single.scope=["sales"];
 assert.throws(()=>prepareForwardObjects(single,repositories),/Central release registry does not match rollback scope for ptg/);
 const sales=repositories.sales;
 run(sales,"checkout","-q","--detach",input.current.sales.head);
 writeFileSync(join(sales,manifests.sales),JSON.stringify({...JSON.parse(readFileSync(join(sales,manifests.sales),"utf8")),sequence:2026120203})+"\n");
 writeRegistry(sales,{...everyModule(2026120202),sales:2026120203});
 run(sales,"add","--all");run(sales,"commit","-qm","synthetic sales-only compatibility");
 single.current.sales.compatibilityCommit=run(sales,"rev-parse","HEAD");
 assert.deepEqual(prepareForwardObjects(single,repositories).prepared.map(x=>x.group),["sales"]);
 // A non-Sales rollback must publish a Sales registry-only commit with it.
 const flyer=structuredClone(input);flyer.scope=["flyer"];
 assert.throws(()=>prepareForwardObjects(flyer,repositories),/Invalid pinned object/);
 run(sales,"checkout","-q","--detach",input.current.sales.head);
 writeRegistry(sales,{...everyModule(2026120202),flyer:2026120203});
 run(sales,"add","--all");run(sales,"commit","-qm","synthetic registry-only update");
 flyer.registryCommit=run(sales,"rev-parse","HEAD");
 const flyerOnly=prepareForwardObjects(flyer,repositories);
 assert.deepEqual(flyerOnly.prepared.map(x=>[x.group,x.sequence,!!x.registryOnly]),[["sales",2026120202,true],["flyer",2026120203,false]]);
 assert.equal(run(sales,"diff","--name-only",input.current.sales.head,flyerOnly.prepared[0].commit),"updates/index.json");
 writeFileSync(join(sales,"qa-interface.txt"),"registry commit must not change pages\n");
 run(sales,"add","--all");run(sales,"commit","-qm","unsafe registry update");
 flyer.registryCommit=run(sales,"rev-parse","HEAD");
 assert.throws(()=>prepareForwardObjects(flyer,repositories),/must change only updates\/index.json/);
 assert.deepEqual(refs().megaframe,before.megaframe,"preparation must not move any refs");
 const raw=structuredClone(input);raw.current.sales.compatibilityCommit=BASELINES.sales.sha;
 assert.throws(()=>prepareForwardObjects(raw,repositories),/Raw baseline/);
 const missing=structuredClone(input);delete missing.evidence.verifiedFreshBackups;
 assert.throws(()=>prepareForwardObjects(missing,repositories),/preflight HOLD/);
 const stale=structuredClone(input);stale.current.sales.head=BASELINES.sales.sha;stale.current.sales.observedHead=BASELINES.sales.sha;
 assert.throws(()=>prepareForwardObjects(stale,repositories),/remote ref is stale/);
 const d=repositories.sales;run(d,"checkout","-q","--detach",input.current.sales.compatibilityCommit);writeFileSync(join(d,"supabase","qa-synthetic-receipts.sql"),"-- unsafe rollback\n");
 run(d,"add","--all");run(d,"commit","-qm","unsafe synthetic compatibility");
 const unsafe=structuredClone(input);unsafe.current.sales.compatibilityCommit=run(d,"rev-parse","HEAD");
 assert.throws(()=>prepareForwardObjects(unsafe,repositories),/protected write\/recovery source/);
 // New unified importer files must be protected even when the candidate changes
 // only a parser or individual fallback, rather than a database migration.
 for(const [group,relative] of [["sales","branch-inventory-import.mjs"],["sales","import-engine/qa-unsafe.mjs"],["ptg","app/price-memos/qa-unsafe.tsx"],["ptg","lib/price-memos/qa-unsafe.ts"]]){
  const directory=repositories[group];run(directory,"checkout","-q","--detach",input.current[group].compatibilityCommit);
  mkdirSync(join(directory,relative,".."),{recursive:true});writeFileSync(join(directory,relative),"// unsafe synthetic rollback\n");
  run(directory,"add","--all");run(directory,"commit","-qm","unsafe parser cutback");
  const attempt=structuredClone(input);attempt.current[group].compatibilityCommit=run(directory,"rev-parse","HEAD");
  assert.throws(()=>prepareForwardObjects(attempt,repositories),/protected write\/recovery source/);
 }
 }finally{rmSync(root,{recursive:true,force:true});}
});
