import {createHostedStagingProbe} from './hosted-staging-probe.mjs';

// Only deploy to the isolated integration-staging project. No credentials or
// locators in source; the dedicated secret sink is provisioned out of band.
let handler: (request: Request) => Promise<Response>;
try {
  const envelope=JSON.parse(Deno.env.get('BRANCHLINE_HYBRID_STAGING_PROBE')??'null');
  handler=createHostedStagingProbe({runtimeUrl:Deno.env.get('SUPABASE_URL'),expectedStagingUrl:envelope?.expectedStagingUrl,credential:envelope?.credential,config:envelope?.config,operator:envelope?.operator});
} catch {
  handler=async()=>Response.json({error:'UNAUTHORIZED'},{status:401,headers:{'Cache-Control':'no-store'}});
}
Deno.serve(handler);
