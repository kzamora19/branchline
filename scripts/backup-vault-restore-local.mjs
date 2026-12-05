// Restore a full set only to a running, fresh local Supabase stack.
import {createHash,createPrivateKey} from "node:crypto";
import {execFileSync} from "node:child_process";
import {createReadStream} from "node:fs";
import {lstat,mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {basename,dirname,join} from "node:path";
import {pathToFileURL} from "node:url";
import {prepareFullRestore} from "./backup-vault-restore-preflight.mjs";

const assert=(ok,message)=>{if(!ok)throw Error(message);};
const LOOPBACK=new Set(["127.0.0.1","[::1]"]);
async function exists(path){try{await lstat(path);return true;}catch(error){if(error.code==="ENOENT")return false;throw error;}}
async function hashFile(path){
 const digest=createHash("sha256");
 for await(const chunk of createReadStream(path))digest.update(chunk);
 return digest.digest("hex");
}

function safeEnvironment(){
 return Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^(BRANCHLINE_|PG|SUPABASE_)/i.test(name)));
}

export function consumeRestorePassphrase(environment){
 const encoded=environment.BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE_JSON;
 delete environment.BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE_JSON;
 let passphrase;
 try{passphrase=JSON.parse(encoded);}catch{throw Error("Run the local restore launcher to enter the key passphrase");}
 assert(typeof passphrase==="string","Invalid locally entered key passphrase");
 return passphrase;
}

export function parseStatus(text){
 let values;
 try{values=JSON.parse(text);}catch{
  values={};
  for(const line of text.split(/\r?\n/)){
   const match=line.match(/^([A-Z][A-Z0-9_]*)=(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(.+))$/);
   if(match)values[match[1]]=match[2]??match[3]??match[4];
  }
 }
 const value=(...keys)=>keys.map(key=>values[key]).find(item=>typeof item==="string"&&item.length>0);
 const apiUrl=value("API_URL","api_url"),dbUrl=value("DB_URL","db_url"),serviceKey=value("SERVICE_ROLE_KEY","service_role_key");
 assert(apiUrl&&dbUrl&&serviceKey,"Local Supabase status did not provide API, database and service credentials");
 return {apiUrl,dbUrl,serviceKey};
}

export function parseLocalTarget({apiUrl,dbUrl,serviceKey}){
 let api,db;
 try{api=new URL(apiUrl);db=new URL(dbUrl);}catch{throw Error("Invalid local Supabase status URLs");}
 const apiPort=Number(api.port),dbPort=Number(db.port);
 assert(api.protocol==="http:"&&LOOPBACK.has(api.hostname)&&Number.isInteger(apiPort)&&apiPort>=1024&&!api.username&&!api.password&&!api.search&&!api.hash,"Restore API must use a loopback local Supabase endpoint on an explicit port");
 assert(["postgres:","postgresql:"].includes(db.protocol)&&LOOPBACK.has(db.hostname)&&Number.isInteger(dbPort)&&dbPort>=1024&&dbPort!==apiPort&&db.pathname==="/postgres"&&decodeURIComponent(db.username)==="postgres"&&db.password&&!db.search&&!db.hash,"Restore database must use a separate loopback local Supabase database port");
 if(!serviceKey.startsWith("sb_secret_")){
  let claims;
  try{claims=JSON.parse(Buffer.from(serviceKey.split(".")[1],"base64url").toString("utf8"));}catch{throw Error("Invalid local Supabase service credential");}
  assert(claims.role==="service_role","Local Supabase did not provide a service-role credential");
 }
 const password=decodeURIComponent(db.password);
 db.password="";
 return {apiUrl:api.origin,dbUrl:db.href,password,serviceKey};
}

function runPsql(psqlPath,connection,sqlOrFile,{file=false,env=safeEnvironment(),execute=execFileSync}={}){
 const args=["-X","--no-password","--set","ON_ERROR_STOP=1","--set","VERBOSITY=sqlstate"];
 if(file)args.push("--single-transaction","--file",sqlOrFile);
 else args.push("--quiet","--tuples-only","--no-align","--command",sqlOrFile);
 args.push("--dbname",connection.dbUrl);
 try{
  return execute(psqlPath,args,{env:{...env,PGPASSWORD:connection.password},encoding:"utf8",stdio:["ignore","pipe","pipe"],maxBuffer:16*1024*1024,timeout:30*60*1000});
 }catch(error){
  const state=String(error.stderr??"").match(/(?:ERROR|FATAL):\s+([0-9A-Z]{5})\b/)?.[1];
  throw Error(file?`LOCAL_DATABASE_IMPORT_FAILED (${basename(sqlOrFile)}${state?"; SQLSTATE "+state:""})`:"LOCAL_DATABASE_PREFLIGHT_FAILED");
 }
}

