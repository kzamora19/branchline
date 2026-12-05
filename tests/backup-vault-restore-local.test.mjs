import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,readFile,writeFile,rm} from "node:fs/promises";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {tmpdir} from "node:os";
import {join,basename} from "node:path";
import {hash} from "../scripts/backup-vault-crypto.mjs";
import {applyFullPayloadToLocalSupabase,consumeRestorePassphrase,filterLocalRestoreData,parseLocalTarget,parseStatus,storageContentType} from "../scripts/backup-vault-restore-local.mjs";

test("local imports separate managed data without changing COPY row contents",()=>{
 const app='COPY "public"."records" (value) FROM stdin;\nCOPY auth.users (id) FROM stdin;\n\\.\n';
 const users='COPY "auth"."users" (id) FROM stdin;\nprivate-user\n\\.\n';
 const storage='COPY storage.objects (id) FROM stdin;\nprivate-object\n\\.\n';
 const migrations='COPY auth.schema_migrations (version) FROM stdin;\nmanaged-version\n\\.\n';
 const sequence="SELECT pg_catalog.setval('\"auth\".\"refresh_tokens_id_seq\"', 42, true);\n";
 assert.equal(filterLocalRestoreData(app+users+storage+sequence,"application"),app);
 assert.equal(filterLocalRestoreData(users+migrations+sequence,"auth"),users+sequence);
 assert.throws(()=>filterLocalRestoreData('COPY auth.users (id) FROM stdin;\n',"application"),/Unterminated/);
});

test("local passphrase handoff preserves blank input and clears the encoded secret",()=>{
 for(const passphrase of ["",'synthetic "quoted" \\ value']){
  const environment={BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE_JSON:JSON.stringify(passphrase)};
  assert.equal(consumeRestorePassphrase(environment),passphrase);
  assert.equal(Object.hasOwn(environment,"BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE_JSON"),false);
 }
 assert.throws(()=>consumeRestorePassphrase({}),/local restore launcher/);
});

test("local restore failures leave a readable reason in the output directory",async()=>{
 const root=await mkdtemp(join(tmpdir(),"bv-local-error-"));
 try{
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith("BRANCHLINE_")));
  const result=spawnSync(process.execPath,[fileURLToPath(new URL("../scripts/backup-vault-restore-local.mjs",import.meta.url)),"sales",root,"h.json","k.pem",root,root,"psql"],{env,encoding:"utf8"});
  assert.equal(result.status,1);
  const saved=JSON.parse(await readFile(join(root,"restore-error.json"),"utf8"));
  assert.equal(saved.status,"LOCAL_RESTORE_FAILED");
  assert.match(saved.error,/local restore launcher/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("key check unlocks only with the right passphrase and writes nothing",async()=>{
 const root=await mkdtemp(join(tmpdir(),"bv-local-key-"));
 try{
  const {generateKeyPairSync}=await import("node:crypto");
  const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048,privateKeyEncoding:{type:"pkcs8",format:"pem",cipher:"aes-256-cbc",passphrase:"correct horse battery staple"},publicKeyEncoding:{type:"spki",format:"pem"}});
  const keyFile=join(root,"k.pem");
  await writeFile(keyFile,privateKey);
  const run=passphrase=>spawnSync(process.execPath,[fileURLToPath(new URL("../scripts/backup-vault-restore-local.mjs",import.meta.url)),"--check-key",keyFile],{
   env:{...Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith("BRANCHLINE_"))),BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE_JSON:JSON.stringify(passphrase)},encoding:"utf8"});
  const wrong=run("wrong passphrase");
  assert.equal(wrong.status,1);
  assert.match(wrong.stderr,/Could not load the offline private key/);
  assert.doesNotMatch(wrong.stderr+wrong.stdout,/wrong passphrase/);
  const right=run("correct horse battery staple");
  assert.equal(right.status,0);
  assert.equal(JSON.parse(right.stdout).status,"PRIVATE_KEY_UNLOCKED");
  assert.deepEqual((await (await import("node:fs/promises")).readdir(root)),["k.pem"]);
 }finally{await rm(root,{recursive:true,force:true});}
});

const serviceKey="local."+Buffer.from(JSON.stringify({role:"service_role"})).toString("base64url")+".signature";
const localTarget={apiUrl:"http://127.0.0.1:54321",dbUrl:"postgresql://postgres:local-only@127.0.0.1:54322/postgres",serviceKey};

