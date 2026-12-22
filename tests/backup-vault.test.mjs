import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,randomBytes,createPublicKey,createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {mkdtemp,mkdir,writeFile,readFile,rm,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {encryptArchive,decryptArchive,validateManifest} from "../scripts/backup-vault-crypto.mjs";
import {uploadVerifiedSet} from "../scripts/backup-vault-transport.mjs";
const {publicKey,privateKey}=generateKeyPairSync("rsa",{modulusLength:3072,publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
// Random synthetic header for the in-memory fake; never transmitted.
const mockKey=["sb","secret",randomBytes(32).toString("hex")].join("_");
const fixture=async()=>{
 const root=await mkdtemp(join(tmpdir(),"vault-fixture-")),archive=join(root,"fixture.tar.gz"),data=randomBytes(4097);
 await writeFile(archive,data);
 const set=await encryptArchive({source:"sales",archive,output:root,recipientPublicKey:publicKey,chunkBytes:1024});
 return {root,data,...set};
};
test("public-key encryption, chunk order and exact restoration",async()=>{
 const f=await fixture();try{
 assert.equal(f.manifest.chunks.length,5);assert.equal(validateManifest(f.manifest),f.manifest);
 const out=join(f.root,"restored");await decryptArchive({directory:f.dir,output:out,recipientPrivateKey:privateKey,expectedManifestSha256:f.manifestSha256});
 assert.deepEqual(await readFile(out),f.data);
 assert.notDeepEqual(await readFile(join(f.dir,"000000.bin")),f.data.subarray(0,1024));
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test("tampered later chunk rejected and partial plaintext removed",async()=>{
 const f=await fixture();try{
 const path=join(f.dir,"000003.bin"),chunk=await readFile(path);chunk[0]^=1;await writeFile(path,chunk);
 const out=join(f.root,"restored");
 await assert.rejects(()=>decryptArchive({directory:f.dir,output:out,recipientPrivateKey:privateKey,expectedManifestSha256:f.manifestSha256}),/Chunk checksum mismatch/);
 await assert.rejects(()=>stat(out),{code:"ENOENT"});
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test("manifest alteration rejected before restoration",async()=>{
 const f=await fixture();try{
 await writeFile(join(f.dir,"manifest.bin"),JSON.stringify({...f.manifest,chunks:f.manifest.chunks.slice(1)}));
 await assert.rejects(()=>decryptArchive({directory:f.dir,output:join(f.root,"restored"),recipientPrivateKey:privateKey,expectedManifestSha256:f.manifestSha256}),/Manifest checksum mismatch/);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test("ciphertext-only storage transport verifies bytes and commits manifest last",async()=>{
 const f=await fixture();try{
 const objects=new Map(),writes=[];
 const request=async(url,init)=>{
  assert.ok(url.startsWith("https://ebzyhdmramgrinmoimna.supabase.co/storage/v1/"));
  assert.equal(init.redirect,"error");assert.equal(init.headers.apikey,mockKey);
  const path=new URL(url).pathname.replace("/storage/v1/object/authenticated/","").replace("/storage/v1/object/","");
  if(init.method==="POST"){
   assert.equal(init.headers["x-upsert"],"false");assert.ok(!objects.has(path));objects.set(path,Buffer.from(init.body));writes.push(path);return new Response("{}",{status:200});
  }
  return new Response(objects.get(path),{status:200});
 };
 const result=await uploadVerifiedSet({directory:f.dir,serviceKey:mockKey,expectedManifestSha256:f.manifestSha256,maxAdditionalBytes:20000,request});
 assert.equal(result.verification,"checksum_verified");assert.ok(writes.at(-1).endsWith("manifest.bin"));
 assert.equal(objects.size,6);
 await assert.rejects(()=>uploadVerifiedSet({directory:f.dir,serviceKey:mockKey,expectedManifestSha256:f.manifestSha256,maxAdditionalBytes:10,request}),/capacity/);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test("failed remote readback never publishes a verified manifest",async()=>{
 const f=await fixture();try{
 const writes=[];
 const request=async(url,init)=>{
  if(init.method==="POST"){writes.push(url);return new Response("{}",{status:200});}
  return new Response("tampered",{status:200});
 };
 await assert.rejects(()=>uploadVerifiedSet({directory:f.dir,serviceKey:mockKey,expectedManifestSha256:f.manifestSha256,maxAdditionalBytes:20000,request}),/Uploaded backup checksum mismatch/);
 assert.equal(writes.length,1);assert.ok(!writes[0].endsWith("manifest.bin"));
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test("capture runner rejects wrong project, unsafe endpoint, unsafe port and arbitrary parameters",async()=>{
 const {checkedDbConnection,validateScope,SOURCES}=await import("../scripts/backup-vault-run.mjs");
 const ref=SOURCES.sales;
 const direct="postgresql://postgres:synthetic%40password%3Avalue@db."+ref+".supabase.co:5432/postgres";
 const directConnection=checkedDbConnection(direct,ref);
 assert.match(directConnection.url,/sslmode=require$/);
 assert.equal(new URL(directConnection.url).password,"");
 assert.equal(directConnection.password,"synthetic@password:value");
 const pooled="postgresql://postgres."+ref+":synthetic-password@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=verify-full";
 const pooledConnection=checkedDbConnection(pooled,ref);
 assert.equal(pooledConnection.url,pooled.replace(":synthetic-password@", "@"));
 assert.equal(pooledConnection.password,"synthetic-password");
 assert.equal(new URL(pooledConnection.url).password,"");
 for(const wrong of [direct.replace(ref,SOURCES.ptg),direct.replace("5432","6543"),direct+"?sslmode=disable",direct+"?host=wrong.invalid",direct.replace("supabase.co","supabase.co.invalid"),direct.replace("/postgres","/other")])assert.throws(()=>checkedDbConnection(wrong,ref));
 assert.deepEqual(validateScope("all"),["sales","ptg","megaframe","flyer"]);
 assert.deepEqual(validateScope("ptg"),["ptg"]);assert.throws(()=>validateScope("unknown"));
});
test("config and functions commands receive only the scoped token for their source",async()=>{
 const {sourceCredentials,SOURCES,childEnvironment,captureProjectAdmin}=await import("../scripts/backup-vault-run.mjs");
 const groups=["sales","ptg","megaframe","flyer"],env={PATH:"safe",PGPASSWORD:"db-secret",SUPABASE_ACCESS_TOKEN:"synthetic-legacy-account-token",branchline_source_sales_extra:"private"};
 const tokens=groups.map(group=>"synthetic-read-token-"+group);
 for(const [index,group] of groups.entries()){
  const prefix="BRANCHLINE_SOURCE_"+group.toUpperCase()+"_";
  env[prefix+"DB_URL"]="postgresql://postgres:synthetic-password@db."+SOURCES[group]+".supabase.co:5432/postgres";
  env[prefix+"STORAGE_KEY"]=mockKey;
  env[prefix+"ACCESS_TOKEN"]=tokens[index];
 }
 assert.deepEqual(childEnvironment(env),{PATH:"safe"});
 assert.throws(()=>sourceCredentials("flyer",{...env,BRANCHLINE_SOURCE_FLYER_ACCESS_TOKEN:undefined}),/Missing Supabase read token for flyer/);
 const root=await mkdtemp(join(tmpdir(),"vault-admin-fixture-"));
 try{
  for(const [index,group] of groups.entries()){
   const workspace=join(root,group),calls=[];
   const execute=async(program,args,options)=>{
    assert.equal(program,"supabase");
    assert.ok(args.includes("--remote="+SOURCES[group]));
    assert.ok(tokens.every(token=>!args.join(" ").includes(token)));
    assert.deepEqual(options.extraEnv,{SUPABASE_ACCESS_TOKEN:tokens[index]});
    calls.push(args[0]+":"+args[1]);
    if(args[0]==="functions"&&args[1]==="list")return "[]";
    if(args[0]==="config"&&args[1]==="pull")await writeFile(join(workspace,"supabase","config.toml"),"project_id = \""+SOURCES[group]+"\"\n[auth]\nenabled = true\n");
    if(args[0]==="functions"&&args[1]==="download"){
     const sample=join(workspace,"supabase","functions","sample");
     await mkdir(sample);await writeFile(join(sample,"index.ts"),"Deno.serve(() => new Response('synthetic'));\n");
    }
    return "";
   };
   const {ref,accessToken}=sourceCredentials(group,env);
   const {files,functionSourceBytes}=await captureProjectAdmin({ref,workspace,accessToken,execute});
   assert.deepEqual(calls,["config:pull","functions:list","functions:download"]);
   assert.ok(files.some(x=>x.path==="supabase/functions/sample/index.ts"&&/^[a-f0-9]{64}$/.test(x.sha256)));
   assert.ok(files.some(x=>x.path==="supabase/functions/deployed-functions.json"));
   assert.equal(functionSourceBytes,files.filter(x=>x.path.startsWith("supabase/functions/")&&!x.path.endsWith("/deployed-functions.json")).reduce((sum,file)=>sum+file.bytes,0));
  }
 }finally{await rm(root,{recursive:true,force:true});}
});
test("function sources bundling modules outside supabase/functions are captured from the API",async()=>{
 const {captureProjectAdmin,sanitizeDiagnostic,commandFailure}=await import("../scripts/backup-vault-run.mjs");
 const root=await mkdtemp(join(tmpdir(),"vault-fn-fallback-"));
 try{
  const ref="psoopubvdpwztzkdyifa",b="X1",part=(h,d)=>"--"+b+"\r\n"+h+"\r\n\r\n"+d+"\r\n";
  const body=part('Content-Disposition: form-data; name="metadata"','{"entrypoint_path":"index.ts"}')+part('Content-Disposition: form-data; name="file"; filename="source/supabase/functions/report/index.ts"',"import '../../../shared.mjs';")+part('Content-Disposition: form-data; name="file"; filename="source/shared.mjs"',"export const x=1;")+part('Content-Disposition: form-data; name="file"; filename="source/shared.mjs"',"export const x=1;")+part('Content-Disposition: form-data; name="file"; filename="source/shared.mjs"',"export const x=2;")+"--"+b+"--\r\n";
  const execute=async(program,args)=>{
   if(args[1]==="list")return JSON.stringify({functions:[{slug:"report"}]});
   if(args[1]==="download")throw Error("supabase failed at supabase functions (exit 1): UnsafeFunctionDownloadPathError");
   return "";
  };
  const fetched=[];
  const {files,functionSourceBytes}=await captureProjectAdmin({ref,workspace:root,accessToken:"synthetic-read-token-sales",execute,fetchBody:async(r,slug)=>{fetched.push(r+"/"+slug);return {contentType:"multipart/form-data; boundary="+b,body:Buffer.from(body)};}});
  assert.deepEqual(fetched,[ref+"/report"]);
  for(const p of ["supabase/functions-api/report/files/source/shared.mjs","supabase/functions-api/report/files/source/supabase/functions/report/index.ts","supabase/functions-api/report/metadata-metadata.json","supabase/functions-api/report/duplicates/2/files/source/shared.mjs"])assert.ok(files.some(x=>x.path===p),p);
  assert.equal(functionSourceBytes,files.filter(x=>/^supabase\/functions-api\/[^/]+\/files\//.test(x.path)).reduce((sum,file)=>sum+file.bytes,0));
  const evil=part('Content-Disposition: form-data; name="file"; filename="../escape.ts"',"x")+"--"+b+"--\r\n";
  await assert.rejects(captureProjectAdmin({ref,workspace:join(root,"evil"),accessToken:"synthetic-read-token-sales",execute,fetchBody:async()=>({contentType:"multipart/form-data; boundary="+b,body:Buffer.from(evil)})}),/Unsafe deployed function file path/);
  const message=commandFailure("supabase",["db","dump","--remote=postgresql://postgres:pw@db.x.supabase.co/postgres"],{status:1,stderr:"connect postgresql://postgres:pw@host/db failed token=sbp_abcdefghijklmnopqrstuvwxyz0123 eyJhbGciOi.eyJyb2xlIjoi.sig owner@example.com"});
  assert.match(message,/^supabase failed at supabase db dump \(exit 1\)/);
  for(const secret of ["pw@","sbp_","eyJhbG","owner@example.com"])assert.ok(!message.includes(secret),secret);
  assert.equal(sanitizeDiagnostic(""),"");
 }finally{await rm(root,{recursive:true,force:true});}
});
test("capture runner stays disabled without explicit approved private runner flag",async()=>{
 const {run}=await import("../scripts/backup-vault-run.mjs");
 const old=process.env.BRANCHLINE_BACKUP_ENABLE;
 try{delete process.env.BRANCHLINE_BACKUP_ENABLE;await assert.rejects(()=>run("all"),/Backup disabled/);}
 finally{if(old===undefined)delete process.env.BRANCHLINE_BACKUP_ENABLE;else process.env.BRANCHLINE_BACKUP_ENABLE=old;}
});
test("database-only capture is labelled and refused by a registry that cannot distinguish it",async()=>{
 const {registrySql,validateCaptureKind,run}=await import("../scripts/backup-vault-run.mjs");
 const receipt={source:"sales",manifestObject:"sales/x/manifest.bin",manifestSha256:"a".repeat(64),ciphertextBytes:10,chunkCount:1};
 assert.throws(()=>registrySql(receipt,"s","f",0,"database",false),/cannot distinguish database-only/);
 assert.throws(()=>registrySql(receipt,"s","f",0,"database",true),/exact full-set manifest/);
 const baseManifestSha256="b".repeat(64);
 assert.match(registrySql(receipt,"s","f",0,"database",true,{baseManifestSha256}),new RegExp(`,capture_kind,base_manifest_sha256\\) values\\(.*,'database','${baseManifestSha256}'\\) returning id$`));
 assert.doesNotMatch(registrySql(receipt,"s","f",3,"full",false),/capture_kind/);
 const keyed=registrySql(receipt,"s","2026-12-05T17:00:00Z",3,"full",true,{recipientKeySha256:"b".repeat(64),protectDays:30});
 assert.match(keyed,/,recipient_key_sha256,protected_until\) values\(.*,'b{64}','2026-12-05T17:00:00Z'::timestamptz\+interval '30 days'\) returning id$/);
 assert.throws(()=>registrySql(receipt,"s","f",3,"full",true,{recipientKeySha256:"x'; drop"}),/recipient key/);
 assert.throws(()=>registrySql(receipt,"s","f",3,"full",true,{recipientKeySha256:"b".repeat(64),protectDays:365}),/protection period/);
 assert.equal(validateCaptureKind(),"full");
 for(const kind of ["incremental","FULL",""])assert.throws(()=>validateCaptureKind(kind),/full or database/);
 await assert.rejects(()=>run("sales","partial"),/full or database/);
});
test("Management Center report is metadata only, classified and disabled by default",async()=>{
 const {buildCenterReport,buildDriveCenterStatus,failureCode,claimRequest,parseCenterReport}=await import("../scripts/backup-vault-center.mjs");
 const runId="3f1c2a8e-4b5d-4e6f-8a9b-0c1d2e3f4a5b";
 const result={group:"sales",captureKind:"database",registryId:"x",started:"2026-12-02T17:00:00Z",finished:"2026-12-02T17:03:00Z",durationMs:180400,archiveBytes:9,ciphertextBytes:100,vaultBytes:120,manifestSha256:"a".repeat(64),verification:"checksum_verified"};
 const report=buildCenterReport({runId,kind:"daily_database",trigger:"scheduled",startedAt:"2026-12-02T17:00:00Z",finishedAt:"2026-12-02T17:05:00Z",outcome:"succeeded",groups:["sales","sales"],results:[result],vaultUsedBytes:500,vaultLimitBytes:700000000,retention:{daily_days:7,protected_latest:2},schedule:[{kind:"daily_database",next_run_at:"2026-12-03T17:00:00Z"}]});
 assert.deepEqual(parseCenterReport(String.fromCharCode(0xfeff)+JSON.stringify(report)),report);
 assert.deepEqual(report.run,{id:runId,kind:"daily_database",trigger:"scheduled",started_at:"2026-12-02T17:00:00.000Z",outcome:"succeeded",sources:["sales"],attempt:1,finished_at:"2026-12-02T17:05:00.000Z",duration_seconds:300,ciphertext_bytes:120});
 assert.deepEqual(report.sources,[{source_group:"sales",last_verified_capture_at:"2026-12-02T17:03:00.000Z",last_ciphertext_bytes:120,last_duration_seconds:180}]);
 const fullReport=buildCenterReport({runId,kind:"weekly_full",trigger:"scheduled",startedAt:"2026-12-02T17:00:00Z",finishedAt:"2026-12-02T17:05:00Z",outcome:"succeeded",groups:["sales"],results:[{...result,captureKind:"full"}]});
 assert.equal(fullReport.sources[0].last_full_capture_at,"2026-12-02T17:03:00.000Z");
 assert.ok(!JSON.stringify(report).includes("aaaa")&&!JSON.stringify(report).includes("registryId"));
 const failed=buildCenterReport({runId,kind:"manual",trigger:"backup_now",startedAt:"2026-12-02T17:00:00Z",outcome:"failed",groups:["ptg"],failure:"Storage inventory changed during capture; postgres://user:pw@host",requestId:runId,attempt:3});
 assert.equal(failed.run.failure_code,"STORAGE_CHANGED_DURING_CAPTURE");
 assert.equal(failed.request_id,runId);
 assert.ok(!JSON.stringify(failed).includes("postgres://"));
 assert.equal(failureCode("Vault capacity guard reached"),"VAULT_CAPACITY_GUARD");
 assert.equal(failureCode("something new"),"CAPTURE_FAILED");
 assert.throws(()=>buildCenterReport({runId:"bad",kind:"manual",trigger:"operator",startedAt:0,outcome:"running",groups:["sales"]}),/run id/);
 assert.throws(()=>buildCenterReport({runId,kind:"manual",trigger:"operator",startedAt:0,outcome:"running",groups:["staging"]}),/source groups/);
 assert.throws(()=>buildCenterReport({runId,kind:"manual",trigger:"operator",startedAt:0,outcome:"running",groups:["sales"],retention:{forever:1}}),/retention/);
 const drive=buildDriveCenterStatus({updatedAt:"2026-12-06T14:00:00Z",driveUsedBytes:150,budgetBytes:1000,sets:12,restoreVerified:1,
  latest:{sales:{captureKind:"full",finished:"2026-12-06T12:00:00Z",uploadedAt:"2026-12-06T13:00:00Z",bytes:100,restoreVerifiedAt:"2026-12-06T13:30:00Z"}},
  failure:{step:"sync",code:"DRIVE_TRANSFER_FAILED",at:"2026-12-06T14:00:00Z"}});
 assert.deepEqual(drive,{updated_at:"2026-12-06T14:00:00.000Z",used_bytes:150,budget_bytes:1000,sets:12,restore_verified:1,
  latest:{sales:{capture_kind:"full",finished_at:"2026-12-06T12:00:00.000Z",uploaded_at:"2026-12-06T13:00:00.000Z",bytes:100,restore_verified_at:"2026-12-06T13:30:00.000Z"}},
  failure:{step:"sync",code:"DRIVE_TRANSFER_FAILED",at:"2026-12-06T14:00:00.000Z"}});
 assert.throws(()=>buildDriveCenterStatus({updatedAt:"2026-12-06T14:00:00Z",driveUsedBytes:1,budgetBytes:2,sets:0,restoreVerified:0,latest:{sales:{captureKind:"full",finished:"2026-12-06",bytes:1,manifestSha256:"private"}}}),/Drive project status/);
 assert.throws(()=>buildDriveCenterStatus({updatedAt:"2026-12-06T14:00:00Z",driveUsedBytes:1,budgetBytes:2,sets:0,restoreVerified:0,latest:{},failure:{step:"sync",code:"token=secret",at:"2026-12-06"}}),/Drive failure/);
 const old=process.env.BRANCHLINE_CENTER_ENABLE;
 try{delete process.env.BRANCHLINE_CENTER_ENABLE;assert.throws(()=>claimRequest(),/reporting is disabled/);}
 finally{if(old!==undefined)process.env.BRANCHLINE_CENTER_ENABLE=old;}
});
test("schedule planner uses measured sizes, protects verified copies and refuses plans beyond the free plan",async()=>{
 const {planSchedule,nextManilaRun,parseMeasurements}=await import("../scripts/backup-vault-schedule-plan.mjs");
 const MiB=1048576,groups=["sales","ptg","megaframe","flyer"];
 const rows=(kind,vault,storage,ms=60000,exportBytes=vault*2)=>groups.map(group=>({group,captureKind:kind,verification:"checksum_verified",finished:"2026-12-03T17:00:00Z",vaultBytes:vault,archiveBytes:vault,durationMs:ms,sourceStorageBytes:storage,databaseExportBytes:exportBytes,...(kind==="database"?{baseAgeMs:86400000}:{})}));
 const now=new Date("2026-12-03T10:00:00Z");
 const small=planSchedule([...rows("full",5*MiB,4*MiB),...rows("database",MiB,4*MiB)],{now});
 assert.equal(small.ok,true);
 assert.deepEqual(small.retention,{daily_days:7,weekly_weeks:4,monthly_months:3,protected_latest:2});
 assert.equal(small.schedule[0].next_run_at,"2026-12-03T17:00:00.000Z");
 assert.equal(small.schedule[1].next_run_at,"2026-12-05T17:00:00.000Z");
 const medium=planSchedule([...rows("full",20*MiB,10*MiB),...rows("database",2*MiB,10*MiB)],{now});
 assert.equal(medium.ok,true);
 assert.ok(medium.retention.monthly_months<3&&medium.retention.protected_latest===2&&medium.projectedVaultBytes<=medium.capacityBudgetBytes);
 const tooBig=planSchedule([...rows("full",80*MiB,60*MiB),...rows("database",5*MiB,60*MiB)],{now});
 assert.equal(tooBig.ok,false);
 assert.ok(tooBig.reasons.some(r=>/egress/.test(r)));
 // Uncompressed exports leave production even when the archive compresses well.
 const bulkyExports=planSchedule([...rows("full",5*MiB,4*MiB),...rows("database",MiB,0,60000,40*MiB)],{now});
 assert.equal(bulkyExports.ok,false);
 assert.ok(bulkyExports.reasons.some(r=>/production egress/.test(r))&&!bulkyExports.reasons.some(r=>/vault egress/.test(r)));
 const functionSources=[
  ...rows("full",5*MiB,4*MiB,60000,10*MiB).map(row=>({...row,functionSourceBytes:2*MiB})),
  ...rows("database",MiB,0,60000,2*MiB).map(row=>({...row,functionSourceBytes:MiB}))
 ];
 const withFunctionSources=planSchedule(functionSources,{now});
 const withoutFunctionSources=planSchedule(functionSources.map(({functionSourceBytes,...row})=>row),{now});
 assert.equal(withFunctionSources.measured.fullFunctionSourceBytes,8*MiB);
 assert.equal(withFunctionSources.measured.dailyFunctionSourceBytes,4*MiB);
 assert.equal(withFunctionSources.projectedMonthlySourceEgressBytes-withoutFunctionSources.projectedMonthlySourceEgressBytes,
  Math.ceil((6*8*MiB+26*4*MiB)*1.5),"scheduled source egress includes downloaded function bodies");
 assert.throws(()=>planSchedule(functionSources.map((row,index)=>index===0?{...row,functionSourceBytes:-1}:row),{now}),/Invalid function source measurement/);
 const legacy=rows("database",MiB,MiB).map(({databaseExportBytes,...r})=>r);
 assert.throws(()=>planSchedule([...rows("full",MiB,MiB),...legacy]),/Missing measurement databaseExportBytes/);
 assert.throws(()=>planSchedule(rows("full",MiB,MiB)),/verified database capture is required/);
 assert.throws(()=>planSchedule([...rows("full",MiB,MiB).slice(1),...rows("database",MiB,MiB)]),/verified full capture/);
 const bom=String.fromCharCode(0xfeff);
 const windowsMeasurements=[...rows("full",5*MiB,4*MiB),...rows("database",MiB,4*MiB)].map(row=>bom+JSON.stringify(row)).join("\r\n");
 assert.equal(parseMeasurements(windowsMeasurements).length,8);
 assert.equal(planSchedule(parseMeasurements(windowsMeasurements),{now}).ok,true);
 assert.equal(nextManilaRun(new Date("2026-12-03T17:00:00Z"),1).toISOString(),"2026-12-04T17:00:00.000Z");
 const saturdayEvening=planSchedule([...rows("full",5*MiB,4*MiB),...rows("database",MiB,4*MiB)],{now:new Date("2026-12-05T10:30:00Z")});
 assert.deepEqual(saturdayEvening.schedule.map(s=>s.next_run_at),["2026-12-06T17:00:00.000Z","2026-12-05T17:00:00.000Z","2027-01-01T02:00:00.000Z"]);
 // A daily set minutes after its full set is not a day of change: skipped
 // tables count as exported and an over-budget projection is only provisional.
 const fresh=rows("database",MiB,0,60000,2*MiB).map(r=>({...r,baseAgeMs:600000,skippedTableBytes:38*MiB,finished:"2026-12-04T17:00:00Z"}));
 const provisional=planSchedule([...rows("full",5*MiB,4*MiB),...fresh],{now});
 assert.equal(provisional.ok,true);assert.equal(provisional.provisional,true);
 assert.equal(provisional.measured.dailyDatabaseExportBytes,4*40*MiB);
 assert.ok(provisional.warnings.some(w=>/egress guard/.test(w))&&!provisional.reasons.length);
 // Google Drive is primary: at the measured production sizes, the Vault keeps only
 // the latest sets and Drive keeps the full history within 80% of its 10 GiB budget.
 const driveSized=planSchedule([...rows("full",17*MiB,15*MiB),...fresh.map(r=>({...r,vaultBytes:7*MiB}))],{now});
 assert.deepEqual(driveSized.retention,{daily_days:1,weekly_weeks:0,monthly_months:0,protected_latest:2});
 assert.ok(driveSized.projectedVaultBytes<=driveSized.capacityBudgetBytes&&driveSized.warnings.some(w=>/Google Drive/.test(w)));
 assert.ok(driveSized.projectedDriveBytes<=driveSized.driveCapacityBudgetBytes&&driveSized.driveCapacityBudgetBytes===Math.floor(10*1024**3*0.8));
 assert.ok(!driveSized.reasons.length);
 assert.ok(planSchedule([...rows("full",17*MiB,15*MiB),...fresh],{now,driveBudgetBytes:1024**3}).reasons.some(r=>/Google Drive retention/.test(r)));
 // An older representative daily set wins over a newer fresh one.
 const measuredDay=planSchedule([...rows("full",5*MiB,4*MiB),...rows("database",MiB,0,60000,40*MiB),...fresh],{now});
 assert.equal(measuredDay.provisional,false);assert.equal(measuredDay.ok,false);
 assert.equal(planSchedule([...rows("full",5*MiB,4*MiB),...rows("database",MiB,4*MiB),...fresh],{now}).provisional,false);
});

test("egress guard caps trailing 30-day production egress including the next run",async()=>{
 const {egressGuard}=await import("../scripts/backup-vault-schedule-plan.mjs");
 const MiB=1048576,now=new Date("2026-12-31T00:00:00Z");
 const m=(group,captureKind,day,databaseExportBytes,extra={})=>({group,captureKind,verification:"checksum_verified",finished:"2026-12-"+String(day).padStart(2,"0")+"T17:00:00Z",archiveBytes:MiB,sourceStorageBytes:10*MiB,storageDownloadBytes:captureKind==="full"?10*MiB:0,databaseExportBytes,...extra});
 const light=[m("sales","full",20,100*MiB),m("sales","database",21,20*MiB,{skippedTableBytes:5*MiB})];
 const ok=egressGuard(light,{now,captureKind:"database",groups:["sales"]});
 assert.equal(ok.allowed,true);
 assert.equal(ok.usedBytes,130*MiB);
 assert.equal(ok.nextBytes,100*MiB+MiB,"a database set is bounded by the latest complete export");
 const grown=egressGuard([...light,m("sales","database",22,90*MiB,{skippedTableBytes:30*MiB})],{now,captureKind:"database",groups:["sales"]});
 assert.equal(grown.nextBytes,120*MiB+MiB);
 const functionBytes=[m("sales","full",20,100*MiB,{functionSourceBytes:7*MiB}),
  m("sales","database",21,20*MiB,{skippedTableBytes:5*MiB,functionSourceBytes:3*MiB})];
 const functionGuard=egressGuard(functionBytes,{now,captureKind:"database",groups:["sales"]});
 assert.equal(functionGuard.usedBytes,140*MiB);
 assert.equal(functionGuard.nextBytes,100*MiB+3*MiB+MiB);
 assert.throws(()=>egressGuard([...functionBytes,{...functionBytes[0],functionSourceBytes:-1}],{now,captureKind:"database",groups:["sales"]}),/Invalid function source measurement/);
 const heavy=Array.from({length:25},(_,i)=>m("sales","full",i+5,120*MiB));
 const refused=egressGuard(heavy,{now,captureKind:"full",groups:["sales"]});
 assert.equal(refused.allowed,false);assert.ok(refused.usedBytes+refused.nextBytes>refused.budgetBytes);
 // Measurements older than 30 days and failed runs do not count.
 const old=heavy.map(r=>({...r,finished:r.finished.replace("2026-12","2026-10")}));
 assert.equal(egressGuard([...old,{...light[0],verification:"failed"}],{now,captureKind:"full",groups:["sales"]}).usedBytes,0);
 // Legacy rows without an export size use the project's latest known export.
 const legacy=m("sales","database",29,undefined);delete legacy.databaseExportBytes;
 assert.equal(egressGuard([...light,legacy],{now,captureKind:"database",groups:["sales"]}).usedBytes,130*MiB+20*MiB);
 assert.throws(()=>egressGuard(light,{now,captureKind:"full",groups:["other"]}),/Invalid backup groups/);
});

test("retention keeps protected, windowed, restore-verified and base sets; drops retired-key sets only after a current-key restore",async()=>{
 const {selectRetention}=await import("../scripts/backup-vault-retention.mjs");
 const key="c".repeat(64),old="d".repeat(64),policy={daily_days:7,weekly_weeks:2,monthly_months:0,protected_latest:2};
 const now=new Date("2026-12-31T00:00:00Z");
 let n=0;const set=(group,kind,day,extra={})=>({id:"00000000-0000-4000-8000-"+String(++n).padStart(12,"0"),manifest_sha256:n.toString(16).padStart(64,"0"),source_group:group,capture_kind:kind,capture_finished_at:"2026-12-"+String(day).padStart(2,"0")+"T17:30:00Z",verification:"checksum_verified",recipient_key_sha256:key,...extra});
 const sets=[];
 for(const g of ["sales","ptg","megaframe","flyer"]){
  const oldFull=set(g,"full",3,{recipient_key_sha256:old});
  sets.push(oldFull,set(g,"database",3,{recipient_key_sha256:old,base_manifest_sha256:oldFull.manifest_sha256}));
  const restored=set(g,"full",5,{verification:"restore_verified"});
  sets.push(restored);
  for(const day of [6,13,20,27])sets.push(set(g,"full",day));
  for(const day of [10,21,22,28,29,30]){
   const base=day===30?sets.find(s=>s.source_group===g&&s.capture_finished_at.startsWith("2026-12-06")):restored;
   sets.push(set(g,"database",day,{base_manifest_sha256:base.manifest_sha256}));
  }
 }
 sets.push(set("sales","full",8,{protected_until:"2027-01-05T00:00:00Z"}),set("sales","full",9,{recipient_key_sha256:null}));
 const {keep,prune}=selectRetention(sets,policy,{now,currentKey:key});
 const kept=new Set(keep.map(k=>k.id)),find=(g,kind,day)=>sets.find(s=>s.source_group===g&&s.capture_kind===kind&&s.capture_finished_at.startsWith("2026-12-"+String(day).padStart(2,"0")));
 for(const g of ["sales","ptg","megaframe","flyer"]){
  for(const day of [27,20])assert.ok(kept.has(find(g,"full",day).id),g+" latest/weekly full "+day);
  assert.ok(kept.has(find(g,"full",5).id),g+" restore-verified full");
  for(const day of [28,29,30])assert.ok(kept.has(find(g,"database",day).id),g+" daily "+day);
  assert.ok(!kept.has(find(g,"full",13).id),g+" expired unrelated full");
  assert.ok(keep.find(k=>k.id===find(g,"full",6).id).reasons.includes("exact base of database set"),g+" exact base rather than nearest full");
  assert.ok(!kept.has(find(g,"database",10).id));
  assert.ok(prune.some(p=>p.id===find(g,"database",3).id&&p.reason==="retired_recovery_key"));
  assert.ok(kept.has(find(g,"full",3).id),"keep base until a later pass after dependent removal");
 }
 assert.ok(kept.has(find("sales","full",8).id)&&kept.has(find("sales","full",9).id),"pre-release protection and unknown key are kept");
 assert.ok(prune.every(p=>!kept.has(p.id)));
 const legacy=find("ptg","database",10);
 const unresolved=selectRetention(sets.map(s=>s===legacy?{...s,base_manifest_sha256:null}:s),policy,{now,currentKey:key});
 assert.ok(!unresolved.prune.some(p=>p.source_group==="ptg"&&(p.capture_kind==="full"||p.id===legacy.id)));
 // Without a current-key restore, even ordinary expiration cannot delete a set.
 const unproven=sets.map(s=>s.verification==="restore_verified"?{...s,verification:"checksum_verified"}:s);
 assert.equal(selectRetention(unproven,policy,{now,currentKey:key}).prune.length,0);
 // A project without any usable full set is never pruned.
 const onlyOld=sets.filter(s=>s.source_group==="flyer"&&s.recipient_key_sha256===old);
 assert.equal(selectRetention(onlyOld,policy,{now,currentKey:key}).prune.length,0);
 assert.throws(()=>selectRetention(sets,{...policy,protected_latest:0},{now,currentKey:key}),/retention policy/);
 // The Vault copy is removed only while a checksum-verified Drive copy exists.
 const {driveCopies,requireDriveCopy}=await import("../scripts/backup-vault-retention.mjs");
 const {mkdtemp,writeFile,rm}=await import("node:fs/promises");const {tmpdir}=await import("node:os");const {join}=await import("node:path");
 const dir=await mkdtemp(join(tmpdir(),"bl-ledger-"));
 try{
  const a="a".repeat(64),b="b".repeat(64),c="c".repeat(64);
  const ledgerFile=join(dir,"drive-ledger.json");
  await writeFile(ledgerFile,"\uFEFF"+JSON.stringify({format:"branchline-drive-ledger-v1",sets:{[a]:{verifiedAt:"x",verification:"checksum_verified"},[b]:{verifiedAt:"x",verification:"checksum_verified",removedAt:"y"},[c]:{verification:"pending"}}}));
  const onDrive=await driveCopies(ledgerFile);
  assert.deepEqual(requireDriveCopy([{manifest_sha256:a},{manifest_sha256:b},{manifest_sha256:c},{manifest_sha256:"d".repeat(64)}],onDrive),[{manifest_sha256:a}]);
  assert.equal((await driveCopies(join(dir,"missing.json"))).size,0,"no Drive ledger means nothing is removed from the Vault");
  assert.equal((await driveCopies(undefined)).size,0);
  await writeFile(ledgerFile,"{");
  await assert.rejects(driveCopies(ledgerFile),/Drive ledger unreadable/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test("daily sets skip tables proven unchanged and download only changed Storage objects",async()=>{
 const {unchangedTablesToSkip,changedStorageObjects,objectSignature,FINGERPRINT_VERSION}=await import("../scripts/backup-vault-run.mjs");
 const base={manifestSha256:"e".repeat(64),fingerprintVersion:FINGERPRINT_VERSION,tables:{"public.a":"1".repeat(32),"public.b":"2".repeat(32),"storage.buckets_vectors":"5".repeat(32)}};
 assert.deepEqual(unchangedTablesToSkip(base,{"public.a":"1".repeat(32),"public.b":"3".repeat(32),"public.new":"4".repeat(32),"storage.buckets_vectors":"5".repeat(32)}),["public.a"]);
 assert.deepEqual(unchangedTablesToSkip(null,{"public.a":"1".repeat(32)}),[]);
 assert.deepEqual(unchangedTablesToSkip({...base,manifestSha256:"bad"},{"public.a":"1".repeat(32)}),[]);
 // Baselines from the earlier fingerprint algorithm are never trusted.
 assert.deepEqual(unchangedTablesToSkip({...base,fingerprintVersion:undefined},{"public.a":"1".repeat(32)}),[]);
 const same={id:"1",bucket:"b",name:"x.png",size:"5",version:"v1",updated_at:"t1"},edited={id:"2",bucket:"b",name:"y.png",size:"6",version:"v2",updated_at:"t2"},added={id:"3",bucket:"b",name:"z.png",size:"7",version:"v1",updated_at:"t3"};
 const withObjects={...base,objects:{"b/x.png":objectSignature(same),"b/y.png":objectSignature({...edited,version:"v1"})}};
 assert.deepEqual(changedStorageObjects(withObjects,[same,edited,added]).map(o=>o.name),["y.png","z.png"]);
 assert.equal(changedStorageObjects(base,[same]),null);
});
test("retention deletion removes the manifest first and only objects of the pinned set",async()=>{
 const {deleteRecoverySet}=await import("../scripts/backup-vault-transport.mjs");
 const calls=[];const request=async(url,init)=>{calls.push({url,method:init.method,body:JSON.parse(init.body)});return new Response("[]",{status:200});};
 const serviceKey="sb_secret_"+"x".repeat(40),id="20261204T082100Z-96771f56d71f3562";
 const out=await deleteRecoverySet({source:"sales",id,names:["000001.bin","manifest.bin","000000.bin"],serviceKey,request});
 assert.equal(out.deletedObjects,3);
 assert.deepEqual(calls.map(c=>c.body.prefixes),[["sales/"+id+"/manifest.bin"],["sales/"+id+"/000000.bin","sales/"+id+"/000001.bin"]]);
 assert.ok(calls.every(c=>c.method==="DELETE"&&c.url.endsWith("/storage/v1/object/branchline-recovery")));
 for(const names of [["manifest.bin","../other/manifest.bin"],["000000.bin"],["manifest.bin","x.bin"]])await assert.rejects(()=>deleteRecoverySet({source:"sales",id,names,serviceKey,request}),/object name/);
 await assert.rejects(()=>deleteRecoverySet({source:"sales",id:"../x",names:["manifest.bin"],serviceKey,request}),/recovery identity/);
});

test("verified recovery download round-trips ciphertext; rejects tampered remote chunk and cleans partial files",async()=>{
 const {downloadVerifiedSet}=await import("../scripts/backup-vault-transport.mjs");
 const f=await fixture();try{
 const objects=new Map();
 const request=async(url,init)=>{
  const path=new URL(url).pathname.replace("/storage/v1/object/authenticated/","").replace("/storage/v1/object/","");
  if(init.method==="POST"){objects.set(path,Buffer.from(init.body));return new Response("{}",{status:200});}
  const data=objects.get(path);return data?new Response(data,{status:200}):new Response("",{status:404});
 };
 await uploadVerifiedSet({directory:f.dir,serviceKey:mockKey,expectedManifestSha256:f.manifestSha256,maxAdditionalBytes:20000,request});
 const dest=join(f.root,"download");
 await downloadVerifiedSet({source:"sales",id:f.manifest.id,destination:dest,serviceKey:mockKey,expectedManifestSha256:f.manifestSha256,request});
 const out=join(f.root,"restored-remote");await decryptArchive({directory:dest,output:out,recipientPrivateKey:privateKey,expectedManifestSha256:f.manifestSha256});
 assert.deepEqual(await readFile(out),f.data);
 const remote=[...objects.keys()].find(k=>k.endsWith("000003.bin"));const bad=Buffer.from(objects.get(remote));bad[0]^=1;objects.set(remote,bad);
 const incomplete=join(f.root,"incomplete");
 await assert.rejects(()=>downloadVerifiedSet({source:"sales",id:f.manifest.id,destination:incomplete,serviceKey:mockKey,expectedManifestSha256:f.manifestSha256,request}),/Vault recovery chunk checksum mismatch/);
 await assert.rejects(()=>stat(incomplete),{code:"ENOENT"});
 await assert.rejects(()=>downloadVerifiedSet({source:"sales",id:"../../bad",destination:incomplete,serviceKey:mockKey,expectedManifestSha256:f.manifestSha256,request}),/Invalid recovery identity/);
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test("organization-aware planning and guard cannot borrow headroom from another organization",async()=>{
 const {planSchedule,egressGuard,sourceBudgetScopes,ORG_BACKUP_CAP}=await import("../scripts/backup-vault-schedule-plan.mjs");
 const MiB=1048576,now=new Date("2026-12-31T00:00:00Z"),groups=["sales","ptg","megaframe","flyer"];
 const budgets={productionA:ORG_BACKUP_CAP,productionB:ORG_BACKUP_CAP};
 const make=(group,kind,bytes,day=20)=>({group,captureKind:kind,verification:"checksum_verified",finished:"2026-12-"+String(day).padStart(2,"0")+"T17:00:00Z",vaultBytes:2*MiB,archiveBytes:2*MiB,durationMs:60000,sourceStorageBytes:0,storageDownloadBytes:0,databaseExportBytes:bytes,baseAgeMs:86400000});
 const rows=groups.flatMap(g=>[make(g,"full",35*MiB),make(g,"database",14*MiB)]);
 const legacy=planSchedule(rows,{now}),split=planSchedule(rows,{now,sourceBudgets:budgets});
 assert.equal(legacy.ok,false);
 assert.equal(split.ok,true);
 assert.equal(split.sourceOrganizations.length,2);
 assert.equal(split.vaultEgressBudgetBytes,legacy.vaultEgressBudgetBytes);
 assert.equal(split.projectedMonthlyVaultEgressBytes,legacy.projectedMonthlyVaultEgressBytes);
 assert.deepEqual(split.retention,legacy.retention);
 const overloaded=rows.map(r=>r.group==="sales"?{...r,databaseExportBytes:150*MiB}:r);
 assert.equal(planSchedule(overloaded,{now,sourceBudgets:budgets}).ok,false);
 const history=[...rows,...Array.from({length:20},(_,i)=>make("sales","full",150*MiB,i+5))];
 const blocked=egressGuard(history,{now,captureKind:"full",groups,sourceBudgets:budgets});
 assert.equal(blocked.allowed,false);
 assert.equal(blocked.sourceOrganizations[0].allowed,false);
 assert.equal(blocked.sourceOrganizations[1].allowed,true);
 assert.ok(blocked.usedBytes+blocked.nextBytes<blocked.budgetBytes,"aggregate headroom cannot authorize an overloaded organization");
 assert.equal(egressGuard(history,{now,captureKind:"full",groups:["megaframe","flyer"],sourceBudgets:budgets}).allowed,true);
 assert.throws(()=>egressGuard([],{now,captureKind:"full",groups:["sales"],sourceBudgets:budgets}),/Missing backup measurement/);
 assert.throws(()=>sourceBudgetScopes({productionA:ORG_BACKUP_CAP+1,productionB:ORG_BACKUP_CAP}),/Invalid organization backup budget/);
 assert.throws(()=>sourceBudgetScopes({productionA:ORG_BACKUP_CAP}),/Expected both/);
});
test("local egress policy is opt-in, validates approval and fails closed on malformed policy",async()=>{
 const {readSourceBudgetPolicy,ORG_BACKUP_CAP}=await import("../scripts/backup-vault-schedule-plan.mjs");
 const {mkdtemp,mkdir,writeFile,rm}=await import("node:fs/promises");
 const {tmpdir}=await import("node:os");
 const {join}=await import("node:path");
 const root=await mkdtemp(join(tmpdir(),"egress-policy-"));
 try{
  const file=join(root,"logs","measurements.jsonl"),policy=join(root,"config","source-egress-policy.json");
  assert.equal(await readSourceBudgetPolicy(file),undefined);
  await mkdir(join(root,"config"));
  const budgets={productionA:ORG_BACKUP_CAP,productionB:ORG_BACKUP_CAP};
  await writeFile(policy,JSON.stringify({format:"branchline-source-egress-policy-v1",approval:"not-approved",budgets}));
  await assert.rejects(readSourceBudgetPolicy(file),/Unapproved/);
  await writeFile(policy,JSON.stringify({format:"branchline-source-egress-policy-v1",approval:"OWNER_REVIEWED_ORGANIZATION_USAGE",budgets}));
  assert.deepEqual(await readSourceBudgetPolicy(file),budgets);
  await writeFile(policy,"{");
  await assert.rejects(readSourceBudgetPolicy(file));
 }finally{await rm(root,{recursive:true,force:true});}
});

test("egress snapshot contains bounded metadata and respects active policy",async()=>{
 const {buildEgressSnapshot,ORG_BACKUP_CAP}=await import("../scripts/backup-vault-schedule-plan.mjs");
 const {buildEgressCenterStatus}=await import("../scripts/backup-vault-center.mjs");
 const now=new Date("2026-12-31T00:00:00Z");
 const rows=["sales","ptg","megaframe","flyer"].flatMap(group=>["full","database"].map(captureKind=>({group,captureKind,verification:"checksum_verified",finished:"2026-12-20T17:00:00Z",vaultBytes:1000,archiveBytes:1000,durationMs:1000,sourceStorageBytes:2000,databaseExportBytes:10000,baseAgeMs:86400000,privateField:"secret"})));
 const legacy=buildEgressSnapshot(rows,{now});assert.equal(legacy.mode,"combined");assert.equal(legacy.scopes.length,1);
 const p=buildEgressSnapshot(rows,{now,sourceBudgets:{productionA:ORG_BACKUP_CAP,productionB:ORG_BACKUP_CAP}});
 assert.equal(p.mode,"organization");assert.equal(p.scopes.length,2);assert.equal(p.scopes[0].logged_bytes,44000);
 assert.deepEqual(buildEgressCenterStatus(p),p);
 assert.doesNotMatch(JSON.stringify(p),/secret|privateField/);
 assert.throws(()=>buildEgressCenterStatus({...p,scopes:[p.scopes[0],p.scopes[0]]}),/Invalid egress scope/);
 assert.throws(()=>buildEgressCenterStatus({...p,scopes:[{...p.scopes[0],logged_bytes:-1},p.scopes[1]]}),/Invalid measurement/);
 assert.throws(()=>buildEgressCenterStatus({...p,token:"secret"}),/Invalid egress report/);
});

test("Drive-only capture CLI loads its dependency and rejects missing enrollment before source access",async()=>{
 const root=await mkdtemp(join(tmpdir(),"drive-cli-start-")),keyFile=join(root,"public.pem");
 try{
  await writeFile(keyFile,publicKey);
  const fingerprint=createHash("sha256").update(createPublicKey(publicKey).export({type:"spki",format:"der"})).digest("hex");
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^BRANCHLINE_|^RCLONE_|^SUPABASE_|^PG/i.test(k)));
  Object.assign(env,{BRANCHLINE_BACKUP_ENABLE:"OWNER_APPROVED_PRIVATE_RUNNER",BRANCHLINE_BACKUP_DESTINATION:"google-drive",BRANCHLINE_BACKUP_WORK_DIR:join(root,"work"),BRANCHLINE_BACKUP_OUTPUT_DIR:join(root,"out"),BRANCHLINE_BACKUP_PUBLIC_KEY_FILE:keyFile,BRANCHLINE_BACKUP_PUBLIC_KEY_SHA256:fingerprint});
  const result=spawnSync(process.execPath,[fileURLToPath(new URL("../scripts/backup-vault-run.mjs",import.meta.url)),"sales","full"],{env,encoding:"utf8",timeout:10000});
  assert.equal(result.error,undefined);
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/Google Drive is not enrolled/);
 }finally{await rm(root,{recursive:true,force:true});}
});
