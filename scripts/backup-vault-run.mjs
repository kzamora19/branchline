// One-shot backup capture for an owner-controlled encrypted runner.
// NEVER invoke in pull-request CI or with production credentials in a public
// repository. This program has no restore, delete, overwrite or deploy path.
import {execFileSync} from "node:child_process";
import {createPublicKey} from "node:crypto";
import {readFile,writeFile,mkdir,mkdtemp,rm,open,stat} from "node:fs/promises";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {encryptArchive,hash} from "./backup-vault-crypto.mjs";
import {uploadVerifiedSet} from "./backup-vault-transport.mjs";
export const SOURCES=Object.freeze({sales:"psoopubvdpwztzkdyifa",ptg:"agknxlowackphvwyvxge",megaframe:"vmyoxoiygfcecgkbavgg",flyer:"tzklsscoiwnmeantcefw"});
const VAULT="ebzyhdmramgrinmoimna";
const MAX_VAULT_BYTES=700000000;
const MAX_OBJECT_BYTES=50*1024*1024;
const assert=(ok,message)=>{if(!ok)throw Error(message);};
const childEnv=()=>Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith("BRANCHLINE_BACKUP_")&&!name.startsWith("BRANCHLINE_SOURCE_")&&!/^PG/.test(name)));
export function checkedDbUrl(value,ref){
 let u;try{u=new URL(value);}catch{throw Error("Invalid database connection URL");}
 assert(["postgres:","postgresql:"].includes(u.protocol)&&u.pathname==="/postgres"&&u.port==="5432"&&u.password&&!u.hash,"Use direct or session-pooler PostgreSQL connection on port 5432");
 const user=decodeURIComponent(u.username);
 const direct=u.hostname==="db."+ref+".supabase.co"&&user==="postgres";
 const pooler=/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(u.hostname)&&user==="postgres."+ref;
 assert(direct||pooler,"Database connection does not match pinned project");
 const params=[...u.searchParams.entries()];
 assert(params.every(([k,v])=>k==="sslmode"&&["require","verify-ca","verify-full"].includes(v))&&params.length<=1,"Unexpected database connection parameter");
 if(!u.searchParams.has("sslmode"))u.searchParams.set("sslmode","require");
 return u.href;
}
function storageHeaders(key,ref){
 assert(typeof key==="string"&&key.length>30,"Missing storage service credential");
 if(key.startsWith("sb_secret_"))return {apikey:key};
 let payload;
 try{const parts=key.split(".");assert(parts.length===3,"Invalid credential");payload=JSON.parse(Buffer.from(parts[1],"base64url").toString("utf8"));}catch{throw Error("Invalid storage service credential");}
 assert(payload.role==="service_role"&&payload.ref===ref,"Storage credential is not scoped to pinned project");
 return {apikey:key,authorization:"Bearer "+key};
}
function command(program,args,{readOnly=false,timeout=20*60*1000}={}){
 const env=childEnv();if(readOnly)env.PGOPTIONS="-c default_transaction_read_only=on";
 try{return execFileSync(program,args,{env,encoding:"utf8",stdio:["ignore","pipe","pipe"],maxBuffer:16*1024*1024,timeout});}
 catch{throw Error(program+" failed; inspect only sanitized diagnostics in the private runner");}
}
function psql(url,sql,readOnly=true){
 return command("psql",["-X","-qAt","--no-password","--set","ON_ERROR_STOP=1","--dbname",url,"--command",sql],{readOnly}).trim();
}
const inventorySQL="select jsonb_build_object('buckets',(select coalesce(jsonb_agg(to_jsonb(b) order by b.id),'[]'::jsonb) from storage.buckets b),'objects',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'bucket',bucket_id,'name',name,'size',metadata->>'size','version',to_jsonb(o)->>'version','updated_at',updated_at) order by bucket_id,name,id),'[]'::jsonb) from storage.objects o))";
function inventory(url){
 const inv=JSON.parse(psql(url,inventorySQL));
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
function dump(url,path,extra=[]){
 command("supabase",["db","dump","--db-url",url,"-f",path,...extra],{readOnly:true});
}
const sqlString=x=>"'"+String(x).replaceAll("'","''")+"'";
function vaultRemaining(url){
 const q=JSON.parse(psql(url,"select jsonb_build_object('bucket_private',coalesce((select not public from storage.buckets where id='branchline-recovery'),false),'size',coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint else 0 end),0),'unknown',count(*) filter(where metadata->>'size' is null or metadata->>'size' !~ '^[0-9]+$')) from storage.objects"));
 assert(q.bucket_private&&Number(q.unknown)===0,"Vault storage security or capacity cannot be verified");
 const remaining=MAX_VAULT_BYTES-Number(q.size);
 assert(Number.isSafeInteger(remaining)&&remaining>0,"Vault capacity guard reached; preserve last verified copies and review retention");
 return remaining;
}
function record(url,result,started,finished,objectCount){
 const sql="insert into backup_vault.recovery_sets(source_group,capture_started_at,capture_finished_at,manifest_object,manifest_sha256,ciphertext_bytes,chunk_count,storage_objects,verification,verified_at) values("+[sqlString(result.source),sqlString(started),sqlString(finished),sqlString(result.manifestObject),sqlString(result.manifestSha256),result.ciphertextBytes,result.chunkCount,objectCount,"'checksum_verified'","now()"].join(",")+") returning id";
 const id=psql(url,sql,false);assert(/^[0-9a-f-]{36}$/.test(id),"Vault register did not return backup identity");
 return id;
}
export function validateScope(scope){assert(scope==="all"||Object.hasOwn(SOURCES,scope),"Choose all, sales, ptg, megaframe or flyer");return scope==="all"?Object.keys(SOURCES):[scope];}
export async function run(scope){
 const groups=validateScope(scope),env=process.env;
 assert(env.BRANCHLINE_BACKUP_ENABLE==="OWNER_APPROVED_PRIVATE_RUNNER","Backup disabled; requires approved private runner");
 assert(env.BRANCHLINE_BACKUP_WORK_DIR&&env.BRANCHLINE_BACKUP_OUTPUT_DIR&&env.BRANCHLINE_BACKUP_PUBLIC_KEY_FILE,"Missing private local paths");
 const work=resolve(env.BRANCHLINE_BACKUP_WORK_DIR),output=resolve(env.BRANCHLINE_BACKUP_OUTPUT_DIR);
 assert(work!==output,"Separate work and encrypted output directories required");
 const key=await readFile(env.BRANCHLINE_BACKUP_PUBLIC_KEY_FILE,"utf8");
 const fingerprint=hash(createPublicKey(key).export({type:"spki",format:"der"}));
 assert(fingerprint===env.BRANCHLINE_BACKUP_PUBLIC_KEY_SHA256,"Unapproved recovery public key");
 const vaultUrl=checkedDbUrl(env.BRANCHLINE_BACKUP_VAULT_DB_URL,VAULT),vaultKey=env.BRANCHLINE_BACKUP_VAULT_STORAGE_KEY;
 storageHeaders(vaultKey,VAULT);
 const sources=groups.map(group=>{
  const prefix="BRANCHLINE_SOURCE_"+group.toUpperCase()+"_",ref=SOURCES[group];
  const url=checkedDbUrl(env[prefix+"DB_URL"],ref),storageKey=env[prefix+"STORAGE_KEY"];
  storageHeaders(storageKey,ref);return {group,ref,url,storageKey};
 });
 await mkdir(work,{recursive:true,mode:0o700});await mkdir(output,{recursive:true,mode:0o700});
 // One writer on the approved runner; do not operate multiple independent
 // writers or count the conservative per-vault limit as an organization quota.
 const lockPath=join(work,"backup.lock"),lock=await open(lockPath,"wx",0o600);
 const results=[];
 try{
  command("supabase",["--version"]);command("supabase",["db","dump","--help"]);command("psql",["--version"]);command("pg_dump",["--version"]);command("tar",["--version"]);
  for(const {group,ref,url,storageKey} of sources){
   vaultRemaining(vaultUrl);
   const temp=await mkdtemp(join(work,"capture-")),payload=join(temp,"payload"),archive=join(temp,"backup.tar.gz");
   try{
    await mkdir(payload,{mode:0o700});const started=new Date().toISOString(),before=inventory(url);
    dump(url,join(payload,"roles.sql"),["--role-only"]);
    dump(url,join(payload,"schema.sql"));
    dump(url,join(payload,"data.sql"),["--data-only","--use-copy","-x","storage.buckets_vectors","-x","storage.vector_indexes"]);
    // Reference only: managed-schema custom policies and triggers require
    // a reviewed diff, not wholesale re-creation during a hosted restore.
    command("pg_dump",["--dbname",url,"--schema-only","--schema=auth","--schema=storage","--file",join(payload,"managed-schema-reference.sql")],{readOnly:true});
    if(psql(url,"select coalesce(to_regclass('supabase_migrations.schema_migrations')::text,'')")){
     dump(url,join(payload,"migration-history-schema.sql"),["--schema","supabase_migrations"]);
     dump(url,join(payload,"migration-history-data.sql"),["--schema","supabase_migrations","--data-only","--use-copy"]);
    }
    const objects=await downloadObjects(ref,storageKey,before,join(payload,"storage"));
    const after=inventory(url);
    assert(JSON.stringify(after)===JSON.stringify(before),"Storage inventory changed during capture; no complete backup published");
    const finished=new Date().toISOString();
    await writeFile(join(payload,"capture.json"),JSON.stringify({version:1,group,ref,started,finished,buckets:before.buckets,objects,consistency:"database data dump snapshot; storage metadata compared before and after; cross-service atomicity not claimed",restorePolicy:"isolated restore only; managed schema reference is not an executable migration",externalRecoveryRequirements:["Edge Function deployed code and configuration","Auth settings and credentials","Vault encryption root if used","Browser-only unsynced projects"]}),{mode:0o600,flag:"wx"});
    for(const name of ["roles.sql","schema.sql","data.sql","managed-schema-reference.sql"])assert((await stat(join(payload,name))).size>0,"Expected export missing or empty");
    command("tar",["-czf",archive,"-C",payload,"."]);
    const encrypted=await encryptArchive({source:group,archive,output,recipientPublicKey:key});
    const receipt=await uploadVerifiedSet({directory:encrypted.dir,serviceKey:vaultKey,expectedManifestSha256:encrypted.manifestSha256,maxAdditionalBytes:vaultRemaining(vaultUrl)});
    const registryId=record(vaultUrl,receipt,started,finished,objects.length);
    const result={group,registryId,manifestSha256:receipt.manifestSha256,ciphertextBytes:receipt.ciphertextBytes,storageObjects:objects.length,verification:"checksum_verified"};
    results.push(result);console.log(JSON.stringify(result));
   }finally{await rm(temp,{recursive:true,force:true});}
  }
 }finally{await lock.close();await rm(lockPath,{force:true});}
 return results;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{await run(process.argv[2]);}catch(e){console.error(e instanceof Error?e.message:"Backup failed");process.exitCode=1;}
}