test("local restore status accepts only loopback Supabase and database endpoints",async()=>{
 const output=`API_URL="http://127.0.0.1:54321"\nDB_URL="postgresql://postgres:local-only@127.0.0.1:54322/postgres"\nSERVICE_ROLE_KEY="${serviceKey}"`;
 assert.deepEqual(parseStatus(output),{apiUrl:"http://127.0.0.1:54321",dbUrl:"postgresql://postgres:local-only@127.0.0.1:54322/postgres",serviceKey});
 assert.deepEqual(parseStatus(JSON.stringify({API_URL:"http://127.0.0.1:54321",DB_URL:"postgresql://postgres:local-only@127.0.0.1:54322/postgres",SERVICE_ROLE_KEY:serviceKey})),{apiUrl:"http://127.0.0.1:54321",dbUrl:"postgresql://postgres:local-only@127.0.0.1:54322/postgres",serviceKey});
 assert.equal(parseLocalTarget(localTarget).dbUrl,"postgresql://postgres@127.0.0.1:54322/postgres");
 assert.equal(parseLocalTarget({...localTarget,apiUrl:"http://127.0.0.1:55421",dbUrl:"postgresql://postgres:local-only@127.0.0.1:55422/postgres"}).apiUrl,"http://127.0.0.1:55421");
 assert.throws(()=>parseLocalTarget({...localTarget,apiUrl:"https://example.supabase.co"}),/local Supabase endpoint/);
 assert.throws(()=>parseLocalTarget({...localTarget,apiUrl:"http://localhost:54321"}),/local Supabase endpoint/);
 assert.throws(()=>parseLocalTarget({...localTarget,dbUrl:"postgresql://postgres:pw@db.example.supabase.co:5432/postgres"}),/local Supabase database/);
 let databaseCalls=0,networkCalls=0;
 await assert.rejects(()=>applyFullPayloadToLocalSupabase({payloadDirectory:"unused",localTarget:{...localTarget,apiUrl:"https://example.supabase.co"},psqlPath:"psql.exe",execute:()=>{databaseCalls++;},request:async()=>{networkCalls++;}}),/local Supabase endpoint/);
 assert.equal(databaseCalls,0);
 assert.equal(networkCalls,0);
});

test("local restore applies SQL and verifies Storage bytes without overwriting",async()=>{
 const root=await mkdtemp(join(tmpdir(),"vault-local-restore-"));
 try{
  const payload=join(root,"payload");await mkdir(join(payload,"storage"),{recursive:true});
  await writeFile(join(payload,"data.sql"),"");
  await writeFile(join(payload,"auth-data.sql"),"");
  const bytes=Buffer.from("synthetic object contents");
  await writeFile(join(payload,"storage","00000000.bin"),bytes);
  await writeFile(join(payload,"capture.json"),JSON.stringify({
   captureKind:"full",buckets:[{id:"assets",name:"assets",public:false,file_size_limit:1000,allowed_mime_types:["application/octet-stream"]}],
   objects:[{bucket:"assets",name:"folder/asset.bin",file:"storage/00000000.bin",size:String(bytes.length),sha256:hash(bytes)}],
  }));
  const imports=[],stored=new Map(),buckets=[];
  const execute=(program,args,options)=>{
   assert.equal(program,"psql.exe");
   const commandIndex=args.indexOf("--command");
   if(commandIndex>=0&&args[commandIndex+1].includes("'application_tables'")){
    return JSON.stringify({database:"postgres",auth_users:0,storage_buckets:0,storage_objects:0,application_tables:[]});
   }
   if(commandIndex>=0&&args[commandIndex+1].includes("'auth_users'")){
    return JSON.stringify({auth_users:1,storage_buckets:1,storage_objects:1});
   }
   const fileIndex=args.indexOf("--file");
   if(fileIndex>=0)imports.push(basename(args[fileIndex+1]));
   assert.ok(!args.join(" ").includes("local-only"),"Database password leaked in process arguments");
   assert.equal(options.env.PGPASSWORD,"local-only");
   return "";
  };
  const request=async(url,init={})=>{
   const path=new URL(url).pathname.replace("/storage/v1/","");
   if(path==="bucket"&&init.method==="POST"){buckets.push(JSON.parse(init.body));return new Response("{}",{status:200});}
   if(path.startsWith("object/authenticated/")){
    const key=path.slice("object/authenticated/".length);
    return stored.has(key)?new Response(stored.get(key),{status:200}):new Response("",{status:404});
   }
   if(path.startsWith("object/")&&init.method==="POST"){
    const key=path.slice("object/".length);
    assert.ok(!stored.has(key),"Storage restore must not overwrite an object");
    stored.set(key,Buffer.from(init.body));return new Response("{}",{status:200});
   }
   return new Response("",{status:404});
  };
  const result=await applyFullPayloadToLocalSupabase({payloadDirectory:payload,localTarget,psqlPath:"psql.exe",execute,request});
  assert.deepEqual(imports,["roles.sql","schema.sql","data.sql","auth-data.sql"]);
  assert.equal(buckets.length,1);
  assert.deepEqual(stored.get("assets/folder/asset.bin"),bytes);
  assert.deepEqual(result,{databaseImported:true,authUsers:1,storageBuckets:1,storageObjects:1,storageBytes:bytes.length,applicationComparisonRequired:true});
 }finally{await rm(root,{recursive:true,force:true});}
});

