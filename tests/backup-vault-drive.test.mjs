import test from "node:test";
import assert from "node:assert/strict";
import {cp,mkdir,mkdtemp,readdir,readFile,rm,stat,writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {cpSync,existsSync,mkdirSync,readdirSync,rmSync,statSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {syncToDrive,fetchFromDrive,markRestoreVerified,selectDriveRetention,readLedger,driveStatus,DRIVE_REMOTE,DRIVE_ROOT,budgetBytes,driveCommandArgs,resolveDriveRouting,publishDirectDriveSet,assertDriveBaseline} from "../scripts/backup-vault-drive.mjs";

const sha=b=>createHash("sha256").update(b).digest("hex");
const KEY="a".repeat(64);
function fakeDrive(root){
 const map=p=>{const prefix=DRIVE_REMOTE+":"+DRIVE_ROOT;assert.ok(p.startsWith(prefix));return join(root,...p.slice(prefix.length).split("/").filter(Boolean));};
 const total=dir=>{let n=0;if(!existsSync(dir))return 0;for(const e of readdirSync(dir,{withFileTypes:true}))n+=e.isDirectory()?total(join(dir,e.name)):statSync(join(dir,e.name)).size;return n;};
 const calls=[];
 const rclone=args=>{
  const [cmd,a,b]=args;calls.push(cmd);
  if(cmd==="size")return JSON.stringify({bytes:total(root)});
  if(cmd==="cat")return readFileSync(map(a),"utf8");
  if(cmd==="lsjson")return JSON.stringify(readdirSync(map(a)).map(Name=>({Name,Size:statSync(join(map(a),Name)).size})));
  if(cmd==="copy"&&a.startsWith(DRIVE_REMOTE)){mkdirSync(b,{recursive:true});cpSync(map(a),b,{recursive:true});}
  else if(cmd==="copy"){assert.ok(args.includes("--immutable"));cpSync(a,map(b),{recursive:true,errorOnExist:true,force:false});}
  else if(cmd==="check"){for(const n of readdirSync(a))assert.deepEqual(readFileSync(join(a,n)),readFileSync(join(map(b),n)));}
  else if(cmd==="copyto"){mkdirSync(join(map(b),".."),{recursive:true});cpSync(a,map(b));}
  else if(cmd==="purge")rmSync(map(a),{recursive:true,force:true});
  return "";
 };
 return {calls,rclone,map};
}
async function makeSet(output,group,id,payload){
 const dir=join(output,group,id);await mkdir(dir,{recursive:true});
 const manifest=Buffer.from("manifest-"+payload),chunk=Buffer.from("chunk-"+payload);
 await writeFile(join(dir,"manifest.bin"),manifest);await writeFile(join(dir,"000000.bin"),chunk);
 return {manifest_object:group+"/"+id+"/manifest.bin",manifest_sha256:sha(manifest),verification:"checksum_verified",capture_kind:"full",capture_finished_at:"2026-12-0"+id[7]+"T01:00:00Z",recipient_key_sha256:KEY,id:"reg-"+id};
}

test("Drive status reports budget, latest set and latest restore verification without exposing identifiers",()=>{
 const ledger={sets:{
  old:{group:"sales",captureKind:"full",finished:"2026-12-01T01:00:00Z",uploadedAt:"2026-12-01T02:00:00Z",bytes:100,restoreVerifiedAt:"2026-12-02T03:00:00Z"},
  latest:{group:"sales",captureKind:"database",finished:"2026-12-06T01:00:00Z",uploadedAt:"2026-12-06T02:00:00Z",bytes:50},
  removed:{group:"ptg",captureKind:"full",finished:"2026-12-01T01:00:00Z",bytes:25,removedAt:"2026-12-03T00:00:00Z"}
 }};
 const status=driveStatus(ledger,1024,256,()=>"2026-12-06T03:00:00Z");
 assert.deepEqual(status,{updatedAt:"2026-12-06T03:00:00Z",budgetBytes:1024,driveUsedBytes:256,sets:2,restoreVerified:1,
  latest:{sales:{captureKind:"database",finished:"2026-12-06T01:00:00Z",uploadedAt:"2026-12-06T02:00:00Z",bytes:50,restoreVerifiedAt:"2026-12-02T03:00:00Z"}}});
});

test("Drive sync uploads each verified set once, checks capacity, and a fetched copy feeds the restore handoff",async()=>{
 const root=await mkdtemp(join(tmpdir(),"drive-test-")),output=join(root,"out"),ledgerFile=join(root,"ledger.json");
 try{
  const registry=[await makeSet(output,"sales","20261201T010000Z-0000000000000001","a"),await makeSet(output,"ptg","20261202T010000Z-0000000000000002","b")];
  const bad=await makeSet(output,"flyer","20261203T010000Z-0000000000000003","c");bad.manifest_sha256="f".repeat(64);registry.push(bad);
  const drive=fakeDrive(join(root,"drive"));
  const first=await syncToDrive({outputRoot:output,ledgerFile,registry,budget:10*1024**3,rclone:drive.rclone});
  assert.deepEqual(first.uploaded.map(u=>u.group),["sales","ptg"]);
  assert.deepEqual(first.skipped.map(s=>s.reason),["local copy does not match registry checksum"]);
  assert.ok(existsSync(drive.map(DRIVE_REMOTE+":"+DRIVE_ROOT+"/registry/drive-ledger.json")));
  const second=await syncToDrive({outputRoot:output,ledgerFile,registry,budget:10*1024**3,rclone:drive.rclone});
  assert.equal(second.uploaded.length,0,"duplicate prevention");
  const pruned=await readLedger(ledgerFile);
  drive.rclone(["purge",DRIVE_REMOTE+":"+DRIVE_ROOT+"/ptg/20261202T010000Z-0000000000000002"]);
  pruned.sets[registry[1].manifest_sha256].removedAt="2026-12-05T00:00:00Z";
  await writeFile(ledgerFile,JSON.stringify(pruned));
  const third=await syncToDrive({outputRoot:output,ledgerFile,registry,budget:10*1024**3,rclone:drive.rclone});
  assert.equal(third.uploaded.length,0,"a set removed by Drive retention is not uploaded again");
  await assert.rejects(syncToDrive({outputRoot:output,ledgerFile:join(root,"other.json"),registry,budget:10,rclone:drive.rclone}),/DRIVE_CAPACITY_GUARD/);
  const fetched=await fetchFromDrive({ledgerFile,manifestSha256:registry[0].manifest_sha256,destination:join(root,"restore"),rclone:drive.rclone});
  assert.equal(fetched.files,2);
  const handoff=JSON.parse(await readFile(fetched.handoffFile,"utf8"));
  assert.deepEqual(handoff.records.map(r=>[r.source,r.captureKind,r.manifestSha256]),[["sales","full",registry[0].manifest_sha256]]);
  await assert.rejects(fetchFromDrive({ledgerFile,manifestSha256:registry[0].manifest_sha256,destination:join(root,"restore"),rclone:drive.rclone}),/already exists|EEXIST|must be empty/);
 }finally{await rm(root,{recursive:true,force:true});}
});
test("Drive fetch rejects a tampered copy and restore verification needs the exact passing report",async()=>{
 const root=await mkdtemp(join(tmpdir(),"drive-fetch-")),ledgerFile=join(root,"ledger.json"),remoteDir=join(root,"remote");
 try{
  const manifest=Buffer.from("m"),chunk=Buffer.from("c"),msha=sha(manifest);
  await mkdir(remoteDir,{recursive:true});await writeFile(join(remoteDir,"manifest.bin"),manifest);await writeFile(join(remoteDir,"000000.bin"),chunk);
  await writeFile(ledgerFile,JSON.stringify({format:"branchline-drive-ledger-v1",sets:{[msha]:{group:"sales",id:"20261206T010000Z-00000000000000aa",registryId:"r1",captureKind:"full",finished:"2026-12-06T01:00:00Z",recipientKeySha256:KEY,bytes:2,files:[{name:"000000.bin",bytes:1,sha256:sha(chunk)},{name:"manifest.bin",bytes:1,sha256:msha}],verifiedAt:"x",verification:"checksum_verified"}}}));
  const download=async(args)=>{if(args[0]==="copy"){await mkdir(args[2],{recursive:true});await cp(remoteDir,args[2],{recursive:true});}return "";};
  const rclone=args=>{pendingCopy=download(args);return "";};let pendingCopy;
  const wrapped=async(dest)=>{const p=fetchFromDrive({ledgerFile,manifestSha256:msha,destination:dest,rclone:args=>{if(args[0]==="copy")copySync(remoteDir,args[2]);return "";}});return p;};
  const {mkdirSync,cpSync}=await import("node:fs");
  const copySync=(from,to)=>{mkdirSync(to,{recursive:true});cpSync(from,to,{recursive:true});};
  const ok=await wrapped(join(root,"r1"));
  assert.equal(ok.group,"sales");
  const handoff=JSON.parse(await readFile(ok.handoffFile,"utf8"));
  assert.equal(handoff.format,"branchline-backup-vault-manifest-checksums-v1");
  assert.deepEqual(handoff.records.map(r=>[r.source,r.captureKind,r.manifestSha256]),[["sales","full",msha]]);
  await writeFile(join(remoteDir,"000000.bin"),Buffer.from("X"));
  await assert.rejects(wrapped(join(root,"r2")),/SHA-256 verification/);
  await assert.rejects(markRestoreVerified({ledgerFile,manifestSha256:msha,report:{manifestSha256:msha,status:"RESTORE_MISMATCH"}}),/passing restore-verification/);
  await assert.rejects(markRestoreVerified({ledgerFile,manifestSha256:msha,report:{manifestSha256:"0".repeat(64),status:"DATABASE_AUTH_STORAGE_MATCH"}}),/passing restore-verification/);
  const marked=await markRestoreVerified({ledgerFile,manifestSha256:msha,report:{manifestSha256:msha,status:"DATABASE_AUTH_STORAGE_MATCH"}});
  assert.ok(marked.restoreVerifiedAt);
  void rclone;void pendingCopy;
 }finally{await rm(root,{recursive:true,force:true});}
});

test("Drive retention keeps everything below 80% and never prunes without a restore-verified Drive set",()=>{
 const sets={},now=new Date("2026-12-06T12:00:00Z");
 const sha=d=>d.toString(16).padStart(64,"0");
 for(let d=1;d<=42;d++){const t=new Date(now.getTime()-d*86400000).toISOString();sets[sha(d)]={group:"sales",captureKind:d%7?"database":"full",baseManifestSha256:d%7?sha(7*Math.ceil(d/7)):null,finished:t,verification:"checksum_verified",recipientKeySha256:KEY,bytes:1};}
 const ledger={sets},budget=10*1024**3;
 assert.equal(selectDriveRetention(ledger,{budget,used:budget*0.5,currentKey:KEY,now}).prune.length,0);
 assert.equal(selectDriveRetention(ledger,{budget,used:budget*0.9,currentKey:KEY,now}).prune.length,0,"no restore-verified Drive set yet");
 sets[sha(7)].restoreVerifiedAt="2026-12-01T00:00:00Z";
 const {prune}=selectDriveRetention(ledger,{budget,used:budget*0.9,currentKey:KEY,now});
 assert.ok(prune.length>0);
 assert.ok(!prune.includes(sha(7)),"restore-verified set kept");
 assert.ok(!prune.includes(sha(1))&&!prune.includes(sha(2)),"latest sets kept");
 assert.ok(!prune.includes(sha(42)),"base of an expiring database set stays until the dependent is gone");
 assert.equal(budgetBytes({}),10*1024**3);
 assert.throws(()=>budgetBytes({BRANCHLINE_DRIVE_BUDGET_BYTES:String(200*1024**3)}),/between 1 GB and 100 GB/);
});

 test("optional Drive folder ID pins all vault operations without changing legacy paths",()=>{
 const prefix=DRIVE_REMOTE+":"+DRIVE_ROOT,id="synthetic-folder-id-123";
 const original=["copy","C:/local",prefix+"/sales/set","--immutable"];
 assert.deepEqual(driveCommandArgs(original,{}),original);
 const env={BRANCHLINE_DRIVE_ROOT_FOLDER_ID:id};
 assert.deepEqual(driveCommandArgs(original,env),["copy","C:/local",DRIVE_REMOTE+":sales/set","--immutable","--drive-root-folder-id",id]);
 assert.deepEqual(driveCommandArgs(["size",prefix,"--json"],env),["size",DRIVE_REMOTE+":","--json","--drive-root-folder-id",id]);
 assert.deepEqual(driveCommandArgs(["copy",prefix+"/sales/set","C:/restore"],env),["copy",DRIVE_REMOTE+":sales/set","C:/restore","--drive-root-folder-id",id]);
 assert.deepEqual(driveCommandArgs(["purge",prefix+"/sales/set"],env),["purge",DRIVE_REMOTE+":sales/set","--drive-root-folder-id",id]);
 assert.deepEqual(driveCommandArgs(["copyto","ledger.json",prefix+"/registry/drive-ledger.json"],env),["copyto","ledger.json",DRIVE_REMOTE+":registry/drive-ledger.json","--drive-root-folder-id",id]);
 assert.throws(()=>driveCommandArgs(original,{BRANCHLINE_DRIVE_ROOT_FOLDER_ID:"../invalid"}),/Invalid Drive vault folder ID/);
 });

test("local folder pin persists across scheduled and restore processes and rejects conflicts",async()=>{
 const root=await mkdtemp(join(tmpdir(),"drive-pin-")),config=join(root,"rclone.conf"),pin=join(root,"drive-root-folder-id.txt"),id="synthetic-folder-id-123";
 try{
  assert.equal(resolveDriveRouting({RCLONE_CONFIG:config}).BRANCHLINE_DRIVE_ROOT_FOLDER_ID,undefined);
  await writeFile(pin,id+"\n");
  assert.equal(resolveDriveRouting({RCLONE_CONFIG:config}).BRANCHLINE_DRIVE_ROOT_FOLDER_ID,id);
  assert.throws(()=>resolveDriveRouting({RCLONE_CONFIG:config,BRANCHLINE_DRIVE_ROOT_FOLDER_ID:"different-folder-id-123"}),/Conflicting/);
  await writeFile(pin,"");
  assert.throws(()=>resolveDriveRouting({RCLONE_CONFIG:config}),/Invalid Drive vault folder ID sidecar/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("direct Drive capture verifies remote bytes and ledger without any Supabase registry entry",async()=>{
 const root=await mkdtemp(join(tmpdir(),"drive-direct-")),ledgerFile=join(root,"ledger.json"),dir=join(root,"capture");
 try{
  const ledger={format:"branchline-drive-ledger-v1",sets:{}};
  await writeFile(ledgerFile,JSON.stringify(ledger));
  const drive=fakeDrive(join(root,"drive"));
  drive.rclone(["copyto",ledgerFile,DRIVE_REMOTE+":"+DRIVE_ROOT+"/registry/drive-ledger.json"]);
  await mkdir(dir);
  const chunk=Buffer.from("ciphertext fixture");
  const manifest={source:"sales",id:"20261218T010000Z-0000000000000001",keyFingerprint:KEY,ciphertextBytes:chunk.length,chunks:[{name:"000000.bin",bytes:chunk.length,sha256:sha(chunk)}]};
  const raw=JSON.stringify(manifest);
  await writeFile(join(dir,"manifest.bin"),raw);await writeFile(join(dir,"000000.bin"),chunk);
  const encrypted={dir,manifest,manifestSha256:sha(raw)};
  const args={encrypted,ledgerFile,rclone:drive.rclone,budget:80_000_000_000,started:"2026-12-18T00:59:00Z",captureKind:"full",recipientKeySha256:KEY,now:()=>"2026-12-18T01:00:00Z"};
  await assert.rejects(publishDirectDriveSet({...args,budget:1}),/DRIVE_CAPACITY_GUARD/);
  const receipt=await publishDirectDriveSet(args);
  assert.equal(receipt.manifestSha256,encrypted.manifestSha256);
  const base=await assertDriveBaseline({ledgerFile,manifestSha256:receipt.manifestSha256,group:"sales",fingerprint:KEY,rclone:drive.rclone});
  assert.equal(base.destination,"google-drive");
  assert.deepEqual(JSON.parse(drive.rclone(["cat",DRIVE_REMOTE+":"+DRIVE_ROOT+"/registry/drive-ledger.json"])),await readLedger(ledgerFile));
  const fetched=await fetchFromDrive({ledgerFile,manifestSha256:receipt.manifestSha256,destination:join(root,"restore"),rclone:drive.rclone});
  assert.equal(fetched.files,2);
  await assert.rejects(publishDirectDriveSet(args),/already exists/);
  await assert.rejects(assertDriveBaseline({ledgerFile,manifestSha256:receipt.manifestSha256,group:"ptg",fingerprint:KEY,rclone:drive.rclone}),/full baseline unavailable/);
  assert.equal(budgetBytes({BRANCHLINE_BACKUP_DESTINATION:"google-drive"}),80_000_000_000);
  assert.ok(!drive.calls.includes("purge"));
 }finally{await rm(root,{recursive:true,force:true});}
});

test("direct Drive restore status requires the exact report and synchronizes both ledgers",async()=>{
 const root=await mkdtemp(join(tmpdir(),"drive-restore-status-")),ledgerFile=join(root,"ledger.json");
 try{
  const id="20261218T010000Z-0000000000000001",manifestSha256=sha("synthetic manifest");
  const ledger={format:"branchline-drive-ledger-v1",sets:{[manifestSha256]:{group:"sales",id,captureKind:"full",verification:"checksum_verified"}}};
  await writeFile(ledgerFile,JSON.stringify(ledger));
  const drive=fakeDrive(join(root,"drive"));
  drive.rclone(["copyto",ledgerFile,DRIVE_REMOTE+":"+DRIVE_ROOT+"/registry/drive-ledger.json"]);
  const report={source:"sales",captureId:id,manifestSha256,status:"DATABASE_AUTH_STORAGE_MATCH",databaseRestoreVerified:true,verifiedAt:"2026-12-21T07:27:17.639Z"};
  const args={ledgerFile,manifestSha256,report,direct:true,rclone:drive.rclone,now:()=>"2026-12-21T08:00:00.000Z"};
  await assert.rejects(markRestoreVerified({...args,report:{...report,captureId:"different"}}),/Invalid restore report/);
  await assert.rejects(markRestoreVerified({...args,report:{...report,verifiedAt:"2026-12-22T00:00:00Z"}}),/Invalid restore report/);
  await markRestoreVerified(args);
  const local=await readLedger(ledgerFile);
  assert.equal(local.sets[manifestSha256].restoreVerifiedAt,report.verifiedAt);
  assert.deepEqual(JSON.parse(drive.rclone(["cat",DRIVE_REMOTE+":"+DRIVE_ROOT+"/registry/drive-ledger.json"])),local);
  const changed=structuredClone(local);changed.sets[manifestSha256].group="ptg";
  await writeFile(ledgerFile,JSON.stringify(changed));
  await assert.rejects(markRestoreVerified(args),/Invalid restore report|ledger differs/);
  await writeFile(ledgerFile,JSON.stringify(local));
  const interrupted=cmd=>{if(cmd[0]==="copyto")throw Error("synthetic transfer failure");return drive.rclone(cmd)};
  await assert.rejects(markRestoreVerified({...args,rclone:interrupted}),/synthetic transfer failure/);
  assert.deepEqual(await readLedger(ledgerFile),local);
  assert.ok(existsSync(ledgerFile+".direct-pending"));
  await assert.rejects(markRestoreVerified(args),/EEXIST/);
 }finally{await rm(root,{recursive:true,force:true});}
});