export function filterLocalRestoreData(text,kind){
 assert(kind==="application"||kind==="auth","Invalid local data import kind");
 let inCopy=false,skip=false;
 const output=[];
 for(const line of text.split(/(?<=\n)/)){
  if(inCopy){
   if(!skip)output.push(line);
   if(/^\\\.\r?\n?$/.test(line)){inCopy=false;skip=false;}
   continue;
  }
  const copy=line.match(/^COPY (?:"(auth|storage)"|(auth|storage))\.(?:"([^"]+)"|([a-z_][a-z_0-9]*)) /);
  if(/^COPY /.test(line)){
   inCopy=true;
   skip=Boolean(copy&&(kind==="application"||(copy[1]??copy[2])==="auth"&&(copy[3]??copy[4])==="schema_migrations"));
  }
  const managedSequence=/^SELECT pg_catalog\.setval\('(?:"?(?:auth|storage)"?)\./.test(line);
  if(!skip&&!(kind==="application"&&managedSequence))output.push(line);
 }
 assert(!inCopy,"Unterminated captured COPY data");
 return output.join("");
}

const FRESH_QUERY=`select json_build_object(
 'database',current_database(),
 'auth_users',(select count(*) from auth.users),
 'storage_buckets',(select count(*) from storage.buckets),
 'storage_objects',(select count(*) from storage.objects),
 'application_tables',(select coalesce(json_agg(format('%I.%I',schemaname,tablename) order by schemaname,tablename),'[]'::json) from pg_tables where schemaname not in ('pg_catalog','information_schema','auth','storage','extensions','graphql','graphql_public','net','realtime','_realtime','supabase_functions','supabase_migrations','vault','cron','pgmq','pgsodium') and not (schemaname='public' and tablename in ('schema_migrations','spatial_ref_sys')))
)::text`;

function assertFreshDatabase(text){
 let status;
 try{status=JSON.parse(text.trim());}catch{throw Error("LOCAL_DATABASE_PREFLIGHT_FAILED");}
 assert(status.database==="postgres"&&Number(status.auth_users)===0&&Number(status.storage_buckets)===0&&Number(status.storage_objects)===0&&Array.isArray(status.application_tables)&&status.application_tables.length===0,"Local Supabase target is not fresh; refusing to overwrite it");
}

function checkLocalTargetFresh({localTarget,psqlPath,execute=execFileSync}){
 const connection=parseLocalTarget(localTarget);
 assertFreshDatabase(runPsql(psqlPath,connection,FRESH_QUERY,{execute}));
}

function localHeaders(serviceKey){
 return {apikey:serviceKey,authorization:"Bearer "+serviceKey};
}

async function localRequest(apiUrl,serviceKey,path,init={},request=fetch){
 const step=`${init.method||"GET"} ${path.split("/")[0]}`;
 let response;
 try{
  response=await request(apiUrl+"/storage/v1/"+path,{...init,headers:{...localHeaders(serviceKey),...init.headers},redirect:"error",signal:AbortSignal.timeout(120000)});
 }catch{throw Error(`LOCAL_STORAGE_REQUEST_FAILED (${step}: no response)`);}
 assert(response.ok,`LOCAL_STORAGE_REQUEST_FAILED (${step}: HTTP ${response.status})`);
 return response;
}

const EXTENSION_TYPES={png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",webp:"image/webp",gif:"image/gif",svg:"image/svg+xml",html:"text/html",htm:"text/html",css:"text/css",js:"text/javascript",json:"application/json",pdf:"application/pdf",txt:"text/plain"};

// Older captures did not record object MIME types; bucket MIME policies still apply locally, so infer them.
export function storageContentType(bytes,name,captured){
 if(typeof captured==="string"&&/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(captured))return captured;
 const ascii=bytes.subarray(0,16).toString("latin1");
 if(bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])))return "image/png";
 if(bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return "image/jpeg";
 if(ascii.startsWith("RIFF")&&ascii.slice(8,12)==="WEBP")return "image/webp";
 if(ascii.startsWith("GIF87a")||ascii.startsWith("GIF89a"))return "image/gif";
 if(ascii.startsWith("%PDF-"))return "application/pdf";
 const head=bytes.subarray(0,512).toString("utf8").replace(/^\uFEFF/,"").trimStart().toLowerCase();
 if(head.startsWith("<!doctype html")||head.startsWith("<html"))return "text/html";
 const extension=/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
 return EXTENSION_TYPES[extension]||"application/octet-stream";
}

