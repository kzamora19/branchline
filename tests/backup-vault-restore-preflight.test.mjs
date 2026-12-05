import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {generateKeyPairSync,createPrivateKey} from "node:crypto";
import {mkdtemp,mkdir,writeFile,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {encryptArchive,hash} from "../scripts/backup-vault-crypto.mjs";
import {parseTrustedFullChecksum,prepareFullRestore,validateArchiveListing} from "../scripts/backup-vault-restore-preflight.mjs";

test("offline restore preflight verifies a trusted full archive and its captured files",async()=>{
 const root=await mkdtemp(join(tmpdir(),"vault-restore-preflight-"));
 try{
  const payload=join(root,"payload"),admin=join(payload,"project-admin","supabase","functions"),storage=join(payload,"storage");
  await mkdir(payload);await mkdir(admin,{recursive:true});await mkdir(storage);
  const databaseFiles=[];
  for(const name of ["roles.sql","schema.sql","data.sql","auth-data.sql","managed-schema-reference.sql"]){
   const bytes=Buffer.from("-- synthetic "+name+"\n");
   await writeFile(join(payload,name),bytes);
   databaseFiles.push({path:name,bytes:bytes.length,sha256:hash(bytes)});
  }
  const config=Buffer.from('project_id = "psoopubvdpwztzkdyifa"\n'),functionList=Buffer.from("[]\n"),objectBytes=Buffer.from("synthetic storage object");
  await writeFile(join(payload,"project-admin","supabase","config.toml"),config);
  await writeFile(join(admin,"deployed-functions.json"),functionList);
  await writeFile(join(storage,"00000000.bin"),objectBytes);
  const adminFiles=[
   {path:"supabase/config.toml",bytes:config.length,sha256:hash(config)},
   {path:"supabase/functions/deployed-functions.json",bytes:functionList.length,sha256:hash(functionList)},
  ];
  const capture={
   version:1,group:"sales",ref:"psoopubvdpwztzkdyifa",captureKind:"full",
   databaseFiles,adminFiles,buckets:[{id:"assets",public:false}],
   objects:[{file:"storage/00000000.bin",size:String(objectBytes.length),sha256:hash(objectBytes)}],
  };
  await writeFile(join(payload,"capture.json"),JSON.stringify(capture));
  const archive=join(root,"backup.tar.gz");
  execFileSync("tar",["-czf",archive,"-C",payload,"."],{stdio:"ignore"});
  const {publicKey,privateKey}=generateKeyPairSync("rsa",{modulusLength:3072,publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
  const encrypted=await encryptArchive({source:"sales",archive,output:join(root,"encrypted"),recipientPublicKey:publicKey});
  const handoff={format:"branchline-backup-vault-manifest-checksums-v1",records:[{source:"sales",captureKind:"full",manifestSha256:encrypted.manifestSha256}]};
  assert.equal(parseTrustedFullChecksum(String.fromCharCode(0xfeff)+JSON.stringify(handoff),"sales"),encrypted.manifestSha256);
  const output=join(root,"offline-output");await mkdir(output);
  const result=await prepareFullRestore({
   source:"sales",encryptedDirectory:join(root,"encrypted"),handoffText:JSON.stringify(handoff),
   recipientPrivateKey:createPrivateKey(privateKey),outputDirectory:output,
  });
  assert.equal(result.report.captureKind,"full");
  assert.deepEqual(result.report.counts,{databaseFiles:5,projectFiles:2,storageObjects:1,storageBytes:objectBytes.length});
  assert.deepEqual(await readFile(join(result.payloadDirectory,"storage","00000000.bin")),objectBytes);
  assert.deepEqual(JSON.parse(await readFile(join(output,"restore-preflight.json"),"utf8")),result.report);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("offline restore preflight rejects database-only trust and unsafe archive entries",()=>{
 const checksum="a".repeat(64),handoff={format:"branchline-backup-vault-manifest-checksums-v1",records:[{source:"sales",captureKind:"database",manifestSha256:checksum}]};
 assert.throws(()=>parseTrustedFullChecksum(JSON.stringify(handoff),"sales"),/trusted full-set checksum/);
 assert.throws(()=>validateArchiveListing("./../escape\n","-rw-r--r-- root root 1 2026-01-01 ./../escape\n"),/Unsafe archive path/);
 assert.throws(()=>validateArchiveListing("./link\n","lrwxrwxrwx root root 1 2026-01-01 ./link -> target\n"),/link or unsupported/);
});
