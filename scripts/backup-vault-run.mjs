// One-shot backup capture for an owner-controlled encrypted runner.
// NEVER invoke in pull-request CI or with production credentials in a public
// repository. This program has no restore, delete, overwrite or deploy path.
import {execFileSync} from "node:child_process";
import {createHash,createPublicKey} from "node:crypto";
import {createReadStream} from "node:fs";
import {readFile,writeFile,mkdir,mkdtemp,rm,open,stat,readdir} from "node:fs/promises";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {encryptArchive,hash} from "./backup-vault-crypto.mjs";
import {uploadVerifiedSet} from "./backup-vault-transport.mjs";
export const SOURCES=Object.freeze({sales:"psoopubvdpwztzkdyifa",ptg:"agknxlowackphvwyvxge",megaframe:"vmyoxoiygfcecgkbavgg",flyer:"tzklsscoiwnmeantcefw"});
const VAULT="ebzyhdmramgrinmoimna";
const MAX_VAULT_BYTES=700000000;
const MAX_OBJECT_BYTES=50*1024*1024;
const CAPTURE_KINDS=Object.freeze(["full","database"]);
const assert=(ok,message)=>{if(!ok)throw Error(message);};
export function childEnvironment(source=process.env){
 return Object.fromEntries(Object.entries(source).filter(([name])=>!/^(BRANCHLINE_BACKUP_|BRANCHLINE_SOURCE_|BRANCHLINE_DRIVE_|RCLONE_|PG|SUPABASE_ACCESS_TOKEN$)/i.test(name)));
}
export function checkedDbConnection(value,ref){
 let u;try{u=new URL(value);}catch{throw Error("Invalid database connection URL");}
 assert(["postgres:","postgresql:"].includes(u.protocol)&&u.pathname==="/postgres"&&u.port==="5432"&&u.password&&!u.hash,"Use direct or session-pooler PostgreSQL connection on port 5432");
 const user=decodeURIComponent(u.username);
 const direct=u.hostname==="db."+ref+".supabase.co"&&user==="postgres";
 const pooler=/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(u.hostname)&&user==="postgres."+ref;
 assert(direct||pooler,"Database connection does not match pinned project");
 const params=[...u.searchParams.entries()];
 assert(params.every(([k,v])=>k==="sslmode"&&["require","verify-ca","verify-full"].includes(v))&&params.length<=1,"Unexpected database connection parameter");
 let password;try{password=decodeURIComponent(u.password);}catch{throw Error("Invalid database connection URL");}
 u.password="";
 if(!u.searchParams.has("sslmode"))u.searchParams.set("sslmode","require");
 return {url:u.href,password};
}
function storageHeaders(key,ref){
 assert(typeof key==="string"&&key.length>30,"Missing storage service credential");
 if(key.startsWith("sb_secret_"))return {apikey:key};
 let payload;
 try{const parts=key.split(".");assert(parts.length===3,"Invalid credential");payload=JSON.parse(Buffer.from(parts[1],"base64url").toString("utf8"));}catch{throw Error("Invalid storage service credential");}
 assert(payload.role==="service_role"&&payload.ref===ref,"Storage credential is not scoped to pinned project");
 return {apikey:key,authorization:"Bearer "+key};
}
export function sourceCredentials(group,env=process.env){
 assert(Object.hasOwn(SOURCES,group),"Invalid backup source");
 const ref=SOURCES[group],prefix="BRANCHLINE_SOURCE_"+group.toUpperCase()+"_";
 const accessToken=env[prefix+"ACCESS_TOKEN"];
 assert(typeof accessToken==="string"&&accessToken.length>20,"Missing Supabase read token for "+group);
 const connection=checkedDbConnection(env[prefix+"DB_URL"],ref),storageKey=env[prefix+"STORAGE_KEY"];
 storageHeaders(storageKey,ref);
 return {group,ref,...connection,storageKey,accessToken};
}
// Diagnostics never carry connection strings, keys, tokens or e-mail addresses.
export function sanitizeDiagnostic(text){
 return String(text||"")
  .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi,"[url]")
  .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g,"[jwt]")
  .replace(/\b(sbp|sb_secret|sb_publishable|ya29)[_.][A-Za-z0-9_.-]+/g,"[token]")
  .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g,"[email]")
  .replace(/(password|secret|token|apikey|authorization)\s*[=:]\s*\S+/gi,"$1=[redacted]")
  .replace(/\b[A-Za-z0-9_-]{40,}\b/g,"[redacted]")
  .split(/\r?\n/).map(x=>x.trim()).filter(Boolean).slice(-3).join(" | ").slice(0,300);
}
export function commandStep(program,args){
 const words=args.filter(a=>!a.startsWith("-")&&!/[\\/:]/.test(a)).slice(0,2);
 return [program,...words].join(" ");
}
export function commandFailure(program,args,error){
 const reason=error?.code==="ETIMEDOUT"||error?.signal==="SIGTERM"?"timed out":error?.status!=null?"exit "+error.status:error?.code==="ENOENT"?"not installed":"did not complete";
 const detail=sanitizeDiagnostic(error?.stderr);
 return program+" failed at "+commandStep(program,args)+" ("+reason+")"+(detail?": "+detail:"")+"; inspect only sanitized diagnostics in the private runner";
}
function command(program,args,{readOnly=false,timeout=Number(process.env.BRANCHLINE_BACKUP_STEP_TIMEOUT_MS)||45*60*1000,extraEnv={}}={}){
 const env=childEnvironment();if(readOnly)env.PGOPTIONS="-c default_transaction_read_only=on";
 Object.assign(env,extraEnv);
 try{return execFileSync(program,args,{env,encoding:"utf8",stdio:["ignore","pipe","pipe"],maxBuffer:16*1024*1024,timeout});}
 catch(error){throw Error(commandFailure(program,args,error));}
}
function psql(connection,sql,readOnly=true){
 return command("psql",["-X","-qAt","--no-password","--set","ON_ERROR_STOP=1","--dbname",connection.url,"--command",sql],{readOnly,extraEnv:{PGPASSWORD:connection.password}}).trim();
}
const inventorySQL="select jsonb_build_object('buckets',(select coalesce(jsonb_agg(to_jsonb(b) order by b.id),'[]'::jsonb) from storage.buckets b),'objects',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'bucket',bucket_id,'name',name,'size',metadata->>'size','version',to_jsonb(o)->>'version','updated_at',updated_at,'mimetype',metadata->>'mimetype') order by bucket_id,name,id),'[]'::jsonb) from storage.objects o))";
function inventory(connection){
 const inv=JSON.parse(psql(connection,inventorySQL));
 assert(Array.isArray(inv.buckets)&&Array.isArray(inv.objects),"Invalid source storage inventory");
 for(const o of inv.objects)assert(typeof o.bucket==="string"&&typeof o.name==="string"&&/^[0-9]+$/.test(o.size)&&Number(o.size)<=MAX_OBJECT_BYTES,"Unsupported source storage object; review before backup");
 return inv;
}
function objectPath(bucket,name){
 const segments=[bucket,...name.split("/")];
 assert(segments.every(x=>x&&x!=="."&&x!==".."&&!x.includes("\\")&&!x.includes("\0")),"Unsafe storage object name");
 return segments.map(encodeURIComponent).join("/");
}
async function downloadObjects(ref,key,inventoryBefore,destination){
 const result=[];await mkdir(destination,{mode:0o700});
 const headers=storageHeaders(key,ref);
 for(const [index,obj] of inventoryBefore.objects.entries()){
  let response;try{response=await fetch("https://"+ref+".supabase.co/storage/v1/object/authenticated/"+objectPath(obj.bucket,obj.name),{headers,redirect:"error",signal:AbortSignal.timeout(120000)});}catch{throw Error("Source storage download failed");}
  assert(response.ok,"Source storage download failed (HTTP "+response.status+")");
  const advertised=response.headers.get("content-length");
  if(advertised!==null)assert(Number(advertised)===Number(obj.size),"Storage object content length changed");
  const data=Buffer.from(await response.arrayBuffer());
  assert(data.length===Number(obj.size),"Storage object size changed during backup");
  const file=String(index).padStart(8,"0")+".bin";
  await writeFile(join(destination,file),data,{mode:0o600,flag:"wx"});
  result.push({...obj,file:"storage/"+file,sha256:hash(data)});
 }
 return result;
}
function dump(connection,path,extra=[]){
 command("supabase",["db","dump","--remote="+connection.url,"-f",path,...extra],{readOnly:true,extraEnv:{PGPASSWORD:connection.password}});
}
function dumpAuthRecords(connection,path){
 command("pg_dump",["--dbname",connection.url,"--data-only","--schema=auth","--no-owner","--no-privileges","--file",path],{readOnly:true,extraEnv:{PGPASSWORD:connection.password}});
}
// Daily database sets may omit a table's data only while a server-side
// fingerprint proves it identical to the latest verified full set. The
// fingerprint is order-independent (row count plus two 64-bit sums of row
// md5s) so it streams without sorting or buffering a table. Managed and
// separately captured schemas are not part of data.sql and are not fingerprinted.
export const FINGERPRINT_VERSION=2;
const UNFINGERPRINTED_SCHEMAS=["information_schema","auth","cron","net","extensions","graphql","graphql_public","realtime","supabase_functions","supabase_migrations","vault","pgsodium","pgsodium_masks","pgbouncer"];
const ALWAYS_EXCLUDED_DATA=["storage.buckets_vectors","storage.vector_indexes"];
const tableFingerprintSQL="select coalesce(jsonb_object_agg(t,jsonb_build_object('h',(xpath('/row/h/text()',x))[1]::text,'b',(xpath('/row/b/text()',x))[1]::text::bigint)),'{}'::jsonb) from (select n.nspname||'.'||c.relname as t,query_to_xml(format('select md5(count(*)::text||'':''||coalesce(sum((''x''||substr(h,1,16))::bit(64)::bigint::numeric),0)::text||'':''||coalesce(sum((''x''||substr(h,17,16))::bit(64)::bigint::numeric),0)::text) as h,coalesce(sum(n),0) as b from (select md5(r::text) as h,octet_length(r::text) as n from %I.%I r) s',n.nspname,c.relname),false,true,'') as x from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind='r' and c.relpersistence='p' and not c.relispartition and n.nspname !~ '^pg_' and n.nspname<>all(array["+UNFINGERPRINTED_SCHEMAS.map(s=>"'"+s+"'").join(",")+"]) and has_table_privilege(c.oid,'SELECT')) q";
function tableFingerprints(connection){
 const value=JSON.parse(psql(connection,tableFingerprintSQL)||"{}");
 assert(value&&typeof value==="object"&&Object.values(value).every(v=>/^[a-f0-9]{32}$/.test(v?.h)&&Number.isSafeInteger(v?.b)&&v.b>=0),"Invalid table fingerprints");
 return {tables:Object.fromEntries(Object.entries(value).map(([t,v])=>[t,v.h])),bytes:Object.fromEntries(Object.entries(value).map(([t,v])=>[t,v.b]))};
}
const validBaseline=b=>Boolean(b&&typeof b.tables==="object"&&/^[a-f0-9]{64}$/.test(b.manifestSha256||""));
export function unchangedTablesToSkip(baseline,current){
 if(!validBaseline(baseline)||baseline.fingerprintVersion!==FINGERPRINT_VERSION)return [];
 return Object.keys(current).filter(t=>/^[a-z0-9_]+\.[a-z0-9_]+$/.test(t)&&!ALWAYS_EXCLUDED_DATA.includes(t)&&baseline.tables[t]===current[t]).sort();
}
export const objectSignature=o=>[o.id,o.version??"",o.size,o.updated_at??""].join("|");
// Storage objects that are new or changed since the baseline full set. Without
// a baseline nothing is downloaded and the set stays inventory-only.
export function changedStorageObjects(baseline,objects){
 if(!validBaseline(baseline)||typeof baseline.objects!=="object"||baseline.objects===null)return null;
 return objects.filter(o=>baseline.objects[o.bucket+"/"+o.name]!==objectSignature(o));
}
async function readCaptureBaseline(work,group){
 try{return JSON.parse((await readFile(join(work,"capture-baseline-"+group+".json"),"utf8")).replace(/^\uFEFF/,""));}
 catch(error){if(error.code==="ENOENT")return null;throw Error("Invalid capture baseline");}
}
async function hashFile(path){
 const digest=createHash("sha256");
 for await(const chunk of createReadStream(path))digest.update(chunk);
 return digest.digest("hex");
}
async function fileManifest(root,directory=root,files=[]){
 const entries=await readdir(directory,{withFileTypes:true});
 entries.sort((a,b)=>a.name.localeCompare(b.name));
 for(const entry of entries){
  const path=join(directory,entry.name);
  assert(!entry.isSymbolicLink(),"Unexpected symbolic link in captured project configuration");
  if(entry.isDirectory())await fileManifest(root,path,files);
  else{
   assert(entry.isFile(),"Unexpected non-file in captured project configuration");
   const info=await stat(path);
   files.push({path:path.slice(root.length+1).replaceAll("\\","/"),bytes:info.size,sha256:await hashFile(path)});
  }
 }
 return files;
}
export function deployedFunctionSlugs(listing){
 let parsed;try{parsed=JSON.parse(listing);}catch{parsed=null;}
 const items=Array.isArray(parsed)?parsed:Array.isArray(parsed?.functions)?parsed.functions:[...String(listing).matchAll(/"slug"\s*:\s*"([^"]+)"/g)].map(m=>({slug:m[1]}));
 const slugs=[...new Set(items.map(x=>x?.slug).filter(Boolean))];
 for(const slug of slugs)assert(/^[A-Za-z0-9_-]{1,64}$/.test(slug),"Unsafe deployed function name");
 return slugs.sort();
}
export function parseFunctionMultipart(contentType,body){
 const boundary=/boundary="?([^";]+)"?/i.exec(contentType||"")?.[1];
 assert(boundary,"Deployed function body is not multipart");
 const raw=Buffer.from(body),marker=Buffer.from("--"+boundary),parts=[];
 let at=raw.indexOf(marker);
 while(at>=0){
  const start=at+marker.length;
  if(raw.slice(start,start+2).toString()==="--")break;
  const next=raw.indexOf(marker,start);if(next<0)break;
  const chunk=raw.slice(start+2,next-2),split=chunk.indexOf("\r\n\r\n");
  assert(split>=0,"Malformed deployed function part");
  const headers=chunk.slice(0,split).toString("utf8"),data=chunk.slice(split+4);
  const name=/name="([^"]*)"/i.exec(headers)?.[1]||"",filename=/filename="([^"]*)"/i.exec(headers)?.[1];
  parts.push({name,filename,data});at=next;
 }
 return parts;
}
export function safeFunctionPath(path){
 const segments=String(path).replaceAll("\\","/").split("/");
 assert(segments.length&&segments.every(x=>x&&x!=="."&&x!==".."&&!x.includes("\0")&&!x.includes(":")),"Unsafe deployed function file path");
 return segments;
}
export async function writeFunctionBody(directory,{contentType,body}){
 const parts=parseFunctionMultipart(contentType,body),files=parts.filter(p=>p.filename);
 assert(files.length>0,"Deployed function body contained no source files");
 await mkdir(directory,{recursive:true,mode:0o700});
 const seen=new Map();
 for(const part of parts){
  let segments=part.filename?["files",...safeFunctionPath(part.filename)]:["metadata-"+(part.name.replace(/[^A-Za-z0-9_-]/g,"_")||"part")+".json"];
  let key=segments.join("/");
  if(seen.has(key)){
   if(seen.get(key).equals(part.data))continue; // the API can repeat an identical file
   let n=2;while(seen.has("duplicates/"+n+"/"+key))n++;
   segments=["duplicates",String(n),...segments];key=segments.join("/");
  }
  seen.set(key,part.data);
  await mkdir(join(directory,...segments.slice(0,-1)),{recursive:true,mode:0o700});
  await writeFile(join(directory,...segments),part.data,{mode:0o600,flag:"wx"});
 }
}
async function fetchFunctionBody(ref,slug,accessToken){
 let response;
 try{response=await fetch("https://api.supabase.com/v1/projects/"+ref+"/functions/"+encodeURIComponent(slug)+"/body",{headers:{authorization:"Bearer "+accessToken,accept:"multipart/form-data"},redirect:"error",signal:AbortSignal.timeout(120000)});}
 catch{throw Error("supabase failed at function source download for "+slug+" (network)");}
 assert(response.ok,"supabase failed at function source download for "+slug+" (HTTP "+response.status+")");
 return {contentType:response.headers.get("content-type"),body:Buffer.from(await response.arrayBuffer())};
}
export async function captureProjectAdmin({ref,workspace,accessToken,execute=command,fetchBody=fetchFunctionBody}){
 assert(/^[a-z0-9]{20}$/.test(ref),"Invalid project ref for configuration capture");
 assert(typeof accessToken==="string"&&accessToken.length>20,"Missing Supabase read token");
 const supabaseDir=join(workspace,"supabase"),functionsDir=join(supabaseDir,"functions");
 await mkdir(functionsDir,{recursive:true,mode:0o700});
 await writeFile(join(supabaseDir,"config.toml"),"project_id = \""+ref+"\"\n",{mode:0o600,flag:"wx"});
 const extraEnv={SUPABASE_ACCESS_TOKEN:accessToken};
 await execute("supabase",["config","pull","--remote="+ref,"--workdir="+workspace,"--yes"],{extraEnv});
 const deployedFunctions=await execute("supabase",["functions","list","--remote="+ref,"--output-format=json"],{extraEnv});
 assert(deployedFunctions.trim().length>0,"Supabase returned no deployed-function inventory");
 await writeFile(join(functionsDir,"deployed-functions.json"),deployedFunctions,{mode:0o600,flag:"wx"});
 try{await execute("supabase",["functions","download","--remote="+ref,"--workdir="+workspace,"--use-api"],{extraEnv});}
 catch(error){
  // The CLI refuses functions that bundle modules outside supabase/functions
  // (for example a shared root module). Capture the exact deployed files instead.
  const slugs=deployedFunctionSlugs(deployedFunctions);
  assert(slugs.length>0,"Deployed function source could not be captured: "+(error instanceof Error?error.message:"download failed"));
  for(const slug of slugs)await writeFunctionBody(join(supabaseDir,"functions-api",slug),await fetchBody(ref,slug,accessToken));
 }
 await rm(join(supabaseDir,".temp"),{recursive:true,force:true});
 const config=await stat(join(supabaseDir,"config.toml"));
 assert(config.size>0,"Remote Supabase configuration was not captured");
 const files=await fileManifest(workspace);
 const functionSourceBytes=files.filter(file=>
  /^supabase\/functions\/.+/.test(file.path)&&!file.path.endsWith("/deployed-functions.json")||
  /^supabase\/functions-api\/[^/]+\/files\//.test(file.path))
  .reduce((sum,file)=>sum+file.bytes,0);
 assert(Number.isSafeInteger(functionSourceBytes)&&functionSourceBytes>=0,"Function source size exceeds safe measurement range");
 return {files,functionSourceBytes};
}
const sqlString=x=>"'"+String(x).replaceAll("'","''")+"'";
function vaultUsedBytes(connection){
 const q=JSON.parse(psql(connection,"select jsonb_build_object('bucket_private',coalesce((select not public from storage.buckets where id='branchline-recovery'),false),'size',coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end),0),'unknown',count(*) filter(where metadata->>'size' is null or metadata->>'size' !~ '^[0-9]+$')) from storage.objects"));
 assert(q.bucket_private&&Number(q.unknown)===0,"Vault storage security or capacity cannot be verified");
 const used=Number(q.size);
 assert(Number.isSafeInteger(used)&&used>=0,"Vault storage security or capacity cannot be verified");
 return used;
}
function vaultRemaining(connection){
 const remaining=MAX_VAULT_BYTES-vaultUsedBytes(connection);
 assert(remaining>0,"Vault capacity guard reached; preserve last verified copies and review retention");
 return remaining;
}
function registryHasColumn(connection,column){
 return psql(connection,"select exists(select 1 from information_schema.columns where table_schema='backup_vault' and table_name='recovery_sets' and column_name="+sqlString(column)+")")==="t";
}
export function registrySql(result,started,finished,objectCount,captureKind,kindColumn,{recipientKeySha256,protectDays,baseManifestSha256}={}){
 const columns=["source_group","capture_started_at","capture_finished_at","manifest_object","manifest_sha256","ciphertext_bytes","chunk_count","storage_objects","verification","verified_at"];
 const values=[sqlString(result.source),sqlString(started),sqlString(finished),sqlString(result.manifestObject),sqlString(result.manifestSha256),result.ciphertextBytes,result.chunkCount,objectCount,"'checksum_verified'","now()"];
 assert(kindColumn||captureKind==="full","Vault registry cannot distinguish database-only sets; apply scripts/backup-vault-registry-kinds.sql first");
 if(kindColumn){columns.push("capture_kind");values.push(sqlString(validateCaptureKind(captureKind)));}
 if(recipientKeySha256!==undefined){assert(/^[a-f0-9]{64}$/.test(recipientKeySha256),"Invalid recipient key fingerprint");columns.push("recipient_key_sha256");values.push(sqlString(recipientKeySha256));}
 if(protectDays!==undefined){assert(Number.isInteger(protectDays)&&protectDays>=1&&protectDays<=90,"Invalid protection period");columns.push("protected_until");values.push(sqlString(finished)+"::timestamptz+interval '"+protectDays+" days'");}
 if(captureKind==="database"){
  assert(/^[a-f0-9]{64}$/.test(baseManifestSha256??""),"Database capture requires an exact full-set manifest");
  columns.push("base_manifest_sha256");values.push(sqlString(baseManifestSha256));
 }
 return "insert into backup_vault.recovery_sets("+columns.join(",")+") values("+values.join(",")+") returning id";
}
function record(connection,result,started,finished,objectCount,captureKind,kindColumn,options){
 const sql=registrySql(result,started,finished,objectCount,captureKind,kindColumn,options);
 const id=psql(connection,sql,false);assert(/^[0-9a-f-]{36}$/.test(id),"Vault register did not return backup identity");
 return id;
}
export function validateScope(scope){assert(scope==="all"||Object.hasOwn(SOURCES,scope),"Choose all, sales, ptg, megaframe or flyer");return scope==="all"?Object.keys(SOURCES):[scope];}
export function validateCaptureKind(kind="full"){assert(CAPTURE_KINDS.includes(kind),"Choose capture kind full or database");return kind;}
export async function run(scope,captureKind="full"){
 const groups=validateScope(scope),kind=validateCaptureKind(captureKind),env=process.env;
 assert(env.BRANCHLINE_BACKUP_ENABLE==="OWNER_APPROVED_PRIVATE_RUNNER","Backup disabled; requires approved private runner");
 assert(env.BRANCHLINE_BACKUP_WORK_DIR&&env.BRANCHLINE_BACKUP_OUTPUT_DIR&&env.BRANCHLINE_BACKUP_PUBLIC_KEY_FILE,"Missing private local paths");
 const work=resolve(env.BRANCHLINE_BACKUP_WORK_DIR),output=resolve(env.BRANCHLINE_BACKUP_OUTPUT_DIR);
 assert(work!==output,"Separate work and encrypted output directories required");
 const key=await readFile(env.BRANCHLINE_BACKUP_PUBLIC_KEY_FILE,"utf8");
 const fingerprint=hash(createPublicKey(key).export({type:"spki",format:"der"}));
 assert(fingerprint===env.BRANCHLINE_BACKUP_PUBLIC_KEY_SHA256,"Unapproved recovery public key");
 const direct=env.BRANCHLINE_BACKUP_DESTINATION==="google-drive";
 assert(!env.BRANCHLINE_BACKUP_DESTINATION||direct,"Unknown backup destination");
 const drive=direct?await import("./backup-vault-drive.mjs"):null;
 const driveContext=direct?{ledgerFile:env.BRANCHLINE_DRIVE_LEDGER,rclone:drive.makeRclone(env),budget:drive.budgetBytes(env)}:null;
 if(direct)assert(driveContext.ledgerFile,"Missing Drive recovery ledger path");
 const vaultConnection=direct?null:checkedDbConnection(env.BRANCHLINE_BACKUP_VAULT_DB_URL,VAULT),vaultKey=direct?null:env.BRANCHLINE_BACKUP_VAULT_STORAGE_KEY;
 if(!direct)storageHeaders(vaultKey,VAULT);
 const sources=groups.map(group=>sourceCredentials(group,env));
 await mkdir(work,{recursive:true,mode:0o700});await mkdir(output,{recursive:true,mode:0o700});
 // One writer on the approved runner; do not operate multiple independent
 // writers or count the conservative per-vault limit as an organization quota.
 const lockPath=join(work,"backup.lock"),lock=await open(lockPath,"wx",0o600);
 const results=[];
 try{
  command("supabase",["--version"]);command("supabase",["db","dump","--help"]);command("psql",["--version"]);command("pg_dump",["--version"]);command("tar",["--version"]);
    const kindColumn=direct||registryHasColumn(vaultConnection,"capture_kind");
    const retentionColumns=direct||registryHasColumn(vaultConnection,"recipient_key_sha256");
    const protectDays=env.BRANCHLINE_BACKUP_PROTECT_DAYS?Number(env.BRANCHLINE_BACKUP_PROTECT_DAYS):undefined;
    assert(protectDays===undefined||(retentionColumns&&kind==="full"),"Protected pre-release sets need a full capture and scripts/backup-vault-retention.sql");
    const registryOptions=retentionColumns?{recipientKeySha256:fingerprint,protectDays}:{};
    // A database-only set must never be registered where it could pass for a
    // complete recovery set with Storage files.
    assert(kind==="full"||kindColumn,"Vault registry cannot distinguish database-only sets; apply scripts/backup-vault-registry-kinds.sql first");
    assert(direct||kind==="full"||registryHasColumn(vaultConnection,"base_manifest_sha256"),"Apply scripts/backup-vault-retention.sql before database captures");
  for(const {group,ref,url,password,storageKey,accessToken} of sources){
   if(!direct)vaultRemaining(vaultConnection);
   const baseline=kind==="database"?await readCaptureBaseline(work,group):null;
   if(kind==="database"){
    assert(validBaseline(baseline)&&baseline.recipientKeySha256===fingerprint&&baseline.objects&&typeof baseline.objects==="object"&&!Array.isArray(baseline.objects),"Database capture requires a current-key full baseline with Storage inventory; capture a full set first");
    if(direct){await drive.assertDriveBaseline({...driveContext,manifestSha256:baseline.manifestSha256,group,fingerprint});}
    else {
    const registered=psql(vaultConnection,"select exists(select 1 from backup_vault.recovery_sets where source_group="+sqlString(group)+
     " and manifest_sha256="+sqlString(baseline.manifestSha256)+" and id::text="+sqlString(baseline.registryId)+
     " and recipient_key_sha256="+sqlString(fingerprint)+" and capture_kind='full' and retired_at is null and verification in ('checksum_verified','restore_verified'))");
    assert(registered==="t","Database capture requires an active, verified full baseline; capture a full set first");
    }
   }
   const temp=await mkdtemp(join(work,"capture-")),payload=join(temp,"payload"),archive=join(temp,"backup.tar.gz");
   try{
    await mkdir(payload,{mode:0o700});const connection={url,password},started=new Date().toISOString(),before=inventory(connection);
    const fingerprintsBefore=tableFingerprints(connection);
    const skipped=kind==="database"?unchangedTablesToSkip(baseline,fingerprintsBefore.tables):[];
    const changed=kind==="database"?changedStorageObjects(baseline,before.objects):null;
    dump(connection,join(payload,"roles.sql"),["--role-only"]);
    dump(connection,join(payload,"schema.sql"));
    dump(connection,join(payload,"data.sql"),["--data-only","--use-copy",...ALWAYS_EXCLUDED_DATA.flatMap(t=>["-x",t]),...skipped.flatMap(t=>["-x",t])]);
    dumpAuthRecords(connection,join(payload,"auth-data.sql"));
    // Managed-schema definitions remain reference-only; auth records are
    // captured separately for a compatible isolated restore.
    command("pg_dump",["--dbname",url,"--schema-only","--schema=auth","--schema=storage","--file",join(payload,"managed-schema-reference.sql")],{readOnly:true,extraEnv:{PGPASSWORD:password}});
    if(psql(connection,"select coalesce(to_regclass('supabase_migrations.schema_migrations')::text,'')")){
     dump(connection,join(payload,"migration-history-schema.sql"),["--schema","supabase_migrations"]);
     dump(connection,join(payload,"migration-history-data.sql"),["--schema","supabase_migrations","--data-only","--use-copy"]);
    }
    const {files:adminFiles,functionSourceBytes}=await captureProjectAdmin({ref,workspace:join(payload,"project-admin"),accessToken});
    const objects=kind==="full"?await downloadObjects(ref,storageKey,before,join(payload,"storage")):changed?await downloadObjects(ref,storageKey,{objects:changed},join(payload,"storage")):[];
    const after=inventory(connection);
    assert(JSON.stringify(after)===JSON.stringify(before),"Storage inventory changed during capture; no complete backup published");
    const fingerprintsAfter=tableFingerprints(connection);
    assert(skipped.every(t=>fingerprintsAfter.tables[t]===fingerprintsBefore.tables[t]),"A skipped unchanged table changed during capture; no backup published");
    const excludedTableData=skipped.map(table=>({table,md5:fingerprintsBefore.tables[table],baseManifestSha256:baseline.manifestSha256,baseRegistryId:baseline.registryId}));
    const skippedTableBytes=skipped.reduce((t,table)=>t+fingerprintsBefore.bytes[table],0);
    const requiredDatabaseFiles=["roles.sql","schema.sql","data.sql","auth-data.sql","managed-schema-reference.sql"];
    for(const name of requiredDatabaseFiles)assert((await stat(join(payload,name))).size>0,"Expected export missing or empty");
    const databaseFiles=[];
    for(const name of (await readdir(payload)).filter(name=>name.endsWith(".sql")).sort()){
     const info=await stat(join(payload,name));
     databaseFiles.push({path:name,bytes:info.size,sha256:await hashFile(join(payload,name))});
    }
    const sourceStorageBytes=before.objects.reduce((sum,o)=>sum+Number(o.size),0);
    assert(Number.isSafeInteger(sourceStorageBytes),"Source Storage size exceeds safe measurement range");
    const databaseExportBytes=databaseFiles.reduce((total,file)=>total+file.bytes,0);
    const storageDownloadBytes=objects.reduce((sum,o)=>sum+Number(o.size),0);
    const storageCapture=kind==="full"?"object bytes":(changed?"objects new or changed since base full set ":"inventory only; restore Storage files from base full set ")+baseline.manifestSha256;
    const payloadCompletedAt=new Date().toISOString();
    await writeFile(join(payload,"capture.json"),JSON.stringify({version:1,captureKind:kind,group,ref,started,payloadCompletedAt,databaseFiles,databaseExportBytes,functionSourceBytes,excludedTableData,tableFingerprints:fingerprintsBefore.tables,fingerprintVersion:FINGERPRINT_VERSION,baseManifestSha256:baseline?.manifestSha256,adminFiles,buckets:before.buckets,objects,storageInventory:kind==="full"?undefined:before.objects,storageCapture,consistency:"database data and auth dumps; storage metadata compared before and after; config and deployed function source pulled from the pinned project; cross-service atomicity not claimed",restorePolicy:"isolated restore only; managed schema reference is not an executable migration",externalRecoveryRequirements:["masked Auth provider and Edge Function secret values from their authorized source","Vault encryption root if used","browser-only unsynced projects"]}),{mode:0o600,flag:"wx"});
    command("tar",["-czf",archive,"-C",payload,"."]);
    const archiveBytes=(await stat(archive)).size;
    const availableBytes=direct?driveContext.budget-drive.driveUsedBytes(driveContext.rclone):vaultRemaining(vaultConnection);
    const conservativeCipherBytes=archiveBytes+Math.ceil(archiveBytes/(32*1024*1024))*16+1024*1024;
    assert(conservativeCipherBytes<=availableBytes,direct?"DRIVE_CAPACITY_GUARD: compressed recovery set exceeds Drive budget":"Compressed recovery set exceeds remaining vault capacity; do not delete prior verified sets");
    const encrypted=await encryptArchive({source:group,archive,output,recipientPublicKey:key});
    const receipt=direct?await drive.publishDirectDriveSet({...driveContext,encrypted,started,captureKind:kind,recipientKeySha256:fingerprint,baseManifestSha256:baseline?.manifestSha256,protectDays}):await uploadVerifiedSet({directory:encrypted.dir,serviceKey:vaultKey,expectedManifestSha256:encrypted.manifestSha256,maxAdditionalBytes:availableBytes});
    const manifestBytes=(await stat(join(encrypted.dir,"manifest.bin"))).size;
    const finished=direct?receipt.finished:new Date().toISOString();
    const registryId=direct?receipt.registryId:record(vaultConnection,receipt,started,finished,objects.length,kind,kindColumn,{...registryOptions,baseManifestSha256:baseline?.manifestSha256});
    const vaultUsed=direct?undefined:vaultUsedBytes(vaultConnection);
        const result={group,captureKind:kind,registryId,started,finished,durationMs:Date.parse(finished)-Date.parse(started),archiveBytes,ciphertextBytes:receipt.ciphertextBytes,vaultBytes:receipt.ciphertextBytes+manifestBytes,sourceStorageBytes,sourceStorageObjects:before.objects.length,storageObjects:objects.length,storageDownloadBytes,databaseExportBytes,functionSourceBytes,excludedStaticTables:skipped.length,skippedTableBytes,baseAgeMs:baseline&&kind==="database"?Date.parse(finished)-Date.parse(baseline.finished):undefined,vaultUsedBytes:vaultUsed,vaultLimitBytes:direct?undefined:MAX_VAULT_BYTES,backupDestination:direct?"google-drive":"supabase-vault",manifestSha256:receipt.manifestSha256,verification:"checksum_verified"};
    if(kind==="full"){
     const stable=Object.fromEntries(Object.entries(fingerprintsBefore.tables).filter(([table,md5])=>fingerprintsAfter.tables[table]===md5));
             const signatures=Object.fromEntries(before.objects.map(o=>[o.bucket+"/"+o.name,objectSignature(o)]));
             await writeFile(join(work,"capture-baseline-"+group+".json"),JSON.stringify({manifestSha256:receipt.manifestSha256,registryId,finished,recipientKeySha256:fingerprint,fingerprintVersion:FINGERPRINT_VERSION,tables:stable,objects:signatures}),{mode:0o600});
    }
    results.push(result);console.log(JSON.stringify(result));
   }finally{await rm(temp,{recursive:true,force:true});}
  }
 }finally{await lock.close();await rm(lockPath,{force:true});}
 return results;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 // Do not await here: the Drive module imports helpers from this module.
 // Let module evaluation finish before the dynamically imported module loads.
 run(process.argv[2],process.argv[3]).catch(e=>{console.error(e instanceof Error?e.message:"Backup failed");process.exitCode=1;});
}