function mimeAllowed(type,allowed){
 if(!allowed||allowed.length===0)return true;
 return allowed.some(pattern=>pattern===type||(pattern.endsWith("/*")&&type.startsWith(pattern.slice(0,-1))));
}

function validateBucket(bucket){
 assert(bucket&&typeof bucket.id==="string"&&bucket.id.length>0&&typeof bucket.name==="string"&&typeof bucket.public==="boolean","Invalid captured Storage bucket metadata");
 const result={id:bucket.id,name:bucket.name,public:bucket.public};
 if(bucket.file_size_limit!==null&&bucket.file_size_limit!==undefined){
  const limit=Number(bucket.file_size_limit);assert(Number.isSafeInteger(limit)&&limit>0,"Invalid captured Storage bucket limit");result.file_size_limit=limit;
 }
 if(bucket.allowed_mime_types!==null&&bucket.allowed_mime_types!==undefined){
  assert(Array.isArray(bucket.allowed_mime_types)&&bucket.allowed_mime_types.every(x=>typeof x==="string"),"Invalid captured Storage MIME policy");
  result.allowed_mime_types=bucket.allowed_mime_types;
 }
 return result;
}

function storageObjectPath(bucket,name){
 assert(typeof bucket==="string"&&bucket.length>0&&typeof name==="string"&&name.length>0,"Invalid captured Storage object identity");
 const parts=[bucket,...name.split("/")];
 assert(parts.every(part=>part&&part!=="."&&part!==".."&&!part.includes("\\")&&!part.includes("\0")),"Unsafe captured Storage object path");
 return parts.map(encodeURIComponent).join("/");
}

function safePayloadPath(root,value){
 assert(typeof value==="string"&&value.length>0&&!value.startsWith("/")&&!value.includes("\\")&&!value.includes("\0"),"Unsafe captured Storage file path");
 const parts=value.split("/");
 assert(parts[0]==="storage"&&parts.length>1&&parts.every(part=>part&&part!=="."&&part!==".."),"Unsafe captured Storage file path");
 return join(root,...parts);
}

