// Reuse the owner's existing pinned, encrypted private-runner connections.
// No keys go into the browser or GitHub. Preview by default. An unattended
// run is explicitly enabled by the owner and must pass the Backup Vault gate.
import {execFileSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {SOURCES,checkedDbConnection,childEnvironment,commandFailure} from "./backup-vault-run.mjs";

const VAULT="ebzyhdmramgrinmoimna";
const assert=(ok,message)=>{if(!ok)throw Error(message);};
const sqlString=value=>"'"+String(value).replaceAll("'","''")+"'";
const uuid=value=>typeof value==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const hash=value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
const missing=value=>["","UNCLASSIFIED","UNKNOWN","N/A"].includes(String(value??"").trim().toUpperCase());
const invalidCategory=value=>missing(value)||["BUNDLE","BUY1 GET1","OTHERS","FREE"].includes(value);
const invalidBrand=value=>missing(value)||["LA","AMERICAN","FISHER","G"].includes(value);
export function chooseEvidence(rows,codes){
 const requested=new Set(codes),seen=new Set(),out=[];
 for(const row of rows){
  assert(requested.has(row.barcode)&&!seen.has(row.barcode),"Unexpected source barcode or repeated evidence");
  seen.add(row.barcode);
  const brands=row.brands??[],categories=row.categories??[],subs=row.subcategories??[];
  assert([brands,categories,subs].every(a=>Array.isArray(a)&&a.every(v=>typeof v==="string"&&v.length<=200)),"Invalid classification source");
  if(brands.length!==1||categories.length!==1||invalidBrand(brands[0])||invalidCategory(categories[0]))continue;
  const master=Number(row.master_rows),memo=Number(row.memo_rows);
  assert(Number.isSafeInteger(master)&&master>=0&&Number.isSafeInteger(memo)&&memo>=0,"Invalid evidence count");
  if(!master&&!memo)continue;
  out.push({barcode:row.barcode,brand:brands[0],category:categories[0],sub_category:subs.length===1&&!missing(subs[0])?subs[0]:null,master_rows:master,memo_rows:memo});
 }
 return out.sort((a,b)=>a.barcode.localeCompare(b.barcode));
}
export function evidenceQuery(codes){
 assert(Array.isArray(codes)&&codes.length>0&&codes.length<=20000&&codes.every(c=>typeof c==="string"&&c.length>=1&&c.length<=100&&!/[\x00-\x1f]/.test(c)),"Invalid requested barcode scope");
 const list=codes.map(sqlString).join(",");
 return `with requested as (select distinct code barcode from unnest(array[${list}]::text[]) code),
 variants as (
   select barcode,barcode variant from requested
   union
   select barcode,lpad(coalesce(nullif(ltrim(barcode,'0'),''),'0'),width,'0')
   from requested cross join generate_series(1,8) width
   where barcode ~ '^[0-9]{1,8}$' and width>=length(coalesce(nullif(ltrim(barcode,'0'),''),'0'))
 ),
 p as (
   select v.barcode,upper(trim(pm.brand)) brand,upper(trim(pm.category)) category,upper(trim(pm.sub_category)) subcategory
   from variants v join public.product_master pm on pm.barcode=v.variant
 ),
 eligible_m as (
   select v.barcode,upper(trim(mp.brand)) brand,upper(trim(mp.category)) category,
     dense_rank() over(partition by v.barcode order by public.ptg_period_start(m.period) desc) as effective_rank
   from variants v join public.memo_products mp on mp.barcode=v.variant
   join public.price_memos m on m.id=mp.memo_id
   left join public.ptg_memo_campaigns c on c.memo_number=m.memo_id
   where m.branch_id is null and m.memo_type in ('MEMO_LIST','KIOSK_MEMO_LIST')
     and c.campaign is distinct from 'SUBDEALER' and m.memo_id !~* '^(SUB(CON-|D?20[0-9]{2}-)|PDF-)'
     and coalesce(m.source_file,'') ~* '[.](xlsx|xlsm|xls|csv)$'
     and public.ptg_period_start(m.period)<=(current_timestamp at time zone 'Asia/Manila')::date
     and public.ptg_period_end(m.period)>=public.ptg_period_start(m.period)
     and coalesce(upper(trim(mp.brand)),'') not in ('','UNCLASSIFIED','UNKNOWN','N/A')
     and coalesce(upper(trim(mp.category)),'') not in ('','UNCLASSIFIED','UNKNOWN','N/A')
 ),
 m as (select barcode,brand,category from eligible_m where effective_rank=1),
 a as (
   select barcode,brand,category,subcategory,'master' source from p
   union all select barcode,brand,category,null,'memo' from m
 ),
 grouped as (
   select barcode,array_agg(distinct brand order by brand) filter(where brand not in ('','UNCLASSIFIED','UNKNOWN','N/A')) brands,
     array_agg(distinct category order by category) filter(where category not in ('','UNCLASSIFIED','UNKNOWN','N/A')) categories,
     array_agg(distinct subcategory order by subcategory) filter(where subcategory not in ('','UNCLASSIFIED','UNKNOWN','N/A')
        and coalesce(brand,'') not in ('','UNCLASSIFIED','UNKNOWN','N/A') and coalesce(category,'') not in ('','UNCLASSIFIED','UNKNOWN','N/A')) subcategories,
     count(*) filter(where source='master' and brand not in ('','UNCLASSIFIED','UNKNOWN','N/A') and category not in ('','UNCLASSIFIED','UNKNOWN','N/A')) master_rows,
     count(*) filter(where source='memo') memo_rows
   from a group by barcode
 )
 select coalesce(jsonb_agg(to_jsonb(g) order by barcode),'[]'::jsonb) from grouped g;`;

}
function readJson(connection,sql,{readOnly=true}={}){
 const env=childEnvironment();env.PGPASSWORD=connection.password;
 env.PGOPTIONS="-c statement_timeout=60000 -c lock_timeout=5000 -c standard_conforming_strings=on"+(readOnly?" -c default_transaction_read_only=on":"");
 const args=["-X","-qAt","--no-password","--set","ON_ERROR_STOP=1","--dbname",connection.url];
 let output;
 try{output=execFileSync("psql",args,{env,input:sql,encoding:"utf8",stdio:["pipe","pipe","pipe"],timeout:90000,maxBuffer:16*1024*1024}).trim();}
 catch(e){throw Error(commandFailure("psql",args,e));}
 return JSON.parse(output);
}
export async function syncClassification({apply=false,env=process.env,read=readJson}={}){
 const sales=checkedDbConnection(env.BRANCHLINE_SOURCE_SALES_DB_URL,SOURCES.sales);
 const ptg=checkedDbConnection(env.BRANCHLINE_SOURCE_PTG_DB_URL,SOURCES.ptg);
 if(apply){
  assert(env.BRANCHLINE_CLASSIFICATION_SYNC_ENABLE==="OWNER_APPROVED_PRIVATE_RUNNER","Classification writes are disabled");
  const vault=checkedDbConnection(env.BRANCHLINE_BACKUP_VAULT_DB_URL,VAULT);
  const health=read(vault,`select coalesce((select jsonb_build_object('ok',status='VERIFIED_WITHIN_POLICY' and last_full_checksum_verified_capture>=now()-interval '7 days' and last_restore_verified_at>=now()-interval '30 days') from backup_vault.recovery_health where source_group='sales'),'{"ok":false}'::jsonb);`);
  assert(health.ok===true,"Sales recovery verification gate failed");
  const protectedWriter=read(sales,`select jsonb_build_object('ok',
   exists(select 1 from pg_proc where oid=to_regprocedure('branchline_private.apply_catalog_classification_repair(uuid,jsonb,integer,text)')
     and strpos(prosrc,'branchline_private.catalog_preservation_enter()')>0
     and strpos(prosrc,'branchline_private.catalog_preservation_exit(')>0)
   and to_regclass('branchline_private.catalog_preservation_scope') is not null
   and not has_table_privilege('authenticated','branchline_private.catalog_preservation_scope','INSERT')
   and not has_function_privilege('authenticated','branchline_private.catalog_preservation_enter()','EXECUTE')
   and exists(select 1 from pg_proc where oid=to_regprocedure('public.inventory_products_sync_statement()')
     and strpos(prosrc,'branchline_private.catalog_preservation_scope')>0));`);
  assert(protectedWriter.ok===true,"Protected catalog writer is not installed; release the reviewed history-preserving SQL before repair.");
 }
 const scope=read(sales,`select coalesce(jsonb_agg(to_jsonb(s)),'[]'::jsonb) from (select dealer_id,array_agg(distinct barcode order by barcode) codes from public.products where coalesce(upper(trim(brand)),'') in ('','UNCLASSIFIED') or coalesce(upper(trim(category)),'') in ('','UNCLASSIFIED') or coalesce(upper(trim(sub_category)),'') in ('','UNCLASSIFIED') group by dealer_id) s;`);
 assert(Array.isArray(scope)&&scope.length<=1,"Unexpected dealer scope; owner review required");
 if(!scope.length)return {status:"NO_MISSING_CLASSIFICATIONS",corrected_records:0};
 const {dealer_id,codes}=scope[0];
 assert(uuid(dealer_id)&&Array.isArray(codes),"Invalid Sales catalog scope");
 if(!codes.length)return {status:"NO_MISSING_CLASSIFICATIONS",corrected_records:0};
 const evidence=chooseEvidence(read(ptg,evidenceQuery(codes)),codes);
 if(!evidence.length)return {status:"NO_TRUSTED_EVIDENCE",missing_barcodes:codes.length,corrected_records:0};
 let input=sqlString(JSON.stringify(evidence))+"::jsonb";
 const dealer=sqlString(dealer_id)+"::uuid";
 const review=payload=>read(sales,`with plan as materialized (select * from branchline_private.catalog_classification_plan(${dealer},${payload})) select jsonb_build_object('records',count(*),'barcodes',count(distinct barcode),'hash',encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(p) order by barcode,product_id),'[]'::jsonb)::text,'UTF8')),'hex')) from plan p;`);
 const verifyPlan=plan=>assert(Number.isSafeInteger(plan.records)&&plan.records>=0&&Number.isSafeInteger(plan.barcodes)&&plan.barcodes>=0&&hash(plan.hash),"Invalid reviewed database plan");
 let plan=review(input);verifyPlan(plan);
 const summary={missing_barcodes:codes.length,evidence_barcodes:evidence.length,eligible_barcodes:plan.barcodes,eligible_records:plan.records};
 if(!apply||!plan.records)return {...summary,status:apply?"NO_SAFE_CHANGES":"PREVIEW",corrected_records:0};
 const limit=Number(env.BRANCHLINE_CLASSIFICATION_SYNC_MAX_ROWS??500);
 assert(Number.isSafeInteger(limit)&&limit>=1&&limit<=2000,"Invalid unattended batch limit");
 if(plan.records>limit){
  // Keep all branch copies of a barcode together and never relax the row cap.
  const chosen=read(sales,`with plan as materialized (select * from branchline_private.catalog_classification_plan(${dealer},${input})), counts as (select barcode,count(*) n from plan group by barcode), bounded as (select barcode,sum(n) over(order by barcode) running from counts where n<=${limit}) select coalesce(jsonb_agg(barcode order by barcode),'[]'::jsonb) from bounded where running<=${limit};`);
  assert(Array.isArray(chosen)&&chosen.length>0,"No safe whole-barcode batch within the unattended batch limit; owner review required");
  const selected=new Set(chosen);
  assert(selected.size===chosen.length&&chosen.every(code=>evidence.some(row=>row.barcode===code)),"Invalid bounded classification scope");
  input=sqlString(JSON.stringify(evidence.filter(row=>selected.has(row.barcode))))+"::jsonb";
  plan=review(input);verifyPlan(plan);
  assert(plan.records>0&&plan.records<=limit,"Catalog changed since bounded preview; review again");
 }
 const result=read(sales,`select branchline_private.apply_catalog_classification_repair(${dealer},${input},${plan.records},${sqlString(plan.hash)});`,{readOnly:false});
 assert(uuid(result.batch_id)&&result.corrected_records===plan.records&&result.plan_sha256===plan.hash,"Correction outcome uncertain; verify audit before retrying");
 return {...summary,status:"APPLIED",corrected_records:result.corrected_records,remaining_preview_records:summary.eligible_records-result.corrected_records,batch_id:result.batch_id};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const args=process.argv.slice(2);
  assert(args.length===0||args.length===1&&["--preview","--apply"].includes(args[0]),"Use --preview or --apply");
  console.log(JSON.stringify(await syncClassification({apply:args[0]==="--apply"})));
 }catch(e){console.error(e instanceof Error?e.message:"Classification synchronization failed");process.exitCode=1;}
}
