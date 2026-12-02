import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,randomBytes} from "node:crypto";
import {mkdtemp,writeFile,readFile,rm,stat} from "node:fs/promises";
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
 const {checkedDbUrl,validateScope,SOURCES}=await import("../scripts/backup-vault-run.mjs");
 const ref=SOURCES.sales;
 const direct="postgresql://postgres:synthetic-password@db."+ref+".supabase.co:5432/postgres";
 assert.match(checkedDbUrl(direct,ref),/sslmode=require$/);
 const pooled="postgresql://postgres."+ref+":synthetic-password@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=verify-full";
 assert.equal(checkedDbUrl(pooled,ref),pooled);
 for(const wrong of [direct.replace(ref,SOURCES.ptg),direct.replace("5432","6543"),direct+"?sslmode=disable",direct+"?host=wrong.invalid",direct.replace("supabase.co","supabase.co.invalid"),direct.replace("/postgres","/other")])assert.throws(()=>checkedDbUrl(wrong,ref));
 assert.deepEqual(validateScope("all"),["sales","ptg","megaframe","flyer"]);
 assert.deepEqual(validateScope("ptg"),["ptg"]);assert.throws(()=>validateScope("unknown"));
});
test("capture runner stays disabled without explicit approved private runner flag",async()=>{
 const {run}=await import("../scripts/backup-vault-run.mjs");
 const old=process.env.BRANCHLINE_BACKUP_ENABLE;
 try{delete process.env.BRANCHLINE_BACKUP_ENABLE;await assert.rejects(()=>run("all"),/Backup disabled/);}
 finally{if(old===undefined)delete process.env.BRANCHLINE_BACKUP_ENABLE;else process.env.BRANCHLINE_BACKUP_ENABLE=old;}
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
