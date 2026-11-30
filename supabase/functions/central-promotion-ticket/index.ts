import {createClient} from "npm:@supabase/supabase-js@2.89.0";
// Sales-side trusted receipt pull. A browser can request a ticket identifier,
// but cannot supply the authorization, price or source snapshot to install.
const url=Deno.env.get("SUPABASE_URL")??"";
const serviceKey=Deno.env.get("SUPABASE_SECRET_KEY")??Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
const publicKey=Deno.env.get("SUPABASE_PUBLISHABLE_KEY")??Deno.env.get("SUPABASE_ANON_KEY")??"";
const production=url.replace(/\/$/,"")==="https://psoopubvdpwztzkdyifa.supabase.co";
const ptgUrl=Deno.env.get("CENTRAL_PROMOTION_PTG_URL")??(production?"https://agknxlowackphvwyvxge.supabase.co":"");
const ptgKey=Deno.env.get("CENTRAL_PROMOTION_PTG_PUBLISHABLE_KEY")??(production?"sb_publishable_kv2q3dnNQt4ij0mgkOLbQQ_S2MO9FvG":"");
const origins=new Set(["https://kzamora19.github.io"]);
function reply(origin:string,status:number,value:unknown){return new Response(JSON.stringify(value),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store","Access-Control-Allow-Origin":origin,"Vary":"Origin"}});}
const uuid=(value:unknown)=>typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
Deno.serve(async(req)=>{
 const origin=req.headers.get("origin")??"";
 if(!origins.has(origin))return new Response(null,{status:403});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:{"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Headers":"authorization, apikey, x-client-info, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin"}});
 try{
  if(req.method!=="POST")return reply(origin,405,{ok:false,message:"Method not allowed"});
  if(!url||!serviceKey||!publicKey||!ptgUrl||!ptgKey)return reply(origin,503,{ok:false,message:"Central promotion tickets not configured"});
  const service=createClient(url,serviceKey,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
  const {data:enabled,error:gateError}=await service.rpc("central_promotion_ticket_enabled");
  if(gateError||enabled!==true)return reply(origin,503,{ok:false,message:"Central promotion tickets disabled"});
  const auth=req.headers.get("authorization")??"";
  if(!auth.startsWith("Bearer "))return reply(origin,401,{ok:false,message:"Sales session required"});
  const sales=createClient(url,publicKey,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{headers:{Authorization:auth}}});
  const {data:user,error:userError}=await sales.auth.getUser(auth.slice(7));
  if(userError||!user.user)return reply(origin,401,{ok:false,message:"Invalid sales session"});
  const body=await req.json();
  if(body.action!=="sales-registry-authorize"||body.paymentProfile!=="card_straight_tag_this_v1"||String(body.paymentMode).trim().toLowerCase()!=="credit card"||!uuid(body.branchId)||!uuid(body.ticketId)||!uuid(body.offerId)||typeof body.barcode!=="string"||!body.barcode.trim()||body.barcode.length>80||typeof body.soldOn!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(body.soldOn))
   return reply(origin,400,{ok:false,message:"Valid branch, offer, ticket and sale date required"});
  const {data:profile,error:profileError}=await sales.from("profiles").select("id,dealer_id,branch_id,role,active").eq("id",user.user.id).maybeSingle();
  if(profileError||!profile?.active||!["ps", "ae"].includes(profile.role)||profile.branch_id!==body.branchId)
   return reply(origin,403,{ok:false,message:"Active assigned product specialist required"});
  const {data:allowed,error:accessError}=await sales.rpc("can_access_branch",{p_branch_id:body.branchId});
  if(accessError||allowed!==true)return reply(origin,403,{ok:false,message:"Branch access denied"});
  const {data:branch,error:branchError}=await sales.from("branches").select("code,dealer_id").eq("id",body.branchId).eq("dealer_id",profile.dealer_id).maybeSingle();
  if(branchError||!branch?.code)return reply(origin,403,{ok:false,message:"Canonical branch mapping unavailable"});
  const target=new URL(ptgUrl);
  if(target.protocol!=="https:"||!/^[a-z0-9]{20}\.supabase\.co$/.test(target.hostname)||target.username||target.password||target.port||target.pathname!=="/"||target.search||target.hash||(production&&target.hostname!=="agknxlowackphvwyvxge.supabase.co"))
   return reply(origin,503,{ok:false,message:"Trusted PTG endpoint unavailable"});
  const response=await fetch(new URL("/functions/v1/ptg-products",target),{
   method:"POST",headers:{"Content-Type":"application/json",apikey:ptgKey,Authorization:auth,Origin:"https://kzamora19.github.io"},
   body:JSON.stringify({action:"sales-registry-authorize",branchId:body.branchId,barcode:body.barcode,offerId:body.offerId,ticketId:body.ticketId,soldOn:body.soldOn,paymentMode:body.paymentMode,paymentProfile:body.paymentProfile}),
   redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000)
  });
  const receipt=await response.json(),a=receipt.authorization;
  if(!response.ok||receipt.ok!==true||!a||a.ticket_id!==body.ticketId||a.actor_id!==user.user.id||a.branch_code!==branch.code||a.sold_on!==body.soldOn||a.candidate?.offer_id!==body.offerId||a.candidate?.barcode!==body.barcode||a.candidate?.payment_mode!=="Credit Card"||a.candidate?.payment_profile!==body.paymentProfile)
   return reply(origin,response.status===409?409:503,{ok:false,message:"Central authorization not confirmed. Verify or retry the same ticket identifier."});
  const {data,error}=await service.rpc("central_promotion_install_ticket",{p_branch:body.branchId,p_authorization:a});
  if(error||!data||data.ticket_id!==body.ticketId)return reply(origin,409,{ok:false,message:"Ticket unavailable. Verify the manager-reviewed catalog match."});
  return reply(origin,200,{ok:true,ticket:data});
 }catch{return reply(origin,503,{ok:false,message:"Ticket outcome unavailable. Verify the original request before retrying."});}
});
