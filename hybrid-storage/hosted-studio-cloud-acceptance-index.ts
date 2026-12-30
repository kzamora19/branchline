import pg from 'npm:pg@8.16.3';
import {createHostedStudioCloudAcceptance,STAGE_URL} from './hosted-studio-cloud-acceptance.mjs';

// Default-denied, isolated function. No live-app route or Google credential.
let handler: (request: Request) => Promise<Response> = async()=>Response.json({error:'UNAUTHORIZED'},{status:401,headers:{'Cache-Control':'no-store'}});
try {
  const e=JSON.parse(Deno.env.get('BRANCHLINE_STUDIO_CLOUD_ACCEPTANCE')??'null');
  const url=Deno.env.get('SUPABASE_URL')??'';
  if(url!==STAGE_URL||e?.config?.expectedStagingUrl!==STAGE_URL||e.config.environment!=='staging'||
    !/^[a-f0-9]{64}$/.test(e.dbPassword)||!Number.isSafeInteger(e.config.operator?.expiresAt)||e.config.operator.expiresAt<=Date.now()||e.config.operator.expiresAt>Date.now()+3600000)throw Error('STUDIO_CONFIG_INVALID');
  const pool=new pg.Pool({host:'db.rlfdvmiqkbitetatxkju.supabase.co',port:5432,database:'postgres',user:'branchline_studio_project_runtime_staging',password:e.dbPassword,
    ssl:{rejectUnauthorized:true,...(e.dbCa?{ca:e.dbCa}:{})},max:1,connectionTimeoutMillis:10000,idleTimeoutMillis:3000,statement_timeout:10000,query_timeout:12000});
  pool.on('error',()=>console.warn('STUDIO_ACCEPTANCE_DB_IDLE_ERROR'));
  const sourcePool={async connect(){const c=await pool.connect();try{await c.query('set role branchline_studio_project_source_staging');await c.query('set row_security=on');
    return {query:(sql:string,args?:unknown[])=>c.query(sql,args),release:()=>c.release(true)};
  }catch{c.release(true);throw Error('STUDIO_ACCEPTANCE_DB_ROLE_UNAVAILABLE');}}};
  handler=createHostedStudioCloudAcceptance({runtimeUrl:url,config:e.config,pool:sourcePool,publishableKey:Deno.env.get('SUPABASE_PUBLISHABLE_KEY')??Deno.env.get('SUPABASE_ANON_KEY')});
}catch{ /* remains unavailable until owner-attended setup */ }
Deno.serve(handler);
