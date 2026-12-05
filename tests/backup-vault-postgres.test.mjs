// Real disposable PostgreSQL dump/restore through the encrypted backup format.
// The supplied container is created by the dedicated no-production CI job.
import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {generateKeyPairSync,randomBytes} from "node:crypto";
import {mkdtemp,writeFile,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {encryptArchive,decryptArchive} from "../scripts/backup-vault-crypto.mjs";
import {uploadVerifiedSet,downloadVerifiedSet} from "../scripts/backup-vault-transport.mjs";
test("disposable PostgreSQL sales, stock and project backup through encrypted vault round trip",async()=>{
 const localOnly=process.env.BRANCHLINE_QA_LOCAL_POSTGRES==="true";
 assert.ok(process.env.GITHUB_ACTIONS==="true"||localOnly,"CI or explicit isolated local fixture only");
 const container=process.env.BRANCHLINE_QA_POSTGRES_CONTAINER;
 assert.match(container??"",/^[a-f0-9]{64}$/);
 const inspect=JSON.parse(execFileSync("docker",["inspect",container],{encoding:"utf8"}))[0];
 assert.equal(inspect.Config.Image,"postgres:17");
 if(localOnly){
  assert.equal(inspect.Config.Labels?.["branchline.qa.synthetic"],"true");
  assert.equal(inspect.HostConfig.NetworkMode,"none");
 }
 const docker=(...args)=>execFileSync("docker",["exec","-i",container,...args],{encoding:"utf8",maxBuffer:5*1024*1024});
 const sql=(db,statement)=>docker("psql","-U","postgres","-X","-v","ON_ERROR_STOP=1","-At","-d",db,"-c",statement).trim();
 assert.equal(sql("postgres","select current_database()"),"postgres");
 const src="synthetic_backup_"+randomBytes(6).toString("hex"),dst=src+"_restore";
 const temp=await mkdtemp(join(tmpdir(),"qa-backup-postgres-"));
 try{
  docker("createdb","-U","postgres",src);docker("createdb","-U","postgres",dst);
  sql(src,"create table customer(id int primary key, name text); create table sale(id int primary key, customer_id int references customer(id), amount numeric(12,2)); create table inventory(sku text primary key,quantity int); create table projects(id int primary key,revision int,document jsonb); create schema auth; create table auth.users(id int primary key,email text,encrypted_password text); insert into customer values(1,'Synthetic Customer'); insert into sale values(11,1,12345.67); insert into inventory values('QA-SKU',7); insert into projects values(8,3,'{\"title\":\"Synthetic Design\",\"layers\":[1,2,3]}'); insert into auth.users values(7,'synthetic@example.invalid','synthetic-hash');");
  sql(dst,"drop schema public cascade; create schema auth; create table auth.users(id int primary key,email text,encrypted_password text)");
  const before=sql(src,"select jsonb_build_object('customer',(select jsonb_agg(c) from customer c),'sale',(select jsonb_agg(s) from sale s),'inventory',(select jsonb_agg(i) from inventory i),'projects',(select jsonb_agg(p) from projects p),'authUsers',(select jsonb_agg(u) from auth.users u))");
  const publicDump=join(temp,"public.sql"),authDump=join(temp,"auth-data.sql"),payload=join(temp,"dump.sql");
  await writeFile(publicDump,docker("pg_dump","-U","postgres","--no-owner","--no-privileges","--schema=public",src));
  await writeFile(authDump,docker("pg_dump","-U","postgres","--data-only","--schema=auth","--no-owner","--no-privileges",src));
  await writeFile(payload,Buffer.concat([await readFile(publicDump),Buffer.from("\n"),await readFile(authDump)]));
  const {publicKey,privateKey}=generateKeyPairSync("rsa",{modulusLength:3072,publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
  const set=await encryptArchive({source:"sales",archive:payload,output:temp,recipientPublicKey:publicKey,chunkBytes:1024});
  const objects=new Map(),key=["sb","secret",randomBytes(32).toString("hex")].join("_");
  const request=async(url,init)=>{
   const path=new URL(url).pathname.replace("/storage/v1/object/authenticated/","").replace("/storage/v1/object/","");
   if(init.method==="POST"){assert.ok(!objects.has(path));objects.set(path,Buffer.from(init.body));return new Response("{}",{status:200});}
   return objects.has(path)?new Response(objects.get(path),{status:200}):new Response("",{status:404});
  };
  await uploadVerifiedSet({directory:set.dir,serviceKey:key,expectedManifestSha256:set.manifestSha256,maxAdditionalBytes:10000000,request});
  const recovered=join(temp,"recovered");await downloadVerifiedSet({source:"sales",id:set.manifest.id,destination:recovered,serviceKey:key,expectedManifestSha256:set.manifestSha256,request});
  const restored=join(temp,"restore.sql");await decryptArchive({directory:recovered,output:restored,recipientPrivateKey:privateKey,expectedManifestSha256:set.manifestSha256});
  assert.deepEqual(await readFile(restored),await readFile(payload));
  execFileSync("docker",["exec","-i",container,"psql","-U","postgres","-X","-v","ON_ERROR_STOP=1","-d",dst],{input:await readFile(restored),stdio:["pipe","pipe","pipe"]});
  const after=sql(dst,"select jsonb_build_object('customer',(select jsonb_agg(c) from customer c),'sale',(select jsonb_agg(s) from sale s),'inventory',(select jsonb_agg(i) from inventory i),'projects',(select jsonb_agg(p) from projects p),'authUsers',(select jsonb_agg(u) from auth.users u))");
  assert.deepEqual(JSON.parse(after),JSON.parse(before));
  console.log("PASS: actual disposable PostgreSQL dump, encrypted upload/download fixture, exact SQL restore, customer/sale/inventory/project/Auth-user equality");
 }finally{for(const db of [src,dst]){try{docker("dropdb","-U","postgres","--if-exists",db);}catch{}}await rm(temp,{recursive:true,force:true});}
});