test("local restore uploads files with a type their bucket allows and rejects others before import",async()=>{
 const png=Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),Buffer.from("pixels")]);
 const html=Buffer.from("\uFEFF  <!DOCTYPE html><html></html>");
 assert.equal(storageContentType(html,"editor/index","ignored/but-invalid type"),"text/html");
 assert.equal(storageContentType(Buffer.from("x"),"a.bin","image/webp"),"image/webp");
 const run=async allowed=>{
  const root=await mkdtemp(join(tmpdir(),"vault-local-restore-type-"));
  try{
   const payload=join(root,"payload");await mkdir(join(payload,"storage"),{recursive:true});
   for(const name of ["data.sql","auth-data.sql"])await writeFile(join(payload,name),"");
   await writeFile(join(payload,"storage","00000000.bin"),png);
   await writeFile(join(payload,"storage","00000001.bin"),html);
   await writeFile(join(payload,"capture.json"),JSON.stringify({captureKind:"full",
    buckets:[{id:"photos",name:"photos",public:false,allowed_mime_types:allowed},{id:"editor",name:"editor",public:false,allowed_mime_types:["text/html"]}],
    objects:[{bucket:"photos",name:"logo",file:"storage/00000000.bin",size:String(png.length),sha256:hash(png)},{bucket:"editor",name:"index",file:"storage/00000001.bin",size:String(html.length),sha256:hash(html)}]}));
   const types={},stored=new Map();let imported=false;
   const execute=(program,args)=>{
    const command=args[args.indexOf("--command")+1]||"";
    if(command.includes("'application_tables'"))return JSON.stringify({database:"postgres",auth_users:0,storage_buckets:0,storage_objects:0,application_tables:[]});
    if(command.includes("'auth_users'"))return JSON.stringify({auth_users:0,storage_buckets:2,storage_objects:2});
    if(args.includes("--file"))imported=true;
    return "";
   };
   const request=async(url,init={})=>{
    const path=new URL(url).pathname.replace("/storage/v1/","");
    if(path==="bucket")return new Response("{}",{status:200});
    if(path.startsWith("object/authenticated/"))return new Response(stored.get(path.slice(21)),{status:200});
    types[path.slice(7)]=init.headers["content-type"];stored.set(path.slice(7),Buffer.from(init.body));
    return new Response("{}",{status:200});
   };
   const result=await applyFullPayloadToLocalSupabase({payloadDirectory:payload,localTarget,psqlPath:"psql.exe",execute,request}).catch(error=>error);
   return {result,types,imported};
  }finally{await rm(root,{recursive:true,force:true});}
 };
 const ok=await run(["image/*"]);
 assert.deepEqual(ok.types,{"photos/logo":"image/png","editor/index":"text/html"});
 const refused=await run(["image/webp"]);
 assert.match(refused.result.message,/image\/png is not allowed by bucket photos/);
 assert.equal(refused.imported,false);
});

test("local restore refuses non-fresh databases before importing anything",async()=>{
 const root=await mkdtemp(join(tmpdir(),"vault-local-restore-not-fresh-"));
 try{
  const payload=join(root,"payload");await mkdir(payload);
  let importStarted=false,requests=0;
  const execute=(program,args)=>{
   if(args.includes("--file"))importStarted=true;
   return JSON.stringify({database:"postgres",auth_users:0,storage_buckets:0,storage_objects:0,application_tables:["public.sales"]});
  };
  const request=async()=>{requests++;return new Response("{}",{status:200});};
  await assert.rejects(()=>applyFullPayloadToLocalSupabase({payloadDirectory:payload,localTarget,psqlPath:"psql.exe",execute,request}),/not fresh/);
  assert.equal(importStarted,false);
  assert.equal(requests,0);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("local restore rejects unsafe Storage paths before importing SQL",async()=>{
 const root=await mkdtemp(join(tmpdir(),"vault-local-restore-unsafe-path-"));
 try{
  const payload=join(root,"payload");await mkdir(join(payload,"storage"),{recursive:true});
  await writeFile(join(payload,"capture.json"),JSON.stringify({
   captureKind:"full",buckets:[{id:"assets",name:"assets",public:false}],
   objects:[{bucket:"assets",name:"asset.bin",file:"storage/../../outside.bin",size:"0",sha256:"0".repeat(64)}],
  }));
  let importStarted=false,requests=0;
  const execute=(program,args)=>{
   if(args.includes("--file"))importStarted=true;
   return JSON.stringify({database:"postgres",auth_users:0,storage_buckets:0,storage_objects:0,application_tables:[]});
  };
  const request=async()=>{requests++;return new Response("{}",{status:200});};
  await assert.rejects(()=>applyFullPayloadToLocalSupabase({payloadDirectory:payload,localTarget,psqlPath:"psql.exe",execute,request}),/Unsafe captured Storage file path/);
  assert.equal(importStarted,false);
  assert.equal(requests,0);
 }finally{await rm(root,{recursive:true,force:true});}
});
