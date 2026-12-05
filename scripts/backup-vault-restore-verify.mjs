// Compare a local restore against its checksum-verified, decrypted payload. Needs no key.
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {parseLocalTarget,parseStatus} from "./backup-vault-restore-local.mjs";

const assert=(ok,message)=>{if(!ok)throw Error(message);};
const MANAGED_SCHEMAS=new Set(["auth","storage"]);
const ident=value=>value.startsWith('"')?value.slice(1,-1).replace(/""/g,'"'):value;
const IDENT=String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const quote=value=>'"'+value.replace(/"/g,'""')+'"';

// Row order is not part of the backup contract, so fingerprints are order-independent.
export function fingerprintRows(rows){
 const digest=createHash("sha256");
 for(const row of [...rows].sort())digest.update(row+"\n");
 return digest.digest("hex");
}

export function parseCopyBlocks(text,{include=()=>true}={}){
 const tables=new Map(),lines=text.split(/\r?\n/);
 const header=new RegExp(String.raw`^COPY (${IDENT})\.(${IDENT}) \((.*)\) FROM stdin;$`);
 for(let i=0;i<lines.length;i++){
  const match=lines[i].match(header);
  if(!match){assert(!lines[i].startsWith("COPY "),"Unrecognised COPY header in payload");continue;}
  const schema=ident(match[1]),table=ident(match[2]),columns=match[3];
  const rows=[];
  for(i++;i<lines.length&&lines[i]!=="\\.";i++)rows.push(lines[i]);
  assert(i<lines.length,"Unterminated COPY block in payload");
  if(!include(schema,table))continue;
  const key=schema+"."+table;
  assert(!tables.has(key),"Duplicate COPY block in payload: "+key);
  tables.set(key,{schema,table,columns,rows:rows.length,sha256:fingerprintRows(rows)});
 }
 return tables;
}

export function parseSequenceValues(text,{include=()=>true}={}){
 const values=new Map();
 const pattern=new RegExp(String.raw`^SELECT pg_catalog\.setval\('(${IDENT})\.(${IDENT})', (\d+), (true|false)\);$`,"gm");
 for(const match of text.matchAll(pattern)){
  const schema=ident(match[1]),name=ident(match[2]);
  if(include(schema,name))values.set(schema+"."+name,{lastValue:match[3],isCalled:match[4]==="true"});
 }
 return values;
}

export function parseSchemaSafeguards(text){
 const collect=(regex,build)=>new Set([...text.matchAll(regex)].map(build));
 const name=String.raw`(${IDENT})`,qualified=String.raw`(${IDENT})\.(${IDENT})`;
 return {
  tables:collect(new RegExp(String.raw`^CREATE (?:UNLOGGED )?TABLE (?:IF NOT EXISTS )?${qualified} `,"gm"),m=>ident(m[1])+"."+ident(m[2])),
  policies:collect(new RegExp(String.raw`^CREATE POLICY ${name} ON ${qualified}`,"gm"),m=>ident(m[2])+"."+ident(m[3])+":"+ident(m[1])),
  triggers:collect(new RegExp(String.raw`^CREATE (?:OR REPLACE )?(?:CONSTRAINT )?TRIGGER ${name} .*? ON ${qualified}`,"gm"),m=>ident(m[2])+"."+ident(m[3])+":"+ident(m[1])),
  functions:collect(new RegExp(String.raw`^CREATE (?:OR REPLACE )?(?:FUNCTION|PROCEDURE) ${qualified}\(`,"gm"),m=>ident(m[1])+"."+ident(m[2])),
  constraints:collect(new RegExp(String.raw`^ALTER TABLE (?:ONLY )?${qualified}\r?\n\s+ADD CONSTRAINT ${name} `,"gm"),m=>ident(m[1])+"."+ident(m[2])+":"+ident(m[3])),
  indexes:collect(new RegExp(String.raw`^CREATE (?:UNIQUE )?INDEX (?:IF NOT EXISTS )?${name} ON (?:ONLY )?${qualified}`,"gm"),m=>ident(m[2])+"."+ident(m[3])+":"+ident(m[1])),
  rowLevelSecurity:collect(new RegExp(String.raw`^ALTER TABLE ${qualified} ENABLE ROW LEVEL SECURITY;`,"gm"),m=>ident(m[1])+"."+ident(m[2]))
 };
}

const CATALOG_QUERY=schemas=>`with s as (select unnest(array[${schemas.map(x=>"'"+x.replace(/'/g,"''")+"'").join(",")}]::text[]) as nspname)
select json_build_object(
 'tables',(select coalesce(json_agg(n.nspname||'.'||c.relname),'[]') from pg_class c join pg_namespace n on n.oid=c.relnamespace join s using(nspname) where c.relkind in ('r','p')),
 'policies',(select coalesce(json_agg(schemaname||'.'||tablename||':'||policyname),'[]') from pg_policies join s on s.nspname=schemaname),
 'triggers',(select coalesce(json_agg(n.nspname||'.'||c.relname||':'||t.tgname),'[]') from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace join s using(nspname) where not t.tgisinternal),
 'functions',(select coalesce(json_agg(distinct n.nspname||'.'||p.proname),'[]') from pg_proc p join pg_namespace n on n.oid=p.pronamespace join s using(nspname) where not exists(select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')),
 'constraints',(select coalesce(json_agg(n.nspname||'.'||c.relname||':'||k.conname),'[]') from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace n on n.oid=c.relnamespace join s using(nspname)),
 'indexes',(select coalesce(json_agg(schemaname||'.'||tablename||':'||indexname),'[]') from pg_indexes join s on s.nspname=schemaname),
 'rowLevelSecurity',(select coalesce(json_agg(n.nspname||'.'||c.relname),'[]') from pg_class c join pg_namespace n on n.oid=c.relnamespace join s using(nspname) where c.relkind in ('r','p') and c.relrowsecurity)
)::text`;

export function compareSafeguards(expected,actual){
 const result={};
 for(const [kind,names] of Object.entries(expected)){
  const present=new Set(actual[kind]);
  const missing=[...names].filter(name=>!present.has(name)).sort();
  result[kind]={expected:names.size,missing};
 }
 return result;
}

function psql(target,psqlPath,command){
 try{
  return execFileSync(psqlPath,["-X","--no-password","--set","ON_ERROR_STOP=1","--quiet","--tuples-only","--no-align","--command",command,"--dbname",target.dbUrl],{
   env:{...Object.fromEntries(Object.entries(process.env).filter(([n])=>!/^(BRANCHLINE_|PG|SUPABASE_)/i.test(n))),PGPASSWORD:target.password,PGTZ:"UTC",PGDATESTYLE:"ISO, MDY",PGOPTIONS:"-c extra_float_digits=3 -c IntervalStyle=postgres -c bytea_output=hex"},
   encoding:"utf8",stdio:["ignore","pipe","pipe"],maxBuffer:1024*1024*1024,timeout:30*60*1000});
 }catch{throw Error("LOCAL_DATABASE_VERIFY_FAILED");}
}

export async function verifyLocalRestore({payloadDirectory,target,psqlPath,query=command=>psql(target,psqlPath,command)}){
 const [dataSql,authSql,schemaSql,capture]=await Promise.all(["data.sql","auth-data.sql","schema.sql","capture.json"].map(name=>readFile(join(payloadDirectory,name),"utf8")));
 const application=parseCopyBlocks(dataSql,{include:schema=>!MANAGED_SCHEMAS.has(schema)});
 const auth=parseCopyBlocks(authSql,{include:(schema,table)=>schema==="auth"&&table!=="schema_migrations"});
 const expectedTables=new Map([...application,...auth]);
 const tables=[];
 for(const [key,expected] of expectedTables){
  const output=query(`COPY (SELECT ${expected.columns} FROM ${quote(expected.schema)}.${quote(expected.table)}) TO STDOUT`);
  // Windows psql ends rows with CRLF; COPY text format escapes data carriage returns as \r.
  const rows=output.length?output.replace(/\r?\n$/,"").split(/\r?\n/):[];
  const sha256=fingerprintRows(rows);
  tables.push({table:key,expectedRows:expected.rows,restoredRows:rows.length,match:rows.length===expected.rows&&sha256===expected.sha256});
 }
 const sequences=[];
 for(const [key,expected] of parseSequenceValues(dataSql,{include:schema=>!MANAGED_SCHEMAS.has(schema)})){
  const [schema,name]=[key.slice(0,key.indexOf(".")),key.slice(key.indexOf(".")+1)];
  const [lastValue,isCalled]=query(`select last_value::text||'|'||is_called::text from ${quote(schema)}.${quote(name)}`).trim().split("|");
  sequences.push({sequence:key,match:lastValue===expected.lastValue&&(isCalled==="true")===expected.isCalled});
 }
 const declared=parseSchemaSafeguards(schemaSql);
 const schemas=[...new Set([...declared.tables].map(name=>name.slice(0,name.indexOf("."))))].filter(schema=>!MANAGED_SCHEMAS.has(schema)).sort();
 for(const set of Object.values(declared))for(const name of [...set])if(!schemas.includes(name.slice(0,name.indexOf("."))))set.delete(name);
 const safeguards=compareSafeguards(declared,JSON.parse(query(CATALOG_QUERY(schemas)).trim()));
 const parsedCapture=JSON.parse(capture);
 const storage=JSON.parse(query("select json_build_object('buckets',(select count(*) from storage.buckets),'objects',(select count(*) from storage.objects))::text").trim());
 const storageMatch=Number(storage.buckets)===parsedCapture.buckets.length&&Number(storage.objects)===parsedCapture.objects.length;
 const mismatchedTables=tables.filter(row=>!row.match).map(row=>row.table);
 const mismatchedSequences=sequences.filter(row=>!row.match).map(row=>row.sequence);
 const missingSafeguards=Object.values(safeguards).reduce((sum,item)=>sum+item.missing.length,0);
 const pass=mismatchedTables.length===0&&mismatchedSequences.length===0&&missingSafeguards===0&&storageMatch&&expectedTables.size>0;
 return {
  format:"branchline-backup-vault-restore-verification-v1",
  status:pass?"DATABASE_AUTH_STORAGE_MATCH":"RESTORE_MISMATCH",
  databaseRestoreVerified:pass,
  method:"Per table: row count plus SHA-256 over sorted PostgreSQL COPY text rows in the captured column order (UTC, ISO dates); sequences by last_value/is_called; safeguards by name from schema.sql against the restored catalog.",
  schemas,
  summary:{
   applicationTables:application.size,authTables:auth.size,
   rowsCompared:tables.reduce((sum,row)=>sum+row.expectedRows,0),
   authUsers:auth.get("auth.users")?.rows??0,
   mismatchedTables,sequencesCompared:sequences.length,mismatchedSequences,
   safeguards:Object.fromEntries(Object.entries(safeguards).map(([kind,item])=>[kind,{expected:item.expected,missing:item.missing.length}])),
   storage:{expectedBuckets:parsedCapture.buckets.length,restoredBuckets:Number(storage.buckets),expectedObjects:parsedCapture.objects.length,restoredObjects:Number(storage.objects),match:storageMatch}
  },
  notRestoredByDesign:["migration history","Storage object metadata beyond the uploaded files","Edge Functions","project settings and secrets"],
  tables,sequences,missingSafeguards:Object.fromEntries(Object.entries(safeguards).filter(([,item])=>item.missing.length).map(([kind,item])=>[kind,item.missing])),
  verifiedAt:new Date().toISOString()
 };
}

async function main(args){
 assert(args.length===4,"Usage: backup-vault-restore-verify.mjs <restore-output-dir> <supabase-workdir> <supabase.exe> <psql.exe>");
 const [outputDirectory,supabaseWorkdir,supabasePath,psqlPath]=args;
 let status;
 try{status=execFileSync(supabasePath,["status","--workdir",supabaseWorkdir,"--output","json"],{encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:120000});}
 catch{throw Error("LOCAL_SUPABASE_STATUS_FAILED");}
 const target=parseLocalTarget(parseStatus(status));
 const apply=JSON.parse(await readFile(join(outputDirectory,"restore-apply-report.json"),"utf8"));
 assert(apply.localApply==="pass","Local apply has not passed for this output directory");
 const report={source:apply.source,captureId:apply.captureId,manifestSha256:apply.manifestSha256,...await verifyLocalRestore({payloadDirectory:join(outputDirectory,"payload"),target,psqlPath})};
 await writeFile(join(outputDirectory,"restore-verification.json"),JSON.stringify(report,null,2)+"\n",{encoding:"utf8",flag:"wx",mode:0o600});
 console.log(JSON.stringify({status:report.status,source:report.source,...report.summary}));
 if(report.status!=="DATABASE_AUTH_STORAGE_MATCH")process.exitCode=1;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{await main(process.argv.slice(2));}catch(error){console.error(error instanceof Error?error.message:"Restore verification failed");process.exitCode=1;}
}
