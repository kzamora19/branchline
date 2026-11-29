import {createClient} from "npm:@supabase/supabase-js@2.89.0";
// Server-to-server ticket install. Not a browser API. Both the bridge secret
// and the Sales JWT are checked; only this Sales project has its service key.
const url=Deno.env.get("SUPABASE_URL")??"";
const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
const publicKey=Deno.env.get("SUPABASE_ANON_KEY")??"";
const bridgeSecret=Deno.env.get("CENTRAL_PROMOTION_TICKET_BRIDGE_SECRET")??"";
function reply(status:number,value:unknown){return new Response(JSON.stringify(value),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});}
async function secretMatches(value:string){
 if(bridgeSecret.length<32||value.length>512||!value)return false;
 const digest=(s:string)=>crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));
 const [a,b]=await Promise.all([digest(value),digest(bridgeSecret)]);
 const x=new Uint8Array(a),y=new Uint8Array(b);let diff=0;
 for(let i=0;i<x.length;i++)diff|=x[i]^y[i];return diff===0;
}
Deno.serve(async(req)=>{
 try{
  if(req.method!=="POST")return reply(405,{ok:false,message:"Method not allowed"});
  if(Deno.env.get("ENABLE_CENTRAL_PROMOTION_TICKETS")!=="true"||!url||!serviceKey||!publicKey)
   return reply(503,{ok:false,message:"Central promotion tickets disabled"});
  if(!await secretMatches(req.headers.get("x-central-promotion-bridge")??""))
   return reply(403,{ok:false,message:"Trusted bridge required"});
  const auth=req.headers.get("authorization")??"";
  if(!auth.startsWith("Bearer "))return reply(401,{ok:false,message:"Sales session required"});
  const sales=createClient(url,publicKey,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{headers:{Authorization:auth}}});
  const {data:user,error:userError}=await sales.auth.getUser(auth.slice(7));
  if(userError||!user.user)return reply(401,{ok:false,message:"Invalid sales session"});
  const body=await req.json();
  const a=body.authorization;
  if(!a||typeof body.branchId!=="string"||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(body.branchId)||a.actor_id!==user.user.id)
   return reply(400,{ok:false,message:"Authorization identity mismatch"});
  const {data:allowed,error:accessError}=await sales.rpc("can_access_branch",{p_branch_id:body.branchId});
  if(accessError||allowed!==true)return reply(403,{ok:false,message:"Branch access denied"});
  const service=createClient(url,serviceKey,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
  const {data,error}=await service.rpc("central_promotion_install_ticket",{p_branch:body.branchId,p_authorization:a});
  if(error||!data)return reply(409,{ok:false,message:"Ticket unavailable. Verify the manager-reviewed catalog match."});
  return reply(200,{ok:true,ticket:data});
 }catch{return reply(503,{ok:false,message:"Ticket outcome unavailable. Verify the original request before retrying."});}
});