export async function applyFullPayloadToLocalSupabase({payloadDirectory,localTarget,psqlPath,request=fetch,execute=execFileSync}){
 const connection=parseLocalTarget(localTarget);
 const probe=runPsql(psqlPath,connection,FRESH_QUERY,{execute});
 assertFreshDatabase(probe);
 const capture=JSON.parse(await readFile(join(payloadDirectory,"capture.json"),"utf8"));
 assert(capture?.captureKind==="full"&&Array.isArray(capture.buckets)&&Array.isArray(capture.objects),"A verified full capture is required");

 const buckets=capture.buckets.map(validateBucket),bucketIds=new Set(),objectPlans=[];
 const bucketsById=new Map(buckets.map(bucket=>[bucket.id,bucket]));
 for(const bucket of buckets){
  assert(!bucketIds.has(bucket.id),"Duplicate captured Storage bucket");
  bucketIds.add(bucket.id);
 }
 let expectedStorageBytes=0;
 for(const object of capture.objects){
  assert(object&&bucketIds.has(object.bucket),"Captured Storage object references a missing bucket");
  const path=storageObjectPath(object.bucket,object.name);
  assert(typeof object.size==="string"&&/^(0|[1-9][0-9]*)$/.test(object.size)&&Number.isSafeInteger(Number(object.size))&&/^[a-f0-9]{64}$/.test(object.sha256),"Invalid captured Storage object metadata");
  const file=safePayloadPath(payloadDirectory,object.file);
  const info=await lstat(file);
  assert(info.isFile()&&!info.isSymbolicLink()&&info.size===Number(object.size),"Captured Storage object size or type mismatch");
  assert(await hashFile(file)===object.sha256,"Captured Storage object checksum mismatch");
  const bucket=bucketsById.get(object.bucket);
  const contentType=storageContentType(await readFile(file),object.name,object.mimetype);
  assert(mimeAllowed(contentType,bucket.allowed_mime_types),`Captured Storage object type ${contentType} is not allowed by bucket ${object.bucket}`);
  assert(bucket.file_size_limit===undefined||info.size<=bucket.file_size_limit,`Captured Storage object exceeds the size limit of bucket ${object.bucket}`);
  expectedStorageBytes+=info.size;
  assert(Number.isSafeInteger(expectedStorageBytes),"Captured Storage size exceeds the safe integer range");
  objectPlans.push({bucket:object.bucket,path,file,size:info.size,sha256:object.sha256,contentType});
 }

 const importDirectory=await mkdtemp(join(dirname(payloadDirectory),"local-import-"));
 try{
  for(const [name,kind] of [["data.sql","application"],["auth-data.sql","auth"]]){
   const text=await readFile(join(payloadDirectory,name),"utf8");
   await writeFile(join(importDirectory,name),filterLocalRestoreData(text,kind),{encoding:"utf8",flag:"wx",mode:0o600});
  }
  for(const name of ["roles.sql","schema.sql","data.sql","auth-data.sql"]){
   const directory=name==="data.sql"||name==="auth-data.sql"?importDirectory:payloadDirectory;
   runPsql(psqlPath,connection,join(directory,name),{file:true,execute});
  }
 }finally{await rm(importDirectory,{recursive:true,force:true});}

 for(const bucket of buckets){
  await localRequest(connection.apiUrl,connection.serviceKey,"bucket",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(bucket)},request);
 }
 let storageBytes=0;
 for(const object of objectPlans){
  const bytes=await readFile(object.file);
  assert(bytes.length===object.size&&createHash("sha256").update(bytes).digest("hex")===object.sha256,"Captured Storage object changed before upload");
  await localRequest(connection.apiUrl,connection.serviceKey,"object/"+object.path,{method:"POST",headers:{"content-type":object.contentType,"x-upsert":"false"},body:bytes},request);
  const downloaded=Buffer.from(await (await localRequest(connection.apiUrl,connection.serviceKey,"object/authenticated/"+object.path,{},request)).arrayBuffer());
  assert(downloaded.length===bytes.length&&createHash("sha256").update(downloaded).digest("hex")===object.sha256,"Local Storage read-back checksum mismatch");
  storageBytes+=bytes.length;
 }
 assert(storageBytes===expectedStorageBytes,"Local Storage upload byte count mismatch");
 const finalProbe=runPsql(psqlPath,connection,"select json_build_object('auth_users',(select count(*) from auth.users),'storage_buckets',(select count(*) from storage.buckets),'storage_objects',(select count(*) from storage.objects))::text",{execute});
 let counts;
 try{counts=JSON.parse(finalProbe.trim());}catch{throw Error("LOCAL_DATABASE_VERIFY_FAILED");}
 assert(Number(counts.storage_buckets)===capture.buckets.length&&Number(counts.storage_objects)===capture.objects.length,"Local Storage inventory does not match the capture");
 return {databaseImported:true,authUsers:Number(counts.auth_users),storageBuckets:Number(counts.storage_buckets),storageObjects:Number(counts.storage_objects),storageBytes,applicationComparisonRequired:true};
}

export async function restoreFullSetLocally({source,encryptedDirectory,handoffText,recipientPrivateKey,outputDirectory,localTarget,psqlPath,tarCommand="tar",request=fetch}){
 checkLocalTargetFresh({localTarget,psqlPath});
 const prepared=await prepareFullRestore({source,encryptedDirectory,handoffText,recipientPrivateKey,outputDirectory,tarCommand});
 const applied=await applyFullPayloadToLocalSupabase({payloadDirectory:prepared.payloadDirectory,localTarget,psqlPath,request});
 const report={format:"branchline-backup-vault-local-restore-v1",source,captureId:prepared.report.captureId,manifestSha256:prepared.report.manifestSha256,preflight:"pass",localApply:"pass",restoreVerified:false,migrationHistoryImported:false,storageMetadataRestored:false,functionsDeployed:false,...applied,finishedAt:new Date().toISOString()};
 await writeFile(join(outputDirectory,"restore-apply-report.json"),JSON.stringify(report,null,2)+"\n",{encoding:"utf8",flag:"wx",mode:0o600});
 return report;
}

