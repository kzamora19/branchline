import pg from 'npm:pg@8.16.3';
import {createHostedStagingAcceptance} from './hosted-staging-acceptance.mjs';
import {createDriveProvider} from './drive-provider.mjs';
import {createOperationalTokenProvider,OPERATIONAL_SCOPE} from './google-oauth-provider.mjs';

// Only the isolated staging Edge Function receives this short-lived secret.
// A disabled function never connects to the DB or Drive.
let handler: (request: Request) => Promise<Response> = async()=>Response.json({error:'UNAUTHORIZED'},{status:401,headers:{'Cache-Control':'no-store'}});
try {
  const e=JSON.parse(Deno.env.get('BRANCHLINE_HYBRID_STAGING_ACCEPTANCE')??'null');
  const url=Deno.env.get('SUPABASE_URL')??'';
  const ref=/^https:\/\/([a-z0-9]{20})\.supabase\.co$/.exec(url)?.[1];
  if(!ref||e?.config?.expectedStagingUrl!==url||e.config.environment!=='staging'||e.config.operator?.expiresAt<=Date.now()||e.config.operator?.expiresAt>Date.now()+3600000||
    !/^[a-f0-9]{64}$/.test(e.dbPassword)||e.credential?.enrolledScope!==OPERATIONAL_SCOPE||e.credential.expectedEmail!==e.expectedEmail||
    !Array.isArray(e.config.scopeFolders)||e.config.scopeFolders.length!==3)throw Error('STAGING_CONFIG_INVALID');
  // Use only the exact staging project direct host. TLS certificate verification
  // is never disabled; optional CA must be the project cert obtained by owner.
  const pool=new pg.Pool({host:`db.${ref}.supabase.co`,port:5432,database:'postgres',user:'branchline_storage_runtime_staging',password:e.dbPassword,
    ssl:{rejectUnauthorized:true,...(e.dbCa?{ca:e.dbCa}:{})},max:1,connectionTimeoutMillis:10000,idleTimeoutMillis:3000,statement_timeout:10000,query_timeout:12000});
  // A pool idle error is categorical; never log provider details or credentials.
  pool.on('error',()=>console.warn('STAGING_RUNTIME_DB_IDLE_ERROR'));
  const token=createOperationalTokenProvider(e.credential);
  const drive=createDriveProvider({getAccessToken:token.getAccessToken,ownerPermissionId:e.credential.ownerPermissionId,operationalRootId:e.rootId,
    pinnedMyDriveRootId:e.myDriveRootId,scopeFolderIds:e.config.scopeFolders.map((s:{folderId:string})=>s.folderId),backupFolderIds:e.protectedRoots});
  handler=createHostedStagingAcceptance({runtimeUrl:url,config:e.config,pool,drive,publishableKey:Deno.env.get('SUPABASE_PUBLISHABLE_KEY')??Deno.env.get('SUPABASE_ANON_KEY')});
}catch{ /* Disabled unless every configuration condition is met. */ }
Deno.serve(handler);
