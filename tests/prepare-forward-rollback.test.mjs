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
  run(d,"add","--all");run(d,"commit","-qm","synthetic current release");
  const head=run(d,"rev-parse","HEAD");
  run(d,"update-ref","refs/remotes/origin/"+b.branch,head);
  stamp(2026120203);writeFileSync(join(d,"qa-interface.txt"),"prior appearance; same backend\n");
  run(d,"add","--all");run(d,"commit","-qm","synthetic reviewed compatibility release");
  const compatibilityCommit=run(d,"rev-parse","HEAD");
  repositories[group]=d;current[group]={head,observedHead:head,baselineSha:b.sha,sequence:2026120202,mode:"compatible-ui",compatibilityCommit};
 }
 return {root,repositories,input:{scope:"all",nextSequence:2026120203,current,evidence:{...evidence}}};
 }catch(e){rmSync(root,{recursive:true,force:true});throw e;}
}
test("forward rollback objects preserve refs, backend, and exact compatibility tree; reject stale and unsafe plans",()=>{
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
 assert.deepEqual(prepareForwardObjects(single,repositories).prepared.map(x=>x.group),["sales"]);
 const raw=structuredClone(input);raw.current.sales.compatibilityCommit=BASELINES.sales.sha;
 assert.throws(()=>prepareForwardObjects(raw,repositories),/Raw baseline/);
 const missing=structuredClone(input);delete missing.evidence.verifiedFreshBackups;
 assert.throws(()=>prepareForwardObjects(missing,repositories),/preflight HOLD/);
 const stale=structuredClone(input);stale.current.sales.head=BASELINES.sales.sha;stale.current.sales.observedHead=BASELINES.sales.sha;
 assert.throws(()=>prepareForwardObjects(stale,repositories),/remote ref is stale/);
 const d=repositories.sales;writeFileSync(join(d,"supabase","qa-synthetic-receipts.sql"),"-- unsafe rollback\n");
 run(d,"add","--all");run(d,"commit","-qm","unsafe synthetic compatibility");
 const unsafe=structuredClone(input);unsafe.current.sales.compatibilityCommit=run(d,"rev-parse","HEAD");
 assert.throws(()=>prepareForwardObjects(unsafe,repositories),/protected write\/recovery source/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