function readLocalTarget(supabaseWorkdir){
 const supabase=process.env.BRANCHLINE_LOCAL_SUPABASE_CLI;
 assert(typeof supabase==="string"&&supabase.length>0,"Local Supabase CLI path was not set by the offline launcher");
 let status;
 try{status=execFileSync(supabase,["status","--workdir",supabaseWorkdir,"--output","json"],{env:safeEnvironment(),encoding:"utf8",stdio:["ignore","pipe","pipe"],maxBuffer:4*1024*1024,timeout:120000});}
 catch{throw Error("LOCAL_SUPABASE_STATUS_FAILED");}
 return parseStatus(status);
}

// Key-free check run by the launcher before any local prompt.
async function checkTarget([supabaseWorkdir,psqlPath]){
 assert(supabaseWorkdir&&psqlPath,"Usage: backup-vault-restore-local.mjs --check-target <supabase-workdir> <psql.exe>");
 checkLocalTargetFresh({localTarget:readLocalTarget(supabaseWorkdir),psqlPath});
 console.log(JSON.stringify({status:"LOCAL_TARGET_FRESH"}));
}

async function loadPrivateKey(privateKeyFile){
 let passphrase=consumeRestorePassphrase(process.env);
 try{
  const options={key:await readFile(privateKeyFile,"utf8")};
  if(passphrase)options.passphrase=passphrase;
  return createPrivateKey(options);
 }catch{throw Error("Could not load the offline private key");}
 finally{passphrase="";}
}

async function main(args){
 if(args[0]==="--check-target")return checkTarget(args.slice(1));
 if(args[0]==="--check-key"){
  assert(args.length===2,"Usage: backup-vault-restore-local.mjs --check-key <private-key.pem>");
  await loadPrivateKey(args[1]);
  console.log(JSON.stringify({status:"PRIVATE_KEY_UNLOCKED"}));
  return;
 }
 assert(args.length===7,"Usage: backup-vault-restore-local.mjs <source> <encrypted-output-root> <handoff.json> <private-key.pem> <output-dir> <supabase-workdir> <psql.exe>");
 const [source,encryptedDirectory,handoffFile,privateKeyFile,outputDirectory,supabaseWorkdir,psqlPath]=args;
 const privateKey=await loadPrivateKey(privateKeyFile);
 assert((await exists(join(supabaseWorkdir,"supabase","config.toml")))||(await exists(join(supabaseWorkdir,"supabase","config.jsonc"))),"Local Supabase workdir is missing its config");
 assert(!(await exists(join(supabaseWorkdir,"supabase",".temp","project-ref"))),"Linked Supabase workdirs are refused");
 const localTarget=readLocalTarget(supabaseWorkdir);
 const handoffText=await readFile(handoffFile,"utf8");
 const report=await restoreFullSetLocally({source,encryptedDirectory,handoffText,recipientPrivateKey:privateKey,outputDirectory,localTarget,psqlPath});
 console.log(JSON.stringify({status:"LOCAL_RESTORE_APPLIED_REVIEW_REQUIRED",...report}));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const args=process.argv.slice(2);
 try{await main(args);}catch(error){
  const message=error instanceof Error?error.message:"Local restore failed";
  console.error(message);
  process.exitCode=1;
  // Messages are fixed codes or path-level reasons, never key or credential material.
  if(args[0]!=="--check-target"&&args[4]&&await exists(args[4])){
   await writeFile(join(args[4],"restore-error.json"),JSON.stringify({status:"LOCAL_RESTORE_FAILED",error:message,failedAt:new Date().toISOString()},null,2)+"\n",{encoding:"utf8",flag:"wx",mode:0o600}).catch(()=>{});
  }
 }
}
